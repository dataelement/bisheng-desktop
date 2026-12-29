import type { Session, WebContents } from 'electron'
import { isPlatformCookie } from '../native-session.js'
import { enterpriseChatPathname } from './shared/enterprise-chat-path'
import { hostedCookie, type EnterpriseWebSession } from './web-session'

const CHANNEL = 'enterprise-chat:native-auth'
const BUILD = '3.2.0-alpha4-native-v1'
const HINT = 'platform_session_hint'

type Document = {
  contents: WebContents
  stage: 'loading' | 'installing' | 'checking' | 'accepted'
  seq: number
  retried?: boolean
  timer?: NodeJS.Timeout
  accepted: Promise<void>
  finish(): void
}

function newDocument(contents: WebContents): Document {
  let finish!: () => void
  const accepted = new Promise<void>(resolve => { finish = resolve })
  return { contents, stage: 'loading', seq: 0, accepted, finish }
}

function scopedPath(url: URL, base: URL): string {
  if (url.username || url.password || url.host !== base.host || !['https:', 'wss:'].includes(url.protocol) ||
      /%(?:2f|5c|2e|00|25)/i.test(url.pathname)) return ''
  return enterpriseChatPathname(url.pathname, base.pathname)
}

function workspaceDocument(path: string): boolean {
  return /^\/workspace(?:\/|$)/.test(path) && !/^\/workspace\/(?:api|bisheng)(?:\/|$)/.test(path)
}

function filterResponseCookies(session: Session): void {
  session.webRequest.onHeadersReceived((details, done) => {
    const headers = details.responseHeaders ?? {}
    for (const [name, values] of Object.entries(headers)) {
      if (name.toLowerCase() === 'set-cookie') headers[name] = values.filter(value => !isPlatformCookie(value))
    }
    done({ responseHeaders: headers })
  })
}

