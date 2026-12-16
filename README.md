<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://ssojet.com/images/logo-white.png">
    <source media="(prefers-color-scheme: light)" srcset="https://ssojet.com/images/logo-black.png">
    <img alt="SSOJet" src="https://ssojet.com/images/logo-black.png" width="220">
  </picture>

# @ssojet/browser

**Add enterprise SSO login to any web page in minutes.**
For plain JavaScript and TypeScript apps: no framework, no dependencies. Use it
from a bundler or straight from a `<script>` tag.

[![npm](https://img.shields.io/npm/v/@ssojet/browser)](https://www.npmjs.com/package/@ssojet/browser)
[![CI](https://github.com/ssojet/ssojet-browser/actions/workflows/ci.yml/badge.svg)](https://github.com/ssojet/ssojet-browser/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

</div>

---

## How it works

Your backend owns the login. It runs an SSOJet adapter such as
[`@ssojet/hono`](https://github.com/ssojet/ssojet-hono), which talks to SSOJet
and keeps the session in an encrypted, `httpOnly` cookie. This package only
asks the backend who is signed in, and sends the browser to its login and
logout routes.

```
Web page ──── click "Log in" ─────▶ backend /auth/login ──▶ SSOJet (SAML, OIDC, Okta, Entra ID, ...)
         ◀── session cookie ────── backend /auth/callback ◀──
Web page ──── GET /auth/session ──▶ { isAuthenticated, user }
```

No client secret, API key or token ever reaches the browser.

Using React? [`@ssojet/react`](https://github.com/ssojet/ssojet-react) does the
same with hooks and components.

## Install

With a bundler (Vite, webpack, esbuild, Rollup, ...):

```bash
npm install @ssojet/browser
```

```js
import { createSSOJet } from '@ssojet/browser'
```

Or with a `<script>` tag from a CDN. The file defines one global, `SSOJet`:

```html
<script src="https://cdn.jsdelivr.net/npm/@ssojet/browser@0.1/dist/index.global.js"></script>
<!-- or -->
<script src="https://unpkg.com/@ssojet/browser@0.1/dist/index.global.js"></script>
```

In production, pin an exact version and add an
[`integrity`](https://www.jsdelivr.com/using-sri-with-dynamic-files) hash, or
serve the file from your own origin. It is about 3.5 kB gzipped.

## Quick start

```html
<p data-ssojet-loading>Checking your session...</p>

<div data-ssojet-signed-out hidden>
  <button data-ssojet-login>Log in</button>
</div>

<div data-ssojet-signed-in hidden>
  Hello <span data-ssojet-user="name"></span>
  <button data-ssojet-logout>Log out</button>
</div>

<script src="https://cdn.jsdelivr.net/npm/@ssojet/browser@0.1/dist/index.global.js"></script>
<script>
  const ssojet = SSOJet.createSSOJet()
  SSOJet.bindDom(ssojet)
</script>
```

The same without the HTML helpers:

```js
import { createSSOJet } from '@ssojet/browser'

const ssojet = createSSOJet()

ssojet.subscribe(({ isLoading, isAuthenticated, user }) => {
  if (isLoading) return
  greeting.textContent = isAuthenticated ? `Hello ${user.name}` : ''
  loginButton.hidden = isAuthenticated
  logoutButton.hidden = !isAuthenticated
})

loginButton.addEventListener('click', () => ssojet.login())
logoutButton.addEventListener('click', () => ssojet.logout())
```

Protect a page:

```js
const result = await ssojet.requireAuth()
if (result.status === 'authenticated') showDashboard(result.user)
```

## Backend

Any backend that serves the four SSOJet routes works. With Hono:

```ts
import { Hono } from 'hono'
import { ssojet } from '@ssojet/hono'

const app = new Hono()
app.use('*', ssojet()) // /auth/login, /auth/callback, /auth/logout, /auth/session
```

With Express, [`@ssojet/express`](https://github.com/ssojet/ssojet-express):

```js
import express from 'express'
import { ssojet } from '@ssojet/express'

const app = express()
app.use(ssojet())
```

With NestJS, [`@ssojet/nestjs`](https://github.com/ssojet/ssojet-nestjs):
`imports: [SSOJetModule.forRoot()]`.

See the adapter's README for configuration (`SSOJET_DOMAIN`, client ID and
secret, session secret).

## API

### `createSSOJet(options?)`

```js
const ssojet = createSSOJet({ baseUrl: 'https://api.example.com' })
```

| Option | Default | |
|---|---|---|
| `baseUrl` | `""` | Where the backend lives: `""` for the same origin, a path prefix (`/api`), or an absolute `http(s)` URL. Anything else (`javascript:`, `//host`) is refused. |
| `refetchOnWindowFocus` | `true` | Re-check the session when the tab regains focus (at most every 5 s). |
| `onRedirect` | `window.location.assign` | How to send the browser to login and logout. Not used by a `'post'` logout. |
| `logoutMethod` | `'get'` | `'post'` to log out with a form POST. See [Logging out with POST](#logging-out-with-post). |
| `fetch` | global `fetch` | The `fetch` used for `/auth/session`. |

Creating a client does nothing by itself: no request, no listener, so it is
safe to create during server-side rendering. The first session check starts
on the first `getSession()`, `refresh()`, `subscribe()`, `requireAuth()` or
`bindDom()`. After that the client checks again when the tab regains focus,
when the page is restored from the back/forward cache, and when the session's
tokens expire.

### The client

| | |
|---|---|
| `user` | The signed-in user, or `null`: `{ sub, email?, name?, claims }` |
| `isAuthenticated` | `true` once the backend confirms a session |
| `isLoading` | `true` until the first check finishes. Later checks do not set it, so the page does not flicker. |
| `error` | The last check's `SSOJetBrowserError`, or `null` |
| `state` | All of the above, plus `expiresAt`, as one frozen object |
| `getSession()` | Resolves to `state`. Checks with the backend the first time; after that answers from memory. |
| `refresh()` | Checks the session again and resolves to `state` |
| `subscribe(listener)` | Calls `listener(state)` on every change. Returns an unsubscribe function. |
| `login(options?)` | Navigates to `/auth/login`. Options: `returnTo`, `connectionId`, `loginHint`, `params` |
| `logout(options?)` | Navigates to `/auth/logout`, or POSTs to it with `logoutMethod: 'post'`. Options: `returnTo`, `method` (`'get'` or `'post'`, for this call) |
| `loginUrl(options?)`, `logoutUrl(options?)` | The URLs `login()` and a `'get'` `logout()` navigate to, e.g. for an `<a href>` |
| `requireAuth(options?)` | Protects a page; see below |
| `destroy()` | Removes listeners and timers and aborts a pending check |

`getSession()` and `refresh()` never reject: a failed check leaves the user
signed out (or, after a transient failure, as last known) and sets `error`.
Calls made while a check is in flight share it, so there is only ever one
request at a time.

`subscribe` does not call the listener straight away; read `state` for the
current value. It is called only when something changed. An error thrown by a
listener does not stop the others.

`login` and `logout` navigate the browser (a `'post'` logout by submitting a
form); they do not fetch. `returnTo` must
be a same-origin path such as `/dashboard`; anything else becomes the current
page (login) or `/` (logout), so it cannot be used for an open redirect.

### `requireAuth(options?)`

```js
const result = await ssojet.requireAuth({ loginOptions: { connectionId: 'conn_123' } })
```

Resolves `{ status: 'authenticated', user }` for a signed-in user. A signed-out
user is sent to login once, returning to the same page, and it resolves
`{ status: 'redirecting' }`. It never redirects:

- after a failed session check (an outage must not become a redirect loop):
  `{ status: 'error', error }`;
- twice within 30 seconds (if the browser refuses the session cookie, login
  would never stick): `{ status: 'login_loop' }`;
- with `redirectToLogin: false`: `{ status: 'unauthenticated' }`.

| Option | |
|---|---|
| `redirectToLogin` | Default `true` |
| `loginOptions` | Passed to `login()` |

### `bindDom(client, options?)`

Opt-in wiring of plain HTML. Nothing is touched until you call it.

| Attribute | |
|---|---|
| `data-ssojet-loading` | Shown only until the first check finishes |
| `data-ssojet-signed-in` | Shown only once the user is known to be signed in |
| `data-ssojet-signed-out` | Shown only once the user is known to be signed out |
| `data-ssojet-user="name"` | Filled with the user's `name`, `email` or `sub`, as text |
| `data-ssojet-login` | A click starts login. Optional `data-ssojet-return-to`, `data-ssojet-connection-id`, `data-ssojet-login-hint` |
| `data-ssojet-logout` | A click logs out. Optional `data-ssojet-return-to`, `data-ssojet-logout-method` (`get` or `post`) |

Elements are shown and hidden with the `hidden` attribute. Put `hidden` on the
signed-in and signed-out elements in your HTML so nothing flashes before the
script runs, and make sure your CSS does not override `[hidden]`. User fields
are written with `textContent`, never as HTML. Clicks are delegated, so
elements added later work too.

`options.root` limits it to one element (default `document`). It returns a
function that undoes the binding.

### Logging out with POST

By default `logout()` navigates to `GET /auth/logout`, as in every earlier
release. Any page on another site can do the same with a link or an image,
and so log your users out. With `logoutMethod: 'post'`, `logout()` submits a
hidden form to `POST /auth/logout` instead. A form POST is a top-level
navigation, so the browser still follows the backend's redirect, and it sends
the `Origin` and `Sec-Fetch-Site` headers the backend uses to refuse
cross-site requests. `returnTo` is sent as a form field and checked the same way.

```js
const ssojet = createSSOJet({ logoutMethod: 'post' })
ssojet.logout({ returnTo: '/bye' })     // POST
ssojet.logout({ method: 'get' })        // this call only: GET
```

A per-call `method` (or `data-ssojet-logout-method`) other than `'get'` or `'post'` is ignored, as in earlier
releases, and the `logoutMethod` option applies. Only an invalid `logoutMethod`
option throws `invalid_config`.

Use `'post'` once your backend adapter accepts `POST /auth/logout`
(`@ssojet/express`, `@ssojet/fastify`, `@ssojet/hono`, `@ssojet/nestjs` or
`@ssojet/nextjs`; see its changelog). Against an older adapter a POST fails,
so upgrade the backend first. `'get'` stays the default for now; **the next
major version makes `'post'` the default.**

A `'post'` logout needs a document: it throws `invalid_config` during
server-side rendering, and does not call `onRedirect`. To log out without
JavaScript, use a plain form:

```html
<form method="post" action="/auth/logout">
  <input type="hidden" name="returnTo" value="/bye" />
  <button type="submit">Log out</button>
</form>
```

## Sign a user in through one customer's identity provider

```js
ssojet.login({ connectionId: 'conn_123' })        // straight to that connection's IdP
ssojet.login({ loginHint: 'ada@acme.com' })       // routed by email domain
```

```html
<button data-ssojet-login data-ssojet-connection-id="conn_123">Log in with Acme SSO</button>
```

`connectionId` is sent as `connection_id`; find it in the SSOJet dashboard
under the connection. `loginHint` routes to the organization that owns the
email domain.

## The `/auth/session` contract

Every SSOJet adapter serves the same endpoint, so this package works with any
of them. `GET /auth/session` answers `200`, JSON, `Cache-Control: no-store`:

```json
{ "isAuthenticated": true,
  "user": { "sub": "...", "email": "...", "name": "...", "claims": {} },
  "expiresAt": 1730000000 }
```

Signed out: `{ "isAuthenticated": false, "user": null }`. It never returns a
token. The response is validated strictly; a body that does not match is an
`invalid_response` error, never a signed-in user. `401` and `403` are treated
as signed out.

## Front end and backend on different origins

If the page is served from `https://app.example.com` and the backend from
`https://api.example.com`:

1. Pass `baseUrl: 'https://api.example.com'`.
2. Allow that one origin, with credentials, on the backend. Never `*`:

   ```ts
   import { cors } from 'hono/cors'
   app.use('/auth/session', cors({ origin: 'https://app.example.com', credentials: true }))
   ```

3. Keep both on the same registrable domain (`app.example.com` and
   `api.example.com`). The session cookie is `SameSite=Lax`, so a backend on an
   unrelated domain will not receive it from the page.

The simplest setup avoids all three: serve the API under the page's origin
(e.g. a `/api` proxy) and leave `baseUrl` empty or set it to `/api`.

## Errors

`error` is an `SSOJetBrowserError` with a `code`:

| `code` | Meaning |
|---|---|
| `network_error` | The request did not reach the backend: offline, CORS, DNS |
| `http_error` | The backend answered an unexpected status (`error.status`) |
| `invalid_response` | The backend answered something other than the session contract |
| `invalid_config` | An option is unusable, e.g. an unsafe `baseUrl` (thrown by `createSSOJet`), or `login()` was called outside a browser without `onRedirect` |

The package never writes to the console.

## Troubleshooting

| Symptom | Cause |
|---|---|
| Always signed out after logging in | The session cookie is not sent: different registrable domains, a missing `credentials: true` in CORS, or `http` vs `https` mismatch. `requireAuth()` stops after one redirect and resolves `login_loop`. |
| `network_error` | CORS is blocking `/auth/session`, or `baseUrl` is wrong. Check the browser's network tab. |
| `invalid_response` | `baseUrl` points somewhere that is not the backend (often the front-end dev server returning `index.html`). |
| `http_error` with `404` | The backend does not serve `/auth/session` yet. Update the adapter (`@ssojet/hono` 0.3 or later). |
| Signed-in and signed-out content both show | Your CSS sets `display` on those elements and overrides `hidden`. Add `[hidden] { display: none !important; }`. |

## Security

- The browser never sees a token or secret: the session lives in the backend's
  encrypted, `httpOnly` cookie, and `/auth/session` returns only user claims.
- `returnTo` is confined to same-origin paths, here and again in the backend.
- `baseUrl` must be `http(s)` or a path; `javascript:`, `data:` and `//host`
  are refused, because login navigates the whole window there.
- The DOM helpers write text only and never parse HTML.
- No runtime dependencies, no `eval`, no `localStorage`, no cookies read from
  script.

Please report security issues privately, as described in the
[security policy](https://github.com/ssojet/.github/blob/main/SECURITY.md).

## License

[MIT](./LICENSE) © SSOJet
