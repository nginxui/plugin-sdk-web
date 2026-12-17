/**
 * Bridge for zero-build iframe pages (manifest webapp.pages). Talks to the
 * host over postMessage, matching app/src/views/plugin/IframePage.vue.
 * Kept dependency free and tiny: this file is meant to be loaded directly by
 * a static HTML page, with no bundler involved.
 *
 * Since Nginx UI v3.2.0 a page runs in a `sandbox="allow-scripts"` frame with
 * an opaque origin. It posts to its parent with the target `*` and accepts
 * only messages whose `event.source` is the parent.
 */

export type Theme = 'light' | 'dark'

/** Methods the host forwards over `nginx-ui:http`. */
export type HttpMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface RequestOptions {
  /** HTTP method, `GET` when omitted. */
  method?: HttpMethod
  /** Request body: a value the host can send as JSON or text. */
  body?: unknown
  /**
   * Milliseconds to wait for the host's reply before rejecting with a
   * `PageHttpError` whose `reason` is `timeout`. Defaults to 30000; `0` waits
   * forever. The host itself sets no deadline.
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
 * - `send`: the message could not be posted (no parent frame, or a body that
 *   cannot be cloned).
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

interface HttpReply {
  type: 'nginx-ui:http'
  id: string
  ok: boolean
  status?: number
  data?: unknown
  error?: string
}

const DEFAULT_TIMEOUT = 30000

/** True for a message the parent frame posted, never one from another window. */
function fromParent(event: MessageEvent): boolean {
  return event.source === window.parent
}

/** The page's origin is opaque, so there is no address to target but `*`. */
function postToParent(message: unknown) {
  window.parent.postMessage(message, '*')
}

function isThemeMessage(data: unknown): data is ThemeMessage {
  const message = data as ThemeMessage | null
  return !!message && message.type === 'nginx-ui:theme' && (message.theme === 'light' || message.theme === 'dark')
}

function isHttpReply(data: unknown, id: string): data is HttpReply {
  const message = data as HttpReply | null
  return !!message && message.type === 'nginx-ui:http' && message.id === id && typeof message.ok === 'boolean'
}

/**
 * @deprecated Nginx UI v3.2.0 removed the `nginx-ui:token` message: a
 * sandboxed page never receives a session token. Call the plugin's HTTP
 * endpoints with `request()` instead, which lets the host authenticate them.
 * This function now rejects at once instead of waiting for a reply that never
 * comes.
 */
export function requestToken(): Promise<string> {
  return Promise.reject(new Error(
    '[nginx-ui-plugin-sdk] requestToken() is no longer supported: Nginx UI v3.2.0 removed the nginx-ui:token message. '
    + 'Call your plugin\'s HTTP endpoints with request() from @nginxui/plugin-sdk/page instead.',
  ))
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
export function request<T = unknown>(path: string, options: RequestOptions = {}): Promise<HttpResponse<T>> {
  const { body, timeout = DEFAULT_TIMEOUT } = options
  const method = (options.method ?? 'GET').toUpperCase()
  const id = idPrefix + ++lastId

  return new Promise((resolve, reject) => {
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
        reject(new PageHttpError(`No reply to ${method} ${path} within ${timeout} ms; nginx-ui:http needs Nginx UI v3.2.0 or later.`, 'timeout'))
      }, timeout)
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
