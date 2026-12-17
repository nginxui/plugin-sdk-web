/**
 * Bridge for zero-build iframe pages (manifest webapp.pages). Talks to the
 * host over postMessage, matching app/src/views/plugin/IframePage.vue.
 * Kept dependency free and tiny: this file is meant to be loaded directly by
 * a static HTML page, with no bundler involved.
 *
 * Since Nginx UI v3.2.0 a page runs in a `sandbox="allow-scripts"` frame with
 * an opaque origin. Its URL still has the host's origin, because the host
 * loads it from a relative path, so messages target `location.origin`: a
 * foreign site that frames the page receives nothing. Only messages from the
 * parent frame with that origin are accepted.
 */

export type Theme = 'light' | 'dark'

/** Methods the host forwards over `nginx-ui:http`. */
export type HttpMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface RequestOptions {
  /** HTTP method, `GET` when omitted. */
  method?: HttpMethod
  /**
   * Request body. The host forwards it with axios, so send a JSON value or a
   * string: binary values such as Blob or ArrayBuffer are not supported.
   */
  body?: unknown
  /**
   * Milliseconds to wait for the host's reply before rejecting with a
   * `PageHttpError` whose `reason` is `timeout`. Defaults to 30000; `0` waits
   * forever. Larger values are capped at 2147483647, the most `setTimeout`
   * accepts. The host itself sets no deadline.
   */
  timeout?: number
}

/** A 2xx answer of the plugin's HTTP endpoint. */
export interface HttpResponse<T = unknown> {
  status: number
  data: T
}

/**
 * Why `request()` rejected:
 * - `host`: the host answered `ok: false` (a non-2xx status, a refused path
 *   or method, the plugin not loaded, a redirect outside the plugin
 *   endpoints, a network error);
 * - `timeout`: no reply within `timeout`, for example from a host older than
 *   v3.2.0, which does not know `nginx-ui:http`;
 * - `send`: the message could not be posted (no parent frame, invalid
 *   options, or a body that cannot be cloned).
 */
export type PageHttpErrorReason = 'host' | 'timeout' | 'send'

/** Rejection of `request()`. */
export class PageHttpError extends Error {
  reason: PageHttpErrorReason
  /** HTTP status, when the plugin answered. */
  status?: number
  /** Error body of the plugin, when it answered with one. */
  data?: unknown

  constructor(message: string, reason: PageHttpErrorReason, status?: number, data?: unknown) {
    super(message)
    this.name = 'PageHttpError'
    this.reason = reason
    this.status = status
    this.data = data
  }
}

interface ThemeMessage { type: 'nginx-ui:theme', theme?: Theme }

interface TokenMessage { type: 'nginx-ui:token', token: string }

interface HttpReply {
  type: 'nginx-ui:http'
  id: string
  ok: boolean
  status?: number
  data?: unknown
  error?: string
}

const DEFAULT_TIMEOUT = 30000
const MAX_TIMEOUT = 2147483647

/** True for a message the Nginx UI frame around the page posted. */
function fromParent(event: MessageEvent): boolean {
  return event.source === window.parent && event.origin === location.origin
}

/**
 * `self.origin` is opaque in the sandbox, but `location.origin` is the origin
 * of the page URL, which is the host's own: a parent on any other origin never
 * receives the message.
 */
function postToParent(message: unknown) {
  window.parent.postMessage(message, location.origin)
}

function isThemeMessage(data: unknown): data is ThemeMessage {
  const message = data as ThemeMessage | null
  return !!message && message.type === 'nginx-ui:theme' && (message.theme === 'light' || message.theme === 'dark')
}

function isHttpReply(data: unknown, id: string): data is HttpReply {
  const message = data as HttpReply | null
  return !!message && message.type === 'nginx-ui:http' && message.id === id && typeof message.ok === 'boolean'
}

const TOKEN_TIMEOUT = 3000

function tokenRemovedError(): Error {
  return new Error(
    '[nginx-ui-plugin-sdk] requestToken() is no longer supported: Nginx UI v3.2.0 removed the nginx-ui:token message. '
    + 'Call your plugin\'s HTTP endpoints with request() from @nginxui/plugin-sdk/page instead.',
  )
}

function isTokenReply(data: unknown): data is TokenMessage {
  const message = data as TokenMessage | null
  return !!message && message.type === 'nginx-ui:token' && typeof message.token === 'string'
}

/**
 * Asks Nginx UI v3.0 or v3.1 for the session token.
 *
 * @deprecated Nginx UI v3.2.0 removed the `nginx-ui:token` message: a
 * sandboxed page never receives a session token. Call the plugin's HTTP
 * endpoints with `request()` instead, which lets the host authenticate them.
 * In the v3.2.0 sandbox the page's own origin is opaque, and this rejects at
 * once without asking. Elsewhere it still asks, for hosts that answer, and
 * rejects with the same error when no answer arrives within 3 seconds.
 */
