import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSSOJet } from '../../src/client.js'
import { SSOJetBrowserError } from '../../src/errors.js'
import type { SSOJetClient, SSOJetState } from '../../src/types.js'
import {
  abortError,
  deferred,
  flush,
  jsonResponse,
  mockFetch,
  SIGNED_IN,
  SIGNED_OUT,
  USER,
} from './helpers.js'

const clients: SSOJetClient[] = []
function make(options: Parameters<typeof createSSOJet>[0] = {}) {
  const c = createSSOJet(options)
  clients.push(c)
  return c
}
afterEach(() => {
  for (const c of clients.splice(0)) c.destroy()
  window.history.replaceState(null, '', '/')
})

describe('createSSOJet', () => {
  it.each(['javascript:alert(1)', '//evil.example', 'api', 'https://u:p@api.example.com'])(
    'refuses baseUrl %j with invalid_config',
    (baseUrl) => {
      try {
        createSSOJet({ baseUrl })
        expect.unreachable()
      } catch (e) {
        expect(e).toBeInstanceOf(SSOJetBrowserError)
        expect((e as SSOJetBrowserError).code).toBe('invalid_config')
      }
    },
  )

  it('does nothing on creation: no request, no window listener', () => {
    const f = mockFetch(jsonResponse(SIGNED_OUT))
    const add = vi.spyOn(window, 'addEventListener')
    make({ fetch: f })
    expect(f).not.toHaveBeenCalled()
    expect(add).not.toHaveBeenCalled()
  })

  it('starts loading and signed out, with a frozen state', () => {
    const c = make({ fetch: mockFetch(jsonResponse(SIGNED_OUT)) })
    expect(c.state).toEqual({
      isLoading: true,
      isAuthenticated: false,
      user: null,
      error: null,
      expiresAt: null,
    })
    expect(Object.isFrozen(c.state)).toBe(true)
    expect([c.isLoading, c.isAuthenticated, c.user, c.error]).toEqual([true, false, null, null])
  })
})

