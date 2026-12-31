import { randomUUID } from 'node:crypto'
import { BrowserWindow, session, shell, WebContentsView, type Session } from 'electron'
import { resolveEnterpriseUrl } from 'dsh-desktop-enterprise/deep-link'
import { hostedAppErrorPage, RETRY_LINK } from './hosted-app-error'
import type { EnterpriseChatPresentation } from './shared/enterprise-chat-view'

function webTarget(value: string): URL | undefined {
  if (!/^https?:\/\//iu.test(value)) return
  try {
    const url = new URL(value)
    if (!url.username && !url.password) return url
  } catch { return undefined }
}

function sameOriginFrame(value: string, current: string | undefined): boolean {
  if (!current || value === 'about:blank') return current !== undefined
  try {
    const target = new URL(value)
    const parent = new URL(current)
    if (target.protocol === 'blob:') return target.origin === parent.origin
    if (!['http:', 'https:'].includes(target.protocol)) return false
    return target.origin === parent.origin
  } catch { return false }
}

function isLocalOrPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/gu, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '::1' || host === '0.0.0.0') return true
  if (host.includes(':')) return host === '::1' || host.startsWith('::ffff:') || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')
  const parts = host.split('.')
  if (parts.length !== 4 || parts.some(part => !/^\d+$/u.test(part))) return false
  const first = Number(parts[0])
  const second = Number(parts[1])
  return first === 10 || first === 127 || (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168)
}

function externalTarget(value: string): URL | undefined {
  const target = webTarget(value)
  return target && !isLocalOrPrivateHost(target.hostname) ? target : undefined
}

function externalRequestAllowed(value: string): boolean {
  if (value === 'about:blank' || value.startsWith('data:') || value.startsWith('blob:')) return true
  if (externalTarget(value) !== undefined) return true
  try {
    const target = new URL(value)
    return (target.protocol === 'ws:' || target.protocol === 'wss:') && !target.username && !target.password && !isLocalOrPrivateHost(target.hostname)
  } catch { return false }
}

// The workspace supplies a URL, not a card type. Never grant a cross-origin
// launch the enterprise session, even if its path resembles a hosted app.
function appTarget(source: string, target: URL, base: string): 'external' | URL | undefined {
  try {
    const module = resolveEnterpriseUrl('/workspace/apps', base)
    const page = resolveEnterpriseUrl(source, base)
    if (page.pathname !== module.pathname && !page.pathname.startsWith(module.pathname + '/')) return
    if (target.origin !== module.origin) return
    const external = resolveEnterpriseUrl('/workspace/external-apps/', base)
    if (target.pathname.startsWith(external.pathname) &&
        /^[a-zA-Z0-9_-]+\/open\/?$/u.test(target.pathname.slice(external.pathname.length))) return 'external'
    const apps = resolveEnterpriseUrl('/apps/', base)
    if (!target.pathname.startsWith(apps.pathname)) return
    const slug = target.pathname.slice(apps.pathname.length).split('/')[0]
    if (!slug || !/^[a-z0-9][a-z0-9-]{0,63}$/u.test(slug)) return
    return new URL(slug, apps)
  } catch {
    return undefined
  }
}

function externalSession(): Session {
  const isolated = session.fromPartition(`external-app-${randomUUID()}`)
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  isolated.setPermissionCheckHandler(() => false)
  const optional = isolated as Session & {
    setDevicePermissionHandler?: (handler: () => boolean) => void
    setDisplayMediaRequestHandler?: (handler: (request: unknown, callback: (streams: object) => void) => void) => void
    on?: (event: string, listener: (...args: unknown[]) => void) => Session
  }
  optional.setDevicePermissionHandler?.(() => false)
  optional.setDisplayMediaRequestHandler?.((_request, callback) => callback({}))
  const webRequest = isolated.webRequest as unknown as {
    onBeforeRequest?: (listener: (details: { url: string }, callback: (result: { cancel: boolean }) => void) => void) => void
  }
  webRequest.onBeforeRequest?.((details, callback) => {
    callback({ cancel: !externalRequestAllowed(details.url) })
  })
  optional.on?.('will-download', (event: unknown) => {
    const downloadable = event as { preventDefault?: () => void }
    downloadable.preventDefault?.()
  })
  return isolated
}

