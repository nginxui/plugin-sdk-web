/**
 * Vite preset for building an NGINX UI plugin webapp bundle: one IIFE, vue /
 * vue-router / pinia / antdv-next / @antdv-next/icons / @vueuse/core /
 * vue3-gettext externalized onto window.NginxUI.shared, a single style.css,
 * and a generated manifest.webapp.json next to it. Chunks can opt in to the
 * ECharts the host lends with loadEcharts (sharedEcharts).
 *
 * `vite` is a type-only import here: this module runs inside vite.config.ts,
 * which already has vite in scope, so it is a peer dependency, not a bundled one.
 */
import type { Plugin, UserConfig } from 'vite'
import fs from 'node:fs'
import path from 'node:path'
import { buildSharedManifest, parseSemver } from './shared-range'

/** Package name -> window.NginxUI.shared key. Matches app/src/plugin/shared.ts. */
export const SHARED_EXTERNALS: Record<string, string> = {
  'vue': 'vue',
  'vue-router': 'vueRouter',
  'pinia': 'pinia',
  'antdv-next': 'antdvNext',
  '@antdv-next/icons': 'antdvIcons',
  '@vueuse/core': 'vueuse',
  'vue3-gettext': 'gettext',
}

/**
 * `@uozi-admin/request` used to map onto `window.NginxUI.shared.http`, which
 * Nginx UI v3.2.0 removed. A bundle that still imports it would read
 * `undefined` there, so the build refuses the import instead. Every host the
 * preset supports, v3.0.0 on, hands a bundle `registry.coreHttp` and
 * `registry.http` in `setup`, which replace it.
 */
const REMOVED_SHARED_HTTP_MESSAGE = 'was mapped onto window.NginxUI.shared.http, which Nginx UI v3.2.0 removed. '
  + 'Call the Nginx UI REST API through registry.coreHttp and declare the core_api permission, '
  + 'and your plugin\'s own HTTP endpoints through registry.http; both are passed to setup(registry).'

/**
 * Names the module that imports a refused package, relative to the project
 * root, so an import from a dependency such as `@uozi-admin/curd` is not
 * blamed on the plugin's own entry.
 */
function describeImporter(importer: string | undefined, root: string): string {
  if (!importer)
    return 'the entry'
  const file = importer.split('?')[0]
  let base = root
  try {
    // Bundlers report real paths, so a root behind a symlink (/var on
    // macOS) has to be resolved the same way.
    base = fs.realpathSync(root)
  }
  catch {}
  const relative = path.isAbsolute(file) ? path.relative(base, file) : file
  return `"${relative.split(path.sep).join('/')}"`
}

/** True for `@uozi-admin/request` and every subpath of it. */
function isRemovedSharedHttpImport(id: string): boolean {
  return /^@uozi-admin\/request(?:\/|$)/.test(id)
}

/** Libraries the host reports in window.NginxUI.shared.versions, checked at load time. */
const VERSIONED_LIBS = ['vue', 'vue-router', 'pinia', 'antdv-next', '@vueuse/core']

/**
 * ECharts entry points the host lends on demand (Nginx UI v3.2.0 or later),
 * keyed by package name, with the member of the object that
 * `window.NginxUI.shared.loadEcharts()` resolves with. The host also publishes
 * that object as `window.NginxUI.shared.echarts` once it resolved, and a chunk
 * built with `sharedEcharts` reads it from there. Matches
 * app/src/plugin/echarts.ts.
 */
export const SHARED_ECHARTS_MODULES: Readonly<Record<string, string>> = {
  'echarts/core': 'core',
  'echarts/charts': 'charts',
  'echarts/components': 'components',
  'echarts/renderers': 'renderers',
  'vue-echarts': 'vueEcharts',
}

/**
 * `vue-echarts` is not an external but a module the chunk build generates,
 * reading `default` explicitly. An external default import depends on the
 * bundler's interop: Rollup takes the whole object unless `interop` is
 * `auto`, and Rolldown ignores `__esModule` when the importer is Node-style
 * ESM (a package with `"type": "module"`).
 */
