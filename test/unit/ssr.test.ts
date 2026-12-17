// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { jsonResponse, mockFetch, SIGNED_IN, SIGNED_OUT } from './helpers.js'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('outside a browser (SSR, Node)', () => {
  it('has no window or document', () => {
    expect(typeof window).toBe('undefined')
    expect(typeof document).toBe('undefined')
  })

  it('imports without touching window, document or storage', async () => {
    // Any access to these at import time would throw.
    const trap = new Proxy(
      {},
      {
        get() {
          throw new Error('touched at import time')
        },
      },
    )
    vi.stubGlobal('window', trap)
    vi.stubGlobal('document', trap)
    vi.stubGlobal('sessionStorage', trap)
    const mod = await import('../../src/index.js')
    expect(Object.keys(mod).sort()).toEqual(['SSOJetBrowserError', 'bindDom', 'createSSOJet'])
  })

  it('creates a client and checks the session with fetch', async () => {
    const { createSSOJet } = await import('../../src/index.js')
    const c = createSSOJet({
      baseUrl: 'https://api.example.com',
      fetch: mockFetch(jsonResponse(SIGNED_IN)),
    })
    const s = await c.getSession()
    expect(s.isAuthenticated).toBe(true)
    c.destroy()
  })

  it('builds URLs, with / as the default returnTo', async () => {
    const { createSSOJet } = await import('../../src/index.js')
    const c = createSSOJet()
    expect(c.loginUrl()).toBe('/auth/login?returnTo=%2F')
    expect(c.logoutUrl()).toBe('/auth/logout?returnTo=%2F')
  })

  it('refuses to navigate without a browser or onRedirect', async () => {
    const { createSSOJet, SSOJetBrowserError } = await import('../../src/index.js')
    const c = createSSOJet()
    for (const go of [() => c.login(), () => c.logout()]) {
      try {
        go()
        expect.unreachable()
      } catch (e) {
        expect(e).toBeInstanceOf(SSOJetBrowserError)
        expect((e as InstanceType<typeof SSOJetBrowserError>).code).toBe('invalid_config')
      }
    }
  })

  it("a 'post' logout refuses without a document, and does not navigate instead", async () => {
    const { createSSOJet, SSOJetBrowserError } = await import('../../src/index.js')
    const onRedirect = vi.fn()
    const c = createSSOJet({ onRedirect, logoutMethod: 'post' })
    expect(c.logoutUrl()).toBe('/auth/logout?returnTo=%2F')
    expect(() => c.logout()).toThrow(SSOJetBrowserError)
    expect(() => createSSOJet({ onRedirect }).logout({ method: 'post' })).toThrow(/needs a browser/)
    expect(onRedirect).not.toHaveBeenCalled()
  })

  it('navigates through onRedirect', async () => {
    const { createSSOJet } = await import('../../src/index.js')
    const onRedirect = vi.fn()
    createSSOJet({ onRedirect }).logout({ returnTo: '/x' })
    expect(onRedirect).toHaveBeenCalledWith('/auth/logout?returnTo=%2Fx')
  })

  it('requireAuth redirects through onRedirect without storage', async () => {
    const { createSSOJet } = await import('../../src/index.js')
    const onRedirect = vi.fn()
    const c = createSSOJet({ onRedirect, fetch: mockFetch(jsonResponse(SIGNED_OUT)) })
    expect(await c.requireAuth()).toEqual({ status: 'redirecting' })
    expect(await c.requireAuth()).toEqual({ status: 'redirecting' })
    expect(onRedirect).toHaveBeenCalledTimes(1)
  })

  it('does not keep the process alive for the expiry timer', async () => {
    const { createSSOJet } = await import('../../src/index.js')
    const unref = vi.fn()
    const real = globalThis.setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms: number) => {
      const t = real(fn, ms)
      const original = t.unref.bind(t)
      t.unref = () => {
        unref()
        return original()
      }
      return t
    }) as unknown as typeof setTimeout)
    const c = createSSOJet({ fetch: mockFetch(jsonResponse(SIGNED_IN)) })
    await c.getSession()
    expect(unref).toHaveBeenCalledTimes(1)
    c.destroy()
  })

  it('bindDom needs a document or a root', async () => {
    const { bindDom, createSSOJet, SSOJetBrowserError } = await import('../../src/index.js')
    expect(() => bindDom(createSSOJet())).toThrow(SSOJetBrowserError)
  })

  it('uses window.location.assign by default when there is a window', async () => {
    const assign = vi.fn()
    vi.stubGlobal('window', { location: { assign, pathname: '/p', search: '?q', hash: '' } })
    const { createSSOJet } = await import('../../src/index.js')
    createSSOJet().login()
    expect(assign).toHaveBeenCalledWith('/auth/login?returnTo=%2Fp%3Fq')
  })
})
