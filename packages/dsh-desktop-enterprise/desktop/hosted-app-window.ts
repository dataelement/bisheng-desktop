import { BrowserWindow, shell, session as electronSession, type Session } from 'electron'
import { randomUUID } from 'node:crypto'
import { restrictHostedSession } from './native-workspace'
import type { EnterpriseWebSession } from './web-session'
import { resolveEnterpriseUrl } from 'dsh-desktop-enterprise/deep-link'
import { hostedAppErrorPage, RETRY_LINK } from './hosted-app-error'
import type { EnterpriseChatPresentation } from './shared/enterprise-chat-view'

// Only the Apps module can launch a hosted site with this account's cookies.
function appRoot(source: string, target: string, base: string): URL | undefined {
  try {
    const module = resolveEnterpriseUrl('/workspace/apps', base)
    const page = resolveEnterpriseUrl(source, base)
    if (page.pathname !== module.pathname && !page.pathname.startsWith(module.pathname + '/')) return
    const apps = resolveEnterpriseUrl('/apps/', base)
    const path = resolveEnterpriseUrl(target, base).pathname
    if (!path.startsWith(apps.pathname)) return
    const [slug, preview] = path.slice(apps.pathname.length).split('/')
    if (slug === 'preview') {
      if (!preview || !/^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/u.test(preview)) return
      return new URL('preview/' + preview, apps)
    }
    if (!slug || !/^[a-z0-9][a-z0-9-]{0,63}$/u.test(slug)) return
    return new URL(slug, apps)
  } catch {
    return undefined
  }
}

export class HostedAppWindows {
  private readonly windows = new Set<BrowserWindow>()

  constructor(private readonly note: (line: string) => void) {}

  private external(url: string): void {
    if (/^https?:\/\//u.test(url)) void shell.openExternal(url).catch(() => this.note('[enterprise-chat] external_link_failed'))
  }

  open(source: string, url: string, base: string, session: Session, owner: BrowserWindow, appearance?: Pick<EnterpriseChatPresentation, 'theme' | 'locale'>, native?: () => EnterpriseWebSession | undefined): void {
    const root = appRoot(source, url, base)
    if (!root) return this.external(url)

    if (native) {
      session = electronSession.fromPartition('enterprise-hosted-' + randomUUID())
      restrictHostedSession(session, root, native)
    }
    // Do not inherit the workspace preload or an opener reference.
    const { width, height } = owner.getBounds()
    const child = new BrowserWindow({
      width, height, autoHideMenuBar: true,
      webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true }
    })
    this.windows.add(child)
    child.once('closed', () => {
      this.windows.delete(child)
      if (native) void session.clearStorageData().then(() => session.closeAllConnections()).catch(() => this.note('[enterprise-chat] hosted_cleanup_failed'))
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
        await child.loadURL(url)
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