const VUE_ECHARTS_ID = '\0nginx-ui-shared-echarts:vue-echarts'

/** The named exports of vue-echarts 8, besides the default `VChart`. */
const VUE_ECHARTS_NAMED_EXPORTS = ['THEME_KEY', 'INIT_OPTIONS_KEY', 'UPDATE_OPTIONS_KEY', 'LOADING_OPTIONS_KEY']

const VUE_ECHARTS_MODULE = [
  'const m = window.NginxUI.shared.echarts.vueEcharts',
  'export default m.default',
  ...VUE_ECHARTS_NAMED_EXPORTS.map(name => `export const ${name} = m.${name}`),
  '',
].join('\n')

/** The ECharts entry points a chunk built with `sharedEcharts` keeps external. */
const ECHARTS_EXTERNALS = Object.keys(SHARED_ECHARTS_MODULES).filter(pkg => pkg !== 'vue-echarts')

/**
 * The oldest echarts and vue-echarts a host that shares them runs: the
 * versions Nginx UI first shared them with, which the dependency ranges of
 * Nginx UI v3.2.0 (`^6.1.0`, `^8.3.2` or later) include. The manifest ranges
 * start here when neither package is installed nor declared in the project,
 * and cover every later minor of the same major, so vue-echarts 8.4 too.
 */
export const SHARED_ECHARTS_MIN_VERSIONS: Readonly<Record<'echarts' | 'vue-echarts', string>> = {
  'echarts': '6.1.0',
  'vue-echarts': '8.3.2',
}

/**
 * True for `echarts`, `vue-echarts`, `zrender` (the renderer echarts ships
 * with) and every subpath of them.
 */
function isEchartsImport(id: string): boolean {
  return /^(?:(?:vue-)?echarts|zrender)(?:\/|$)/.test(id)
}

/** Points at `import type`, since a type-only import written without it may still reach the bundler. */
const TYPE_IMPORT_HINT = 'For types only, write `import type { ... }`.'

export interface NginxUiPluginOptions {
  /** Plugin id from plugin.json, e.g. "com.nginxui.dns01". */
  id: string
  /**
   * Names of the on-demand chunks built next to the entry with
   * nginxUiChunkPlugin. They are listed in manifest.webapp.json as
   * `chunks`, each pointing at `<project>/<outDir>/chunks/<name>.js`.
   */
  chunks?: string[]
  /** Entry file, relative to the project root. Default "src/main.ts". */
  entry?: string
  /** Build output directory, relative to the project root. Default "dist". */
  outDir?: string
  /** Project root to resolve node_modules and package.json from. Default the Vite root. */
  root?: string
  /**
   * Declares the `echarts` and `vue-echarts` ranges in manifest.webapp.json,
   * for a plugin whose chunks are built with `sharedEcharts`. Nginx UI before
   * v3.2.0 then skips the bundle instead of failing when a chart opens. The
   * entry itself cannot import ECharts with this set: the host lends it only
   * after `loadEcharts()` resolved, so the build fails on such an import.
   * Default false.
   */
  sharedEcharts?: boolean
}

function sanitizeName(id: string): string {
  return id.replace(/[^a-zA-Z0-9]+/g, '_')
}

function sharedGlobals(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(SHARED_EXTERNALS).map(([pkg, key]) => [pkg, `window.NginxUI.shared.${key}`]),
  )
}

function echartsGlobals(): Record<string, string> {
  return Object.fromEntries(
    ECHARTS_EXTERNALS.map(pkg => [pkg, `window.NginxUI.shared.echarts.${SHARED_ECHARTS_MODULES[pkg]}`]),
  )
}

/** Reads "version" from an installed package's package.json, if present. */
function readInstalledVersion(root: string, pkg: string): string | null {
  try {
    const file = path.join(root, 'node_modules', ...pkg.split('/'), 'package.json')
    const raw = fs.readFileSync(file, 'utf8')
    const parsed = JSON.parse(raw) as { version?: string }
    return parsed.version ?? null
  }
  catch {
    return null
  }
}

