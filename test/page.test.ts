import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { PageHttpError, request, requestTheme, requestToken, watchTheme } from '../src/page'

type Listener = (event: { data: unknown, source: unknown, origin: string }) => void

const HOST_ORIGIN = 'https://nginx-ui.example'

interface FakeHost {
  /** Messages the page posted to its parent, with their target origin. */
  posted: { message: any, target: string }[]
  /** Delivers a message to the page as if `source` on `origin` posted it. */
  deliver: (data: unknown, source?: unknown, origin?: string) => void
  listenerCount: () => number
}

const globalScope = globalThis as unknown as { window?: unknown, document?: unknown, location?: unknown }

let host: FakeHost
let parentWindow: { postMessage: (message: unknown, target: string) => void }
let dataTheme: string | undefined

/**
 * Stands in for the page's window and the Nginx UI frame around it, so the
 * host side of IframePage.vue can be played by each test.
 */
function installWindow(options: { framed?: boolean, sandboxed?: boolean } = {}) {
  const listeners = new Set<Listener>()
  const posted: FakeHost['posted'] = []
  parentWindow = {
    postMessage(message, target) {
      posted.push({ message: structuredClone(message), target })
    },
  }
  const pageWindow: Record<string, unknown> = {
    addEventListener: (type: string, listener: Listener) => {
      if (type === 'message')
        listeners.add(listener)
    },
    removeEventListener: (type: string, listener: Listener) => {
      if (type === 'message')
        listeners.delete(listener)
    },
  }
  pageWindow.parent = options.framed === false ? pageWindow : parentWindow
  // Nginx UI v3.2.0 shows the page in a sandbox without allow-same-origin.
  pageWindow.origin = options.sandboxed === false ? HOST_ORIGIN : 'null'
  globalScope.window = pageWindow
  // The sandboxed page's URL keeps the host origin; only self.origin is opaque.
  globalScope.location = { origin: HOST_ORIGIN }
  dataTheme = undefined
  globalScope.document = {
    documentElement: {
      setAttribute: (name: string, value: string) => {
        if (name === 'data-theme')
          dataTheme = value
      },
    },
  }
  host = {
    posted,
    deliver: (data, source = parentWindow, origin = HOST_ORIGIN) => {
      for (const listener of [...listeners])
        listener({ data, source, origin })
    },
    listenerCount: () => listeners.size,
  }
}

/** The last `nginx-ui:http` request the page posted. */
function lastHttpRequest() {
  const sent = host.posted.at(-1)
  expect(sent?.message.type).toBe('nginx-ui:http')
  return sent!.message as { type: string, id: string, method: string, path: string, body?: unknown }
}

beforeEach(() => installWindow())

afterEach(() => {
  delete globalScope.window
  delete globalScope.document
  delete globalScope.location
})

describe('requestToken', () => {
  it('rejects at once in the v3.2.0 sandbox without posting the removed token message', async () => {
    await expect(requestToken()).rejects.toThrow('nginx-ui:token')
    await expect(requestToken()).rejects.toThrow('request()')
    expect(host.posted).toEqual([])
    expect(host.listenerCount()).toBe(0)
  })

  it('rejects at once outside a frame', async () => {
    installWindow({ framed: false, sandboxed: false })
    await expect(requestToken()).rejects.toThrow('nginx-ui:token')
    expect(host.posted).toEqual([])
  })

  it('still gets the token from a host that answers, like Nginx UI v3.1', async () => {
    installWindow({ sandboxed: false })
    const pending = requestToken()
    expect(host.posted).toEqual([{ message: { type: 'nginx-ui:token' }, target: HOST_ORIGIN }])
    host.deliver({ type: 'nginx-ui:token', token: 'forged' }, {}, HOST_ORIGIN)
    host.deliver({ type: 'nginx-ui:token', token: 'forged' }, parentWindow, 'https://evil.example')
    host.deliver({ type: 'nginx-ui:token', token: 42 })
    host.deliver({ type: 'nginx-ui:token', token: 'session' })
    expect(await pending).toBe('session')
    expect(host.listenerCount()).toBe(0)
  })

  it('rejects with the removal error when an unsandboxed page gets no answer', async () => {
    installWindow({ sandboxed: false })
    const realSetTimeout = globalThis.setTimeout
    const delays: number[] = []
    globalThis.setTimeout = ((callback: () => void, delay: number) => {
      delays.push(delay)
      return realSetTimeout(callback, 0)
    }) as typeof setTimeout
    try {
      const error = await requestToken().catch(e => e)
      expect(error.message).toContain('Nginx UI v3.2.0 removed the nginx-ui:token message')
      expect(delays).toEqual([3000])
      expect(host.listenerCount()).toBe(0)
    }
    finally {
      globalThis.setTimeout = realSetTimeout
    }
  })
})

