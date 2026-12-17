import type { Plugin } from 'vite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'bun:test'
import { build as buildRollup } from 'vite'
import { build as buildRolldown } from 'vite-rolldown'
import { rangeForLibrary } from '../src/shared-range'
import {
  finishChunkBundle,
  nginxUiChunkPlugin,
  nginxUiPlugin,
  resolveSharedVersions,
  SHARED_ECHARTS_MIN_VERSIONS,
  SHARED_ECHARTS_MODULES,
  SHARED_EXTERNALS,
} from '../src/vite'

/** Vite 7 bundles with Rollup, Vite 8 with Rolldown. */
const builders = [
  ['Vite 7 (Rollup)', buildRollup],
  ['Vite 8 (Rolldown)', buildRolldown as unknown as typeof buildRollup],
] as const

const tempDirs: string[] = []

afterAll(() => {
  for (const dir of tempDirs)
    fs.rmSync(dir, { recursive: true, force: true })
})

/** A throwaway project directory named "webapp" with the given files. */
function project(files: Record<string, string>): string {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'nginx-ui-sdk-'))
  tempDirs.push(parent)
  const root = path.join(parent, 'webapp')
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
  return root
}

function installed(pkg: string, version: string): Record<string, string> {
  return { [`node_modules/${pkg}/package.json`]: JSON.stringify({ name: pkg, version }) }
}

type ConfigHook = (c: Record<string, unknown>) => Record<string, any>

function emittedManifest(plugin: Plugin, warnings: string[] = []): Record<string, any> {
  const emitted: { source: string }[] = []
  const generate = plugin.generateBundle as unknown as (this: { emitFile: (f: { source: string }) => void, warn: (m: string) => void }) => void
  generate.call({ emitFile: file => emitted.push(file), warn: message => warnings.push(message) })
  return JSON.parse(emitted[0].source)
}

/**
 * Stand-ins for the installed echarts and vue-echarts. If the build resolved
 * an import to them instead of the host's copy, the marker would end up in
 * the output.
 */
const INSTALLED_MARKER = 'INSTALLED_ECHARTS_WAS_BUNDLED'
const fakeEchartsPackages: Record<string, string> = {
  'node_modules/echarts/package.json': JSON.stringify({
    name: 'echarts',
    version: '6.1.0',
    type: 'module',
    exports: { '.': './index.js', './core': './core.js', './charts': './charts.js', './components': './components.js', './renderers': './renderers.js' },
  }),
  'node_modules/echarts/index.js': `export const marker = '${INSTALLED_MARKER}'\n`,
  'node_modules/echarts/core.js': `export function use() { return '${INSTALLED_MARKER}' }\n`,
  'node_modules/echarts/charts.js': `export const LineChart = '${INSTALLED_MARKER}'\n`,
  'node_modules/echarts/components.js': `export const GridComponent = '${INSTALLED_MARKER}'\n`,
  'node_modules/echarts/renderers.js': `export const CanvasRenderer = '${INSTALLED_MARKER}'\n`,
  'node_modules/vue-echarts/package.json': JSON.stringify({ name: 'vue-echarts', version: '8.4.0', type: 'module', exports: { '.': './index.js' } }),
  'node_modules/vue-echarts/index.js': `export default '${INSTALLED_MARKER}'\nexport const THEME_KEY = '${INSTALLED_MARKER}'\n`,
}

describe('without sharedEcharts', () => {
  it('a chunk keeps the externals, globals and hooks it had', () => {
    const plugin = nginxUiChunkPlugin({ id: 'com.example.plugin', name: 'dashboard', entry: 'src/dashboard.ts' })
    const config = (plugin.config as ConfigHook)({ root: '/p/webapp' })
    expect(config.build.rollupOptions.external).toEqual(Object.keys(SHARED_EXTERNALS))
    expect(Object.keys(config.build.rollupOptions.output.globals)).toEqual(Object.keys(SHARED_EXTERNALS))
    expect(config.build.rollupOptions.output.interop).toBeUndefined()
    expect(plugin.load).toBeUndefined()
    expect(plugin.outputOptions).toBeUndefined()
  })

  it('the resolveId hooks leave ECharts alone', () => {
    const chunk = nginxUiChunkPlugin({ id: 'com.example.plugin', name: 'dashboard', entry: 'src/dashboard.ts' })
    const entry = nginxUiPlugin({ id: 'com.example.plugin' })
    for (const plugin of [chunk, entry]) {
      const resolveId = (plugin.resolveId as unknown as { handler: (this: unknown, s: string) => string | null }).handler
      expect(resolveId.call({}, 'vue-echarts')).toBeNull()
      expect(resolveId.call({}, 'echarts')).toBeNull()
    }
  })

  it('the manifest leaves echarts out even when it is installed', () => {
    const root = project({ ...installed('echarts', '6.1.0'), ...installed('vue-echarts', '8.3.2') })
    expect(resolveSharedVersions(root)).toEqual({})
    const manifest = emittedManifest(nginxUiPlugin({ id: 'com.example.plugin', root }))
    expect(manifest.shared).toEqual({})
  })
})