/** Falls back to the range declared in the consumer's own package.json. */
function readDeclaredRange(root: string, pkg: string): string | null {
  try {
    const raw = fs.readFileSync(path.join(root, 'package.json'), 'utf8')
    const parsed = JSON.parse(raw) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    const range = parsed.dependencies?.[pkg] ?? parsed.devDependencies?.[pkg]
    if (!range)
      return null
    // Strip a leading range operator so a bare version reaches rangeForLibrary.
    return range.replace(/^[\^~>=<\s]+/, '')
  }
  catch {
    return null
  }
}

/**
 * Resolves the version of every shared library the manifest cares about.
 * `echarts` and `vue-echarts` are listed only with `sharedEcharts`, falling
 * back to the versions the first host that shares them ships.
 */
export function resolveSharedVersions(root: string, options: { sharedEcharts?: boolean } = {}): Record<string, string> {
  const versions: Record<string, string> = {}
  for (const pkg of VERSIONED_LIBS) {
    const version = readInstalledVersion(root, pkg) ?? readDeclaredRange(root, pkg)
    if (version)
      versions[pkg] = version
  }
  if (options.sharedEcharts) {
    for (const [pkg, minimum] of Object.entries(SHARED_ECHARTS_MIN_VERSIONS)) {
      const version = readInstalledVersion(root, pkg) ?? readDeclaredRange(root, pkg)
      // A tag or workspace range (`latest`, `workspace:*`) says nothing usable.
      versions[pkg] = version && parseSemver(version) ? version : minimum
    }
  }
  return versions
}

/**
 * Vite plugin: sets build.lib, externalizes the shared runtime, names the
 * CSS output style.css, and emits dist/manifest.webapp.json.
 */
export function nginxUiPlugin(options: NginxUiPluginOptions): Plugin {
  const entry = options.entry ?? 'src/main.ts'
  const outDir = options.outDir ?? 'dist'
  let projectRoot = options.root ?? process.cwd()

  return {
    name: 'nginx-ui-plugin-sdk',
    apply: 'build',

    resolveId: {
      order: 'pre' as const,
      handler(source: string, importer?: string) {
        if (isRemovedSharedHttpImport(source))
          this.error(`${describeImporter(importer, projectRoot)} imports "${source}", which ${REMOVED_SHARED_HTTP_MESSAGE} ${TYPE_IMPORT_HINT}`)
        if (options.sharedEcharts && isEchartsImport(source)) {
          this.error(`the entry imports "${source}", but the host lends ECharts only after loadEcharts() resolved. Import it in a chunk built with sharedEcharts and load that chunk after loadEcharts(). ${TYPE_IMPORT_HINT}`)
        }
        return null
      },
    },

    config(config) {
      projectRoot = options.root ?? config.root ?? projectRoot

      return {
        build: {
          outDir,
          cssCodeSplit: false,
          lib: {
            entry: path.resolve(projectRoot, entry),
            formats: ['iife'],
            name: `NginxUIPlugin_${sanitizeName(options.id)}`,
            fileName: () => 'main.js',
          },
          rollupOptions: {
            external: Object.keys(SHARED_EXTERNALS),
            output: {
              globals: sharedGlobals(),
              assetFileNames: (asset: { name?: string }) =>
                asset.name?.endsWith('.css') ? 'style.css' : (asset.name ?? 'assets/[name][extname]'),
            },
          },
        },
      } satisfies UserConfig
    },

    generateBundle() {
      // The Vite project conventionally lives in a directory named "webapp"
      // inside the plugin repository, so the manifest paths read
      // "webapp/dist/main.js" the way nginx-ui expects, without hardcoding it.
      const projectDirName = path.basename(projectRoot)
      const versions = resolveSharedVersions(projectRoot, { sharedEcharts: options.sharedEcharts })
      if (options.sharedEcharts) {
        for (const [pkg, minimum] of Object.entries(SHARED_ECHARTS_MIN_VERSIONS)) {
          const major = parseSemver(versions[pkg])?.major
          if (major !== parseSemver(minimum)?.major)
            this.warn(`${pkg}@${versions[pkg]} is installed, but the host shares ${pkg} ${parseSemver(minimum)?.major}.x: no host will load this bundle. Install ${pkg}@^${minimum}.`)
        }
      }
      const manifest: Record<string, unknown> = {
        bundle_path: `${projectDirName}/${outDir}/main.js`,
        style_path: `${projectDirName}/${outDir}/style.css`,
        shared: buildSharedManifest(versions),
      }
      if (options.chunks?.length) {
        manifest.chunks = Object.fromEntries(
          options.chunks.map(name => [name, `${projectDirName}/${outDir}/${chunkFileName(name)}`]),
        )
      }

      this.emitFile({
        type: 'asset',
        fileName: 'manifest.webapp.json',
        source: `${JSON.stringify(manifest, null, 2)}\n`,
      })
    },
  }
}

