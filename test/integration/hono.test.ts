// @vitest-environment node
//
// The client against a real HTTP backend: @ssojet/hono 0.2.0 from npm, served
// by @hono/node-server, with a mock OIDC provider standing in for SSOJet.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSSOJet } from '../../src/index.js'
import { type Backend, cookieJar, startBackend } from '../support/backend.js'
import { AUTHORIZE_URL, createMockIdp, idpSignIn, type MockIdp } from '../support/mock-idp.js'

let idp: MockIdp
let restore: () => void
let backend: Backend
let bare: Backend

beforeAll(async () => {
  idp = await createMockIdp()
  restore = idp.install()
  backend = await startBackend({ port: 4431 })
  // The adapter exactly as published, without the /auth/session route.
  bare = await startBackend({ port: 4433, sessionRoute: false })
})
afterAll(async () => {
  await backend?.close()
  await bare?.close()
  restore?.()
})
beforeEach(() => {
  idp.claims = {}
})

/** A client plus the browser it lives in: a cookie jar and a captured redirect. */
function browser(origin = backend.origin) {
  const jar = cookieJar()
  const redirects: string[] = []
  const client = createSSOJet({
    baseUrl: origin,
    fetch: jar.fetch,
    onRedirect: (url) => redirects.push(url),
    refetchOnWindowFocus: false,
  })
  return { client, jar, redirects }
}

/** Follows login() all the way through the backend and the IdP. Returns where it lands. */
async function completeLogin(b: ReturnType<typeof browser>, loginUrl: string): Promise<string> {
  const login = await b.jar.fetch(loginUrl)
  expect(login.status).toBe(302)
  const authorize = login.headers.get('location')!
  expect(authorize.startsWith(AUTHORIZE_URL)).toBe(true)
  const callback = await b.jar.fetch(idpSignIn(idp, authorize))
  expect(callback.status).toBe(302)
  return callback.headers.get('location')!
}

