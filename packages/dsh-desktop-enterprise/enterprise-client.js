import { NativeSessionProbe, isPlatformCookie } from './native-session.js'
import { URL } from 'node:url'
import { resolveEnterpriseUrl } from './deep-link.js'

export class EnterpriseHttpError extends Error {
  constructor(message, { status = 500, code = 'ENTERPRISE_HTTP_ERROR', cause = null } = {}) {
    super(message)
    this.name = 'EnterpriseHttpError'
    this.status = status
    this.code = code
    if (cause) this.cause = cause
  }
}

export function sameEnterpriseSession(a, b) {
  if (!a?.base || !b?.base || a.base.replace(/\/+$/, '') !== b.base.replace(/\/+$/, '')) return false
  for (const [left, right] of [[a.user?.id, b.user?.id], [a.tenant?.id, b.tenant?.id], [a.tokens?.session_id, b.tokens?.session_id]]) {
    if ((left != null || right != null) && left !== right) return false
  }
  return true
}

const sessionChanged = () => new EnterpriseHttpError('Enterprise session changed.', { status: 409, code: 'SESSION_CHANGED' })

export class EnterpriseClient {
  constructor({ getSessionAuth, currentAuth = getSessionAuth, refreshSessionTokens, refreshAfter401, getBroker = () => undefined }) {
    this._getSessionAuth = getSessionAuth
    this._currentAuth = currentAuth
    this._refreshSessionTokens = refreshSessionTokens
    this._refreshAfter401 = refreshAfter401
    this._getBroker = getBroker
    this.invalidate()
  }

  get loginSignal() { return this._login.signal }

  invalidate() {
    this._login?.abort(sessionChanged())
    this._login = new AbortController()
    this._probe = new NativeSessionProbe()
    this._cachedWebCookie = null
    this._cachedExpiresAt = 0
    this._webCookiePromise = null
    this._webCookieKey = null
    this._refreshPromise = null
  }

