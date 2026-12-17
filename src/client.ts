import { SSOJetBrowserError } from './errors.js'
import { fetchSession, isAbort } from './session.js'
import type {
  LoginOptions,
  LogoutOptions,
  RequireAuthOptions,
  RequireAuthResult,
  SessionResponse,
  SSOJetClient,
  SSOJetListener,
  SSOJetOptions,
  SSOJetState,
} from './types.js'
import {
  buildUrl,
  checkLogoutMethod,
  currentPath,
  normalizeBaseUrl,
  pickLogoutMethod,
  postLogout,
  safeReturnTo,
} from './url.js'

/** sessionStorage key: when requireAuth() last sent the browser to login. */
export const AUTO_LOGIN_KEY = 'ssojet:auto-login-at'
/** A second automatic redirect within this window means login is not sticking. */
export const LOOP_WINDOW_MS = 30_000
export const FOCUS_THROTTLE_MS = 5_000
/** setTimeout overflows past ~24.8 days; re-check at least daily anyway. */
export const MAX_TIMER_MS = 24 * 60 * 60 * 1000

const SIGNED_OUT: SessionResponse = { isAuthenticated: false, user: null }

/**
 * Creates a client for the SSOJet routes of your backend.
 *
 * Nothing happens on creation: no request, no listener. The first session
 * check starts on the first `getSession()`, `refresh()`, `subscribe()` or
 * `requireAuth()`, so the client can be created anywhere, including during
 * server-side rendering. Throws `invalid_config` for an unsafe `baseUrl`.
 */
