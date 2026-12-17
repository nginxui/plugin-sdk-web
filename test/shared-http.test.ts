import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'bun:test'
import { build as buildRollup } from 'vite'
import { build as buildRolldown } from 'vite-rolldown'
import { nginxUiChunkPlugin, nginxUiPlugin, SHARED_EXTERNALS } from '../src/vite'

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

/**
 * A throwaway "webapp" project with a stand-in `@uozi-admin/request`
 * installed, so a build that resolved the import would bundle the marker
 * instead of failing.
 */
const INSTALLED_MARKER = 'INSTALLED_REQUEST_WAS_BUNDLED'
function project(files: Record<string, string>): string {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'nginx-ui-sdk-http-'))
  tempDirs.push(parent)
  const root = path.join(parent, 'webapp')
  const all: Record<string, string> = {
    'node_modules/@uozi-admin/request/package.json': JSON.stringify({
      name: '@uozi-admin/request',
      version: '2.0.0',
      type: 'module',
      exports: { '.': './index.js', './utils': './utils.js' },
    }),
    'node_modules/@uozi-admin/request/index.js': `export const http = { get: () => '${INSTALLED_MARKER}' }\n`,
    'node_modules/@uozi-admin/request/utils.js': `export const marker = '${INSTALLED_MARKER}'\n`,
    ...files,
  }
  for (const [name, content] of Object.entries(all)) {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
  return root
}

function outputCode(output: unknown): string {
  const result = Array.isArray(output) ? output[0] : output
  const chunk = (result as { output: { type: string, code?: string }[] }).output.find(file => file.type === 'chunk')
  return chunk?.code ?? ''
}

describe('@uozi-admin/request', () => {
  it('is no longer mapped onto window.NginxUI.shared', () => {
    expect(Object.keys(SHARED_EXTERNALS)).not.toContain('@uozi-admin/request')
    expect(Object.values(SHARED_EXTERNALS)).not.toContain('http')
  })
})

describe.each(builders)('@uozi-admin/request with %s', (_name, build) => {
  it.each([
    ['the package', `import { http } from '@uozi-admin/request'\nexport const get = () => http.get('/x')\n`],
    ['a subpath', `import { marker } from '@uozi-admin/request/utils'\nexport const M = marker\n`],
  ])('fails the entry build on %s, naming the replacement', async (_label, source) => {
    const root = project({ 'src/main.ts': source })
    const run = build({
      root,
      configFile: false,
      logLevel: 'silent',
      build: { write: false },
      plugins: [nginxUiPlugin({ id: 'com.example.plugin', root })],
    })
    await expect(run).rejects.toThrow('which Nginx UI v3.2.0 removed')
    await expect(run).rejects.toThrow('registry.coreHttp')
  })

  it('fails the chunk build too', async () => {
    const root = project({ 'src/dashboard.ts': `import { http } from '@uozi-admin/request'\nexport const get = () => http.get('/x')\n` })
    const run = build({
      root,
      configFile: false,
      logLevel: 'silent',
      build: { write: false },
      plugins: [nginxUiChunkPlugin({ id: 'com.example.plugin', name: 'dashboard', entry: 'src/dashboard.ts', root })],
    })
    await expect(run).rejects.toThrow('chunk "dashboard": "src/dashboard.ts" imports "@uozi-admin/request"')
  })

  it('names the dependency that imports it', async () => {
    const root = project({
      'node_modules/@uozi-admin/curd/package.json': JSON.stringify({ name: '@uozi-admin/curd', version: '1.0.0', type: 'module', exports: { '.': './index.js' } }),
      'node_modules/@uozi-admin/curd/index.js': `import { http } from '@uozi-admin/request'\nexport const list = () => http.get('/x')\n`,
      'src/main.ts': `import { list } from '@uozi-admin/curd'\nexport const L = list\n`,
    })
    const run = build({
      root,
      configFile: false,
      logLevel: 'silent',
      build: { write: false },
      plugins: [nginxUiPlugin({ id: 'com.example.plugin', root })],
    })
    await expect(run).rejects.toThrow('"node_modules/@uozi-admin/curd/index.js" imports "@uozi-admin/request"')
  })

  it('builds when the import is type-only', async () => {
    const root = project({ 'src/main.ts': `import type { http } from '@uozi-admin/request'\nexport const call = (client: typeof http) => client\n` })
    const code = outputCode(await build({
      root,
      configFile: false,
      logLevel: 'silent',
      build: { write: false, minify: false },
      plugins: [nginxUiPlugin({ id: 'com.example.plugin', root })],
    }))
    expect(code).not.toContain(INSTALLED_MARKER)
    expect(code).not.toContain('shared.http')
  })
})
