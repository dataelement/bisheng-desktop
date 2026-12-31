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
  return isolated
}

// Run the authenticated launch page without ever loading the external site in
// the account partition. Support both HTTP redirects and JS location changes.
function resolveLaunch(url: string, account: Session, child: BrowserWindow): Promise<string> {
  const relay = new WebContentsView({ webPreferences: {
    session: account, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true
  } })
  const contents = relay.webContents
  let cleanup: () => void
  return new Promise<string>((resolve, reject) => {
    const cancel = (): void => reject(new Error('External app launch interrupted'))
    const timer = setTimeout(cancel, 20000)
    const forward = (destination: string): void => {
      if (webTarget(destination)) resolve(destination)
      else cancel()
    }
    const navigate = (event: Electron.Event, destination: string): void => {
      event.preventDefault()
      forward(destination)
    }
    contents.on('will-navigate', navigate)
    contents.on('will-redirect', (event, destination, _inPlace, mainFrame) => {
      if (mainFrame) navigate(event, destination)
    })
    contents.setWindowOpenHandler(({ url }) => {
      forward(url)
      return { action: 'deny' }
    })
    child.once('closed', cancel)
    contents.once('render-process-gone', cancel)
    contents.once('destroyed', cancel)
    void contents.loadURL(url).catch(cancel)
    cleanup = () => {
      clearTimeout(timer)
      child.off('closed', cancel)
      if (!contents.isDestroyed()) contents.close()
    }
  }).finally(() => cleanup())
}

export class HostedAppWindows {
  private readonly windows = new Set<BrowserWindow>()

  constructor(private readonly note: (line: string) => void) {}

  private external(url: string): void {
    if (webTarget(url)) void shell.openExternal(url).catch(() => this.note('[enterprise-chat] external_link_failed'))
  }

  open(source: string, url: string, base: string, enterpriseSession: Session, owner: BrowserWindow, appearance?: Pick<EnterpriseChatPresentation, 'theme' | 'locale'>): void {
    const target = webTarget(url)
    if (!target) return
    const root = appTarget(source, target, base)
    if (!root) return this.external(url)

    // Do not inherit the workspace preload or an opener reference.
    const browserSession = root === 'external' ? externalSession() : enterpriseSession
    const { width, height } = owner.getBounds()
    const child = new BrowserWindow({
      width, height, autoHideMenuBar: true,
      webPreferences: { session: browserSession, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true }
    })
    this.windows.add(child)
    child.once('closed', () => {
      this.windows.delete(child)
      if (root === 'external') {
        void Promise.all([browserSession.clearStorageData(), browserSession.closeAllConnections()])
          .catch(() => this.note('[enterprise-chat] external_app_cleanup_failed'))
      }
    })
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
        errorPage = hostedAppErrorPage(appearance)
        try {
          await child.loadURL(errorPage)
        } catch {
          if (!child.isDestroyed()) this.note('[enterprise-chat] hosted_app_error_page_failed')
        }
      }
    }
    const guard = (event: Electron.Event, destination: string): void => {
      if (root === 'external') {
        // Allow web login redirects, but never launch local or custom protocols.
        if (!webTarget(destination)) event.preventDefault()
        return
      }
      try { resolveEnterpriseUrl(destination, root.href) }
      catch { event.preventDefault() }
    }
    child.webContents.on('will-navigate', (event, destination) => {
      if (destination !== RETRY_LINK || !errorPage || child.webContents.getURL() !== errorPage) return guard(event, destination)
      event.preventDefault()
      errorPage = undefined
      setImmediate(() => { if (!child.isDestroyed()) void load() })
    })
    child.webContents.on('will-redirect', guard)
    child.webContents.setWindowOpenHandler(({ url }) => {
      this.external(url)
      return { action: 'deny' }
    })
    void load()
  }

  get hasOpenWindows(): boolean { return this.windows.size > 0 }

  clear(): void {
    for (const child of this.windows) if (!child.isDestroyed()) child.destroy()
    this.windows.clear()
  }
}
