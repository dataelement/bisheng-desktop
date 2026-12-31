import { randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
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
  const host = hostname.toLowerCase().replace(/^\[|\]$/gu, '').replace(/\.$/u, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '::1' || host === '0.0.0.0') return true
  if (host.includes(':')) {
    const mapped = ipv4MappedAddress(host)
    if (mapped) return isLocalOrPrivateHost(mapped)
    return host === '::' || host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:') || host.startsWith('ff')
  }
  const parts = host.split('.')
  if (parts.length !== 4 || parts.some(part => !/^\d+$/u.test(part))) return false
  const first = Number(parts[0])
  const second = Number(parts[1])
  const third = Number(parts[2])
  return first === 0 || first === 10 || first === 127 || (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168) ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 192 && second === 0 && (third === 0 || third === 2)) ||
    (first === 198 && second >= 18 && second <= 19) || (first === 198 && second === 51 && third === 100) ||
    (first === 203 && second === 0 && third === 113) || first >= 224
}

function ipv4MappedAddress(value: string): string | undefined {
  const sections = value.split('::')
  if (sections.length > 2) return
  const parse = (part: string): number[] | undefined => {
    if (!part) return []
    const groups: number[] = []
    for (const item of part.split(':')) {
      if (/\./u.test(item)) {
        const octets = item.split('.').map(Number)
        const [a, b, c, d] = octets
        if (a === undefined || b === undefined || c === undefined || d === undefined || octets.some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) return
        groups.push((a << 8) | b, (c << 8) | d)
      } else {
        if (!/^[0-9a-f]{1,4}$/u.test(item)) return
        groups.push(Number.parseInt(item, 16))
      }
    }
    return groups
  }
  const left = parse(sections[0] ?? '')
  const right = parse(sections[1] ?? '')
  if (!left || !right) return
  const groups = [...left, ...Array(8 - left.length - right.length).fill(0), ...right]
  if (groups.length !== 8 || groups.slice(0, 5).some(group => group !== 0) || groups[5] !== 0xffff) return
  if (groups[6] === undefined || groups[7] === undefined) return
  return [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255].join('.')
}

function isPublicAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return !isLocalOrPrivateHost(address)
  if (family !== 6) return false
  const normalized = address.toLowerCase()
  if (normalized.startsWith('::ffff:') || isLocalOrPrivateHost(normalized)) return false
  if (normalized.startsWith('2001:db8:') || normalized.startsWith('2002:') || normalized.startsWith('2001:0000:')) return false
  const first = Number.parseInt(normalized.split(':')[0] || '0', 16)
  return first >= 0x2000 && first <= 0x3fff
}

function externalTarget(value: string): URL | undefined {
  const target = webTarget(value)
  return target && !isLocalOrPrivateHost(target.hostname) ? target : undefined
}

async function externalRequestAllowed(value: string, browserSession: Session): Promise<boolean> {
  if (value === 'about:blank' || value.startsWith('data:')) return true
  if (value.startsWith('blob:')) {
    try { return externalRequestAllowed(value.slice('blob:'.length), browserSession) }
    catch { return false }
  }
  try {
    const target = new URL(value)
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(target.protocol) || target.username || target.password || isLocalOrPrivateHost(target.hostname)) return false
    const expectedPort = ['https:', 'wss:'].includes(target.protocol) ? '443' : '80'
    if ((target.port || expectedPort) !== expectedPort) return false
    const resolution = browserSession.resolveHost(target.hostname)
    let timer: NodeJS.Timeout | undefined
    try {
      const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('External host resolution timed out')), 2_000) })
      const resolved = await Promise.race([resolution, timeout])
      return resolved.endpoints.length > 0 && resolved.endpoints.every(endpoint => isPublicAddress(endpoint.address))
    } finally {
      if (timer) clearTimeout(timer)
    }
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
  isolated.setDevicePermissionHandler(() => false)
  isolated.setDisplayMediaRequestHandler((_request, callback) => callback(null))
  isolated.on('will-download', event => event.preventDefault())
  isolated.webRequest.onBeforeRequest((details, callback) => {
    void externalRequestAllowed(details.url, isolated).then(allowed => callback({ cancel: !allowed }), () => callback({ cancel: true }))
  })
  return isolated
}

