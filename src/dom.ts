import { SSOJetBrowserError } from './errors.js'
import type { LoginOptions, LogoutOptions, SSOJetClient, SSOJetState } from './types.js'
import { isLogoutMethod } from './url.js'

export interface BindDomOptions {
  /** Where to look for `data-ssojet-*` elements. Defaults to `document`. */
  root?: Document | Element
}

const USER_FIELDS = new Set(['sub', 'email', 'name'])

/**
 * Opt-in wiring of plain HTML to a client:
 *
 * - `data-ssojet-loading`: shown only until the first session check finishes.
 * - `data-ssojet-signed-in` / `data-ssojet-signed-out`: shown only once the
 *   user is known to be signed in / signed out. Hidden with the `hidden` attribute.
 * - `data-ssojet-user="name"` (or `email`, `sub`): filled with that field of
 *   the user, as text only. Never parsed as HTML.
 * - `data-ssojet-login` / `data-ssojet-logout`: a click starts login / logout.
 *   Optional `data-ssojet-return-to`, for login `data-ssojet-connection-id`
 *   and `data-ssojet-login-hint`, and for logout `data-ssojet-logout-method`
 *   (`get` or `post`, overriding the client's `logoutMethod`).
 *
 * Clicks are delegated from `root`, so elements added later work too.
 * Returns a function that undoes the binding.
 */
export function bindDom(client: SSOJetClient, options: BindDomOptions = {}): () => void {
  const root = options.root ?? (typeof document !== 'undefined' ? document : undefined)
  if (!root) {
    throw new SSOJetBrowserError('invalid_config', 'bindDom() needs a document or a root element')
  }

  const render = (s: SSOJetState) => {
    show(root, '[data-ssojet-loading]', s.isLoading)
    show(root, '[data-ssojet-signed-in]', !s.isLoading && s.isAuthenticated)
    show(root, '[data-ssojet-signed-out]', !s.isLoading && !s.isAuthenticated)
    for (const el of Array.from(root.querySelectorAll('[data-ssojet-user]'))) {
      const field = el.getAttribute('data-ssojet-user') ?? ''
      const value = USER_FIELDS.has(field)
        ? (s.user as Record<string, unknown> | null)?.[field]
        : undefined
      // textContent only: a user's name is data, never markup.
      el.textContent = typeof value === 'string' ? value : ''
    }
  }

  const onClick = (event: Event) => {
    const login = closestIn(root, event.target, '[data-ssojet-login]')
    if (login) {
      event.preventDefault()
      client.login(loginOptions(login))
      return
    }
    const logout = closestIn(root, event.target, '[data-ssojet-logout]')
    if (logout) {
      event.preventDefault()
      client.logout(logoutOptions(logout))
    }
  }

  root.addEventListener('click', onClick)
  render(client.state)
  const unsubscribe = client.subscribe(render)
  return () => {
    unsubscribe()
    root.removeEventListener('click', onClick)
  }
}

function show(root: Document | Element, selector: string, visible: boolean): void {
  for (const el of Array.from(root.querySelectorAll(selector))) {
    if ('hidden' in el) (el as HTMLElement).hidden = !visible
    else if (visible) el.removeAttribute('hidden')
    else el.setAttribute('hidden', '')
  }
}

function closestIn(root: Document | Element, target: EventTarget | null, selector: string) {
  // A click on text inside a button targets the text node in some browsers.
  const node = target as (Node & { closest?: unknown }) | null
  const el =
    node && typeof node.closest === 'function' ? (node as Element) : (node?.parentElement ?? null)
  const match = el?.closest(selector) ?? null
  return match && root.contains(match) ? match : null
}

function attr(el: Element, name: string): string | undefined {
  const v = el.getAttribute(name)
  return v === null || v === '' ? undefined : v
}

function loginOptions(el: Element): LoginOptions {
  const returnTo = attr(el, 'data-ssojet-return-to')
  const connectionId = attr(el, 'data-ssojet-connection-id')
  const loginHint = attr(el, 'data-ssojet-login-hint')
  return {
    ...(returnTo !== undefined ? { returnTo } : {}),
    ...(connectionId !== undefined ? { connectionId } : {}),
    ...(loginHint !== undefined ? { loginHint } : {}),
  }
}

function logoutOptions(el: Element): LogoutOptions {
  const returnTo = attr(el, 'data-ssojet-return-to')
  // Any other value is ignored, as earlier releases ignored the attribute.
  const method = attr(el, 'data-ssojet-logout-method')
  return {
    ...(returnTo !== undefined ? { returnTo } : {}),
    ...(isLogoutMethod(method) ? { method } : {}),
  }
}
