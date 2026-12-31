import { BrowserWindow, shell, type Session } from 'electron'
import { resolveEnterpriseUrl } from 'dsh-desktop-enterprise/deep-link'
import { externalSession, resolveExternalTarget, webTarget } from './sidebar-workspace'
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
    const slug = path.slice(apps.pathname.length).split('/')[0]
    if (!slug || !/^[a-z0-9][a-z0-9-]{0,63}$/u.test(slug)) return
    return new URL(slug, apps)
  } catch {
    return undefined
  }
}

// The app center opens an authenticated resolver path, never an external URL supplied by the renderer.
function externalAppId(source: string, url: string, base: string): string | undefined {
  try {
    const apps = resolveEnterpriseUrl('/workspace/apps', base)
    const page = resolveEnterpriseUrl(source, base)
    if (page.pathname !== apps.pathname && !page.pathname.startsWith(apps.pathname + '/')) return
    const target = resolveEnterpriseUrl(url, base)
    const prefix = resolveEnterpriseUrl('/workspace/external-apps/', base)
    if (target.search || target.hash || !target.pathname.startsWith(prefix.pathname)) return
    return /^([a-zA-Z0-9_-]+)\/open$/u.exec(target.pathname.slice(prefix.pathname.length))?.[1]
  } catch { return undefined }
}

export class HostedAppWindows {
  private readonly windows = new Set<BrowserWindow>()

  constructor(private readonly note: (line: string) => void) {}

  private external(url: string): void {
    if (/^https?:\/\//u.test(url)) void shell.openExternal(url).catch(() => this.note('[enterprise-chat] external_link_failed'))
  }

  open(source: string, url: string, base: string, session: Session, owner: BrowserWindow, appearance?: Pick<EnterpriseChatPresentation, 'theme' | 'locale'>): void {
    const root = appRoot(source, url, base)
    const externalId = root ? undefined : externalAppId(source, url, base)
    if (!root && !externalId) return this.external(url)

    // Do not inherit the workspace preload or an opener reference.
    const { width, height } = owner.getBounds()
    const child = new BrowserWindow({
      width, height, autoHideMenuBar: true,
      webPreferences: { session: externalId ? externalSession() : session, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true }
    })
    this.windows.add(child)
    const controller = new AbortController()
    child.once('closed', () => {
      controller.abort()
      this.windows.delete(child)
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
        const target = externalId
          ? (await resolveExternalTarget(session, base, externalId, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]))).href
          : url
        if (!controller.signal.aborted && !child.isDestroyed()) await child.loadURL(target)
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
      try {
        if (root) resolveEnterpriseUrl(destination, root.href)
        else webTarget(destination)
      }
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
      if (root) this.external(url)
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