describe('request', () => {
  it('posts the nginx-ui:http message to the parent on the page origin', () => {
    void request('/status?verbose=1', { method: 'POST', body: { a: 1 }, timeout: 0 }).catch(() => {})
    const sent = host.posted[0]
    expect(sent.target).toBe(HOST_ORIGIN)
    expect(sent.message).toEqual({
      type: 'nginx-ui:http',
      id: sent.message.id,
      method: 'POST',
      path: '/status?verbose=1',
      body: { a: 1 },
    })
    expect(typeof sent.message.id).toBe('string')
    expect(sent.message.id.length).toBeLessThanOrEqual(64)
  })

  it('defaults to GET and upper-cases the method', () => {
    void request('/a', { timeout: 0 }).catch(() => {})
    expect(lastHttpRequest().method).toBe('GET')
    void request('/b', { method: 'delete' as never, timeout: 0 }).catch(() => {})
    expect(lastHttpRequest().method).toBe('DELETE')
  })

  it('resolves with the status and data of an ok reply', async () => {
    const pending = request<{ healthy: boolean }>('/status')
    const { id } = lastHttpRequest()
    host.deliver({ type: 'nginx-ui:http', id, ok: true, status: 200, data: { healthy: true } })
    expect(await pending).toEqual({ status: 200, data: { healthy: true } })
    expect(host.listenerCount()).toBe(0)
  })

  it('rejects with the host error, status and body of a failed reply', async () => {
    const pending = request('/missing')
    const { id } = lastHttpRequest()
    host.deliver({ type: 'nginx-ui:http', id, ok: false, status: 404, data: { message: 'nope' }, error: 'Request failed with status code 404' })
    const error = await pending.catch(e => e)
    expect(error).toBeInstanceOf(PageHttpError)
    expect(error.message).toBe('Request failed with status code 404')
    expect(error.reason).toBe('host')
    expect(error.status).toBe(404)
    expect(error.data).toEqual({ message: 'nope' })
  })

  it('rejects on a refusal that carries neither status nor data', async () => {
    const pending = request('/../escape')
    const { id } = lastHttpRequest()
    host.deliver({ type: 'nginx-ui:http', id, ok: false, error: 'The path is outside the plugin HTTP endpoints.' })
    const error = await pending.catch(e => e)
    expect(error.message).toBe('The path is outside the plugin HTTP endpoints.')
    expect(error.status).toBeUndefined()
  })

  it('correlates concurrent replies by id, in any order', async () => {
    const first = request('/first')
    const firstId = lastHttpRequest().id
    const second = request('/second')
    const secondId = lastHttpRequest().id
    expect(firstId).not.toBe(secondId)

    host.deliver({ type: 'nginx-ui:http', id: secondId, ok: true, status: 201, data: 'second' })
    host.deliver({ type: 'nginx-ui:http', id: firstId, ok: true, status: 200, data: 'first' })

    expect(await first).toEqual({ status: 200, data: 'first' })
    expect(await second).toEqual({ status: 201, data: 'second' })
  })

  it('ignores replies from other windows, other ids and other types', async () => {
    const pending = request('/status', { timeout: 0 })
    const { id } = lastHttpRequest()
    host.deliver({ type: 'nginx-ui:http', id, ok: true, status: 200, data: 'forged' }, {})
    host.deliver({ type: 'nginx-ui:http', id, ok: true, status: 200, data: 'foreign' }, parentWindow, 'https://evil.example')
    host.deliver({ type: 'nginx-ui:http', id: `${id}x`, ok: true, status: 200, data: 'other' })
    host.deliver({ type: 'nginx-ui:theme', id, ok: true, theme: 'dark' })
    host.deliver({ type: 'nginx-ui:http', id, method: 'GET', path: '/status' })
    host.deliver(null)
    expect(host.listenerCount()).toBe(1)

    host.deliver({ type: 'nginx-ui:http', id, ok: true, status: 200, data: 'real' })
    expect(await pending).toEqual({ status: 200, data: 'real' })
  })

  it('rejects with a timeout when the host never answers', async () => {
    const error = await request('/slow?secret=1', { timeout: 20 }).catch(e => e)
    expect(error).toBeInstanceOf(PageHttpError)
    expect(error.reason).toBe('timeout')
    expect(error.message).toContain('v3.2.0')
    expect(error.message).not.toContain('secret')
    expect(host.listenerCount()).toBe(0)
  })

  it('ignores a reply that arrives after the timeout', async () => {
    const pending = request('/slow', { timeout: 10 })
    const { id } = lastHttpRequest()
    await expect(pending).rejects.toThrow('No reply')
    host.deliver({ type: 'nginx-ui:http', id, ok: true, status: 200, data: 'late' })
    expect(host.listenerCount()).toBe(0)
  })

  it('rejects when the body cannot be posted', async () => {
    const error = await request('/x', { method: 'POST', body: { fn: () => {} } }).catch(e => e)
    expect(error).toBeInstanceOf(PageHttpError)
    expect(error.reason).toBe('send')
    expect(host.listenerCount()).toBe(0)
  })

  it('rejects invalid options instead of throwing', async () => {
    for (const options of [{ method: 1 }, { timeout: -1 }, { timeout: Number.NaN }, { timeout: '5' }]) {
      const error = await request('/x', options as never).catch(e => e)
      expect(error).toBeInstanceOf(PageHttpError)
      expect(error.reason).toBe('send')
    }
    expect(host.posted).toEqual([])
    expect(host.listenerCount()).toBe(0)
  })

  it('caps a timeout above the setTimeout range instead of firing at once', async () => {
    const pending = request('/slow', { timeout: 2 ** 31 })
    const { id } = lastHttpRequest()
    let settled = false
    void pending.finally(() => { settled = true })
    await Bun.sleep(20)
    expect(settled).toBe(false)
    host.deliver({ type: 'nginx-ui:http', id, ok: true, status: 200, data: 'done' })
    expect(await pending).toEqual({ status: 200, data: 'done' })
  })

  it('rejects outside a frame instead of messaging itself', async () => {
    installWindow({ framed: false })
    const error = await request('/x').catch(e => e)
    expect(error).toBeInstanceOf(PageHttpError)
    expect(error.reason).toBe('send')
    expect(host.listenerCount()).toBe(0)
  })
})

