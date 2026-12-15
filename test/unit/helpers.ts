import { vi } from 'vitest'

export const USER = {
  sub: 'user-1',
  email: 'ada@example.com',
  name: 'Ada Lovelace',
  claims: { sub: 'user-1', email: 'ada@example.com', tenant_id: 't-1' },
}

export const SIGNED_IN = { isAuthenticated: true, user: USER, expiresAt: 4_102_444_800 }
export const SIGNED_OUT = { isAuthenticated: false, user: null }

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/** A fetch mock that answers each call with the next response (the last one repeats). */
export function mockFetch(
  ...responses: Array<Response | Error | (() => Response | Promise<Response>)>
) {
  let i = 0
  return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
    const r = responses[Math.min(i, responses.length - 1)]
    i++
    if (r instanceof Error) throw r
    if (typeof r === 'function') return r()
    return (r as Response).clone()
  })
}

/** A promise you resolve by hand, to hold a request in flight. */
export function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** Lets pending promise callbacks run. */
export async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

/** What fetch rejects with when its signal aborts. */
export function abortError(): Error {
  return Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
}