// Run the authenticated launch page without ever loading the external site in
// the account partition. Support both HTTP redirects and JS location changes.
function resolveLaunch(url: string, base: string, account: Session, child: BrowserWindow): Promise<string> {
  const relay = new WebContentsView({ webPreferences: {
    session: account, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true
  } })
  const contents = relay.webContents
  let cleanup: () => void = () => {}
  return new Promise<string>((resolve, reject) => {
    let settled = false
    let loaded = false
    const launchOrigin = new URL(url).origin
    const finish = (action: () => void): void => {
      if (settled) return
      settled = true
      action()
    }
    const cancel = (): void => finish(() => reject(Object.assign(new Error('External app launch interrupted'), { code: 'ERR_EXTERNAL_APP_CANCELLED' })))
    const timer = setTimeout(() => finish(() => reject(Object.assign(new Error(loaded ? 'External app returned no launch destination' : 'External app launch timed out'), { code: loaded ? 'ERR_EXTERNAL_APP_UNEXPECTED_RESPONSE' : 'ERR_EXTERNAL_APP_TIMEOUT' }))), 20000)
    const forward = (destination: string): void => {
      const target = externalTarget(destination)
      if (target) finish(() => resolve(target.href))
      else cancel()
    }
    const navigate = (event: Electron.Event, destination: string): void => {
      let parsed: URL
      try { parsed = new URL(destination) } catch { event.preventDefault(); return cancel() }
      if (parsed.origin === launchOrigin) {
        try {
          const configured = new URL(base)
          const prefix = configured.pathname.replace(/\/+$/u, '')
          const relative = parsed.pathname === prefix ? '/' : parsed.pathname.startsWith(prefix + '/') ? parsed.pathname.slice(prefix.length) : undefined
          if (relative === undefined) throw new Error('External launch left the enterprise base path')
          resolveEnterpriseUrl(relative + parsed.search + parsed.hash, base)
        } catch {
          event.preventDefault()
          cancel()
        }
        return
      }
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
      loaded = true
    })
    contents.setWindowOpenHandler(({ url, postBody }) => {
      if (url === 'about:blank') return { action: 'deny' }
      if (postBody) {
        cancel()
        return { action: 'deny' }
      }
      const target = externalTarget(url)
      if (!target || target.origin === launchOrigin) return { action: 'deny' }
      forward(target.href)
      return { action: 'deny' }
    })
    child.once('closed', cancel)
    contents.once('render-process-gone', cancel)
    contents.once('destroyed', cancel)
    const download = (event: Electron.Event, _item: Electron.DownloadItem, webContents: Electron.WebContents): void => {
      if (webContents !== contents) return
      event.preventDefault()
      cancel()
    }
    account.on('will-download', download)
    void contents.loadURL(url).catch(error => {
      if (error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED') return
      finish(() => reject(Object.assign(new Error('External app launch failed'), { code: 'ERR_EXTERNAL_APP_LOAD_FAILED' })))
    })
    cleanup = () => {
      clearTimeout(timer)
      account.off('will-download', download)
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

  private configureExternalChild(child: BrowserWindow, browserSession: Session, identityKey: string, appearance?: Pick<EnterpriseChatPresentation, 'theme' | 'locale'>, owner?: BrowserWindow): void {
    const guard = (event: Electron.Event, destination: string, mainFrame = true): void => {
      if (mainFrame) {
        if (destination !== 'about:blank' && !externalTarget(destination)) event.preventDefault()
      } else if (!sameOriginFrame(destination, child.webContents.getURL())) {
        event.preventDefault()
      }
    }
    child.webContents.on('will-navigate', (event, destination) => guard(event, destination))
    child.webContents.on('will-frame-navigate', details => guard(details, details.url, details.isMainFrame))
    child.webContents.on('will-redirect', (event, destination, _inPlace, mainFrame = true) => guard(event, destination, mainFrame))
    child.webContents.on('will-attach-webview', event => event.preventDefault())
    child.webContents.on('login', (event, _details, _authInfo, callback) => { event.preventDefault(); callback() })
    const popupOptions = {
      session: browserSession,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true
    }
    child.webContents.on('did-create-window', (popup, details) => {
      if (details.url !== 'about:blank' && !externalTarget(details.url) || popup.webContents.session !== browserSession) {
        if (!popup.isDestroyed()) popup.destroy()
        return
      }
      this.windows.add(popup)
      let childClosed: (() => void) | undefined
      let ownerClosed: (() => void) | undefined
      const detachCloseListeners = (): void => {
        if (childClosed) child.off('closed', childClosed)
        if (owner && ownerClosed) owner.off('closed', ownerClosed)
      }
      popup.once('closed', () => {
        this.windows.delete(popup)
        detachCloseListeners()
      })
      childClosed = () => {
        if (!popup.isDestroyed()) popup.destroy()
        detachCloseListeners()
      }
      child.once('closed', childClosed)
      if (owner && owner !== popup) {
        ownerClosed = () => {
          if (!popup.isDestroyed()) popup.destroy()
          detachCloseListeners()
        }
        owner.once('closed', ownerClosed)
      }
      this.configureExternalChild(popup, browserSession, identityKey, appearance, child)
    })
    child.webContents.setWindowOpenHandler(({ url }) => {
      if (url !== 'about:blank' && !externalTarget(url)) this.note('[enterprise-chat] external_popup_blocked')
      return url === 'about:blank' || externalTarget(url)
        ? { action: 'allow', overrideBrowserWindowOptions: { webPreferences: popupOptions } }
        : { action: 'deny' }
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
        const destination = root === 'external' ? await resolveLaunch(url, base, enterpriseSession, child) : url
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
    if (root === 'external') this.configureExternalChild(child, browserSession, identityKey, appearance, owner)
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