describe('theme', () => {
  it('requestTheme posts to the page origin and applies the parent reply', async () => {
    const pending = requestTheme()
    expect(host.posted).toEqual([{ message: { type: 'nginx-ui:theme' }, target: HOST_ORIGIN }])
    host.deliver({ type: 'nginx-ui:theme', theme: 'light' }, {})
    host.deliver({ type: 'nginx-ui:theme', theme: 'light' }, parentWindow, 'https://evil.example')
    host.deliver({ type: 'nginx-ui:theme', theme: 'dark' })
    expect(await pending).toBe('dark')
    expect(dataTheme).toBe('dark')
  })

  it('watchTheme follows pushes from the parent only', () => {
    const seen: string[] = []
    const stop = watchTheme(theme => seen.push(theme))
    host.deliver({ type: 'nginx-ui:theme', theme: 'dark' })
    host.deliver({ type: 'nginx-ui:theme', theme: 'light' }, {})
    host.deliver({ type: 'nginx-ui:theme', theme: 'light' }, parentWindow, 'null')
    host.deliver({ type: 'nginx-ui:theme', theme: 'blue' })
    stop()
    host.deliver({ type: 'nginx-ui:theme', theme: 'light' })
    expect(seen).toEqual(['dark'])
    expect(dataTheme).toBe('dark')
  })
})