  async getWebSessionCookie(forceFresh = false, sessionAuth) {
    const login = this.loginSignal
    const auth = sessionAuth || await this._getSessionAuth()
    login.throwIfAborted()
    if (!auth?.base || !auth?.tokens?.access_token) return null
    const key = JSON.stringify([auth.base, auth.user?.id, auth.tenant?.id, auth.tokens?.session_id, auth.tokens.access_token])
    if (!forceFresh && this._webCookieKey === key && this._cachedWebCookie && Date.now() < this._cachedExpiresAt - 30_000) return this._cachedWebCookie
    if (this._webCookiePromise?.key === key) return this._webCookiePromise.promise

    const promise = (async () => {
      try {
        const res = await fetch(`${auth.base.replace(/\/+$/, '')}/api/v1/dsh/web-session`, {
          method: 'POST', credentials: 'omit', redirect: 'error', signal: AbortSignal.any([login, AbortSignal.timeout(15_000)]),
          headers: { authorization: `Bearer ${auth.tokens.access_token}`, 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ redirect_to: '/workspace/c/new' })
        })
        if (!res.ok) {
          await res.body?.cancel().catch(() => {})
          console.warn('[enterprise-client] failed to exchange web session cookie', res.status)
          return null
        }
        const data = await res.json().catch(() => null)
        const current = await this._getSessionAuth()
        if (login.aborted || !sameEnterpriseSession(auth, current) || current.tokens?.access_token !== auth.tokens.access_token) return null
        if (data?.cookie) {
          this._webCookieKey = key
          this._cachedWebCookie = data.cookie
          this._cachedExpiresAt = Date.now() + (Number(data.expires_in) || 300) * 1000
          return data.cookie
        }
        return null
      } catch (err) {
        console.warn('[enterprise-client] error during web session exchange')
        return null
      }
    })()
    this._webCookiePromise = { key, promise }
    try { return await promise } finally {
      if (this._webCookiePromise?.promise === promise) this._webCookiePromise = null
    }
  }

  async refreshAfter401(auth) {
    const token = auth?.tokens?.access_token
    const current = await this._getSessionAuth()
    if (!token || !sameEnterpriseSession(auth, current) || !current.tokens?.access_token) return null
    if (current.tokens.access_token !== token) return current
    if (typeof this._refreshAfter401 !== 'function' && typeof this._refreshSessionTokens !== 'function') return null
    if (!this._refreshPromise || !sameEnterpriseSession(this._refreshPromise.auth, auth) || this._refreshPromise.token !== token) {
      const promise = (async () => {
        if (typeof this._refreshAfter401 === 'function') await this._refreshAfter401(token)
        else await this._refreshSessionTokens()
        return this._getSessionAuth()
      })()
      this._refreshPromise = { auth, token, promise }
      promise.finally(() => {
        if (this._refreshPromise?.promise === promise) this._refreshPromise = null
      }).catch(() => {})
    }
    const fresh = await this._refreshPromise.promise
    return sameEnterpriseSession(auth, fresh) && fresh?.tokens?.access_token && fresh.tokens.access_token !== token ? fresh : null
  }

  async request(path, options = {}) {
    const login = this.loginSignal
    const auth = await this._getSessionAuth()
    login.throwIfAborted()
    if (!auth?.base || !auth?.tokens?.access_token) {
      throw new EnterpriseHttpError('Enterprise session not available or expired.', { status: 401, code: 'UNAUTHORIZED' })
    }

    const {
      method = 'GET',
      headers = {},
      body,
      signal,
      binary = false,
      timeoutMs = 60_000
    } = options

    const assertCurrent = async response => {
      const current = await this._currentAuth()
      if (login.aborted || !sameEnterpriseSession(auth, current)) {
        if (response && !response.bodyUsed) await response.body?.cancel().catch(() => {})
        throw sessionChanged()
      }
    }
    const execute = async (sessionAuth, isRetry = false, failedCredential = null) => {
      login.throwIfAborted()
      let targetUrl
      try { targetUrl = resolveEnterpriseUrl(path, sessionAuth.base) } catch (cause) {
        throw new EnterpriseHttpError('Enterprise request origin is invalid.', { status: 400, cause })
      }

      const platform = resolveEnterpriseUrl('/api/v1/', sessionAuth.base)
      const native = targetUrl.pathname.startsWith(platform.pathname) &&
        await this._probe.check({ ...sessionAuth.tokens, base: sessionAuth.base, user: sessionAuth.user, tenant: sessionAuth.tenant }, fetch)
      login.throwIfAborted()
      const webCookie = native ? null : await this.getWebSessionCookie(isRetry, sessionAuth)
      const current = await this._getSessionAuth()
      if (login.aborted || !sameEnterpriseSession(sessionAuth, current) ||
          current?.tokens?.access_token !== sessionAuth.tokens.access_token) throw sessionChanged()
      const activeToken = (isRetry && webCookie === failedCredential ? null : webCookie) || sessionAuth.tokens.access_token
      if (isRetry && activeToken === failedCredential) {
        throw new EnterpriseHttpError('Enterprise session refresh failed.', { status: 401, code: 'UNAUTHORIZED' })
      }

      const reqHeaders = Object.fromEntries(Object.entries(headers).filter(([key]) => !/^(cookie|authorization)$/i.test(key)))
      if (webCookie && activeToken === webCookie && activeToken !== sessionAuth.tokens.access_token) {
        const parts = (headers.cookie || headers.Cookie || '').split(';').map(part => part.trim()).filter(part => part && !isPlatformCookie(part))
        parts.push(`access_token_cookie=${webCookie}`)
        reqHeaders.cookie = parts.join('; ')
      }
      reqHeaders.authorization = `Bearer ${activeToken}`

      const combinedSignal = AbortSignal.any([login, AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])])

      let response
      try {
        response = await fetch(targetUrl.href, {
          method,
          credentials: 'omit', redirect: 'error', headers: reqHeaders,
          ...(body === undefined ? {} : { body: typeof body === 'object' && !(body instanceof Buffer) ? JSON.stringify(body) : body }),
          signal: combinedSignal
        })
      } catch (err) {
        login.throwIfAborted()
        if (signal?.aborted) throw err
        throw new EnterpriseHttpError(`Enterprise request failed: ${err.message}`, { status: 502, code: 'NETWORK_ERROR', cause: err })
      }

      await assertCurrent(response)
      // Some JSON endpoints report 401 in a successful HTTP response. Use the same single
      // retry and the credential actually sent, even if another request has since renewed it.
      const canRetry = !isRetry && options.retryUnauthorized !== false && (!native || method === 'GET' || method === 'HEAD')
      const envelope401 = canRetry && options.retryEnvelope401 === true && response.ok &&
        (await response.clone().json().catch(() => null))?.status_code === 401
      login.throwIfAborted()
      if (canRetry && (response.status === 401 || envelope401) && !signal?.aborted) {
        let freshAuth
        try {
          freshAuth = await this.refreshAfter401(sessionAuth)
        } catch (refreshErr) {
          console.warn('[enterprise-client] refresh on 401 failed', refreshErr)
        }
        if (freshAuth && !signal?.aborted) {
          // This response is discarded when the request is replayed.
          await response.body?.cancel().catch(() => {})
          return execute(freshAuth, true, activeToken)
        }
      }

      if (!response.ok) {
        const errorBody = await response.json().catch(() => ({}))
        login.throwIfAborted()
        const message = errorBody?.detail || errorBody?.error?.message || errorBody?.error || `Enterprise request failed (${response.status})`
        const code = errorBody?.errorCode || errorBody?.code || (response.status === 401 ? 'UNAUTHORIZED' : response.status === 403 ? 'FORBIDDEN' : 'API_ERROR')
        throw new EnterpriseHttpError(message, { status: response.status, code })
      }

      if (!binary && !options.json) return response
      const result = binary ? Buffer.from(await response.arrayBuffer()) : await response.json().catch(() => ({}))
      await assertCurrent()
      return result
    }

    return execute(auth)
  }

  async requestJson(path, options = {}) {
    return this.request(path, {
      ...options,
      json: true,
      headers: {
        accept: 'application/json',
        ...(options.body !== undefined && typeof options.body === 'object' ? { 'content-type': 'application/json' } : {}),
        ...options.headers
      }
    })
  }

  // Fallback for work resources (Knowledge Spaces) in Web mode
  async handleWorkResources(body, signal) {
    const broker = this._getBroker()
    if (broker) {
      const res = await fetch(new URL('/v1/work-resources', broker.origin), {
        method: 'POST',
        headers: { authorization: `Bearer ${broker.capability}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal
      })
      if (!res.ok) throw new EnterpriseHttpError(`Broker work-resources failed (${res.status})`, { status: res.status })
      return res.json()
    }

    // Direct Web mode execution
    if (body?.operation === 'retrieve') {
      return this.requestJson('/api/v1/knowledge/space/retrieve', {
        method: 'POST',
        body: { query: body.query, space_ids: body.spaceIds },
        signal
      })
    }

    // Catalog query: aggregate department, mine, joined
    const login = this.loginSignal
    const spaces = []
    const seen = new Set()
    for (const group of ['department', 'mine', 'joined']) {
      try {
        const res = await this.requestJson(`/api/v1/knowledge/space/${group}`, { signal })
        const list = Array.isArray(res?.data) ? res.data : []
        for (const item of list) {
          const id = Number(item.id || item.space_id)
          if (!id || seen.has(id)) continue
          seen.add(id)
          spaces.push({
            id,
            name: String(item.name || item.space_name || '').slice(0, 200),
            description: String(item.description || '').slice(0, 1000),
            group,
            updatedAt: String(item.update_time || item.create_time || '').slice(0, 50)
          })
        }
      } catch (err) {
        if (err?.code === 'SESSION_CHANGED') throw err
        console.warn(`[enterprise-client] failed to list knowledge spaces for group: ${group}`, err.message)
      }
      login.throwIfAborted()
    }
    return { spaces }
  }

  // Fallback for work skills in Web mode
  async handleWorkSkills(body, signal) {
    const broker = this._getBroker()
    if (broker) {
      const res = await fetch(new URL('/v1/work-skills', broker.origin), {
        method: 'POST',
        headers: { authorization: `Bearer ${broker.capability}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal
      })
      if (!res.ok) throw new EnterpriseHttpError(`Broker work-skills failed (${res.status})`, { status: res.status })
      const isBinary = body?.operation === 'bundle'
      return isBinary ? Buffer.from(await res.arrayBuffer()) : res.json()
    }

    // Direct Web mode execution
    if (body?.operation === 'bundle') {
      const path = `/api/v1/linsight/skill/runtime/${encodeURIComponent(body.id)}/bundle?version=${encodeURIComponent(body.version || 'latest')}`
      return this.request(path, { binary: true, signal })
    }

    if (body?.operation === 'dependencies') {
      const path = `/api/v1/dsh/work/skills/${encodeURIComponent(body.id)}/dependencies?version=${encodeURIComponent(body.version || 'latest')}`
      const res = await this.requestJson(path, { signal })
      return Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : []
    }

    if (body?.operation === 'selectable') {
      const res = await this.requestJson('/api/v1/linsight/skill/selectable', { signal })
      if (Array.isArray(res)) return res
      if (res?.status_code !== 200 || !Array.isArray(res.data)) throw new Error('Skill selection unavailable.')
      return res.data
    }
    const res = await this.requestJson('/api/v1/linsight/skill/runtime/catalog', { signal })
    return Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : []
  }

  // Fallback for work capabilities (tools/MCP) in Web mode
  async handleWorkCapabilities(body, signal) {
    const broker = this._getBroker()
    if (broker) {
      const res = await fetch(new URL('/v1/work-mcp', broker.origin), {
        method: 'POST',
        headers: { authorization: `Bearer ${broker.capability}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal
      })
      if (!res.ok) throw new EnterpriseHttpError(`Broker work-tools failed (${res.status})`, { status: res.status })
      return res.json()
    }

    // Direct Web mode execution
    return this.requestJson('/api/v1/dsh/work/capabilities', { method: 'POST', body, signal })
  }
}