export function createSSOJet(options: SSOJetOptions = {}): SSOJetClient {
  // A bad baseUrl is a programming error and must fail loudly, not navigate
  // the window somewhere unexpected.
  const base = normalizeBaseUrl(options.baseUrl)
  const refetchOnWindowFocus = options.refetchOnWindowFocus ?? true
  const logoutMethod = checkLogoutMethod(options.logoutMethod ?? 'get')

  let state: SSOJetState = Object.freeze({
    isLoading: true,
    isAuthenticated: false,
    user: null,
    error: null,
    expiresAt: null,
  })
  let session: SessionResponse | null = null
  const listeners = new Set<SSOJetListener>()
  let inflight: Promise<SSOJetState> | null = null
  let controller: AbortController | null = null
  let lastCheck = 0
  let started = false
  let destroyed = false
  let autoRedirected = false
  let expiryTimer: ReturnType<typeof setTimeout> | undefined
  let detachWindow: (() => void) | undefined

  function setState(next: SSOJetState): void {
    if (sameState(state, next)) return
    state = Object.freeze(next)
    scheduleExpiryCheck()
    // A copy, so a listener that unsubscribes (or subscribes) while being
    // notified does not change who is notified this time.
    for (const listener of [...listeners]) {
      try {
        listener(state)
      } catch (err) {
        // One broken listener must not stop the others. Report it the way an
        // uncaught error in an event handler is reported, never to the console.
        setTimeout(() => {
          throw err
        }, 0)
      }
    }
  }

  // Re-check when the backend says the session's tokens expire.
  function scheduleExpiryCheck(): void {
    if (expiryTimer !== undefined) clearTimeout(expiryTimer)
    expiryTimer = undefined
    if (destroyed || state.expiresAt === null) return
    const ms = Math.min(Math.max(state.expiresAt * 1000 - Date.now() + 1_000, 1_000), MAX_TIMER_MS)
    expiryTimer = setTimeout(() => void check(), ms)
    // Outside a browser, do not keep the process alive for this timer.
    ;(expiryTimer as { unref?: () => void }).unref?.()
  }

  function start(): void {
    if (started) return
    started = true
    if (!refetchOnWindowFocus || typeof window === 'undefined') return
    // Re-check when the user comes back to the tab, or the page is restored
    // from the back/forward cache (e.g. Back after logging in elsewhere).
    const maybeCheck = () => {
      if (Date.now() - lastCheck >= FOCUS_THROTTLE_MS) void check()
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') maybeCheck()
    }
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) void check()
    }
    window.addEventListener('focus', maybeCheck)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pageshow', onPageShow)
    detachWindow = () => {
      window.removeEventListener('focus', maybeCheck)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pageshow', onPageShow)
    }
  }

  function check(): Promise<SSOJetState> {
    if (destroyed) return Promise.resolve(state)
    start()
    // One request at a time: concurrent callers share it.
    if (inflight) return inflight
    lastCheck = Date.now()
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null
    controller = ctrl
    // Resolved per call, so a missing global fetch becomes a network_error.
    const impl: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
    const p = fetchSession(base, impl, ctrl?.signal)
      .then((next) => {
        if (destroyed) return state
        session = next
        setState(toState(next, null))
        return state
      })
      .catch((err: unknown) => {
        if (destroyed || isAbort(err)) return state
        const error =
          err instanceof SSOJetBrowserError
            ? err
            : new SSOJetBrowserError('network_error', 'Session check failed', { cause: err })
        // Keep what we last knew (no flicker on a transient failure); only the
        // first check falls back to signed out.
        session = session ?? SIGNED_OUT
        setState(toState(session, error))
        return state
      })
      .finally(() => {
        inflight = null
        if (controller === ctrl) controller = null
      })
    inflight = p
    return p
  }

  function getSession(): Promise<SSOJetState> {
    if (inflight) return inflight
    if (session !== null || destroyed) return Promise.resolve(state)
    return check()
  }

  function navigate(url: string): void {
    if (options.onRedirect) options.onRedirect(url)
    else if (typeof window !== 'undefined') window.location.assign(url)
    else {
      throw new SSOJetBrowserError(
        'invalid_config',
        'login() and logout() need a browser, or an onRedirect option',
      )
    }
  }

  function loginUrl(opts: LoginOptions = {}): string {
    return buildUrl(base, '/auth/login', {
      ...opts.params,
      ...(opts.connectionId === undefined ? {} : { connection_id: opts.connectionId }),
      ...(opts.loginHint === undefined ? {} : { login_hint: opts.loginHint }),
      returnTo: safeReturnTo(opts.returnTo, currentPath()),
    })
  }

  function logoutUrl(opts: LogoutOptions = {}): string {
    return buildUrl(base, '/auth/logout', { returnTo: safeReturnTo(opts.returnTo, '/') })
  }

  async function requireAuth(opts: RequireAuthOptions = {}): Promise<RequireAuthResult> {
    const s = await getSession()
    if (s.isAuthenticated && s.user) {
      try {
        safeStorage()?.removeItem(AUTO_LOGIN_KEY)
      } catch {
        /* storage refused: nothing to clear */
      }
      return { status: 'authenticated', user: s.user }
    }
    // Never redirect after a failed check: that would turn an outage into a loop.
    if (s.error) return { status: 'error', error: s.error }
    if (opts.redirectToLogin === false) return { status: 'unauthenticated' }
    // Already sent to login from this page: the navigation is under way.
    if (autoRedirected) return { status: 'redirecting' }
    const storage = safeStorage()
    let last = 0
    try {
      last = Number(storage?.getItem(AUTO_LOGIN_KEY) ?? 0)
    } catch {
      /* storage refused: the per-client flag still stops a loop on this page */
    }
    if (last && Date.now() - last < LOOP_WINDOW_MS) return { status: 'login_loop' }
    autoRedirected = true
    try {
      storage?.setItem(AUTO_LOGIN_KEY, String(Date.now()))
    } catch {
      /* storage full or refused */
    }
    navigate(loginUrl(opts.loginOptions))
    return { status: 'redirecting' }
  }

  return {
    get state() {
      return state
    },
    get isLoading() {
      return state.isLoading
    },
    get isAuthenticated() {
      return state.isAuthenticated
    },
    get user() {
      return state.user
    },
    get error() {
      return state.error
    },
    getSession,
    refresh: check,
    subscribe(listener: SSOJetListener) {
      if (typeof listener !== 'function') {
        throw new SSOJetBrowserError('invalid_config', 'subscribe() needs a function')
      }
      if (destroyed) return () => {}
      listeners.add(listener)
      if (session === null) void getSession()
      return () => {
        listeners.delete(listener)
      }
    },
    login(opts?: LoginOptions) {
      navigate(loginUrl(opts))
    },
    logout(opts?: LogoutOptions) {
      // State is left as it is: the navigation ends the session and leaves the
      // page. Clearing the user here first would make a page guard see
      // "signed out" and start a login that overrides this logout.
      if (pickLogoutMethod(opts?.method, logoutMethod) === 'get') {
        navigate(logoutUrl(opts))
      } else if (!postLogout(base, safeReturnTo(opts?.returnTo, '/'))) {
        throw new SSOJetBrowserError('invalid_config', 'A "post" logout() needs a browser')
      }
    },
    loginUrl,
    logoutUrl,
    requireAuth,
    destroy() {
      if (destroyed) return
      destroyed = true
      controller?.abort()
      controller = null
      inflight = null
      if (expiryTimer !== undefined) clearTimeout(expiryTimer)
      expiryTimer = undefined
      detachWindow?.()
      detachWindow = undefined
      listeners.clear()
    },
  }
}

function toState(s: SessionResponse, error: SSOJetBrowserError | null): SSOJetState {
  return {
    isLoading: false,
    isAuthenticated: s.isAuthenticated,
    user: s.isAuthenticated ? s.user : null,
    error,
    expiresAt: s.isAuthenticated && s.expiresAt !== undefined ? s.expiresAt : null,
  }
}

function sameState(a: SSOJetState, b: SSOJetState): boolean {
  return (
    a.isLoading === b.isLoading &&
    a.isAuthenticated === b.isAuthenticated &&
    a.error === b.error &&
    a.expiresAt === b.expiresAt &&
    JSON.stringify(a.user) === JSON.stringify(b.user)
  )
}

function safeStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null
  } catch {
    // Storage can throw (privacy modes, sandboxed iframes).
    return null
  }
}