// Run the authenticated launch page without ever loading the external site in
// the account partition. Support both HTTP redirects and JS location changes.
function resolveLaunch(url: string, account: Session, child: BrowserWindow): Promise<string> {
  const relay = new WebContentsView({ webPreferences: {
    session: account, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true
  } })
  const contents = relay.webContents
  let cleanup: () => void = () => {}
  return new Promise<string>((resolve, reject) => {
    let settled = false
    let graceTimer: NodeJS.Timeout | undefined
    const finish = (action: () => void): void => {
      if (settled) return
      settled = true
      action()
    }
    const cancel = (): void => finish(() => reject(Object.assign(new Error('External app launch interrupted'), { code: 'ERR_EXTERNAL_APP_CANCELLED' })))
    const timer = setTimeout(() => finish(() => reject(Object.assign(new Error('External app launch timed out'), { code: 'ERR_EXTERNAL_APP_TIMEOUT' }))), 20000)
    const forward = (destination: string): void => {
      const target = externalTarget(destination)
      if (target) finish(() => resolve(target.href))
      else cancel()
    }
    const navigate = (event: Electron.Event, destination: string): void => {
      event.preventDefault()
      forward(destination)
    }
    contents.on('will-navigate', navigate)
    contents.on('will-frame-navigate', details => {
      if (details.isMainFrame) navigate(details, details.url)
      else if (!sameOriginFrame(details.url, contents.getURL())) details.preventDefault()
    })
    contents.on('will-redirect', (event, destination, _inPlace, mainFrame) => {
      if (mainFrame) navigate(event, destination)
      else event.preventDefault()
    })
    contents.on('will-attach-webview', event => event.preventDefault())
    contents.on('did-finish-load', () => {
      const current = contents.getURL()
      if (current && current !== url && externalTarget(current)) { forward(current); return }
      graceTimer = setTimeout(() => finish(() => reject(Object.assign(new Error('External app returned no launch destination'), { code: 'ERR_EXTERNAL_APP_UNEXPECTED_RESPONSE' }))), 250)
    })
    contents.setWindowOpenHandler(({ url }) => {
      forward(url)
      return { action: 'deny' }
    })
    child.once('closed', cancel)
    contents.once('render-process-gone', cancel)
    contents.once('destroyed', cancel)
    void contents.loadURL(url).catch(() => finish(() => reject(Object.assign(new Error('External app launch failed'), { code: 'ERR_EXTERNAL_APP_LOAD_FAILED' }))))
    cleanup = () => {
      clearTimeout(timer)
      if (graceTimer) clearTimeout(graceTimer)
      child.off('closed', cancel)
      if (!contents.isDestroyed()) contents.close()
    }
  }).finally(() => cleanup())
}

export class HostedAppWindows {
  private readonly windows = new Set<BrowserWindow>()
  private externalLease?: { identityKey: string; session: Session }

  constructor(private readonly note: (line: string) => void) {}

  private external(url: string): void {
    if (externalTarget(url)) void shell.openExternal(url).catch(() => this.note('[enterprise-chat] external_link_failed'))
  }

  private externalFor(identityKey: string): Session {
    if (this.externalLease?.identityKey === identityKey) return this.externalLease.session
    if (this.externalLease) this.clear()
    const isolated = externalSession()
    this.externalLease = { identityKey, session: isolated }
    return isolated
  }

  private configureExternalChild(child: BrowserWindow, browserSession: Session, identityKey: string, appearance?: Pick<EnterpriseChatPresentation, 'theme' | 'locale'>): void {
    const guard = (event: Electron.Event, destination: string, mainFrame = true): void => {
      if (mainFrame) {
        if (!externalTarget(destination)) event.preventDefault()
      } else if (!sameOriginFrame(destination, child.webContents.getURL())) {
        event.preventDefault()
      }
    }
    child.webContents.on('will-navigate', (event, destination) => guard(event, destination))
    child.webContents.on('will-frame-navigate', details => guard(details, details.url, details.isMainFrame))
    child.webContents.on('will-redirect', (event, destination, _inPlace, mainFrame = true) => guard(event, destination, mainFrame))
    child.webContents.on('will-attach-webview', event => event.preventDefault())
    child.webContents.on('login', (event, _details, _authInfo, callback) => { event.preventDefault(); callback() })
    child.webContents.setWindowOpenHandler(({ url }) => {
      if (externalTarget(url)) this.openExternalPopup(url, child, browserSession, identityKey, appearance)
      else this.note('[enterprise-chat] external_popup_blocked')
      return { action: 'deny' }
    })
  }

