# Changelog

## Unreleased

Requires Nginx UI v3.2.0 or later for zero-build iframe pages
(`@nginxui/plugin-sdk/page`).

### Breaking

- `requestToken()` is deprecated and now rejects at once. Nginx UI v3.2.0
  removed the `nginx-ui:token` message (0xJacky/nginx-ui#2229), so the call
  used to wait forever in a sandboxed page. Call the plugin's HTTP endpoints
  with `request()` instead. The export stays so existing imports still
  compile.
- `requestTheme()` and `watchTheme()` post to the parent with the target `*`
  and accept only messages whose `event.source` is the parent, as the sandboxed
  page has an opaque origin.

### Added

- `request(path, options?)` calls an HTTP endpoint of the plugin through the
  host's `nginx-ui:http` bridge: it correlates replies by id, resolves with
  `{ status, data }` for a 2xx answer and rejects with a `PageHttpError`
  (`reason` `host`, `timeout` or `send`, plus `status` and `data` when the
  plugin answered). The default timeout is 30 seconds. Types: `HttpMethod`,
  `RequestOptions`, `HttpResponse`, `PageHttpError`, `PageHttpErrorReason`.
