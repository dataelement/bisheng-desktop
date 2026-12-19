import { createPublicKey, publicEncrypt, constants } from 'node:crypto'
import type { EnterpriseFetch } from './platform-fetch'

export type PasswordLoginCode =
  | 'password_invalid'
  | 'password_expired'
  | 'password_unset'
  | 'captcha_invalid'
  | 'tenant_invalid'
  | 'auth_unavailable'
  | 'network'
  | 'unsupported_session'
  | 'password_too_long'
  | 'storage_failed'

export class PasswordLoginError extends Error {
  constructor(readonly code: PasswordLoginCode) {
    super(code)
    this.name = 'PasswordLoginError'
  }
}

const CAPTCHA_IMAGE_LIMIT = 256 * 1024

export function encryptLoginPassword(publicKeyPem: string, password: string): string {
  const key = createPublicKey(publicKeyPem)
  const modulus = key.asymmetricKeyDetails?.modulusLength ?? 2048
  const limit = Math.floor(modulus / 8) - 11
  if (Buffer.byteLength(password) > limit) throw new PasswordLoginError('password_too_long')
  return publicEncrypt(
    { key, padding: constants.RSA_PKCS1_PADDING },
    Buffer.from(password, 'utf8')
  ).toString('base64')
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** Accept a real id. Missing values must not become the strings "undefined" or "null". */
export function wireId(value: unknown): string | undefined {
  if (typeof value === 'string' && value.length > 0 && value !== 'undefined' && value !== 'null') return value
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  return undefined
}

export function readPlatformEnvelope(httpStatus: number, body: unknown): { ok: true, data: unknown } | { ok: false, statusCode: number } {
  const record = isObject(body) ? body : {}
  const statusCode = typeof record.status_code === 'number' ? record.status_code : httpStatus
  if (httpStatus >= 200 && httpStatus < 300 && (record.status_code === undefined || record.status_code === 200)) {
    return { ok: true, data: 'data' in record ? record.data : record }
  }
  return { ok: false, statusCode: statusCode || httpStatus }
}

export function passwordFailureCode(statusCode: number, httpStatus: number): PasswordLoginCode {
  if (statusCode === 10600 || statusCode === 10603) return 'password_invalid'
  if (statusCode === 10601) return 'password_expired'
  if (statusCode === 10602) return 'password_unset'
  if (statusCode === 10607) return 'captcha_invalid'
  if (statusCode === 10655) return 'tenant_invalid'
  if (httpStatus === 503 || statusCode === 10659) return 'auth_unavailable'
  return 'auth_unavailable'
}

/** Shape a platform native login into the desktop token contract. Missing lifetime fields stay missing. */
export function adaptPlatformLogin(data: unknown): Record<string, unknown> {
  if (!isObject(data)) throw new PasswordLoginError('unsupported_session')
  const user = isObject(data.user) ? data.user : {}
  const tenant = isObject(data.tenant) ? data.tenant : {}
  const userId = wireId(user.id)
  const tenantId = wireId(tenant.id)
  const username = text(user.username) ?? text(user.user_name) ?? text(user.userName)
  const displayName = text(user.display_name) ?? text(user.displayName) ?? username
  const tenantName = text(tenant.name)
  if (!userId || !tenantId || !username || !displayName || !tenantName) {
    throw new PasswordLoginError('unsupported_session')
  }
  return {
    token_type: data.token_type,
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_in: data.expires_in,
    refresh_expires_in: data.refresh_expires_in,
    session_id: data.session_id,
    session_expires_at: data.session_expires_at,
    user: { id: userId, username, display_name: displayName },
    tenant: { id: tenantId, name: tenantName }
  }
}

function captchaImage(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > CAPTCHA_IMAGE_LIMIT * 2) return undefined
  let bytes: Buffer
  try { bytes = Buffer.from(value, 'base64') }
  catch { return undefined }
  if (bytes.byteLength === 0 || bytes.byteLength > CAPTCHA_IMAGE_LIMIT) return undefined
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (!png && !jpeg) return undefined
  return `data:${png ? 'image/png' : 'image/jpeg'};base64,${value}`
}

export type CaptchaRead =
  | { state: 'off' }
  | { state: 'required', key: string, image: string }
  | { state: 'invalid' }

export function readCaptcha(body: unknown): CaptchaRead {
  const envelope = readPlatformEnvelope(200, body)
  const data = envelope.ok && isObject(envelope.data) ? envelope.data : isObject(body) ? body : {}
  const required = data.user_captcha === true || data.user_capthca === true
  if (!required && data.user_captcha === false) return { state: 'off' }
  if (!required && data.user_capthca === false && data.user_captcha !== true) return { state: 'off' }
  if (!required) return { state: 'invalid' }
  const key = text(data.captcha_key) ?? text(data.captchaKey)
  const image = captchaImage(data.captcha)
  if (!key || !image) return { state: 'invalid' }
  return { state: 'required', key, image }
}

export async function fetchCredentialFree(
  fetchImpl: EnterpriseFetch,
  url: string,
  init: { method?: string, body?: unknown, signal?: AbortSignal } = {}
): Promise<{ httpStatus: number, body: unknown }> {
  // Same 15s ceiling as requestEnterpriseJson. A server that accepts and stays silent must not leave sign-in stuck.
  const timeout = AbortSignal.timeout(15_000)
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
  try {
    const response = await fetchImpl(url, {
      method: init.method ?? 'GET',
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      signal,
      headers: {
        accept: 'application/json',
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' })
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) })
    })
    const textBody = await response.text()
    if (textBody.length > 2 * 1024 * 1024) throw new PasswordLoginError('auth_unavailable')
    let body: unknown = {}
    if (textBody) {
      try { body = JSON.parse(textBody) }
      catch { throw new PasswordLoginError('auth_unavailable') }
    }
    return { httpStatus: response.status, body }
  } catch (error) {
    if (init.signal?.aborted) throw error
    if (timeout.aborted) throw new PasswordLoginError('network')
    throw error
  }
}
