import type { Session, WebContents } from 'electron'
import { isPlatformCookie } from '../native-session.js'
import { enterpriseChatPathname } from './shared/enterprise-chat-path'
import { hostedCookie, type EnterpriseWebSession } from './web-session'

const HINT = 'platform_session_hint'
const LOGOUT = /^\/api\/v1\/auth\/logout(?:-all)?$/

function unavailable(): never {
  throw Object.assign(new Error('Workspace cookie synchronization unavailable.'), { status: 503 })
}

function scopedPath(url: URL, base: URL): string {
  if (url.username || url.password || url.host !== base.host || !['https:', 'wss:'].includes(url.protocol) ||
      /%(?:2f|5c|2e|00|25)/i.test(url.pathname)) return ''
  return enterpriseChatPathname(url.pathname, base.pathname)
}

function workspaceDocument(path: string): boolean {
  return /^\/workspace(?:\/|$)/.test(path) && !/^\/workspace\/(?:api|bisheng)(?:\/|$)/.test(path)
}

function filterResponseCookies(session: Session, observe?: (response: Electron.OnHeadersReceivedListenerDetails) => void): void {
  session.webRequest.onHeadersReceived((details, done) => {
    const headers = details.responseHeaders ?? {}
    for (const [name, values] of Object.entries(headers)) {
      if (name.toLowerCase() === 'set-cookie') headers[name] = values.filter(value => !isPlatformCookie(value))
    }
    done({ responseHeaders: headers })
    observe?.(details)
  })
}

/** The app has its own jar. Only its exact entry path gets the host's selected credentials, including on redirects and WS. */
export type HostedCredential = () => EnterpriseWebSession | undefined | Promise<EnterpriseWebSession | undefined>

