import { exportJWK, generateKeyPair, SignJWT } from 'jose'

// A mock SSOJet tenant (OIDC provider). @ssojet/server-js reaches the IdP with
// the global fetch, so install() answers discovery, JWKS and the token
// endpoint in-process and passes every other request through untouched.
// `.invalid` never resolves (RFC 2606): nothing here can reach a real tenant.
export const DOMAIN = 'tenant.ssojet.invalid'
export const ISSUER = `https://${DOMAIN}/`
export const AUTHORIZE_URL = `${ISSUER}authorize`
export const CLIENT_ID = 'client-abc'
export const CLIENT_SECRET = 'secret-xyz'
export const SESSION_KEY = 'a-session-secret-at-least-32-characters!!'

export interface MockIdp {
  /** Patches globalThis.fetch; returns the function that restores it. */
  install(): () => void
  /** The nonce from the last authorize request; stamped into the next ID token. */
  nonce: string | undefined
  /** Claims added to the next ID token. */
  claims: Record<string, unknown>
  /** Requests the backend made to the IdP. */
  calls: string[]
}

export async function createMockIdp(): Promise<MockIdp> {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true })
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }

  const mock: MockIdp = { nonce: undefined, claims: {}, calls: [], install: () => () => {} }

  async function idToken(): Promise<string> {
    const now = Math.floor(Date.now() / 1000)
    return new SignJWT({
      nonce: mock.nonce,
      email: 'ada@example.com',
      name: 'Ada Lovelace',
      tenant_id: 't-1',
      ...mock.claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(ISSUER)
      .setAudience(CLIENT_ID)
      .setSubject('user-1')
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(privateKey)
  }

  mock.install = () => {
    const original = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (!url.startsWith(ISSUER)) return original(input, init)
      mock.calls.push(url)
      const json = (d: unknown, status = 200) =>
        new Response(JSON.stringify(d), {
          status,
          headers: { 'content-type': 'application/json' },
        })
      if (url.endsWith('/.well-known/openid-configuration')) {
        return json({
          issuer: ISSUER,
          authorization_endpoint: AUTHORIZE_URL,
          token_endpoint: `${ISSUER}oauth2/token`,
          userinfo_endpoint: `${ISSUER}userinfo`,
          jwks_uri: `${ISSUER}.well-known/jwks.json`,
          code_challenge_methods_supported: ['S256'],
          id_token_signing_alg_values_supported: ['RS256'],
        })
      }
      if (url.endsWith('/.well-known/jwks.json')) return json({ keys: [jwk] })
      if (url.endsWith('/oauth2/token')) {
        return json({
          access_token: 'at-1',
          refresh_token: 'rt-1',
          token_type: 'Bearer',
          expires_in: 3600,
          id_token: await idToken(),
        })
      }
      return json({ error: 'not_found' }, 404)
    }) as typeof fetch
    return () => {
      globalThis.fetch = original
    }
  }

  return mock
}

/**
 * What the IdP does after the user signs in: redirect to the app's callback
 * with a code and the state it was given. Remembers the nonce for the ID token.
 */
export function idpSignIn(mock: MockIdp, authorizeUrl: string): string {
  const url = new URL(authorizeUrl)
  mock.nonce = url.searchParams.get('nonce') ?? undefined
  const callback = new URL(url.searchParams.get('redirect_uri')!)
  callback.searchParams.set('code', 'auth-code')
  callback.searchParams.set('state', url.searchParams.get('state')!)
  return callback.toString()
}
