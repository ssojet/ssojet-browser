import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTO_LOGIN_KEY, createSSOJet, LOOP_WINDOW_MS } from '../../src/client.js'
import { jsonResponse, mockFetch, SIGNED_IN, SIGNED_OUT, USER } from './helpers.js'

afterEach(() => {
  window.history.replaceState(null, '', '/')
})

function client(...responses: Response[]) {
  const onRedirect = vi.fn()
  const f = mockFetch(...responses)
  return { c: createSSOJet({ fetch: f, onRedirect, refetchOnWindowFocus: false }), onRedirect, f }
}

describe('requireAuth', () => {
  it('resolves authenticated for a signed-in user and clears the loop marker', async () => {
    window.sessionStorage.setItem(AUTO_LOGIN_KEY, String(Date.now()))
    const { c, onRedirect } = client(jsonResponse(SIGNED_IN))
    expect(await c.requireAuth()).toEqual({ status: 'authenticated', user: USER })
    expect(onRedirect).not.toHaveBeenCalled()
    expect(window.sessionStorage.getItem(AUTO_LOGIN_KEY)).toBeNull()
  })

  it('sends a signed-out user to login, returning to this page', async () => {
    window.history.replaceState(null, '', '/settings?tab=sso')
    const { c, onRedirect } = client(jsonResponse(SIGNED_OUT))
    expect(await c.requireAuth()).toEqual({ status: 'redirecting' })
    expect(onRedirect).toHaveBeenCalledTimes(1)
    expect(onRedirect).toHaveBeenCalledWith('/auth/login?returnTo=%2Fsettings%3Ftab%3Dsso')
    expect(Number(window.sessionStorage.getItem(AUTO_LOGIN_KEY))).toBeGreaterThan(0)
  })

  it('passes loginOptions to login', async () => {
    const { c, onRedirect } = client(jsonResponse(SIGNED_OUT))
    await c.requireAuth({ loginOptions: { returnTo: '/after', connectionId: 'conn_1' } })
    expect(onRedirect).toHaveBeenCalledWith('/auth/login?connection_id=conn_1&returnTo=%2Fafter')
  })

  it('treats a 401 from the backend as signed out and redirects', async () => {
    const { c, onRedirect } = client(jsonResponse({}, 401))
    expect((await c.requireAuth()).status).toBe('redirecting')
    expect(onRedirect).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['http_error', jsonResponse({}, 500)],
    ['invalid_response', new Response('<html></html>', { status: 200 })],
  ])('never redirects after a failed check (%s)', async (code, res) => {
    const { c, onRedirect } = client(res)
    const r = await c.requireAuth()
    expect(r.status).toBe('error')
    expect(r.status === 'error' && r.error.code).toBe(code)
    expect(onRedirect).not.toHaveBeenCalled()
  })

  it('does not redirect with redirectToLogin: false', async () => {
    const { c, onRedirect } = client(jsonResponse(SIGNED_OUT))
    expect(await c.requireAuth({ redirectToLogin: false })).toEqual({
      status: 'unauthenticated',
    })
    expect(onRedirect).not.toHaveBeenCalled()
    expect(window.sessionStorage.getItem(AUTO_LOGIN_KEY)).toBeNull()
  })

  it('redirects only once per client', async () => {
    const { c, onRedirect } = client(jsonResponse(SIGNED_OUT))
    await c.requireAuth()
    window.sessionStorage.clear()
    expect(await c.requireAuth()).toEqual({ status: 'redirecting' })
    expect(onRedirect).toHaveBeenCalledTimes(1)
  })

  it('stops a login loop: no second automatic redirect within 30 seconds', async () => {
    const first = client(jsonResponse(SIGNED_OUT))
    await first.c.requireAuth()
    expect(first.onRedirect).toHaveBeenCalledTimes(1)
    // Back from login, still signed out (e.g. the session cookie was refused).
    const second = client(jsonResponse(SIGNED_OUT))
    expect(await second.c.requireAuth()).toEqual({ status: 'login_loop' })
    expect(second.onRedirect).not.toHaveBeenCalled()
  })

  it('redirects again once the 30 seconds have passed', async () => {
    window.sessionStorage.setItem(AUTO_LOGIN_KEY, String(Date.now() - LOOP_WINDOW_MS - 1))
    const { c, onRedirect } = client(jsonResponse(SIGNED_OUT))
    expect((await c.requireAuth()).status).toBe('redirecting')
    expect(onRedirect).toHaveBeenCalledTimes(1)
  })

  it('still redirects once when sessionStorage is unavailable', async () => {
    const spy = vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new Error('SecurityError: denied')
    })
    try {
      const { c, onRedirect } = client(jsonResponse(SIGNED_OUT))
      expect((await c.requireAuth()).status).toBe('redirecting')
      expect((await c.requireAuth()).status).toBe('redirecting')
      expect(onRedirect).toHaveBeenCalledTimes(1)
    } finally {
      spy.mockRestore()
    }
  })

  it('still works when storage methods throw', async () => {
    const throwing = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('quota')
      },
      removeItem: () => {
        throw new Error('denied')
      },
    } as unknown as Storage
    const spy = vi.spyOn(window, 'sessionStorage', 'get').mockReturnValue(throwing)
    try {
      const out = client(jsonResponse(SIGNED_OUT))
      expect((await out.c.requireAuth()).status).toBe('redirecting')
      expect(out.onRedirect).toHaveBeenCalledTimes(1)
      const inn = client(jsonResponse(SIGNED_IN))
      expect((await inn.c.requireAuth()).status).toBe('authenticated')
    } finally {
      spy.mockRestore()
    }
  })

  it('reuses a session that is already known', async () => {
    const { c, f } = client(jsonResponse(SIGNED_IN))
    await c.getSession()
    await c.requireAuth()
    expect(f).toHaveBeenCalledTimes(1)
  })
})
