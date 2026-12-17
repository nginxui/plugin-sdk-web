# @nginxui/plugin-sdk

TypeScript SDK for [NGINX UI](https://github.com/0xJacky/nginx-ui) browser
plugin bundles: the types the host runtime exposes on `window.NginxUI`, a
Vite preset that builds a compliant IIFE bundle, and a tiny helper for
zero-build iframe pages.

A plugin webapp bundle runs inside the host page and shares its Vue, Vue
Router, Pinia and antdv-next instances rather than shipping its own copies.
This package has no runtime dependency on any of them for that reason: it
only describes their shapes.

## Install

```bash
bun add -d @nginxui/plugin-sdk
```

## `@nginxui/plugin-sdk` — types and runtime helpers

```ts
import { defineNginxUIPlugin, registerPlugin, useShared } from '@nginxui/plugin-sdk'
import MySlot from './MySlot.vue'

const plugin = defineNginxUIPlugin({
  setup(registry) {
    registry.registerSlot('certificate.challenge.form:dns01', MySlot)
    registry.registerTranslations('zh_CN', { 'My Setting': '我的设置' })
  },
})

registerPlugin('io.github.example.myplugin', plugin)
```

`useShared()` returns `window.NginxUI.shared` (vue, vueRouter, pinia,
antdvNext, antdvIcons, vueuse, gettext, the `versions` map, the `ui`
helpers and, on Nginx UI v3.2.0 or later, `loadEcharts`), typed but without
importing any of those packages. Call the host
API through `registry.coreHttp` and declare the `core_api` permission, and
your plugin's own endpoints through `registry.http`. Nginx UI v3.2.0 removed
`shared.http`, so it is undefined there and optional in `SharedRuntime`, and
`registry.coreHttp` rejects the calls of a plugin without `core_api`, except
`GET /dns_credentials`, which older DNS-01 releases still page through. The
Vite preset fails the build of a bundle that imports `@uozi-admin/request`,
which it used to map onto `shared.http`.

`shared.ui` holds host helpers that need no permission. Each member is
optional, because older hosts lack it, so check it before use:

| Member | Returns |
| --- | --- |
| `openDnsCredentialEditor()` | Opens the host's DNS credential form; resolves with the new `DnsCredentialSummary`, or `undefined` when cancelled. |
| `listDnsCredentials()` | Every stored DNS credential of the selected node as `DnsCredentialSummary[]` (`id`, `name`, `code`, `provider`, `provider_code`), never its configuration or secrets. Rejects when the list cannot be read. |

### Log page slots

The nginx log pages and the site log actions take components through
`registerSlot`. The context types are exported:

| Slot | Context type | Options read |
| --- | --- | --- |
| `nginx_log.view:{key}` | `NginxLogViewContext` (`path`, `type`) | `label` (name of the view mode) |
| `nginx_log.list.toolbar` | `NginxLogListToolbarContext` (`type`) | |
| `nginx_log.list.column:{key}` | `NginxLogRowContext` (`row`); `when` gets `NginxLogColumnWhenContext` (`type`) | `label` (column title), `sortValue`, `filters` |
| `nginx_log.list.row.actions` | `NginxLogRowContext` (`row`) | |
| `site.log.actions` | `SiteLogActionsContext` (`accessLogPath`, `accessLogInherited`, `errorLogPath`, `errorLogInherited`, `siteName`) | |

```ts
registry.registerSlot('nginx_log.list.column:status', StatusCell, {
  label: 'Index Status',
  sortValue: row => statusRank(row.path),
  filters: [{ label: 'Indexed', value: 'indexed', match: row => isIndexed(row.path) }],
})
```

`label` texts are English source strings; ship their translations with
`registerTranslations`. The host sorts and filters plugin columns in the
browser.

A column's `when` decides on the list, not on a row: it receives
`{ type }` (`access` or `error`) once per list, and a column it rejects has no
header and no cells. Register an access log only column once and let `when`
hide it on the error list:

```ts
registry.registerSlot('nginx_log.list.column:index_status', StatusCell, {
  label: 'Index Status',
  when: ctx => ctx.type === 'access',
})
```

For `site.log.actions`, a path is the site's own log directive, else the nginx
default log the site falls back to, else an empty string. The matching
`accessLogInherited` or `errorLogInherited` is true for the fallback, whose
file may hold the traffic of other sites, so an action that is about one site
should say so or hide itself.

### WebSockets

A browser WebSocket cannot send request headers, so the host authenticates it
with credentials in the URL. Ask the registry for that URL instead of building
it, and feature-detect the method:

```ts
const socket = registry.wsUrl ? new WebSocket(registry.wsUrl('/events')) : undefined
```

`wsUrl(path)` returns an absolute `ws:` or `wss:` URL for a path under the
plugin's `http` capability. The host removes the credentials from the request
before it reaches the plugin.

### On-demand chunks

Keep the entry small and load heavy code when a page needs it. Declare the
chunks in `webapp.chunks` (the Vite preset writes them into
`manifest.webapp.json`), then load one with `registry.loadChunk`:

```ts
registry.registerRoute({
  path: 'log-analytics/dashboard',
  component: defineAsyncComponent(async () => {
    const chunk = await registry.loadChunk!<{ Dashboard: Component }>('dashboard')
    return chunk.Dashboard as never
  }),
})
```

`loadChunk` loads a declared chunk once and resolves with the exports the chunk
handed to the host; an undeclared name rejects. A chunk file exports its
components and nothing else. When you build it with the chunk preset below,
the `registerChunk` call is added for you; with another build tool, call the
helper yourself at the end of the chunk:

```ts
import { registerChunk } from '@nginxui/plugin-sdk'

registerChunk('io.github.example.myplugin', 'dashboard', { Dashboard })
```

## `@nginxui/plugin-sdk/vite` — build preset

```ts
// vite.config.ts
import vue from '@vitejs/plugin-vue'
import { nginxUiPlugin } from '@nginxui/plugin-sdk/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [
    vue(),
    nginxUiPlugin({ id: 'io.github.example.myplugin' }),
  ],
})
```

Or, for a project with nothing else to configure, use the ready-made config:

```ts
// vite.config.ts
import { defineNginxUiPluginConfig } from '@nginxui/plugin-sdk/vite'

export default defineNginxUiPluginConfig({ id: 'io.github.example.myplugin' })
```

`nginxUiPlugin(options)`:

| Option | Default | Meaning |
| --- | --- | --- |
| `id` | required | Plugin id from `plugin.json`. Used to derive the IIFE global name. |
| `entry` | `src/main.ts` | Bundle entry point, relative to the project root. |
| `outDir` | `dist` | Build output directory, relative to the project root. |
| `root` | Vite's own root | Directory to resolve `node_modules` and `package.json` from when computing shared versions. |
| `chunks` | none | Names of the on-demand chunks, listed in the manifest. See [Chunks](#chunks). |
| `sharedEcharts` | `false` | Declares the `echarts` and `vue-echarts` ranges for chunks built with `sharedEcharts`. See [Shared ECharts](#shared-echarts). |

`bun run build` (i.e. `vite build`) with this plugin produces:

* `dist/main.js` — one IIFE, `vue`, `vue-router`, `pinia`, `antdv-next`,
  `@antdv-next/icons`, `@vueuse/core` and `vue3-gettext` externalized onto
  `window.NginxUI.shared.*`. Importing `@uozi-admin/request` fails the
  build: it was `window.NginxUI.shared.http`, which Nginx UI v3.2.0 removed.
  Use `registry.coreHttp` (with the `core_api` permission) for the Nginx UI
  REST API and `registry.http` for your plugin's own endpoints; a type-only
  import written as `import type` still builds.
* `dist/style.css` — extracted styles, always under this fixed name.
* `dist/manifest.webapp.json` — the fragment your plugin.json generator
  merges into `webapp`:

  ```json
  {
    "bundle_path": "webapp/dist/main.js",
    "style_path": "webapp/dist/style.css",
    "shared": {
      "vue": ">=3.5.42 <4",
      "vue-router": ">=5.3.1 <6",
      "pinia": ">=4.0.3 <5",
      "antdv-next": ">=1.5.4 <2",
      "@vueuse/core": ">=15.0.0"
    }
  }
  ```

  The ranges are computed from the versions actually installed in
  `node_modules` (falling back to the range declared in your own
  `package.json` when a library is not installed) so that the manifest
  always reflects what the bundle was really built against. `bundle_path`
  and `style_path` assume the Vite project lives in a directory named
  `webapp` inside the plugin repository — the convention used by the
  official plugins.

### Chunks

`nginxUiPlugin({ id, chunks: ['dashboard'] })` lists the chunks in
`manifest.webapp.json` as `chunks`, each at `webapp/dist/chunks/<name>.js`.
Build each chunk with its own config, after the entry build (the chunk build
keeps `dist/`):

```ts
// vite.dashboard.config.ts
import { defineNginxUiChunkConfig } from '@nginxui/plugin-sdk/vite'

export default defineNginxUiChunkConfig({
  id: 'io.github.example.myplugin',
  name: 'dashboard',
  entry: 'src/dashboard.ts',
})
```

```json
"build": "vite build && vite build -c vite.dashboard.config.ts"
```

The chunk is one IIFE with the shared runtime externalized, like the entry.
Its styles are folded into the script as a style element, and the
`registerChunk` call is appended, so the entry module only exports.

### Shared ECharts

Nginx UI v3.2.0 or later lends its own ECharts (the modular build) and
vue-echarts to bundles, loaded on demand with
`window.NginxUI.shared.loadEcharts()`, so a plugin with charts does not ship a
second copy. Draw the charts in a chunk and opt in on both builds:

```ts
// vite.config.ts: declares the echarts and vue-echarts ranges in the manifest
export default defineNginxUiPluginConfig({
  id: 'io.github.example.myplugin',
  chunks: ['dashboard'],
  sharedEcharts: true,
})
```

```ts
// vite.dashboard.config.ts: maps the ECharts imports onto the host's copy
export default defineNginxUiChunkConfig({
  id: 'io.github.example.myplugin',
  name: 'dashboard',
  entry: 'src/dashboard.ts',
  sharedEcharts: true,
})
```

The chunk then imports ECharts as usual, from the entry points the host
shares, each mapped onto `window.NginxUI.shared.echarts`:

| Import | Mapped onto |
| --- | --- |
| `echarts/core` | `window.NginxUI.shared.echarts.core` |
| `echarts/charts` | `window.NginxUI.shared.echarts.charts` |
| `echarts/components` | `window.NginxUI.shared.echarts.components` |
| `echarts/renderers` | `window.NginxUI.shared.echarts.renderers` |
| `vue-echarts` | `window.NginxUI.shared.echarts.vueEcharts`: `import VChart from 'vue-echarts'` gets the component, and the `THEME_KEY`, `INIT_OPTIONS_KEY`, `UPDATE_OPTIONS_KEY` and `LOADING_OPTIONS_KEY` exports are there too |

```ts
// src/dashboard.ts
import { LineChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { use } from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'

use([LineChart, GridComponent, TooltipComponent, CanvasRenderer])

// Dashboard.vue renders the chart: import VChart from 'vue-echarts'
export { default as Dashboard } from './Dashboard.vue'
```

`window.NginxUI.shared.echarts` exists only once `loadEcharts()` resolved, so
the entry awaits it before it loads the chunk:

```ts
component: defineAsyncComponent(async () => {
  await window.NginxUI.shared.loadEcharts!()
  const chunk = await registry.loadChunk!<{ Dashboard: Component }>('dashboard')
  return chunk.Dashboard as never
}),
```

A chunk loaded before that logs an error in the browser console that says
so, and `loadChunk` rejects. Rules the preset enforces or relies on:

* Only the entry points above are shared. Any other `echarts`, `vue-echarts`
  or `zrender` import in a script, such as the full `echarts` build,
  `echarts/features` or `vue-echarts/graphic`, fails the chunk build. A
  type-only import has to be written as `import type`, or it may reach the
  bundler and fail the build too.
* The host shares only the charts, components and renderers it draws with
  itself, plus `PieChart` for plugin dashboards. On Nginx UI v3.2.0 these are
  `BarChart`, `GaugeChart`, `LineChart`, `MapChart` and `PieChart`, with
  `GridComponent`, `LegendComponent`, `TitleComponent`, `TooltipComponent`,
  `VisualMapComponent` and `CanvasRenderer`, listed by the
  `SharedEchartsChart`, `SharedEchartsComponent` and `SharedEchartsRenderer`
  types, and a later version may change that list.
  The build does not check named imports: one the host does not share is
  `undefined` at runtime, and `use` throws on it. A plugin that needs another
  one ships a complete ECharts and vue-echarts of its own instead and leaves
  `sharedEcharts` off.
* The entry cannot import ECharts when `sharedEcharts` is on: its IIFE runs
  before `loadEcharts()` could resolve, so the entry build fails on such an
  import.
* `sharedEcharts` on the entry writes `"echarts": ">=6.1.0 <7"` and
  `"vue-echarts": ">=8.3.2 <9"` style ranges into `manifest.webapp.json`,
  from the versions installed or declared in the project, else from the ones
  Nginx UI v3.2.0 ships (`SHARED_ECHARTS_MIN_VERSIONS`). An older Nginx UI
  then skips the bundle instead of failing when a chart opens. A newer
  echarts installed for its types raises the lower bound as well, and a host
  that ships an older one skips the bundle, so install the versions the
  oldest host you support ships. An installed major the host does not share
  (echarts 5, vue-echarts 7) gets a build warning, since no host would load
  the bundle. To keep the
  bundle working there without its charts, leave `sharedEcharts` off on the
  entry and check that `window.NginxUI.shared.loadEcharts` exists before
  loading the chunk.
* The four `echarts/*` entry points are externals. `vue-echarts` is a module
  the chunk build generates, which reads `default` and the named exports from
  `window.NginxUI.shared.echarts.vueEcharts` explicitly, so a default import
  gets `VChart` on Vite 7 (Rollup) and Vite 8 (Rolldown) alike, whatever the
  interop settings or the package `type`.

ECharts keeps one registry for the whole page: prefix every map, theme and
locale you register with your plugin id, and see the
[Nginx UI plugin documentation](https://github.com/0xJacky/nginx-ui/blob/dev/docs/plugin/webapp.md#charts)
for the hooks a plugin must not call. `SharedEcharts` types what
`loadEcharts()` resolves with, without importing echarts; for the full echarts
types, install `echarts` as a dev dependency and cast `core` to
`typeof import('echarts/core')`.

## `@nginxui/plugin-sdk/page` — zero-build iframe pages

For a `webapp.pages` entry (a static HTML page with no build step), served
inside the host's iframe wrapper. `request()` needs Nginx UI v3.2.0 or later
and `@nginxui/plugin-sdk` 0.2.0 or later; the theme helpers work on every
Nginx UI 3.x:

```html
<script type="module">
  import { request, requestTheme, watchTheme } from 'https://esm.sh/@nginxui/plugin-sdk@0.2.0/page'

  await requestTheme()
  watchTheme(theme => console.log('host theme is now', theme))

  const { data } = await request('/status?verbose=1')
  await request('/settings', { method: 'PUT', body: { interval: 30 } })
</script>
```

| Export | Behavior |
| --- | --- |
| `request(path, options?)` | Calls an HTTP endpoint of the plugin that owns the page through the host's `nginx-ui:http` bridge. Resolves with `{ status, data }` for a 2xx answer, rejects with a `PageHttpError` otherwise. |
| `requestTheme()` | Sends `{ type: 'nginx-ui:theme' }`, resolves with `'light' \| 'dark'` and sets `data-theme` on `<html>`. |
| `watchTheme(onChange?)` | Applies every unsolicited theme push the host sends afterwards. Returns an unsubscribe function. |
| `requestToken()` | **Deprecated.** Resolves with the session token on Nginx UI v3.0 and v3.1. Nginx UI v3.2.0 removed the `nginx-ui:token` message, so in its sandbox this rejects at once, and elsewhere it rejects when no answer arrives within 3 seconds. Use `request()`. |

Since v3.2.0 a static page runs in a `sandbox="allow-scripts"` frame with an
opaque origin: it cannot read host storage or cookies and never holds a
session token. The page URL still has the host's origin, because the host
loads it from a relative path, so the helpers post to `window.parent` with the
target `location.origin` and accept only messages whose `event.source` is the
parent and whose `event.origin` is that origin. A foreign site that frames the
page receives nothing, and `request()` then times out.

Pin the version in the import URL, as above. An unpinned
`https://esm.sh/@nginxui/plugin-sdk/page` follows every release, so a page
already shipped could change behavior without a new release of the plugin.
Raise the pinned version when you release the plugin, after checking it
against the oldest Nginx UI you support (`min_nginx_ui_version`).

### `request()`

`path` starts with exactly one `/`, is resolved below
`/api/plugins/<plugin id>/http/` and may carry a query string. Encode
segments with `encodeURIComponent`. The host refuses encoded separators and
dot segments in the path part, a raw `#`, and paths over 2048 characters; see
[Static Pages](https://github.com/0xJacky/nginx-ui/blob/dev/docs/plugin/pages.md#path-and-method-rules)
for every rule. The host adds the authentication headers, so a page cannot set
headers of its own, and bodies are JSON or text, never binary.

| Option | Default | Meaning |
| --- | --- | --- |
| `method` | `GET` | `GET`, `HEAD`, `POST`, `PUT`, `PATCH` or `DELETE`. |
| `body` | none | Request body: a JSON value or a string. Binary values such as `Blob` or `ArrayBuffer` are not supported. |
| `timeout` | `30000` | Milliseconds to wait for the reply; `0` waits forever, and values above 2147483647 are capped there. The host sets no deadline of its own. |

A `PageHttpError` carries `reason`, plus `status` and `data` when the plugin
answered:

| `reason` | When |
| --- | --- |
| `host` | The host replied `ok: false`: a non-2xx status (with the plugin's error body in `data`), a network error with no response (no `status`), a refused path or method, the plugin is not loaded, or a redirect that left the plugin's endpoints. `message` is the host's `error` text. |
| `timeout` | No reply within `timeout`. An Nginx UI older than v3.2.0 does not know `nginx-ui:http` and never replies. A timeout does not cancel the request: the host may still forward it, so a timed out `POST` may have succeeded. |
| `send` | The message could not be posted: the page is not in a frame, the options are invalid, or `body` cannot be cloned. |

```js
try {
  await request('/jobs', { method: 'POST', body: { name: 'reindex' } })
}
catch (error) {
  if (error.status === 409)
    showBusy(error.data)
  else
    throw error
}
```

### Migrating from `requestToken()`

Nginx UI v3.2.0 removed the `nginx-ui:token` message, so `requestToken()`
rejects there instead of waiting forever; on v3.0 and v3.1 it still resolves
with the token. Replace each `fetch` that sent the token to
`/api/plugins/<plugin id>/http/...` with `request()` and the path below that
prefix. A page that called the Nginx UI REST API with the token has to get
that data from an HTTP endpoint of its own plugin instead. Set
`min_nginx_ui_version` to `3.2.0` in `plugin.json` and raise the plugin's
major version.

The built file is `dist/page.js`, about 2.9 KB (1.3 KB gzipped) with no
dependencies.

## Development

```bash
bun install
bun run build      # emits dist/index.js, dist/vite.js, dist/page.js and .d.ts files
bun test           # unit tests for the semver ranges, chunks, shared ECharts builds, the refused @uozi-admin/request and the page bridge
bun run typecheck
```

## License

MIT. See [LICENSE](LICENSE).
