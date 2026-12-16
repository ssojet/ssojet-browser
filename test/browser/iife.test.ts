// The <script> build (dist/index.global.js) in real Chromium, against the same
// real @ssojet/hono backend and mock IdP as the integration test. The page and
// the backend share one origin, as in the simplest production setup.
import { type Browser, chromium, type Page } from 'playwright'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { type Backend, type ProbeLogout, startBackend } from '../support/backend.js'
import { AUTHORIZE_URL, createMockIdp, idpSignIn, type MockIdp } from '../support/mock-idp.js'

const PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>SSOJet script-tag test</title></head>
<body>
  <p id="loading" data-ssojet-loading>Checking...</p>
  <div id="out" data-ssojet-signed-out hidden>
    <button id="login" data-ssojet-login data-ssojet-return-to="/protected">Log in</button>
  </div>
  <div id="in" data-ssojet-signed-in hidden>
    Hello <span id="name" data-ssojet-user="name"></span>
    <button id="logout" data-ssojet-logout data-ssojet-return-to="/bye">Log out</button>
  </div>
  <script src="/ssojet.js"></script>
  <script>
    window.events = []
    const ssojet = SSOJet.createSSOJet()
    ssojet.subscribe((s) => window.events.push({ auth: s.isAuthenticated, loading: s.isLoading }))
    SSOJet.bindDom(ssojet)
    if (location.pathname === '/protected') {
      ssojet.requireAuth().then((r) => { document.body.dataset.guard = r.status })
    }
  </script>
</body>
</html>`

let idp: MockIdp
const posts: ProbeLogout[] = []
let restore: () => void
let backend: Backend
let browser: Browser
let page: Page
/** What the mock IdP does with an authorize request. */
let idpMode: 'sign-in' | 'refuse-cookie' = 'sign-in'

beforeAll(async () => {
  idp = await createMockIdp()
  restore = idp.install()
  backend = await startBackend({ port: 4432, page: PAGE, onProbeLogout: (p) => posts.push(p) })
  browser = await chromium.launch()
})
afterAll(async () => {
  await browser?.close()
  await backend?.close()
  restore?.()
})
beforeEach(async () => {
  idpMode = 'sign-in'
  idp.claims = {}
  page = await browser.newPage()
  // The mock tenant's hostname does not resolve, and Playwright does not route
  // requests that follow a redirect. So the IdP hop is played here: the
  // backend's real /auth/login answer (with its transaction cookie) is kept,
  // and its redirect to the IdP is replaced by the IdP's redirect back to
  // /auth/callback after a successful sign-in.
  await page.route('**/auth/login**', async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    const authorize = response.headers().location ?? ''
    expect(authorize.startsWith(AUTHORIZE_URL)).toBe(true)
    const location =
      idpMode === 'sign-in' ? idpSignIn(idp, authorize) : `${backend.origin}/protected`
    await route.fulfill({ response, headers: { ...response.headers(), location } })
  })
  // Belt and braces: nothing may leave the machine.
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:4432\/)/, (route) => route.abort())
})
afterEach(async () => {
  await page?.close()
})

const visible = (id: string) => page.locator(`#${id}`).isVisible()

describe('dist/index.global.js in Chromium', () => {
  it('defines the SSOJet global and nothing else', async () => {
    await page.goto(backend.origin)
    const keys = await page.evaluate(() =>
      Object.keys((window as unknown as { SSOJet: object }).SSOJet).sort(),
    )
    expect(keys).toEqual(['SSOJetBrowserError', 'bindDom', 'createSSOJet'])
  })

  it('signed out, then log in, then log out', async () => {
    await page.goto(backend.origin)
    await page.locator('#out').waitFor({ state: 'visible' })
    expect(await visible('loading')).toBe(false)
    expect(await visible('in')).toBe(false)

    // Log in: backend /auth/login -> IdP -> /auth/callback -> /protected.
    await Promise.all([page.waitForURL(`${backend.origin}/protected`), page.click('#login')])
    await page.locator('#in').waitFor({ state: 'visible' })
    expect(await page.textContent('#name')).toBe('Ada Lovelace')
    expect(await visible('out')).toBe(false)
    await page.waitForFunction(() => document.body?.dataset.guard === 'authenticated')

    // The session cookie is httpOnly: no script on the page can read it.
    expect(await page.evaluate(() => document.cookie)).not.toContain('__ssojet_session')
    const cookies = await page.context().cookies()
    const session = cookies.find((c) => c.name === '__ssojet_session')
    expect(session?.httpOnly).toBe(true)
    expect(session?.sameSite).toBe('Lax')

    // Log out: backend /auth/logout -> /bye, signed out again.
    await Promise.all([page.waitForURL(`${backend.origin}/bye`), page.click('#logout')])
    await page.locator('#out').waitFor({ state: 'visible' })
    expect(await visible('in')).toBe(false)
    expect((await page.context().cookies()).some((c) => c.name === '__ssojet_session')).toBe(false)
  })

  it("a 'post' logout is a top-level form POST the backend can check for CSRF", async () => {
    await page.goto(backend.origin)
    await page.locator('#out').waitFor({ state: 'visible' })
    // The @ssojet/hono in this test predates POST /auth/logout, so the form is
    // sent to /probe/auth/logout, which records what a POST-capable adapter
    // would see and answers as it does: 303 to returnTo.
    posts.length = 0
    await Promise.all([
      page.waitForURL(`${backend.origin}/bye?via=post`),
      page.evaluate(() => {
        const { createSSOJet } = (
          window as unknown as { SSOJet: typeof import('../../src/index.js') }
        ).SSOJet
        createSSOJet({ baseUrl: '/probe', logoutMethod: 'post' }).logout({
          returnTo: '/bye?via=post',
        })
      }),
    ])
    expect(posts).toEqual([
      {
        body: 'returnTo=%2Fbye%3Fvia%3Dpost',
        contentType: 'application/x-www-form-urlencoded',
        origin: backend.origin,
        secFetchSite: 'same-origin',
        secFetchMode: 'navigate',
      },
    ])
  })

  it('requireAuth sends a signed-out visitor to login and back to the same page', async () => {
    await page.goto(`${backend.origin}/protected`)
    await page.waitForURL(`${backend.origin}/protected`)
    await page.waitForFunction(() => document.body?.dataset.guard === 'authenticated')
    expect(await page.textContent('#name')).toBe('Ada Lovelace')
    const events = await page.evaluate(() => (window as unknown as { events: unknown[] }).events)
    expect(events).toEqual([{ auth: true, loading: false }])
  })

  it('requireAuth stops instead of looping when login does not stick', async () => {
    idpMode = 'refuse-cookie'
    const logins: string[] = []
    page.on('request', (r) => {
      if (r.url().includes('/auth/login')) logins.push(r.url())
    })
    await page.goto(`${backend.origin}/protected`)
    await page.waitForFunction(() => document.body?.dataset.guard === 'login_loop')
    expect(logins).toHaveLength(1)
    expect(await visible('out')).toBe(true)
  })

  it('shows a hostile display name as text', async () => {
    idp.claims = { name: '<img src=x onerror="document.title=\'pwned\'">' }
    await page.goto(`${backend.origin}/protected`)
    await page.waitForFunction(() => document.body?.dataset.guard === 'authenticated')
    expect(await page.textContent('#name')).toBe(idp.claims.name)
    expect(await page.locator('#name img').count()).toBe(0)
    expect(await page.title()).toBe('SSOJet script-tag test')
  })
})
