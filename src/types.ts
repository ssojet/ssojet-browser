import type { SSOJetBrowserError } from './errors.js'
import type { LogoutMethod } from './url.js'

/** The signed-in user, as returned by `GET /auth/session`. */
export interface SSOJetUser {
  /** Stable user identifier (the ID token's `sub`). */
  sub: string
  email?: string
  name?: string
  /** Every other claim about the user from the ID token. Never a token. */
  claims: Record<string, unknown>
}

/** Body of `GET /auth/session`. The same in every SSOJet backend adapter. */
export type SessionResponse =
  | { isAuthenticated: true; user: SSOJetUser; expiresAt?: number }
  | { isAuthenticated: false; user: null }

/** What the client knows about the session. A new object on every change. */
export interface SSOJetState {
  /** True only until the first session check finishes. */
  readonly isLoading: boolean
  /** True once the backend confirms a session. */
  readonly isAuthenticated: boolean
  /** The signed-in user, or null. */
  readonly user: SSOJetUser | null
  /** The last session-check error, or null. */
  readonly error: SSOJetBrowserError | null
  /** When the session's access token expires (epoch seconds), if the backend says. */
  readonly expiresAt: number | null
}

/** Called with the new state on every change. */
export type SSOJetListener = (state: SSOJetState) => void

/** Options for `createSSOJet()`. */
export interface SSOJetOptions {
  /**
   * Where the backend running an SSOJet adapter (e.g. `@ssojet/hono`) lives.
   * `""` (default) for the same origin, a path prefix such as `/api`, or an
   * absolute URL such as `https://api.example.com`.
   */
  baseUrl?: string
  /** Re-check the session when the window regains focus. Default `true`. */
  refetchOnWindowFocus?: boolean
  /**
   * How to send the browser to login/logout. Defaults to
   * `window.location.assign`. Override for tests or a custom navigation.
   * Not used by a `'post'` logout, which submits a form instead.
   */
  onRedirect?: (url: string) => void
  /**
   * How `logout()` reaches `/auth/logout`. Default `'get'`, which works with
   * every backend adapter. `'post'` is safe against cross-site logout and
   * needs a backend adapter that accepts `POST /auth/logout`. The default
   * becomes `'post'` in the next major version.
   */
  logoutMethod?: LogoutMethod
  /** The `fetch` to use. Defaults to the global `fetch`. */
  fetch?: typeof fetch
}

/** Options for `login()` and `loginUrl()`. */
export interface LoginOptions {
  /** Same-origin path to land on after login, e.g. `/dashboard`. Defaults to the current page. */
  returnTo?: string
  /** Send the user straight to one customer's identity provider. */
  connectionId?: string
  /** Route by email domain to the right customer's identity provider. */
  loginHint?: string
  /** Extra query parameters for `/auth/login`. The backend decides which it forwards. */
  params?: Record<string, string>
}

/** Options for `logout()` and `logoutUrl()`. */
export interface LogoutOptions {
  /** Same-origin path to land on after logout. Defaults to `/`. */
  returnTo?: string
  /** Overrides the client's `logoutMethod` for this call. Ignored by `logoutUrl()`. */
  method?: LogoutMethod
}

/** Options for `requireAuth()`. */
export interface RequireAuthOptions {
  /** Send a signed-out user to login automatically. Default `true`. */
  redirectToLogin?: boolean
  /** Passed to `login()` on the automatic redirect. `returnTo` defaults to this page. */
  loginOptions?: LoginOptions
}

/**
 * What `requireAuth()` found:
 * - `authenticated`: signed in; `user` is set.
 * - `redirecting`: signed out; the browser is being sent to login.
 * - `unauthenticated`: signed out, and `redirectToLogin` is false.
 * - `error`: the session check failed; no redirect (an outage must not loop).
 * - `login_loop`: signed out again within 30 seconds of an automatic login,
 *   so login is not sticking (usually a refused session cookie); no redirect.
 */
export type RequireAuthResult =
  | { status: 'authenticated'; user: SSOJetUser }
  | { status: 'redirecting' }
  | { status: 'unauthenticated' }
  | { status: 'error'; error: SSOJetBrowserError }
  | { status: 'login_loop' }

/** The object `createSSOJet()` returns. */
export interface SSOJetClient {
  /** The current state snapshot. */
  readonly state: SSOJetState
  readonly isLoading: boolean
  readonly isAuthenticated: boolean
  readonly user: SSOJetUser | null
  readonly error: SSOJetBrowserError | null
  /**
   * The session. Checks with the backend the first time it is called; after
   * that it answers from what is known. Never rejects: a failed check leaves
   * the user signed out and sets `error`.
   */
  getSession(): Promise<SSOJetState>
  /** Asks the backend again who is signed in. Concurrent calls share one request. */
  refresh(): Promise<SSOJetState>
  /**
   * Calls `listener` with the new state on every change (not immediately).
   * Starts the first session check if none has run. Returns an unsubscribe function.
   */
  subscribe(listener: SSOJetListener): () => void
  /** Navigates the browser to the backend's login route. */
  login(options?: LoginOptions): void
  /** Navigates the browser to the backend's logout route. */
  logout(options?: LogoutOptions): void
  /** The URL `login()` would navigate to. */
  loginUrl(options?: LoginOptions): string
  /** The URL `logout()` would navigate to. */
  logoutUrl(options?: LogoutOptions): string
  /**
   * Protects a page: resolves `authenticated` for a signed-in user, and sends
   * a signed-out user to login once, returning them to this page.
   */
  requireAuth(options?: RequireAuthOptions): Promise<RequireAuthResult>
  /** Removes window listeners and timers, aborts a pending check and drops every listener. */
  destroy(): void
}
