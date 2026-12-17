# Changelog

## 0.2.0 — 2026-12-17

`request()` in `@nginxui/plugin-sdk/page` requires Nginx UI v3.2.0 or later.
The theme helpers keep working on earlier versions.

### Breaking

- The Vite preset no longer maps `@uozi-admin/request` onto
  `window.NginxUI.shared.http`, which Nginx UI v3.2.0 removed
  (0xJacky/nginx-ui#2229). An entry or chunk that imports it now fails the
  build with a message that points at `registry.coreHttp` (with the
  `core_api` permission) and `registry.http`, which every Nginx UI 3.x hands
  to `setup`. A type-only import, written as `import type`, still builds.
  `SHARED_EXTERNALS` no longer lists it, and `SharedRuntime.http` is now
  optional, since it is undefined on v3.2.0.
- `requestToken()` is deprecated. In the Nginx UI v3.2.0 sandbox, where the
  page's own origin is opaque and the host no longer answers
  `nginx-ui:token`, it rejects at once instead of waiting forever. Elsewhere
  it still asks, so pages on Nginx UI v3.0 and v3.1 keep getting the token,
  and it rejects with the same error when no answer arrives within 3 seconds
  (it used to wait forever). Call the plugin's HTTP endpoints with
  `request()` instead.
- `requestToken()` now also checks `event.source` and `event.origin` of the
  token reply, like the theme helpers below.
- `requestTheme()` and `watchTheme()` now accept only messages whose
  `event.source` is the parent frame and whose `event.origin` is the page
  URL's origin, the origin they already post to. Theme messages from any
  other window or origin are ignored.

### Added

- `request(path, options?)` calls an HTTP endpoint of the plugin through the
  host's `nginx-ui:http` bridge: it correlates replies by id, resolves with
  `{ status, data }` for a 2xx answer and rejects with a `PageHttpError`
  (`reason` `host`, `timeout` or `send`, plus `status` and `data` when the
  plugin answered). The default timeout is 30 seconds. Types: `HttpMethod`,
  `RequestOptions`, `HttpResponse`, `PageHttpError`, `PageHttpErrorReason`.
