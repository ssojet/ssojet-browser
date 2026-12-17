import { readFileSync } from 'node:fs'
import { serve } from '@hono/node-server'
import { type SessionData, ssojet } from '@ssojet/hono'
import { Hono } from 'hono'
import { CLIENT_ID, CLIENT_SECRET, DOMAIN, SESSION_KEY } from './mock-idp.js'

/**
 * The /auth/session handler of @ssojet/hono, as written on its unreleased
 * `feat/auth-session` branch. The published 0.2.0 does not serve this route,
 * so the test app adds it from the session that 0.2.0's middleware has already
 * decrypted onto `c.var.ssojet`. Body, status and headers are the same.
 */
const PROTOCOL_CLAIMS = new Set(['nonce', 'at_hash', 'c_hash', 'auth_time', 'azp', 'sid'])

export function sessionBody(session: SessionData | null) {
  if (!session) return { isAuthenticated: false, user: null }
  const user = session.user as Record<string, unknown> & { sub: string }
  const claims: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(user)) if (!PROTOCOL_CLAIMS.has(k)) claims[k] = v
  return {
    isAuthenticated: true,
    user: {
      sub: user.sub,
      ...(typeof user.email === 'string' ? { email: user.email } : {}),
      ...(typeof user.name === 'string' ? { name: user.name } : {}),
      claims,
    },
    expiresAt: session.expiresAt,
  }
}

export interface BackendOptions {
  port: number
  /** Add the /auth/session route (see above). Default true. */
  sessionRoute?: boolean
  /** Serve this HTML at `/` and `/protected`, and the IIFE bundle at `/ssojet.js`. */
  page?: string
  /**
   * Serve `POST /probe/auth/logout`: report what arrived, then answer 303 to
   * `returnTo` as a POST-capable adapter does.
   */
  onProbeLogout?: (request: ProbeLogout) => void
}

/** What reached `POST /probe/auth/logout`. */
export interface ProbeLogout {
  body: string
  contentType: string | undefined
  origin: string | undefined
  secFetchSite: string | undefined
  secFetchMode: string | undefined
}

export interface Backend {
  origin: string
  close(): Promise<void>
}

export function buildApp(options: Omit<BackendOptions, 'port'> & { origin: string }) {
  const app = new Hono()
  app.use(
    '*',
    ssojet({
      domain: DOMAIN,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      appBaseUrl: options.origin,
      sessionSecrets: [SESSION_KEY],
    }),
  )
  if (options.sessionRoute !== false) {
    app.on(['GET', 'HEAD'], '/auth/session', (c) => {
      c.header('Cache-Control', 'no-store, max-age=0')
      c.header('Pragma', 'no-cache')
      c.header('Vary', 'Cookie')
      return c.json(sessionBody(c.var.ssojet.session))
    })
  }
  const onProbeLogout = options.onProbeLogout
  if (onProbeLogout) {
    app.post('/probe/auth/logout', async (c) => {
      const body = await c.req.text()
      onProbeLogout({
        body,
        contentType: c.req.header('content-type'),
        origin: c.req.header('origin'),
        secFetchSite: c.req.header('sec-fetch-site'),
        secFetchMode: c.req.header('sec-fetch-mode'),
      })
      return c.redirect(new URLSearchParams(body).get('returnTo') ?? '/', 303)
    })
  }
  if (options.page) {
    const page = options.page
    app.get('/ssojet.js', (c) => {
      c.header('Content-Type', 'text/javascript; charset=utf-8')
      return c.body(readFileSync('dist/index.global.js', 'utf8'))
    })
    for (const path of ['/', '/protected', '/bye']) app.get(path, (c) => c.html(page))
  }
  return app
}

export function startBackend(options: BackendOptions): Promise<Backend> {
  const origin = `http://127.0.0.1:${options.port}`
  const app = buildApp({ ...options, origin })
  return new Promise((resolve) => {
    const server = serve({ fetch: app.fetch, port: options.port, hostname: '127.0.0.1' }, () =>
      resolve({
        origin,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done())
            ;(server as { closeAllConnections?: () => void }).closeAllConnections?.()
          }),
      }),
    )
  })
}

/** A cookie jar over fetch, as a browser would keep for one origin. */
export function cookieJar() {
  const cookies = new Map<string, string>()
  const jarFetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    if (cookies.size) {
      headers.set('cookie', [...cookies].map(([k, v]) => `${k}=${v}`).join('; '))
    }
    const res = await fetch(input, { ...init, headers, redirect: 'manual' })
    for (const line of res.headers.getSetCookie()) {
      const [pair = '', ...attrs] = line.split(';')
      const eq = pair.indexOf('=')
      const name = pair.slice(0, eq).trim()
      const value = pair.slice(eq + 1).trim()
      const expired = attrs.some((a) => /^\s*max-age=0\s*$/i.test(a))
      if (expired || value === '') cookies.delete(name)
      else cookies.set(name, value)
    }
    return res
  }
  return { fetch: jarFetch as typeof fetch, cookies }
}
