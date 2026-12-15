import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSSOJet } from '../../src/client.js'
import { bindDom as realBindDom } from '../../src/dom.js'
import type { SSOJetClient } from '../../src/types.js'
import { deferred, jsonResponse, mockFetch, SIGNED_IN, SIGNED_OUT, USER } from './helpers.js'

const PAGE = `
  <p id="loading" data-ssojet-loading>Checking...</p>
  <div id="in" data-ssojet-signed-in hidden>
    Hello <span id="name" data-ssojet-user="name"></span>
    (<span id="email" data-ssojet-user="email"></span>, <b id="sub" data-ssojet-user="sub"></b>)
    <i id="claims" data-ssojet-user="claims">stale</i>
    <button id="logout" data-ssojet-logout data-ssojet-return-to="/bye">Log out</button>
  </div>
  <div id="out" data-ssojet-signed-out hidden>
    <button id="login" data-ssojet-login><span id="login-label">Log in</span></button>
    <a id="acme" href="/elsewhere" data-ssojet-login data-ssojet-connection-id="conn_1"
       data-ssojet-login-hint="ada@acme.com" data-ssojet-return-to="/dashboard">Acme SSO</a>
  </div>
  <svg><g id="svg-in" data-ssojet-signed-in></g></svg>
`

function el(id: string): HTMLElement {
  return document.getElementById(id) as HTMLElement
}

let client: SSOJetClient | undefined
const unbinds: Array<() => void> = []
/** bindDom, undone after each test so no click listener leaks into the next. */
function bindDom(...args: Parameters<typeof realBindDom>) {
  const unbind = realBindDom(...args)
  unbinds.push(unbind)
  return unbind
}
function setup(...responses: Response[]) {
  // Test fixture written by the test itself, not user data.
  document.body.insertAdjacentHTML('afterbegin', PAGE)
  const onRedirect = vi.fn()
  const f = mockFetch(...responses)
  client = createSSOJet({ fetch: f, onRedirect, refetchOnWindowFocus: false })
  return { c: client, onRedirect, f }
}
afterEach(() => {
  for (const unbind of unbinds.splice(0)) unbind()
  client?.destroy()
  window.history.replaceState(null, '', '/')
})