export interface NginxUiChunkOptions {
  /** Plugin id from plugin.json. */
  id: string
  /** Chunk name, the key in `webapp.chunks`: lowercase letters, digits, `_` and `-`. */
  name: string
  /** Chunk entry file, relative to the project root. Its exports are what `loadChunk` resolves with. */
  entry: string
  /** Build output directory shared with the entry build. Default "dist". */
  outDir?: string
  /** Project root. Default the Vite root. */
  root?: string
  /**
   * Maps `echarts/core`, `echarts/charts`, `echarts/components`,
   * `echarts/renderers` and `vue-echarts` onto the ECharts the host lends,
   * `window.NginxUI.shared.echarts`, instead of bundling them. Needs Nginx UI
   * v3.2.0 or later, and the entry has to await
   * `window.NginxUI.shared.loadEcharts()` before it loads the chunk. Any other
   * `echarts` import fails the build: the host shares nothing else. Set
   * `sharedEcharts` on the entry's `nginxUiPlugin` as well to declare the
   * versions. Default false.
   */
  sharedEcharts?: boolean
}

/** Output path of a chunk below the output directory. */
export function chunkFileName(name: string): string {
  return `chunks/${name}.js`
}

const CHUNK_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/

interface BundleFile {
  type: 'asset' | 'chunk'
  fileName: string
  code?: string
  source?: string | Uint8Array
}

/**
 * Finishes a chunk build. Stylesheets are folded into the script as a style
 * element, because a chunk has no stylesheet of its own in the manifest, and a
 * `registerChunk` call is appended so the entry module only has to export.
 */
export function finishChunkBundle(
  bundle: Record<string, BundleFile>,
  options: { id: string, name: string, globalName: string, sharedEcharts?: boolean },
): void {
  const chunk = Object.values(bundle).find(file => file.type === 'chunk')
  if (!chunk || chunk.code === undefined)
    throw new Error(`[nginx-ui-plugin-sdk] chunk "${options.name}" produced no script`)

  let css = ''
  for (const [key, file] of Object.entries(bundle)) {
    if (file.type === 'asset' && file.fileName.endsWith('.css')) {
      css += typeof file.source === 'string' ? file.source : new TextDecoder().decode(file.source)
      delete bundle[key]
    }
  }

  const style = css
    ? `(function(){var s=document.createElement('style');s.setAttribute('data-nginx-ui-chunk',${JSON.stringify(`${options.id}:${options.name}`)});s.textContent=${JSON.stringify(css)};document.head.appendChild(s)})();\n`
    : ''
  // The ECharts imports read window.NginxUI.shared.echarts as soon as the
  // script runs. Fail with the reason rather than a TypeError when it is not there.
  const requireEcharts = options.sharedEcharts
    ? `if(!(window.NginxUI&&window.NginxUI.shared&&window.NginxUI.shared.echarts))throw new Error(${JSON.stringify(`[${options.id}] chunk "${options.name}" uses the shared ECharts: await window.NginxUI.shared.loadEcharts() before loading it (Nginx UI v3.2.0 or later)`)});\n`
    : ''
  const register = `\nwindow.NginxUI.registerChunk(${JSON.stringify(options.id)},${JSON.stringify(options.name)},${options.globalName});\n`
  chunk.code = `${requireEcharts}${style}${chunk.code}${register}`
}

