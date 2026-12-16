import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSSOJet } from '../../src/client.js'
import { bindDom } from '../../src/dom.js'
import { SSOJetBrowserError } from '../../src/errors.js'
import type { SSOJetClient, SSOJetOptions } from '../../src/types.js'

const clients: SSOJetClient[] = []
function make(options: SSOJetOptions = {}) {
  const c = createSSOJet({ refetchOnWindowFocus: false, ...options })
  clients.push(c)
  return c
}

let submit: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  // jsdom does not navigate; record the submission instead.
  submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {})
})
afterEach(() => {
  for (const c of clients.splice(0)) c.destroy()
})

function forms(): HTMLFormElement[] {
  return Array.from(document.querySelectorAll('form'))
}

/** The one submitted form, as plain data. */
function submitted() {
  expect(submit).toHaveBeenCalledTimes(1)
  const form = submit.mock.contexts[0] as HTMLFormElement
  expect(form.isConnected).toBe(true)
  return {
    method: form.getAttribute('method'),
    action: form.getAttribute('action'),
    target: form.getAttribute('target'),
    hidden: form.hidden,
    fields: Array.from(form.elements).map((e) => {
      const i = e as HTMLInputElement
      return [i.type, i.name, i.value]
    }),
  }
}

describe('backward compatibility: the default is the GET logout of earlier releases', () => {
  it('navigates with window.location.assign to the exact same URL, and adds nothing to the page', () => {
    const assign = vi.fn()
    const original = window.location
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...original, assign, pathname: '/p', search: '', hash: '' },
    })
    try {
      const before = document.body.innerHTML
      const c = make({ baseUrl: 'https://api.example.com/v1' })
      c.logout()
      c.logout({ returnTo: '/bye?x=1#h' })
      c.logout({ returnTo: 'https://evil.example' })
      expect(assign.mock.calls).toEqual([
        ['https://api.example.com/v1/auth/logout?returnTo=%2F'],
        ['https://api.example.com/v1/auth/logout?returnTo=%2Fbye%3Fx%3D1%23h'],
        ['https://api.example.com/v1/auth/logout?returnTo=%2F'],
      ])
      expect(submit).not.toHaveBeenCalled()
      expect(document.body.innerHTML).toBe(before)
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original })
    }
  })

  it('still goes through onRedirect, and logoutUrl() is unchanged', () => {
    const onRedirect = vi.fn()
    const c = make({ onRedirect, baseUrl: '/api' })
    c.logout({ returnTo: '/bye' })
    expect(onRedirect.mock.calls).toEqual([['/api/auth/logout?returnTo=%2Fbye']])
    expect(c.logoutUrl()).toBe('/api/auth/logout?returnTo=%2F')
    expect(forms()).toHaveLength(0)
  })

  it("an explicit logoutMethod: 'get' behaves the same", () => {
    const onRedirect = vi.fn()
    make({ onRedirect, logoutMethod: 'get' }).logout()
    expect(onRedirect).toHaveBeenCalledWith('/auth/logout?returnTo=%2F')
    expect(submit).not.toHaveBeenCalled()
  })
})