describe('sharedEcharts versions', () => {
  it('bounds echarts and vue-echarts by their major', () => {
    expect(rangeForLibrary('echarts', '6.1.0')).toBe('>=6.1.0 <7')
    expect(rangeForLibrary('vue-echarts', '8.3.2')).toBe('>=8.3.2 <9')
  })

  it('starts at the first host that shares them when neither is installed', () => {
    const root = project({})
    expect(resolveSharedVersions(root, { sharedEcharts: true })).toEqual(SHARED_ECHARTS_MIN_VERSIONS)
    const manifest = emittedManifest(nginxUiPlugin({ id: 'com.example.plugin', root, sharedEcharts: true }))
    expect(manifest.shared).toEqual({ 'echarts': '>=6.1.0 <7', 'vue-echarts': '>=8.3.2 <9' })
  })

  it('covers every later minor, vue-echarts 8.4 included', () => {
    const root = project({ ...installed('vue-echarts', '8.4.0') })
    const manifest = emittedManifest(nginxUiPlugin({ id: 'com.example.plugin', root, sharedEcharts: true }))
    expect(manifest.shared).toEqual({ 'echarts': '>=6.1.0 <7', 'vue-echarts': '>=8.4.0 <9' })
  })

  it('falls back to the minimum for a range it cannot read', () => {
    const root = project({ 'package.json': JSON.stringify({ dependencies: { 'echarts': 'latest', 'vue-echarts': 'workspace:*' } }) })
    expect(resolveSharedVersions(root, { sharedEcharts: true })).toEqual(SHARED_ECHARTS_MIN_VERSIONS)
  })

  it('warns when the installed major is not the one the host shares', () => {
    const root = project({ ...installed('echarts', '5.6.0'), ...installed('vue-echarts', '8.3.2') })
    const warnings: string[] = []
    emittedManifest(nginxUiPlugin({ id: 'com.example.plugin', root, sharedEcharts: true }), warnings)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('echarts@5.6.0')
    expect(warnings[0]).toContain('no host will load this bundle')
  })

  it('takes the installed versions, then the declared ranges', () => {
    const root = project({
      ...installed('echarts', '6.2.1'),
      'package.json': JSON.stringify({ devDependencies: { 'vue-echarts': '^8.4.0' } }),
    })
    const manifest = emittedManifest(nginxUiPlugin({ id: 'com.example.plugin', root, sharedEcharts: true }))
    expect(manifest.shared).toEqual({ 'echarts': '>=6.2.1 <7', 'vue-echarts': '>=8.4.0 <9' })
  })
})

describe('sharedEcharts chunk config', () => {
  const plugin = nginxUiChunkPlugin({ id: 'com.example.plugin', name: 'dashboard', entry: 'src/dashboard.ts', sharedEcharts: true })
  const config = (plugin.config as ConfigHook)({ root: '/p/webapp' })

  it('maps the echarts entry points onto window.NginxUI.shared.echarts', () => {
    expect(config.build.rollupOptions.external).toEqual([
      ...Object.keys(SHARED_EXTERNALS),
      'echarts/core',
      'echarts/charts',
      'echarts/components',
      'echarts/renderers',
    ])
    expect(config.build.rollupOptions.output.globals).toMatchObject({
      'vue': 'window.NginxUI.shared.vue',
      'echarts/core': 'window.NginxUI.shared.echarts.core',
      'echarts/charts': 'window.NginxUI.shared.echarts.charts',
      'echarts/components': 'window.NginxUI.shared.echarts.components',
      'echarts/renderers': 'window.NginxUI.shared.echarts.renderers',
    })
    expect(Object.keys(SHARED_ECHARTS_MODULES)).toContain('vue-echarts')
  })

  it('serves vue-echarts as a module that reads its default explicitly', () => {
    const resolveId = (plugin.resolveId as unknown as { handler: (this: unknown, s: string) => string | null }).handler
    const load = (plugin.load as unknown as { handler: (id: string) => string | null }).handler
    const id = resolveId.call({}, 'vue-echarts')
    expect(id?.startsWith('\0')).toBe(true)
    const source = load(id as string) ?? ''
    expect(source).toContain('window.NginxUI.shared.echarts.vueEcharts')
    expect(source).toContain('export default m.default')
    expect(source).toContain('export const THEME_KEY = m.THEME_KEY')
    expect(resolveId.call({}, 'vue')).toBeNull()
    expect(load('/src/a.ts')).toBeNull()
  })
})