export function requestToken(): Promise<string> {
  return new Promise((resolve, reject) => {
    // An opaque `window.origin` means the page runs in a sandbox without
    // allow-same-origin, which is how Nginx UI v3.2.0 and later show a page.
    // No host can answer there: v3.2.0 never replies and v3.0 and v3.1
    // reply to their own origin, which an opaque page does not have.
    if (window.origin === 'null' || window.parent === window) {
      reject(tokenRemovedError())
      return
    }

    let timer: ReturnType<typeof setTimeout> | undefined

    function settle() {
      window.removeEventListener('message', onMessage)
      clearTimeout(timer)
    }

    function onMessage(event: MessageEvent) {
      if (!fromParent(event) || !isTokenReply(event.data))
        return
      settle()
      resolve(event.data.token)
    }

    window.addEventListener('message', onMessage)
    timer = setTimeout(() => {
      settle()
      reject(tokenRemovedError())
    }, TOKEN_TIMEOUT)

    try {
      postToParent({ type: 'nginx-ui:token' })
    }
    catch (error) {
      settle()
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

let lastId = 0
const idPrefix = `sdk-${Math.random().toString(36).slice(2, 10)}-`

/**
 * Calls an HTTP endpoint of the plugin that owns the page through the host's
 * `nginx-ui:http` bridge (Nginx UI v3.2.0 or later). `path` starts with one
 * `/`, is resolved below `/api/plugins/<plugin id>/http/` and may carry a
 * query string; encode segments with `encodeURIComponent`. The host adds the
 * credentials, so the page never holds one.
 *
 * Resolves with the status and body of a 2xx answer and rejects with a
 * `PageHttpError` otherwise.
 */
export function request<T = unknown>(path: string, options?: RequestOptions): Promise<HttpResponse<T>> {
  return new Promise((resolve, reject) => {
    const { method: rawMethod = 'GET', body, timeout = DEFAULT_TIMEOUT } = options ?? {}
    if (typeof rawMethod !== 'string' || typeof timeout !== 'number' || !(timeout >= 0)) {
      reject(new PageHttpError('request() needs a string method and a timeout of 0 or more milliseconds.', 'send'))
      return
    }
    const method = rawMethod.toUpperCase()
    const id = idPrefix + ++lastId
    let timer: ReturnType<typeof setTimeout> | undefined

    function settle() {
      window.removeEventListener('message', onMessage)
      if (timer !== undefined)
        clearTimeout(timer)
    }

    function onMessage(event: MessageEvent) {
      if (!fromParent(event) || !isHttpReply(event.data, id))
        return
      settle()
      const reply = event.data
      if (reply.ok)
        resolve({ status: reply.status as number, data: reply.data as T })
      else
        reject(new PageHttpError(reply.error || 'The request failed.', 'host', reply.status, reply.data))
    }

    if (window.parent === window) {
      reject(new PageHttpError('request() only works in a page that Nginx UI shows in a frame.', 'send'))
      return
    }

    window.addEventListener('message', onMessage)
    if (timeout > 0) {
      timer = setTimeout(() => {
        settle()
        reject(new PageHttpError(`No reply to ${method} ${path.split('?')[0]} within ${timeout} ms. The host may still be handling it; hosts older than Nginx UI v3.2.0 never reply.`, 'timeout'))
      }, Math.min(timeout, MAX_TIMEOUT))
    }

    try {
      postToParent({ type: 'nginx-ui:http', id, method, path, body })
    }
    catch (error) {
      settle()
      reject(new PageHttpError(error instanceof Error ? error.message : String(error), 'send'))
    }
  })
}

/** Asks the host for the current theme and applies it to <html data-theme>. */
export function requestTheme(): Promise<Theme> {
  return new Promise(resolve => {
    function onMessage(event: MessageEvent) {
      if (!fromParent(event) || !isThemeMessage(event.data) || !event.data.theme)
        return
      window.removeEventListener('message', onMessage)
      document.documentElement.setAttribute('data-theme', event.data.theme)
      resolve(event.data.theme)
    }
    window.addEventListener('message', onMessage)
    postToParent({ type: 'nginx-ui:theme' })
  })
}

/** Keeps <html data-theme> in sync with unsolicited theme pushes from the host. */
export function watchTheme(onChange?: (theme: Theme) => void): () => void {
  function onMessage(event: MessageEvent) {
    if (!fromParent(event) || !isThemeMessage(event.data) || !event.data.theme)
      return
    document.documentElement.setAttribute('data-theme', event.data.theme)
    onChange?.(event.data.theme)
  }
  window.addEventListener('message', onMessage)
  return () => window.removeEventListener('message', onMessage)
}