  private openExternalPopup(url: string, owner: BrowserWindow, browserSession: Session, identityKey: string, appearance?: Pick<EnterpriseChatPresentation, 'theme' | 'locale'>): void {
    const { width, height } = owner.getBounds()
    const child = new BrowserWindow({
      width, height, autoHideMenuBar: true,
      webPreferences: { session: browserSession, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true }
    })
    this.windows.add(child)
    child.once('closed', () => this.windows.delete(child))
    this.configureExternalChild(child, browserSession, identityKey, appearance)
    void child.loadURL(url).catch(() => {
      if (!child.isDestroyed()) this.note('[enterprise-chat] external_popup_load_failed')
    })
  }

  open(source: string, url: string, base: string, enterpriseSession: Session, owner: BrowserWindow, appearance?: Pick<EnterpriseChatPresentation, 'theme' | 'locale'>, identityKey = 'default'): void {
    const target = webTarget(url)
    if (!target) return
    const root = appTarget(source, target, base)
    if (!root) return this.external(url)

    // Do not inherit the workspace preload or an opener reference.
    const browserSession = root === 'external' ? this.externalFor(identityKey) : enterpriseSession
    const { width, height } = owner.getBounds()
    const child = new BrowserWindow({
      width, height, autoHideMenuBar: true,
      webPreferences: { session: browserSession, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true }
    })
    this.windows.add(child)
    child.once('closed', () => this.windows.delete(child))
    // The application's Close Page menu command only targets the main workspace.
    const isMac = process.platform === 'darwin'
    child.webContents.on('before-input-event', (event, input) => {
      const closeModifier = isMac ? input.meta && !input.control : input.control && !input.meta
      if (input.type !== 'keyDown' || !closeModifier || input.alt || input.shift || input.key.toLowerCase() !== 'w') return
      event.preventDefault()
      if (!input.isAutoRepeat) child.close()
    })
    let errorPage: string | undefined
    const load = async (): Promise<void> => {
      try {
        const destination = root === 'external' ? await resolveLaunch(url, enterpriseSession, child) : url
        if (!child.isDestroyed()) await child.loadURL(destination)
      } catch (error) {
        // Do not replace a newer navigation with the error page.
        if (child.isDestroyed() || (error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED')) return
        this.note('[enterprise-chat] hosted_app_load_failed')
        const code = error instanceof Error && 'code' in error ? String(error.code) : ''
        const kind = code === 'ERR_EXTERNAL_APP_TIMEOUT' ? 'timeout' : code === 'ERR_EXTERNAL_APP_UNEXPECTED_RESPONSE' ? 'unexpected' : 'load'
        errorPage = hostedAppErrorPage(appearance, kind)
        try {
          await child.loadURL(errorPage)
        } catch {
          if (!child.isDestroyed()) this.note('[enterprise-chat] hosted_app_error_page_failed')
        }
      }
    }
    child.webContents.on('will-navigate', (event, destination) => {
      if (destination === RETRY_LINK && errorPage && child.webContents.getURL() === errorPage) {
        event.preventDefault()
        errorPage = undefined
        setImmediate(() => { if (!child.isDestroyed()) void load() })
        return
      }
      if (root === 'external') return
      try { resolveEnterpriseUrl(destination, root.href) } catch { event.preventDefault() }
    })
    if (root === 'external') this.configureExternalChild(child, browserSession, identityKey, appearance)
    else {
      child.webContents.on('will-redirect', (event, destination) => {
        try { resolveEnterpriseUrl(destination, root.href) } catch { event.preventDefault() }
      })
      child.webContents.setWindowOpenHandler(({ url }) => { this.external(url); return { action: 'deny' } })
    }
    void load()
  }

  get hasOpenWindows(): boolean { return this.windows.size > 0 }

  clear(): void {
    for (const child of this.windows) if (!child.isDestroyed()) child.destroy()
    this.windows.clear()
    const external = this.externalLease
    this.externalLease = undefined
    if (external) void Promise.all([external.session.clearStorageData(), external.session.closeAllConnections()])
      .catch(() => this.note('[enterprise-chat] external_app_cleanup_failed'))
  }
}