/** The app has its own jar. Only its exact entry path gets the host's selected credentials, including on redirects and WS. */
export function restrictHostedSession(session: Session, root: URL, credential: () => EnterpriseWebSession | undefined): void {
  filterResponseCookies(session)
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.setPermissionCheckHandler(() => false)
  session.webRequest.onBeforeSendHeaders((request, done) => {
    const url = new URL(request.url)
    const current = credential()
    if (!current?.native?.current() || !scopedPath(url, root) ||
        !['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) {
      done({ cancel: true })
      return
    }
    const headers = request.requestHeaders
    const cookies = (headers.Cookie ?? headers.cookie ?? '').split(';').filter(part => part.trim() && !isPlatformCookie(part))
    delete headers.cookie
    cookies.push(hostedCookie(current))
    headers.Cookie = cookies.join('; ')
    done({ requestHeaders: headers })
  })
}

/** A fresh non-persistent partition owns one login. Each top-level document must attest its build and identity. */
export class NativeWorkspace {
  private readonly documents = new Map<number, Document>()
  private readonly base: URL
  private seq = 0
  private stopped = false
  private writing = Promise.resolve()
  private confirming = false
  refreshing = false

  constructor(private session: Session, public credential: EnterpriseWebSession, private callbacks: {
    fail(): void
    refresh(rejected: EnterpriseWebSession): Promise<EnterpriseWebSession>
    accepted(contents: WebContents): void
    confirmLogout(): Promise<boolean>
  }) {
    this.base = new URL(credential.base)
    filterResponseCookies(session)
    // Vite emits root-relative asset URLs. A reverse-proxy prefix must not broaden the deployment guard.
    const prefix = this.base.pathname.replace(/\/+$/, '')
    session.webRequest.onBeforeRequest((request, done) => {
      const url = new URL(request.url)
      if (this.stopped || request.method !== 'GET' || url.origin !== this.base.origin || url.username || url.password) {
        done({})
        return
      }
      // A same-document route transition may have removed the hint before a hard reload.
      if (request.resourceType === 'mainFrame' && request.webContentsId && this.documents.has(request.webContentsId) &&
          workspaceDocument(scopedPath(url, this.base)) && url.searchParams.get('bsNativeCookie') !== '1') {
        url.searchParams.set('bsNativeCookie', '1')
        done({ redirectURL: url.href })
      } else if (prefix && /^\/workspace\/assets\/[A-Za-z0-9_./-]+$/.test(url.pathname)) {
        url.pathname = prefix + url.pathname
        done({ redirectURL: url.href })
      } else done({})
    })
    session.webRequest.onBeforeSendHeaders((details, done) => {
      const url = new URL(details.url)
      const path = scopedPath(url, this.base)
      const doc = details.webContentsId === undefined ? undefined : this.documents.get(details.webContentsId)
      const api = path.replace(/^\/workspace\//, '/')
      const business = /^\/api\//.test(api)
      const headers = details.requestHeaders
      const assets = workspaceDocument(path)
      if (this.stopped || !path || details.resourceType === 'subFrame' || details.frame?.parent ||
          (details.resourceType === 'script' && !assets) ||
          (details.resourceType === 'mainFrame' && (!assets || url.searchParams.get('bsNativeCookie') !== '1')) ||
          /^\/apps(?:\/|$)/.test(path) || /^\/api\/v1\/auth\/(?:login|logout|logout-all|refresh|web-session)(?:\/|$)/.test(api)) {
        done({ cancel: true })
        return
      }
      if (business) {
        // Session.fetch in the main process has no renderer and is only usable once the first document is admitted.
        const admitted = doc?.stage === 'accepted' || ((!details.webContentsId || details.webContentsId < 0) && !details.frame &&
          [...this.documents.values()].some(page => page.stage === 'accepted'))
        const checking = doc?.stage === 'checking' && details.method === 'GET' && api === '/api/v1/auth/session'
        if (this.refreshing || !(admitted || checking) || !this.credential.native?.current()) {
          done({ cancel: true })
          return
        }
      } else {
        // Static assets, first navigation, signed objects and downloads never carry the host credential.
        for (const name of Object.keys(headers)) {
          if (/^(cookie|authorization)$/i.test(name)) delete headers[name]
        }
      }
      done({ requestHeaders: headers })
    })
  }

  admitted(contents: WebContents): boolean {
    return !this.stopped && !this.refreshing && this.documents.get(contents.id)?.stage === 'accepted'
  }

  attach(contents: WebContents): void {
    const id = contents.id
    let navigating = false
    const reset = () => {
      const previous = this.documents.get(id)
      clearTimeout(previous?.timer)
      previous?.finish()
      const page = newDocument(contents)
      page.timer = setTimeout(() => this.fail(), 30_000)
      this.documents.set(id, page)
    }
    reset()
    contents.on('did-start-navigation', (_event, _url, inPlace, main) => {
      if (!this.stopped && main && !inPlace) {
        navigating = true
        reset()
      }
    })
    contents.on('did-navigate', () => { navigating = false })
    contents.once('destroyed', () => {
      const page = this.documents.get(id)
      clearTimeout(page?.timer)
      page?.finish()
      this.documents.delete(id)
    })
    contents.on('ipc-message', (event, channel, input: unknown) => {
      const page = this.documents.get(id)
      if (this.stopped || navigating || !page || channel !== CHANNEL || event.senderFrame !== contents.mainFrame ||
          typeof input !== 'string' || input.length > 1024) return
      const url = new URL(contents.getURL() || 'about:blank')
      if (url.protocol !== 'https:' || !workspaceDocument(scopedPath(url, this.base))) return
      let message: unknown
      try { message = JSON.parse(input) } catch { return }
      if (!message || typeof message !== 'object') return
      const msg = message as Record<string, unknown>
      if (msg.type === 'ready' && page.stage === 'loading') {
        if (msg.v !== 1 || msg.build !== BUILD || url.searchParams.get('bsNativeCookie') !== '1') return this.fail()
        this.install([page])
        return
      }
      const native = this.credential.native
      if (this.refreshing || !native || msg.seq !== page.seq || !page.seq) return
      if (msg.type === 'identityReady' && page.stage === 'checking') {
        if (!native.current() || msg.session_id !== native.sid || msg.user_id !== native.userId ||
            msg.tenant_id !== native.tenantId || msg.refresh_mode !== 'native') return this.fail()
        clearTimeout(page.timer)
        page.stage = 'accepted'
        contents.send(CHANNEL, { type: 'sessionAccepted', seq: page.seq })
        page.retried = false
        page.finish()
        this.callbacks.accepted(contents)
      } else if ((page.stage === 'accepted' || page.stage === 'checking') && msg.type === 'refreshRequired') {
        if (page.retried) return this.fail()
        this.refreshing = true
        const rejected = this.credential
        void this.callbacks.refresh(rejected).then(fresh => {
          if (this.stopped || rejected !== this.credential) return
          if (fresh.cookie === rejected.cookie) return this.fail()
          for (const document of this.documents.values()) document.retried = true
          this.update(fresh)
        }).catch(() => this.fail()).finally(() => { this.refreshing = false })
      } else if (page.stage === 'accepted' && msg.type === 'logoutRequired' && !this.confirming) {
        this.confirming = true
        void this.callbacks.confirmLogout().then(async confirmed => {
          if (this.stopped || this.documents.get(id) !== page) return
          if (confirmed) await native.logout()
          else contents.send(CHANNEL, { type: 'sessionAccepted', seq: page.seq })
        }).catch(() => this.fail()).finally(() => { this.confirming = false })
      }
    })
  }

  private update(credential: EnterpriseWebSession): void {
    const current = this.credential.native
    const next = credential.native
    if (this.stopped || !next || next.sid !== current?.sid || next.userId !== current.userId ||
        next.tenantId !== current.tenantId || this.credential.base !== credential.base || !next.current()) {
      throw new Error('Enterprise session changed.')
    }
    if (this.credential === credential) return
    this.credential = credential
    this.install([...this.documents.values()].filter(page => page.stage !== 'loading'))
  }

  async synchronize(credential: EnterpriseWebSession): Promise<void> {
    this.update(credential)
    // A navigation can replace the awaited document before it is admitted.
    while (!this.stopped) {
      const waiting = [...this.documents.values()].filter(page => page.stage !== 'accepted')
      if (!waiting.length) return
      await Promise.all(waiting.map(page => page.accepted))
    }
    throw new Error('Enterprise workspace rejected.')
  }

  private install(pages: Document[]): void {
    if (!pages.length) return
    const credential = this.credential
    const native = credential.native!
    const seq = ++this.seq
    for (const page of pages) {
      if (page.stage === 'accepted') {
        Object.assign(page, newDocument(page.contents))
        page.timer = setTimeout(() => this.fail(), 30_000)
      }
      page.stage = 'installing'
      page.seq = seq
    }
    this.writing = this.writing.then(async () => {
      const valid = () => !this.stopped && credential === this.credential && native.current()
      if (!valid()) throw new Error('Enterprise session changed.')
      const options = { url: credential.base, path: '/', secure: true, sameSite: 'lax' as const, expirationDate: Math.floor(credential.expiresAt / 1000) }
      const expected = [
        { name: credential.cookieName, value: credential.cookie, httpOnly: true },
        { name: HINT, value: native.sid, httpOnly: false }
      ]
      for (const item of expected) {
        await this.session.cookies.set({ ...options, ...item })
        if (!valid()) throw new Error('Enterprise session changed.')
      }
      const actual = await this.session.cookies.get({ url: options.url })
      if (!valid() || !expected.every(item => {
        const matches = actual.filter(cookie => cookie.name === item.name)
        const stored = matches[0]
        return matches.length === 1 && stored?.value === item.value && stored.httpOnly === item.httpOnly &&
          stored.path === '/' && stored.secure && stored.domain === this.base.hostname && stored.hostOnly &&
          stored.sameSite === 'lax' && !!stored.expirationDate && stored.expirationDate <= options.expirationDate
      })) throw new Error('Enterprise cookie not installed.')
      for (const page of pages) {
        if (page.seq !== seq || page.contents.isDestroyed() || this.documents.get(page.contents.id) !== page) continue
        page.stage = 'checking'
        page.contents.send(CHANNEL, { type: 'sessionUpdated', seq })
      }
    }).catch(() => { if (this.credential === credential) this.fail() })
  }

  private fail(): void {
    if (!this.stopped) this.callbacks.fail()
  }

  dispose(): Promise<void> {
    this.stopped = true
    for (const page of this.documents.values()) {
      clearTimeout(page.timer)
      if (page.seq && !page.contents.isDestroyed()) page.contents.send(CHANNEL, { type: 'sessionInvalidated', seq: page.seq })
      page.finish()
    }
    this.documents.clear()
    return this.writing.then(() => this.session.clearStorageData()).then(() => this.session.closeAllConnections())
  }
}
