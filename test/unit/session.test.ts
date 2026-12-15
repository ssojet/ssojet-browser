import { describe, expect, it } from 'vitest'
import { SSOJetBrowserError } from '../../src/errors.js'
import { fetchSession, parseSession } from '../../src/session.js'
import { abortError, jsonResponse, mockFetch, SIGNED_IN, SIGNED_OUT, USER } from './helpers.js'

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p
    return 'no error'
  } catch (e) {
    expect(e).toBeInstanceOf(SSOJetBrowserError)
    return (e as SSOJetBrowserError).code
  }
}

describe('fetchSession', () => {
  it('calls GET {baseUrl}/auth/session with cookies and no cache', async () => {
    const f = mockFetch(jsonResponse(SIGNED_OUT))
    await fetchSession('https://api.example.com', f)
    expect(f).toHaveBeenCalledTimes(1)
    const [url, init] = f.mock.calls[0]!
    expect(url).toBe('https://api.example.com/auth/session')
    expect(init).toMatchObject({ method: 'GET', credentials: 'include', cache: 'no-store' })
  })

  it('returns the signed-in session', async () => {
    const s = await fetchSession('', mockFetch(jsonResponse(SIGNED_IN)))
    expect(s).toEqual({ isAuthenticated: true, user: USER, expiresAt: SIGNED_IN.expiresAt })
  })

  it('returns signed out', async () => {
    expect(await fetchSession('', mockFetch(jsonResponse(SIGNED_OUT)))).toEqual(SIGNED_OUT)
  })

  it.each([401, 403])('treats %i as signed out', async (status) => {
    expect(await fetchSession('', mockFetch(jsonResponse({}, status)))).toEqual(SIGNED_OUT)
  })

  it.each([404, 500, 502])('reports %i as http_error with the status', async (status) => {
    try {
      await fetchSession('', mockFetch(jsonResponse({}, status)))
      expect.unreachable()
    } catch (e) {
      expect((e as SSOJetBrowserError).code).toBe('http_error')
      expect((e as SSOJetBrowserError).status).toBe(status)
    }
  })

  it('reports a failed request as network_error', async () => {
    expect(await codeOf(fetchSession('', mockFetch(new TypeError('Failed to fetch'))))).toBe(
      'network_error',
    )
  })

  it('reports a non-JSON body as invalid_response', async () => {
    const html = new Response('<html>login</html>', { status: 200 })
    expect(await codeOf(fetchSession('', mockFetch(html)))).toBe('invalid_response')
  })
})

describe('parseSession (strict contract)', () => {
  it.each([
    ['null', null],
    ['an array', []],
    ['a string', 'yes'],
    ['no isAuthenticated', { user: USER }],
    ['isAuthenticated not boolean', { isAuthenticated: 'true', user: USER }],
    ['signed in without user', { isAuthenticated: true }],
    ['signed in with null user', { isAuthenticated: true, user: null }],
    ['user without sub', { isAuthenticated: true, user: { email: 'a@b.c' } }],
    ['empty sub', { isAuthenticated: true, user: { sub: '' } }],
    ['numeric sub', { isAuthenticated: true, user: { sub: 1 } }],
    ['email not string', { isAuthenticated: true, user: { sub: 'u', email: 1 } }],
    ['claims an array', { isAuthenticated: true, user: { sub: 'u', claims: [] } }],
    ['expiresAt a string', { isAuthenticated: true, user: { sub: 'u' }, expiresAt: '1' }],
    ['expiresAt NaN', { isAuthenticated: true, user: { sub: 'u' }, expiresAt: Number.NaN }],
  ])('rejects %s', (_label, body) => {
    expect(() => parseSession(body)).toThrow(SSOJetBrowserError)
  })

  it('ignores a user object when signed out', () => {
    expect(parseSession({ isAuthenticated: false, user: USER })).toEqual(SIGNED_OUT)
  })

  it('drops unknown top-level fields, including any token a backend leaks', () => {
    const s = parseSession({ ...SIGNED_IN, accessToken: 'secret', idToken: 'secret' })
    expect(JSON.stringify(s)).not.toContain('secret')
  })

  it('defaults claims to {}', () => {
    const s = parseSession({ isAuthenticated: true, user: { sub: 'u' } })
    expect(s).toEqual({ isAuthenticated: true, user: { sub: 'u', claims: {} } })
  })
})

describe('fetchSession (more)', () => {
  it('asks for JSON and passes the abort signal', async () => {
    const f = mockFetch(jsonResponse(SIGNED_OUT))
    const ctrl = new AbortController()
    await fetchSession('/api', f, ctrl.signal)
    const [url, init] = f.mock.calls[0]!
    expect(url).toBe('/api/auth/session')
    expect(init?.headers).toEqual({ Accept: 'application/json' })
    expect(init?.signal).toBe(ctrl.signal)
  })

  it('sends no signal key when none is given', async () => {
    const f = mockFetch(jsonResponse(SIGNED_OUT))
    await fetchSession('', f)
    expect(f.mock.calls[0]![1]).not.toHaveProperty('signal')
  })

  it('rethrows an abort as is, not as network_error', async () => {
    const abort = abortError()
    await expect(fetchSession('', mockFetch(abort))).rejects.toBe(abort)
  })

  it('rethrows an abort while reading the body', async () => {
    const abort = abortError()
    const res = { status: 200, ok: true, json: () => Promise.reject(abort) } as unknown as Response
    await expect(fetchSession('', async () => res)).rejects.toBe(abort)
  })

  it('keeps the network failure as the cause', async () => {
    const cause = new TypeError('Failed to fetch')
    try {
      await fetchSession('', mockFetch(cause))
      expect.unreachable()
    } catch (e) {
      expect((e as SSOJetBrowserError).cause).toBe(cause)
    }
  })
})

describe('parseSession (more)', () => {
  it.each([
    ['name not string', { isAuthenticated: true, user: { sub: 'u', name: 2 } }],
    ['claims a string', { isAuthenticated: true, user: { sub: 'u', claims: 'x' } }],
    ['claims null', { isAuthenticated: true, user: { sub: 'u', claims: null } }],
    ['expiresAt Infinity', { isAuthenticated: true, user: { sub: 'u' }, expiresAt: Infinity }],
    ['user an array', { isAuthenticated: true, user: [] }],
  ])('rejects %s with invalid_response', (_label, body) => {
    try {
      parseSession(body)
      expect.unreachable()
    } catch (e) {
      expect((e as SSOJetBrowserError).code).toBe('invalid_response')
    }
  })

  it('keeps only sub, email, name and claims on the user', () => {
    const s = parseSession({
      isAuthenticated: true,
      user: { sub: 'u', email: 'a@b.c', name: 'A', claims: { x: 1 }, accessToken: 'secret' },
    })
    expect(s).toEqual({
      isAuthenticated: true,
      user: { sub: 'u', email: 'a@b.c', name: 'A', claims: { x: 1 } },
    })
  })

  it('copies claims rather than sharing the object', () => {
    const claims = { x: 1 }
    const s = parseSession({ isAuthenticated: true, user: { sub: 'u', claims } })
    expect(s.isAuthenticated && s.user.claims).not.toBe(claims)
  })
})