describe('getSession', () => {
  it('asks {baseUrl}/auth/session with cookies, then answers from memory', async () => {
    const f = mockFetch(jsonResponse(SIGNED_IN))
    const c = make({ baseUrl: 'https://api.example.com/', fetch: f })
    const s = await c.getSession()
    expect(f).toHaveBeenCalledTimes(1)
    const [url, init] = f.mock.calls[0]!
    expect(url).toBe('https://api.example.com/auth/session')
    expect(init).toMatchObject({ method: 'GET', credentials: 'include', cache: 'no-store' })
    expect(s).toEqual({
      isLoading: false,
      isAuthenticated: true,
      user: USER,
      error: null,
      expiresAt: SIGNED_IN.expiresAt,
    })
    expect(s).toBe(c.state)
    expect([c.isLoading, c.isAuthenticated, c.user, c.error]).toEqual([false, true, USER, null])
    await c.getSession()
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('resolves signed out', async () => {
    const c = make({ fetch: mockFetch(jsonResponse(SIGNED_OUT)) })
    const s = await c.getSession()
    expect(s).toMatchObject({ isLoading: false, isAuthenticated: false, user: null, error: null })
  })

  it('treats a session without expiresAt as having none', async () => {
    const c = make({ fetch: mockFetch(jsonResponse({ isAuthenticated: true, user: USER })) })
    expect((await c.getSession()).expiresAt).toBeNull()
  })

  it('shares one request between concurrent callers', async () => {
    const d = deferred<Response>()
    const f = mockFetch(() => d.promise)
    const c = make({ fetch: f })
    const all = Promise.all([c.getSession(), c.getSession(), c.refresh(), c.refresh()])
    d.resolve(jsonResponse(SIGNED_IN))
    const results = await all
    expect(f).toHaveBeenCalledTimes(1)
    for (const r of results) expect(r.isAuthenticated).toBe(true)
  })

  it('joins a refresh that is in flight instead of answering stale', async () => {
    const d = deferred<Response>()
    const f = mockFetch(jsonResponse(SIGNED_IN), () => d.promise)
    const c = make({ fetch: f })
    await c.getSession()
    const r = c.refresh()
    const g = c.getSession()
    d.resolve(jsonResponse(SIGNED_OUT))
    expect((await g).isAuthenticated).toBe(false)
    await r
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('uses the global fetch by default', async () => {
    const f = mockFetch(jsonResponse(SIGNED_IN))
    vi.stubGlobal('fetch', f)
    try {
      const c = make()
      expect((await c.getSession()).isAuthenticated).toBe(true)
      expect(f).toHaveBeenCalledWith('/auth/session', expect.anything())
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reports a missing global fetch as network_error instead of throwing', async () => {
    vi.stubGlobal('fetch', undefined)
    try {
      const s = await make().getSession()
      expect(s.error?.code).toBe('network_error')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('refresh', () => {
  it('asks again every time it is called', async () => {
    const f = mockFetch(jsonResponse(SIGNED_OUT), jsonResponse(SIGNED_IN))
    const c = make({ fetch: f })
    expect((await c.refresh()).isAuthenticated).toBe(false)
    expect((await c.refresh()).isAuthenticated).toBe(true)
    expect(f).toHaveBeenCalledTimes(2)
  })
})

describe('errors', () => {
  it.each([
    ['http_error', () => jsonResponse({}, 500)],
    ['invalid_response', () => jsonResponse({ hello: 'world' })],
    ['network_error', () => new TypeError('Failed to fetch')],
  ])('a %s never rejects; it leaves the user signed out', async (code, answer) => {
    const c = make({ fetch: mockFetch(answer()) })
    const s = await c.getSession()
    expect(s.isLoading).toBe(false)
    expect(s.isAuthenticated).toBe(false)
    expect(s.error).toBeInstanceOf(SSOJetBrowserError)
    expect(s.error?.code).toBe(code)
    expect(c.error).toBe(s.error)
  })

  it('keeps the signed-in user on a transient failure, then clears the error', async () => {
    const f = mockFetch(jsonResponse(SIGNED_IN), new TypeError('offline'), jsonResponse(SIGNED_IN))
    const c = make({ fetch: f })
    await c.getSession()
    const failed = await c.refresh()
    expect(failed.isAuthenticated).toBe(true)
    expect(failed.user).toEqual(USER)
    expect(failed.error?.code).toBe('network_error')
    const ok = await c.refresh()
    expect(ok.error).toBeNull()
    expect(ok.isAuthenticated).toBe(true)
  })

  it('wraps an unexpected error as network_error with the cause', async () => {
    const boom = new Error('boom')
    const res = {
      get status(): number {
        throw boom
      },
    } as unknown as Response
    const c = make({ fetch: async () => res })
    const s = await c.getSession()
    expect(s.error?.code).toBe('network_error')
    expect(s.error?.cause).toBe(boom)
  })

  it('ignores an aborted request: no state change', async () => {
    const c = make({ fetch: mockFetch(abortError()) })
    const s = await c.getSession()
    expect(s.isLoading).toBe(true)
    expect(s.error).toBeNull()
  })
})

describe('subscribe', () => {
  it('starts the first check and is called with the new state, not immediately', async () => {
    const f = mockFetch(jsonResponse(SIGNED_IN))
    const c = make({ fetch: f })
    const listener = vi.fn()
    c.subscribe(listener)
    expect(listener).not.toHaveBeenCalled()
    expect(f).toHaveBeenCalledTimes(1)
    await c.getSession()
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith(c.state)
    expect(listener.mock.calls[0]![0]).toMatchObject({ isLoading: false, isAuthenticated: true })
  })

  it('fires on every change and not when nothing changed', async () => {
    const f = mockFetch(
      jsonResponse(SIGNED_OUT),
      jsonResponse(SIGNED_OUT),
      jsonResponse(SIGNED_IN),
      jsonResponse({ ...SIGNED_IN, user: { ...USER, name: 'Ada King' } }),
      jsonResponse({ ...SIGNED_IN, user: { ...USER, name: 'Ada King' } }),
      jsonResponse({}, 502),
      jsonResponse({}, 502),
    )
    const c = make({ fetch: f })
    const seen: SSOJetState[] = []
    c.subscribe((s) => seen.push(s))
    await c.getSession() // loading -> signed out: change
    await c.refresh() // same: no call
    await c.refresh() // signed in: change
    await c.refresh() // new name: change
    await c.refresh() // same: no call
    await c.refresh() // error: change
    await c.refresh() // a new error object: change
    expect(
      seen.map((s) => [s.isAuthenticated, s.user?.name ?? null, s.error?.code ?? null]),
    ).toEqual([
      [false, null, null],
      [true, 'Ada Lovelace', null],
      [true, 'Ada King', null],
      [true, 'Ada King', 'http_error'],
      [true, 'Ada King', 'http_error'],
    ])
  })

  it('does not start a request when the session is already known', async () => {
    const f = mockFetch(jsonResponse(SIGNED_OUT))
    const c = make({ fetch: f })
    await c.getSession()
    c.subscribe(() => {})
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('stops after unsubscribe', async () => {
    const c = make({ fetch: mockFetch(jsonResponse(SIGNED_OUT), jsonResponse(SIGNED_IN)) })
    const listener = vi.fn()
    const off = c.subscribe(listener)
    await c.getSession()
    off()
    off()
    await c.refresh()
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('notifies every listener even if one unsubscribes another mid-notification', async () => {
    const c = make({ fetch: mockFetch(jsonResponse(SIGNED_IN)) })
    const second = vi.fn()
    let offSecond = () => {}
    c.subscribe(() => offSecond())
    offSecond = c.subscribe(second)
    await c.getSession()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('a throwing listener does not stop the others, and its error is rethrown async', async () => {
    const thrown: Array<() => void> = []
    const timeout = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => {
      thrown.push(fn)
      return 0
    }) as unknown as typeof setTimeout)
    const c = make({ fetch: mockFetch(jsonResponse(SIGNED_OUT)) })
    const boom = new Error('listener failed')
    const after = vi.fn()
    c.subscribe(() => {
      throw boom
    })
    c.subscribe(after)
    await c.getSession()
    timeout.mockRestore()
    expect(after).toHaveBeenCalledTimes(1)
    expect(thrown).toHaveLength(1)
    expect(() => thrown[0]!()).toThrow(boom)
  })

  it('refuses a listener that is not a function', () => {
    const c = make({ fetch: mockFetch(jsonResponse(SIGNED_OUT)) })
    expect(() => c.subscribe('x' as unknown as () => void)).toThrow(SSOJetBrowserError)
  })
})

describe('login and loginUrl', () => {
  it('navigates to /auth/login returning to the current page by default', () => {
    window.history.replaceState(null, '', '/reports?q=1#top')
    const onRedirect = vi.fn()
    const c = make({ onRedirect, fetch: mockFetch(jsonResponse(SIGNED_OUT)) })
    c.login()
    expect(onRedirect).toHaveBeenCalledWith('/auth/login?returnTo=%2Freports%3Fq%3D1%23top')
  })

  it('sends returnTo, connection_id, login_hint and extra params under the base URL', () => {
    const onRedirect = vi.fn()
    const c = make({ baseUrl: '/api', onRedirect })
    c.login({
      returnTo: '/dashboard',
      connectionId: 'conn_123',
      loginHint: 'ada@acme.com',
      params: { prompt: 'login' },
    })
    const url = new URL(onRedirect.mock.calls[0]![0], 'https://app.example.com')
    expect(url.pathname).toBe('/api/auth/login')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      prompt: 'login',
      connection_id: 'conn_123',
      login_hint: 'ada@acme.com',
      returnTo: '/dashboard',
    })
  })

  it.each(['https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)'])(
    'replaces an unsafe returnTo %j with the current page',
    (returnTo) => {
      window.history.replaceState(null, '', '/here')
      const c = make({ onRedirect: vi.fn() })
      expect(c.loginUrl({ returnTo })).toBe('/auth/login?returnTo=%2Fhere')
    },
  )

  it('keeps connection_id and login_hint from params when the options are not set', () => {
    const c = make()
    const url = new URL(
      c.loginUrl({ params: { connection_id: 'p_conn', login_hint: 'p@acme.com' } }),
      'https://app.example.com',
    )
    expect(url.searchParams.get('connection_id')).toBe('p_conn')
    expect(url.searchParams.get('login_hint')).toBe('p@acme.com')
  })

  it('does not let params override returnTo', () => {
    const c = make()
    expect(c.loginUrl({ returnTo: '/a', params: { returnTo: 'https://evil.example' } })).toBe(
      '/auth/login?returnTo=%2Fa',
    )
  })

  it('loginUrl does not navigate and does not fetch', () => {
    const onRedirect = vi.fn()
    const f = mockFetch(jsonResponse(SIGNED_OUT))
    const c = make({ baseUrl: 'https://api.example.com', onRedirect, fetch: f })
    expect(c.loginUrl({ returnTo: '/x' })).toBe('https://api.example.com/auth/login?returnTo=%2Fx')
    expect(onRedirect).not.toHaveBeenCalled()
    expect(f).not.toHaveBeenCalled()
  })
})

describe('logout and logoutUrl', () => {
  it('navigates to /auth/logout returning to / by default', () => {
    const onRedirect = vi.fn()
    make({ onRedirect }).logout()
    expect(onRedirect).toHaveBeenCalledWith('/auth/logout?returnTo=%2F')
  })

  it('keeps a safe returnTo and refuses an unsafe one', () => {
    const c = make({ baseUrl: '/api' })
    expect(c.logoutUrl({ returnTo: '/bye' })).toBe('/api/auth/logout?returnTo=%2Fbye')
    expect(c.logoutUrl({ returnTo: 'https://evil.example' })).toBe('/api/auth/logout?returnTo=%2F')
  })

  it('leaves the state as it is (the navigation ends the session)', async () => {
    const c = make({ onRedirect: vi.fn(), fetch: mockFetch(jsonResponse(SIGNED_IN)) })
    await c.getSession()
    const listener = vi.fn()
    c.subscribe(listener)
    c.logout()
    expect(c.isAuthenticated).toBe(true)
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('re-checking on focus, visibility and back/forward cache', () => {
  function setup(options: { refetchOnWindowFocus?: boolean } = {}) {
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const f = mockFetch(jsonResponse(SIGNED_OUT))
    const c = make({ fetch: f, ...options })
    return {
      c,
      f,
      advance: (ms: number) => {
        now += ms
      },
    }
  }

  it('re-checks on focus at most every 5 seconds', async () => {
    const { c, f, advance } = setup()
    await c.getSession()
    window.dispatchEvent(new Event('focus'))
    expect(f).toHaveBeenCalledTimes(1)
    advance(5_000)
    window.dispatchEvent(new Event('focus'))
    await flush()
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('re-checks when the tab becomes visible, not when it is hidden', async () => {
    const { c, f, advance } = setup()
    await c.getSession()
    advance(10_000)
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(f).toHaveBeenCalledTimes(1)
    vis.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('re-checks at once when restored from the back/forward cache', async () => {
    const { c, f } = setup()
    await c.getSession()
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }))
    expect(f).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    await flush()
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('does none of it with refetchOnWindowFocus: false', async () => {
    const { c, f, advance } = setup({ refetchOnWindowFocus: false })
    await c.getSession()
    advance(60_000)
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    expect(f).toHaveBeenCalledTimes(1)
  })
})

describe('re-checking when the session expires', () => {
  it('re-checks one second after expiresAt', async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    const exp = 1_700_000_000 + 60
    const f = mockFetch(jsonResponse({ ...SIGNED_IN, expiresAt: exp }), jsonResponse(SIGNED_OUT))
    const c = make({ fetch: f, refetchOnWindowFocus: false })
    await c.getSession()
    await vi.advanceTimersByTimeAsync(60_999)
    expect(f).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(f).toHaveBeenCalledTimes(2)
    expect(c.isAuthenticated).toBe(false)
  })

  it('waits at least a second for an expiry in the past', async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    const f = mockFetch(
      jsonResponse({ ...SIGNED_IN, expiresAt: 1_600_000_000 }),
      jsonResponse(SIGNED_OUT),
    )
    const c = make({ fetch: f, refetchOnWindowFocus: false })
    await c.getSession()
    await vi.advanceTimersByTimeAsync(999)
    expect(f).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('re-checks at least daily for a far expiry', async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    const f = mockFetch(jsonResponse(SIGNED_IN))
    const c = make({ fetch: f, refetchOnWindowFocus: false })
    await c.getSession()
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('sets no timer for a signed-out session', async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    const c = make({ fetch: mockFetch(jsonResponse(SIGNED_OUT)), refetchOnWindowFocus: false })
    await c.getSession()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('destroy', () => {
  it('aborts a pending check and ignores its answer', async () => {
    const d = deferred<Response>()
    let signal: AbortSignal | undefined
    const c = createSSOJet({
      fetch: (_u, init) => {
        signal = init?.signal ?? undefined
        return d.promise
      },
    })
    const listener = vi.fn()
    c.subscribe(listener)
    const p = c.getSession()
    c.destroy()
    expect(signal?.aborted).toBe(true)
    d.resolve(jsonResponse(SIGNED_IN))
    const s = await p
    expect(s.isLoading).toBe(true)
    expect(c.isAuthenticated).toBe(false)
    expect(listener).not.toHaveBeenCalled()
  })

  it('ignores a failure that lands after destroy', async () => {
    const d = deferred<Response>()
    const c = createSSOJet({ fetch: () => d.promise })
    const p = c.getSession()
    c.destroy()
    d.reject(new TypeError('offline'))
    expect((await p).error).toBeNull()
  })

  it('removes window listeners and the expiry timer, and is idempotent', async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    const f = mockFetch(jsonResponse({ ...SIGNED_IN, expiresAt: 1_700_000_100 }))
    const remove = vi.spyOn(window, 'removeEventListener')
    const c = createSSOJet({ fetch: f })
    await c.getSession()
    expect(vi.getTimerCount()).toBe(1)
    c.destroy()
    c.destroy()
    expect(vi.getTimerCount()).toBe(0)
    expect(remove.mock.calls.map((call) => call[0]).sort()).toEqual(['focus', 'pageshow'])
    vi.setSystemTime(1_700_001_000_000)
    window.dispatchEvent(new Event('focus'))
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('makes later calls inert', async () => {
    const f = mockFetch(jsonResponse(SIGNED_IN))
    const c = createSSOJet({ fetch: f })
    c.destroy()
    const listener = vi.fn()
    const off = c.subscribe(listener)
    off()
    expect((await c.refresh()).isLoading).toBe(true)
    expect((await c.getSession()).isLoading).toBe(true)
    expect(f).not.toHaveBeenCalled()
  })
})
