import { resolveEnterpriseUrl } from './deep-link.js'

// A legacy header can only keep the old protocol. It never authorizes a native cookie.
function legacyAccess(token) {
  try { return JSON.parse(Buffer.from(token.split('.')[0], 'base64url')).typ === 'bisheng-dsh-access+jwt' }
  catch { return false }
}

export const isPlatformCookie = value => /^\s*(?:platform_(?:access_\w+|refresh_\w+|session_hint)|access_token_cookie)\s*=/i.test(value)

/** Cache only the verified decision, per credential generation. Never fall back on transport or identity errors. */
export class NativeSessionProbe {
  clear() { this.entry = undefined }

  check(auth, fetchImpl, recheck = false) {
    const { base, user, tenant, session_id: sid, access_token: token } = auth
    if (!base.startsWith('https:') || !sid || legacyAccess(token)) return Promise.resolve(false)
    const key = JSON.stringify([base, user?.id, tenant?.id, sid, token])
    if (this.entry?.key === key && (!recheck || this.entry.pending)) return this.entry.result
    const entry = { key, pending: true }
    this.entry = entry
    entry.result = this.inspect(auth, fetchImpl).then(enabled => {
      entry.pending = false
      return enabled
    }, error => {
      if (this.entry === entry) this.clear()
      throw error
    })
    return entry.result
  }

  async inspect(auth, fetchImpl) {
    const url = resolveEnterpriseUrl('/api/v1/auth/session', auth.base)
    const response = await fetchImpl(url.href, {
      method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15_000),
      headers: { authorization: 'Bearer ' + auth.access_token, 'x-bisheng-native-cookie': '1', accept: 'application/json' }
    }).catch(() => { throw Object.assign(new Error('Enterprise session check unavailable.'), { status: 503 }) })
    if (!response.ok && response.status !== 401) {
      await response.body?.cancel()
      if (response.status === 404 || response.status === 405) return false
      throw Object.assign(new Error('Enterprise session check failed.'), { status: response.status })
    }
    const envelope = await response.json().catch(() => null)
    // A proxy or a business API can also reject a request. Only an explicit
    // access-expired response from the session endpoint authorizes rotation.
    if (response.status === 401 || (response.status === 200 && envelope?.status_code === 10651)) {
      throw Object.assign(new Error('Enterprise session check denied.'), { status: 401, code: envelope?.status_code })
    }
    const data = envelope?.data
    if (envelope?.status_code !== 200 || !data || !auth.user?.id || !auth.tenant?.id ||
        data.session_id !== auth.session_id || String(data.user?.id) !== auth.user.id ||
        String(data.tenant?.id) !== auth.tenant.id || data.refresh_mode !== 'native' ||
        (data.client_id !== undefined && data.client_id !== 'bisheng-desktop') ||
        (data.native_cookie_v1 !== undefined && typeof data.native_cookie_v1 !== 'boolean')) {
      throw Object.assign(new Error('Enterprise session identity mismatch.'), { status: 409 })
    }
    if (!data.native_cookie_v1) return false
    if (data.client_id !== 'bisheng-desktop' || !/^[a-f0-9]{32}$/.test(data.session_id)) {
      throw Object.assign(new Error('Enterprise session binding missing.'), { status: 409 })
    }
    return true
  }
}
