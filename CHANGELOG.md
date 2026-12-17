# Changelog

## Unreleased

`request()` in `@nginxui/plugin-sdk/page` requires Nginx UI v3.2.0 or later.
The theme helpers keep working on earlier versions.

### Breaking

- `requestToken()` is deprecated and now rejects at once. Nginx UI v3.2.0
  removed the `nginx-ui:token` message (0xJacky/nginx-ui#2229), so the call
  used to wait forever in a sandboxed page. Call the plugin's HTTP endpoints
  with `request()` instead. The export stays so existing imports still
  compile.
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
