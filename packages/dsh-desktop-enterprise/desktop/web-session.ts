export interface EnterpriseWebSession {
  base: string
  cookie: string
  cookieName: string
  expiresAt: number
  connectionKey: string
}

export interface EnterpriseWebSessionOptions {
  /** Cookie the server just refused. A cached copy of it is exchanged instead of reused. */
  rejectedCookie?: string
  /** Exchange early when the cached cookie has less than this long left. */
  minRemainingMs?: number
  /** Ends only this caller's wait; the shared exchange keeps running for other callers. */
  signal?: AbortSignal
}

/** Requested lifetime. Servers that do not know `max_age` ignore it and keep their 300 second default. */
export const WEB_SESSION_MAX_AGE_SECONDS = 86_400
/** A business request exchanges when less than this remains, so the cookie outlives the request. */
export const WEB_SESSION_REUSE_MARGIN_MS = 15_000
/** Upper bound for one exchange, including the access-token refresh and the second attempt. */
export const WEB_SESSION_EXCHANGE_TIMEOUT_MS = 30_000

/** The platform declares its ingress cookie; the host fixes its origin and flags. */
export function parseWebSession(value: unknown, base: string, connectionKey: string, now = Date.now()): EnterpriseWebSession {
  if (!value || typeof value !== 'object') throw new Error('Invalid enterprise web session.')
  const body = value as Record<string, unknown>
  const cookieName = body.cookie_name === undefined ? 'access_token_cookie' : body.cookie_name
  if (typeof cookieName !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(cookieName)) {
    throw new Error('Invalid enterprise web session cookie name.')
  }
  if (typeof body.cookie !== 'string' || body.cookie.length < 20 || body.cookie.length > 16384 ||
    !/^[A-Za-z0-9._-]+$/u.test(body.cookie) || typeof body.expires_in !== 'number' ||
    !Number.isInteger(body.expires_in) || body.expires_in < 30 || body.expires_in > WEB_SESSION_MAX_AGE_SECONDS) {
    throw new Error('Invalid enterprise web session.')
  }
  return { base, cookie: body.cookie, cookieName, expiresAt: now + body.expires_in * 1000, connectionKey }
}

/** Resolves with `pending`, or rejects as soon as this caller gives up. */
export function waitForWebSession<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error('Enterprise web session wait cancelled.'))
    if (signal.aborted) { abort(); return }
    signal.addEventListener('abort', abort, { once: true })
    pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}