/**
 * Vite plugin for one on-demand chunk (manifest `webapp.chunks`): an IIFE with
 * the shared runtime externalized, written to `chunks/<name>.js` without
 * emptying the output directory the entry build already filled. Run it after
 * the entry build, one config per chunk.
 */
export function nginxUiChunkPlugin(options: NginxUiChunkOptions): Plugin {
  if (!CHUNK_NAME.test(options.name))
    throw new Error(`[nginx-ui-plugin-sdk] invalid chunk name "${options.name}"`)

  const outDir = options.outDir ?? 'dist'
  const globalName = `NginxUIChunk_${sanitizeName(options.id)}_${sanitizeName(options.name)}`
  const sharedEcharts = options.sharedEcharts === true
  let projectRoot = options.root ?? process.cwd()

  return {
    name: `nginx-ui-plugin-sdk-chunk-${options.name}`,
    apply: 'build',
    // Runs after the css plugin emitted the stylesheet.
    enforce: 'post',

    // Externals never reach resolveId, so this sees `@uozi-admin/request`,
    // `vue-echarts` and the ECharts imports the host does not lend, e.g. the
    // full `echarts` build.
    resolveId: {
      order: 'pre' as const,
      handler(source: string, importer?: string) {
        if (isRemovedSharedHttpImport(source))
          this.error(`chunk "${options.name}": ${describeImporter(importer, projectRoot)} imports "${source}", which ${REMOVED_SHARED_HTTP_MESSAGE} ${TYPE_IMPORT_HINT}`)
        if (!sharedEcharts)
          return null
        if (source === 'vue-echarts')
          return VUE_ECHARTS_ID
        if (isEchartsImport(source)) {
          this.error(`chunk "${options.name}" imports "${source}", which the host does not share. With sharedEcharts, import only ${Object.keys(SHARED_ECHARTS_MODULES).join(', ')}. ${TYPE_IMPORT_HINT}`)
        }
        return null
      },
    },

    ...(sharedEcharts
      ? {
          load: {
            order: 'pre' as const,
            handler(id: string) {
              return id === VUE_ECHARTS_ID ? VUE_ECHARTS_MODULE : null
            },
          },
        }
      : {}),

    config(config) {
      projectRoot = options.root ?? config.root ?? projectRoot

      return {
        build: {
          outDir,
          emptyOutDir: false,
          cssCodeSplit: false,
          lib: {
            entry: path.resolve(projectRoot, options.entry),
            formats: ['iife'],
            name: globalName,
            fileName: () => chunkFileName(options.name),
            cssFileName: options.name,
          },
          rollupOptions: {
            external: sharedEcharts
              ? [...Object.keys(SHARED_EXTERNALS), ...ECHARTS_EXTERNALS]
              : Object.keys(SHARED_EXTERNALS),
            output: {
              globals: sharedEcharts ? { ...sharedGlobals(), ...echartsGlobals() } : sharedGlobals(),
              assetFileNames: 'chunks/[name][extname]',
            },
          },
        },
      } satisfies UserConfig
    },

    generateBundle(_options, bundle) {
      finishChunkBundle(bundle as unknown as Record<string, BundleFile>, {
        id: options.id,
        name: options.name,
        globalName,
        sharedEcharts,
      })
    },
  }
}

/** Ready to use Vite UserConfig that builds one chunk. */
export function defineNginxUiChunkConfig(options: NginxUiChunkOptions): UserConfig {
  return {
    plugins: [nginxUiChunkPlugin(options)],
  }
}

/** Convenience preset: a ready to use Vite UserConfig for the simplest plugin project. */
export function defineNginxUiPluginConfig(options: NginxUiPluginOptions): UserConfig {
  return {
    plugins: [nginxUiPlugin(options)],
  }
}