describe('finishChunkBundle with sharedEcharts', () => {
  const options = { id: 'com.example.plugin', name: 'dashboard', globalName: 'G', sharedEcharts: true }

  it('fails with the reason when ECharts was not loaded first', () => {
    const bundle = { 'chunks/dashboard.js': { type: 'chunk' as const, fileName: 'chunks/dashboard.js', code: 'var G={};' } }
    finishChunkBundle(bundle, options)
    const code = bundle['chunks/dashboard.js'].code
    expect(code.startsWith('if(!(window.NginxUI')).toBe(true)
    // eslint-disable-next-line no-new-func
    const run = (window: unknown) => new Function('window', code)(window)
    expect(() => run({ NginxUI: { shared: {}, registerChunk() {} } })).toThrow('await window.NginxUI.shared.loadEcharts()')
    expect(() => run({ NginxUI: { shared: { echarts: {} }, registerChunk() {} } })).not.toThrow()
  })
})

const chunkSource = `import { use } from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import VChart, { THEME_KEY } from 'vue-echarts'
import { h } from 'vue'

use([LineChart, GridComponent, CanvasRenderer])

export const Chart = { VChart, THEME_KEY, render: () => h(VChart) }
`

async function buildChunk(build: typeof buildRollup, root: string, sharedEcharts: boolean) {
  const output = await build({
    root,
    configFile: false,
    logLevel: 'silent',
    build: { write: false, minify: false },
    plugins: [nginxUiChunkPlugin({ id: 'com.example.plugin', name: 'dashboard', entry: 'src/dashboard.ts', sharedEcharts })],
  })
  const result = Array.isArray(output) ? output[0] : output
  const chunk = (result as { output: { type: string, code?: string }[] }).output.find(file => file.type === 'chunk')
  return chunk?.code ?? ''
}

describe.each(builders)('sharedEcharts build with %s', (_name, build) => {
  // A package with "type": "module" is what `npm create vite` scaffolds, and
  // makes Rolldown treat the importer as Node-style ESM.
  it.each([
    ['without a module type', {}],
    ['with "type": "module"', { 'package.json': JSON.stringify({ name: 'webapp', type: 'module' }) }],
  ])('builds a chunk that uses the lent ECharts and VChart, %s', async (_label, extra) => {
    const root = project({ 'src/dashboard.ts': chunkSource, ...fakeEchartsPackages, ...extra })
    const code = await buildChunk(build, root, true)
    expect(code).toContain('window.NginxUI.shared.echarts.core')
    expect(code).toContain('window.NginxUI.shared.echarts.vueEcharts')
    expect(code).not.toContain(INSTALLED_MARKER)

    const VChart = { name: 'VChart' }
    const used: unknown[] = []
    const registered: unknown[][] = []
    const window = {
      NginxUI: {
        shared: {
          vue: { h: (component: unknown) => ({ vnode: component }) },
          // Shaped like what the host publishes: namespaces, and a frozen
          // vue-echarts marked as an ES module.
          echarts: {
            core: { use: (extensions: unknown) => used.push(extensions) },
            charts: { LineChart: 'LineChart' },
            components: { GridComponent: 'GridComponent' },
            renderers: { CanvasRenderer: 'CanvasRenderer' },
            vueEcharts: Object.freeze({ __esModule: true, default: VChart, THEME_KEY: 'ecTheme' }),
          },
        },
        registerChunk: (...args: unknown[]) => registered.push(args),
      },
    }
    // eslint-disable-next-line no-new-func
    new Function('window', code)(window)

    expect(used).toEqual([['LineChart', 'GridComponent', 'CanvasRenderer']])
    expect(registered).toHaveLength(1)
    const exports = registered[0][2] as { Chart: { VChart: unknown, THEME_KEY: unknown, render: () => unknown } }
    expect(exports.Chart.VChart).toBe(VChart)
    expect(exports.Chart.THEME_KEY).toBe('ecTheme')
    expect(exports.Chart.render()).toEqual({ vnode: VChart })
  })

  it.each([
    ['the full echarts build', `import * as echarts from 'echarts'\nexport const E = echarts\n`],
    ['zrender', `import * as zrender from 'zrender'\nexport const Z = zrender\n`],
  ])('refuses %s, which the host does not share', async (_label, source) => {
    const root = project({ 'src/dashboard.ts': source, ...fakeEchartsPackages })
    await expect(buildChunk(build, root, true)).rejects.toThrow('which the host does not share')
  })

  it('refuses ECharts in the entry', async () => {
    const root = project({ 'src/main.ts': `import { use } from 'echarts/core'\nexport const U = use\n` })
    const run = build({
      root,
      configFile: false,
      logLevel: 'silent',
      build: { write: false },
      plugins: [nginxUiPlugin({ id: 'com.example.plugin', root, sharedEcharts: true })],
    })
    await expect(run).rejects.toThrow('the host lends ECharts only after loadEcharts() resolved')
  })
})
