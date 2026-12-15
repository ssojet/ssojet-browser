/**
 * Why something went wrong:
 * - `network_error`: the session request did not reach the backend (offline, CORS, DNS).
 * - `http_error`: the backend answered with an unexpected status (not 2xx, 401 or 403).
 * - `invalid_response`: the backend answered, but not with the session contract.
 * - `invalid_config`: an option is unusable, e.g. an unsafe `baseUrl`, or a
 *   navigation was asked for outside a browser without an `onRedirect`.
 */
export type SSOJetBrowserErrorCode =
  | 'network_error'
  | 'http_error'
  | 'invalid_response'
  | 'invalid_config'

export class SSOJetBrowserError extends Error {
  readonly code: SSOJetBrowserErrorCode
  /** HTTP status, for `http_error`. */
  readonly status: number | undefined

  constructor(
    code: SSOJetBrowserErrorCode,
    message: string,
    options?: { status?: number; cause?: unknown },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'SSOJetBrowserError'
    this.code = code
    this.status = options?.status
  }
}