describe('@ssojet/browser against @ssojet/hono 0.2.0', () => {
  it('starts signed out, and the response carries no-store', async () => {
    const b = browser()
    const s = await b.client.getSession()
    expect(s).toEqual({
      isLoading: false,
      isAuthenticated: false,
      user: null,
      error: null,
      expiresAt: null,
    })
    const raw = await fetch(`${backend.origin}/auth/session`)
    expect(raw.headers.get('cache-control')).toContain('no-store')
  })

  it('login() points at the backend with returnTo and routing params', async () => {
    const b = browser()
    b.client.login({ returnTo: '/dashboard', loginHint: 'ada@acme.com', connectionId: 'conn_1' })
    expect(b.redirects).toHaveLength(1)
    const url = new URL(b.redirects[0]!)
    expect(url.origin).toBe(backend.origin)
    expect(url.pathname).toBe('/auth/login')
    expect(url.searchParams.get('returnTo')).toBe('/dashboard')

    // The backend answers with a redirect to the IdP, carrying PKCE, state
    // and nonce, and forwarding login_hint.
    const res = await b.jar.fetch(b.redirects[0]!)
    expect(res.status).toBe(302)
    const authorize = new URL(res.headers.get('location')!)
    expect(`${authorize.origin}${authorize.pathname}`).toBe(AUTHORIZE_URL)
    expect(authorize.searchParams.get('redirect_uri')).toBe(`${backend.origin}/auth/callback`)
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256')
    expect(authorize.searchParams.get('state')).toBeTruthy()
    expect(authorize.searchParams.get('login_hint')).toBe('ada@acme.com')
    // 0.2.0 forwards `connection`, not `connection_id` (added on its
    // feat/auth-session branch). If this starts failing, the adapter caught up.
    expect(authorize.searchParams.has('connection_id')).toBe(false)
    expect(b.jar.cookies.has('__ssojet_tx')).toBe(true)
  })

  it('forwards params the adapter knows, e.g. connection and prompt', async () => {
    const b = browser()
    const res = await b.jar.fetch(
      b.client.loginUrl({ params: { connection: 'c1', prompt: 'login' } }),
    )
    const authorize = new URL(res.headers.get('location')!)
    expect(authorize.searchParams.get('connection')).toBe('c1')
    expect(authorize.searchParams.get('prompt')).toBe('login')
  })

  it('signs in end to end: login, IdP, callback, session', async () => {
    const b = browser()
    const listener = vi.fn()
    b.client.subscribe(listener)
    await b.client.getSession()
    expect(b.client.isAuthenticated).toBe(false)

    b.client.login({ returnTo: '/dashboard?tab=1' })
    const landed = await completeLogin(b, b.redirects[0]!)
    expect(landed).toBe('/dashboard?tab=1')
    expect(b.jar.cookies.has('__ssojet_session')).toBe(true)
    expect(b.jar.cookies.has('__ssojet_tx')).toBe(false)

    const s = await b.client.refresh()
    expect(s.error).toBeNull()
    expect(s.isAuthenticated).toBe(true)
    expect(s.user).toEqual({
      sub: 'user-1',
      email: 'ada@example.com',
      name: 'Ada Lovelace',
      claims: expect.objectContaining({ sub: 'user-1', tenant_id: 't-1', iss: expect.any(String) }),
    })
    // Protocol claims and tokens never reach the browser.
    expect(s.user?.claims).not.toHaveProperty('nonce')
    expect(JSON.stringify(s)).not.toMatch(/at-1|rt-1|eyJ/)
    expect(s.expiresAt).toBeGreaterThan(Date.now() / 1000)
    expect(listener).toHaveBeenCalledTimes(2)
    expect(listener.mock.lastCall![0]).toMatchObject({ isAuthenticated: true })
    b.client.destroy()
  })

  it('requireAuth: redirects when signed out, then lets the user in', async () => {
    const b = browser()
    expect(await b.client.requireAuth({ loginOptions: { returnTo: '/protected' } })).toEqual({
      status: 'redirecting',
    })
    await completeLogin(b, b.redirects[0]!)
    // Back on the page, a fresh client (a new page load) with the same cookies.
    const after = createSSOJet({ baseUrl: backend.origin, fetch: b.jar.fetch })
    const r = await after.requireAuth()
    expect(r.status).toBe('authenticated')
    expect(r.status === 'authenticated' && r.user.sub).toBe('user-1')
    after.destroy()
  })

  it('logs out: the backend clears the cookie and returns to the app', async () => {
    const b = browser()
    b.client.login({ returnTo: '/' })
    await completeLogin(b, b.redirects[0]!)
    expect((await b.client.refresh()).isAuthenticated).toBe(true)

    b.client.logout({ returnTo: '/bye' })
    const url = b.redirects[1]!
    expect(url).toBe(`${backend.origin}/auth/logout?returnTo=%2Fbye`)
    const res = await b.jar.fetch(url)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`${backend.origin}/bye`)
    expect(b.jar.cookies.has('__ssojet_session')).toBe(false)

    const s = await b.client.refresh()
    expect(s.isAuthenticated).toBe(false)
    expect(s.user).toBeNull()
    expect(s.error).toBeNull()
  })

  it('a tampered session cookie reads as signed out, not as an error', async () => {
    const b = browser()
    b.jar.cookies.set('__ssojet_session', 'not-a-real-session')
    const s = await b.client.getSession()
    expect(s.isAuthenticated).toBe(false)
    expect(s.error).toBeNull()
  })

  it('an unsafe returnTo never leaves the app, in the client or the backend', async () => {
    const b = browser()
    // The client refuses it (no window here, so the fallback is "/").
    expect(b.client.loginUrl({ returnTo: '//evil.example' })).toBe(
      `${backend.origin}/auth/login?returnTo=%2F`,
    )
    // And the backend refuses it again if someone builds the URL by hand.
    const landed = await completeLogin(
      b,
      `${backend.origin}/auth/login?returnTo=${encodeURIComponent('//evil.example')}`,
    )
    expect(landed).toBe('/')
  })

  it('without an /auth/session route (plain 0.2.0) it reports http_error 404 and never redirects', async () => {
    const b = browser(bare.origin)
    const s = await b.client.getSession()
    expect(s.isAuthenticated).toBe(false)
    expect(s.error?.code).toBe('http_error')
    expect(s.error?.status).toBe(404)
    expect((await b.client.requireAuth()).status).toBe('error')
    expect(b.redirects).toHaveLength(0)
  })

  it('reports an unreachable backend as network_error', async () => {
    const b = browser('http://127.0.0.1:4439')
    const s = await b.client.getSession()
    expect(s.error?.code).toBe('network_error')
  })
})