describe('bindDom', () => {
  it('shows only the loading elements until the first check finishes', () => {
    const d = deferred<Response>()
    document.body.insertAdjacentHTML('afterbegin', PAGE)
    client = createSSOJet({ fetch: () => d.promise, onRedirect: vi.fn() })
    bindDom(client)
    expect(el('loading').hidden).toBe(false)
    expect(el('in').hidden).toBe(true)
    expect(el('out').hidden).toBe(true)
  })

  it('starts the session check itself', () => {
    const { c, f } = setup(jsonResponse(SIGNED_OUT))
    bindDom(c)
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('shows signed-in content and fills the user fields', async () => {
    const { c } = setup(jsonResponse(SIGNED_IN))
    bindDom(c)
    await c.getSession()
    expect(el('loading').hidden).toBe(true)
    expect(el('in').hidden).toBe(false)
    expect(el('out').hidden).toBe(true)
    expect(el('name').textContent).toBe(USER.name)
    expect(el('email').textContent).toBe(USER.email)
    expect(el('sub').textContent).toBe(USER.sub)
    expect(el('claims').textContent).toBe('')
    expect(el('svg-in').hasAttribute('hidden')).toBe(false)
  })

  it('shows signed-out content', async () => {
    const { c } = setup(jsonResponse(SIGNED_OUT))
    bindDom(c)
    await c.getSession()
    expect(el('loading').hidden).toBe(true)
    expect(el('in').hidden).toBe(true)
    expect(el('out').hidden).toBe(false)
    expect(el('name').textContent).toBe('')
    expect(el('svg-in').getAttribute('hidden')).toBe('')
  })

  it('writes user fields as text, never as HTML', async () => {
    const name = '<img src=x onerror="window.__pwned=1"><b>bold</b>'
    const { c } = setup(jsonResponse({ ...SIGNED_IN, user: { ...USER, name } }))
    bindDom(c)
    await c.getSession()
    expect(el('name').textContent).toBe(name)
    expect(el('name').children).toHaveLength(0)
    expect(document.querySelector('img')).toBeNull()
  })

  it('follows later state changes', async () => {
    const { c } = setup(jsonResponse(SIGNED_IN), jsonResponse(SIGNED_OUT))
    bindDom(c)
    await c.getSession()
    expect(el('in').hidden).toBe(false)
    await c.refresh()
    expect(el('in').hidden).toBe(true)
    expect(el('out').hidden).toBe(false)
    expect(el('name').textContent).toBe('')
  })

  it('a click on a login button (or text inside it) starts login', async () => {
    window.history.replaceState(null, '', '/pricing')
    const { c, onRedirect } = setup(jsonResponse(SIGNED_OUT))
    bindDom(c)
    await c.getSession()
    el('login-label').click()
    expect(onRedirect).toHaveBeenCalledWith('/auth/login?returnTo=%2Fpricing')
    el('login').firstChild?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(onRedirect).toHaveBeenCalledTimes(2)
  })

  it('reads login options from attributes and stops a link from navigating', async () => {
    const { c, onRedirect } = setup(jsonResponse(SIGNED_OUT))
    bindDom(c)
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    el('acme').dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(onRedirect).toHaveBeenCalledWith(
      '/auth/login?connection_id=conn_1&login_hint=ada%40acme.com&returnTo=%2Fdashboard',
    )
  })

  it('a click on a logout button logs out', async () => {
    const { c, onRedirect } = setup(jsonResponse(SIGNED_IN))
    bindDom(c)
    el('logout').click()
    expect(onRedirect).toHaveBeenCalledWith('/auth/logout?returnTo=%2Fbye')
  })

  it('applies returnTo validation to attributes too', async () => {
    const { c, onRedirect } = setup(jsonResponse(SIGNED_IN))
    el('logout').setAttribute('data-ssojet-return-to', 'https://evil.example')
    bindDom(c)
    el('logout').click()
    expect(onRedirect).toHaveBeenCalledWith('/auth/logout?returnTo=%2F')
  })

  it('handles elements added after binding', async () => {
    const { c, onRedirect } = setup(jsonResponse(SIGNED_OUT))
    bindDom(c)
    const late = document.createElement('button')
    late.setAttribute('data-ssojet-login', '')
    late.textContent = 'Late'
    document.body.append(late)
    late.click()
    expect(onRedirect).toHaveBeenCalledTimes(1)
  })

  it('ignores clicks elsewhere', () => {
    const { c, onRedirect } = setup(jsonResponse(SIGNED_OUT))
    bindDom(c)
    el('loading').click()
    document.body.click()
    document.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(onRedirect).not.toHaveBeenCalled()
  })

  it('confines itself to root', async () => {
    const { c, onRedirect } = setup(jsonResponse(SIGNED_IN))
    const root = document.createElement('section')
    root.innerHTML = '<span data-ssojet-signed-in hidden id="inside"></span>'
    document.body.append(root)
    bindDom(c, { root: el('out') })
    bindDom(c, { root })
    await c.getSession()
    expect(el('inside').hidden).toBe(false)
    // #in is outside both roots: never touched.
    expect(el('in').hidden).toBe(true)
    // A login button whose matching ancestor is outside the root is ignored.
    const wrapper = document.createElement('div')
    wrapper.setAttribute('data-ssojet-login', '')
    const innerRoot = document.createElement('div')
    const inner = document.createElement('span')
    innerRoot.append(inner)
    wrapper.append(innerRoot)
    document.body.append(wrapper)
    bindDom(c, { root: innerRoot })
    inner.click()
    // The document-level click from the wrapper is not bound: no redirect.
    expect(onRedirect).not.toHaveBeenCalled()
  })

  it('stops updating and handling clicks once unbound', async () => {
    const { c, onRedirect } = setup(jsonResponse(SIGNED_OUT), jsonResponse(SIGNED_IN))
    const unbind = bindDom(c)
    await c.getSession()
    unbind()
    await c.refresh()
    expect(el('out').hidden).toBe(false)
    expect(el('in').hidden).toBe(true)
    el('login').click()
    expect(onRedirect).not.toHaveBeenCalled()
  })
})