export function restrictHostedSession(session: Session, root: URL, credential: HostedCredential): void {
  filterResponseCookies(session)
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.setPermissionCheckHandler(() => false)
  session.webRequest.onBeforeSendHeaders((request, done) => {
    const url = new URL(request.url)
    if (!scopedPath(url, root) ||
        !['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) {
      done({ cancel: true })
      return
    }
    const send = (current?: EnterpriseWebSession) => {
      if (!current?.native?.current()) return done({ cancel: true })
      applyCookies(request.requestHeaders, current)
      done({ requestHeaders: request.requestHeaders })
    }
    const current = credential()
    if (current instanceof Promise) void current.then(send, () => done({ cancel: true }))
    else send(current)
  })
}

function applyCookies(headers: Record<string, string>, session: EnterpriseWebSession): void {
  const name = Object.keys(headers).find(key => key.toLowerCase() === 'cookie')
  const cookies = (name ? headers[name] ?? '' : '').split(';').filter(part => part.trim() && !isPlatformCookie(part))
  if (name) delete headers[name]
  cookies.push(hostedCookie(session))
  headers.Cookie = cookies.join('; ')
}

/** Host-owned memory partition. The unmodified SPA never receives a token or a refresh channel. */
export class NativeWorkspace {
  private readonly documents = new Map<number, WebContents>()
  private readonly navigations = new WeakMap<WebContents, { url: string, generation: number, unauthorized?: string }>()
  private readonly requests = new Map<number, number>()
  private readonly base: URL
  private stopped = false
  private verified = false
  private generation = 0
  private renewing?: Promise<void>
  private retryAfter = 0
  private writing = Promise.resolve()

  constructor(private session: Session, public credential: EnterpriseWebSession,
    private recover: (rejected?: EnterpriseWebSession) => Promise<void>) {
    this.base = new URL(credential.base)
    if (this.base.protocol !== 'https:' || this.base.pathname !== '/') throw new Error('Unsupported workspace origin.')
    filterResponseCookies(session, response => {
      const generation = this.requests.get(response.id)
      this.requests.delete(response.id)
      if (this.stopped || generation === undefined) return
      const path = scopedPath(new URL(response.url), this.base).replace(/^\/workspace\//, '/')
      if (LOGOUT.test(path) && response.method === 'POST' && response.statusCode >= 200 && response.statusCode < 300) {
        // The page already revoked this login (possibly all logins). Do not send another remote logout.
        this.stopped = true
        void this.credential.native?.loggedOut().catch(() => {})
      } else if (response.statusCode === 401 && generation === this.generation && Date.now() >= this.retryAfter) {
        this.retryAfter = Date.now() + 30_000
        void this.renew(this.credential)
      }
    })
    session.webRequest.onErrorOccurred(details => { this.requests.delete(details.id) })
    session.webRequest.onBeforeSendHeaders((details, done) => {
      const url = new URL(details.url)
      const path = scopedPath(url, this.base)
      const api = path.replace(/^\/workspace\//, '/')
      const business = /^\/api\//.test(api)
      const headers = details.requestHeaders
      const contents = this.documents.get(details.webContentsId ?? -1)
      const host = (!details.webContentsId || details.webContentsId < 0) && !details.frame && !details.initiatorOrigin
      if (this.stopped || !path || (!contents && !host) || details.resourceType === 'subFrame' || details.frame?.parent ||
          (details.initiatorOrigin && details.initiatorOrigin !== this.base.origin) ||
          (details.resourceType === 'script' && !workspaceDocument(path)) ||
          (details.resourceType === 'mainFrame' && (!contents || !workspaceDocument(path) ||
            /^\/workspace\/(?:assets|static)(?:\/|$)/.test(path))) ||
          /^\/apps(?:\/|$)/.test(path) || /^\/api\/v1\/auth\/(?:login|refresh|web-session|web-bootstrap)(?:\/|$)/.test(api)) {
        done({ cancel: true })
        return
      }
      if (!business) {
        for (const name of Object.keys(headers)) if (/^(cookie|authorization)$/i.test(name)) delete headers[name]
        if (contents && details.resourceType === 'mainFrame') {
          this.navigations.delete(contents)
          if (details.method === 'GET') {
            if (url.protocol !== 'https:') return done({ cancel: true })
            const request = { url: url.href, generation: this.generation }
            this.navigations.set(contents, request)
            const send = () => {
              if (!this.active() || contents.isDestroyed() || this.documents.get(contents.id) !== contents ||
                  this.navigations.get(contents) !== request) return done({ cancel: true })
              request.generation = this.generation
              applyCookies(headers, this.credential)
              done({ requestHeaders: headers })
            }
            if (this.active()) send()
            else void this.ready().then(send)
            return
          }
        }
        done({ requestHeaders: headers })
        return
      }
      // Only the main process can check the newly written jar before we admit any business traffic.
      if (host && details.method === 'GET' && api === '/api/v1/auth/session') {
        done({ requestHeaders: headers })
        return
      }
      const selector = Object.entries(headers).find(([name]) => name.toLowerCase() === 'x-platform-session')?.[1]
      if (selector && selector !== this.credential.native?.sid || (LOGOUT.test(api) && (!contents ||
          details.method !== 'POST' || !selector || !Object.entries(headers).some(([k, v]) => /^x-csrf-token$/i.test(k) && v)))) {
        done({ cancel: true })
        return
      }
      const send = () => {
        if (!this.active() || (contents && !this.admitted(contents))) {
          done({ cancel: true })
          return
        }
        // Web logout removes its hint before sending the selected SID and CSRF proof.
        applyCookies(headers, this.credential)
        if (contents) this.requests.set(details.id, this.generation)
        done({ requestHeaders: headers })
      }
      if (this.active()) send()
      else void this.ready().then(send)
    })
  }

  get refreshing(): boolean { return !!this.renewing }

  private active(): boolean {
    return !this.stopped && this.verified && !!this.credential.native?.current()
  }

  private async ready(): Promise<void> {
    await this.writing
    if (!this.active()) await this.renew()
  }

  forHostedApp(contents: WebContents) {
    const read = () => this.admitted(contents) ? this.credential : undefined
    if (!this.ownsDocument(contents)) return
    if (this.active()) return this.credential
    return this.ready().then(read)
  }

  admitted(contents: WebContents): boolean {
    return this.active() && this.ownsDocument(contents)
  }

  ownsDocument(contents: WebContents): boolean {
    return !this.stopped && !contents.isDestroyed() && this.documents.get(contents.id) === contents &&
      workspaceDocument(scopedPath(new URL(contents.getURL() || 'about:blank'), this.base))
  }

  attach(contents: WebContents): void {
    const id = contents.id
    this.documents.set(id, contents)
    contents.once('destroyed', () => this.documents.delete(id))
    let retried = false
    contents.on('did-start-navigation', details => {
      if (details.isMainFrame) this.navigations.delete(contents)
    })
    // did-navigate only reports a committed top document. Never replay a
    // POST or reload the view for an API, iframe, or subresource failure.
    contents.on('did-navigate', (_event, url, status) => {
      if (status >= 200 && status < 300) retried = false
      if (this.stopped || retried || status !== 401) return
      const request = this.navigations.get(contents)
      if (request && request.url === url.split('#')[0]) request.unauthorized = url
    })
    // Starting another load at commit can abort the caller's original loadURL.
    contents.on('did-finish-load', () => {
      const request = this.navigations.get(contents)
      const url = request?.unauthorized
      if (this.stopped || retried || !url || !request || contents.getURL() !== url) return
      retried = true
      const ready = request.generation === this.generation ? this.renew(this.credential) : Promise.resolve()
      void ready.then(() => {
        if (request === this.navigations.get(contents) && request.generation !== this.generation &&
            this.admitted(contents) && contents.getURL() === url) {
          return contents.loadURL(url)
        }
      }).catch(() => {}) // A new navigation or account switch can abort the load.
    })
  }

  private renew(rejected?: EnterpriseWebSession): Promise<void> {
    if (this.stopped) return Promise.resolve()
    if (rejected) this.verified = false
    this.renewing ??= this.recover(rejected).catch(() => { this.verified = false }).finally(() => { this.renewing = undefined })
    return this.renewing
  }

  synchronize(credential: EnterpriseWebSession): Promise<void> {
    this.verified = false
    const operation = this.writing.then(() => this.install(credential))
    this.writing = operation.catch(() => {})
    return operation
  }

  private async install(credential: EnterpriseWebSession): Promise<void> {
    const current = this.credential.native
    const native = credential.native
    if (this.stopped || !native || native.sid !== current?.sid || native.userId !== current.userId ||
        native.tenantId !== current.tenantId || this.credential.base !== credential.base || !native.current()) {
      throw new Error('Enterprise session changed.')
    }
    const options = { url: credential.base, path: '/', secure: true, sameSite: 'lax' as const, expirationDate: Math.floor(credential.expiresAt / 1000) }
    const expected = [
      { name: credential.cookieName, value: credential.cookie, httpOnly: true },
      { name: HINT, value: native.sid, httpOnly: false }
    ]
    for (const item of expected) {
      await this.session.cookies.set({ ...options, ...item }).catch(unavailable)
      if (this.stopped || !native.current()) throw new Error('Enterprise session changed.')
    }
    const actual = await this.session.cookies.get({ url: options.url }).catch(unavailable)
    if (this.stopped || !native.current() || !expected.every(item => {
      const matches = actual.filter(cookie => cookie.name === item.name)
      const stored = matches[0]
      return matches.length === 1 && stored?.value === item.value && stored.httpOnly === item.httpOnly &&
        stored.path === '/' && stored.secure && stored.domain === this.base.hostname && stored.hostOnly &&
        stored.sameSite === 'lax' && !!stored.expirationDate && stored.expirationDate <= options.expirationDate
    })) throw new Error('Enterprise cookie not installed.')
    const response = await this.session.fetch(this.base.origin + '/api/v1/auth/session', {
      method: 'GET', cache: 'no-store', credentials: 'include', redirect: 'error', signal: AbortSignal.timeout(15_000)
    }).catch(unavailable)
    if (response.status === 408 || response.status === 429 || response.status >= 500) {
      await response.body?.cancel()
      unavailable()
    }
    const envelope = await response.json().catch(() => null)
    const data = envelope?.data
    if (this.stopped || !native.current() || !response.ok || envelope?.status_code !== 200 ||
        data?.auth_source !== 'platform' || data.delivery_state !== 'BOUND' || data.refresh_mode !== 'host' ||
        data.session_id !== native.sid || String(data.user?.id) !== native.userId || String(data.tenant?.id) !== native.tenantId) {
      throw new Error('Workspace cookie identity mismatch.')
    }
    if (this.credential.cookie !== credential.cookie) this.generation++
    this.credential = credential
    this.verified = true
  }

  dispose(): Promise<void> {
    this.stopped = true
    this.documents.clear()
    this.requests.clear()
    return this.writing.then(() => this.session.clearStorageData()).then(() => this.session.closeAllConnections())
  }
}