describe("logoutMethod: 'post'", () => {
  it('submits one hidden POST form to /auth/logout with returnTo', () => {
    const onRedirect = vi.fn()
    make({ baseUrl: 'https://api.example.com', logoutMethod: 'post', onRedirect }).logout({
      returnTo: '/bye?x=1',
    })
    expect(submitted()).toEqual({
      method: 'post',
      action: 'https://api.example.com/auth/logout',
      target: '_self',
      hidden: true,
      fields: [['hidden', 'returnTo', '/bye?x=1']],
    })
    expect(onRedirect).not.toHaveBeenCalled()
  })

  it('defaults returnTo to / and refuses an off-site one, like the GET', () => {
    make({ logoutMethod: 'post' }).logout({ returnTo: '//evil.example' })
    expect(submitted().fields).toEqual([['hidden', 'returnTo', '/']])
  })

  it('uses a path baseUrl', () => {
    make({ baseUrl: '/api/', logoutMethod: 'post' }).logout()
    expect(submitted().action).toBe('/api/auth/logout')
  })

  it('leaves the state as it is', () => {
    const c = make({ logoutMethod: 'post' })
    const listener = vi.fn()
    c.subscribe(listener)
    c.logout()
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('per-call method', () => {
  it("logout({ method: 'post' }) overrides a 'get' client", () => {
    const onRedirect = vi.fn()
    make({ onRedirect }).logout({ method: 'post', returnTo: '/x' })
    expect(submitted().fields).toEqual([['hidden', 'returnTo', '/x']])
    expect(onRedirect).not.toHaveBeenCalled()
  })

  it("an unknown per-call method on a 'post' client posts", () => {
    make({ logoutMethod: 'post' }).logout({ method: 'GET' as never })
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it("logout({ method: 'get' }) overrides a 'post' client", () => {
    const onRedirect = vi.fn()
    make({ onRedirect, logoutMethod: 'post' }).logout({ method: 'get' })
    expect(onRedirect).toHaveBeenCalledWith('/auth/logout?returnTo=%2F')
    expect(submit).not.toHaveBeenCalled()
  })

  it('logoutUrl() ignores method', () => {
    expect(make({ logoutMethod: 'post' }).logoutUrl({ method: 'post' })).toBe(
      '/auth/logout?returnTo=%2F',
    )
  })
})

describe('an invalid logoutMethod option fails loudly', () => {
  it('in the options', () => {
    expect(() => make({ logoutMethod: 'POST' as never })).toThrow(SSOJetBrowserError)
  })
})

describe('backward compatibility: unknown per-call methods are ignored, as before', () => {
  it('logout({ method }) with another value falls back to the configured method', () => {
    const onRedirect = vi.fn()
    const c = make({ onRedirect })
    for (const method of ['POST', 'delete', '', null, 1]) {
      c.logout({ method: method as never, returnTo: '/bye' })
    }
    expect(onRedirect.mock.calls).toEqual(Array(5).fill(['/auth/logout?returnTo=%2Fbye']))
    expect(submit).not.toHaveBeenCalled()
  })

  it('an unknown data-ssojet-logout-method is ignored', async () => {
    document.body.textContent = ''
    const btn = document.createElement('button')
    btn.setAttribute('data-ssojet-logout', '')
    btn.setAttribute('data-ssojet-logout-method', 'POST')
    document.body.append(btn)
    const onRedirect = vi.fn()
    const unbind = bindDom(
      make({
        onRedirect,
        fetch: async () => new Response('{"isAuthenticated":false,"user":null}'),
      }),
    )
    btn.click()
    unbind()
    expect(onRedirect).toHaveBeenCalledWith('/auth/logout?returnTo=%2F')
    expect(submit).not.toHaveBeenCalled()
  })
})

describe('bindDom', () => {
  it('data-ssojet-logout-method="post" submits a form; without it, the client default applies', async () => {
    document.body.textContent = ''
    const post = document.createElement('button')
    post.setAttribute('data-ssojet-logout', '')
    post.setAttribute('data-ssojet-logout-method', 'post')
    post.setAttribute('data-ssojet-return-to', '/bye')
    const get = document.createElement('button')
    get.setAttribute('data-ssojet-logout', '')
    document.body.append(post, get)
    const onRedirect = vi.fn()
    const c = make({
      onRedirect,
      fetch: async () => new Response('{"isAuthenticated":false,"user":null}'),
    })
    bindDom(c)
    get.click()
    expect(onRedirect).toHaveBeenCalledWith('/auth/logout?returnTo=%2F')
    expect(submit).not.toHaveBeenCalled()
    post.click()
    expect(submitted().fields).toEqual([['hidden', 'returnTo', '/bye']])
  })
})
