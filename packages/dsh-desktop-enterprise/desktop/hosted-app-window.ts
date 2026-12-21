import { BrowserWindow, shell, type Session } from 'electron'
import { resolveEnterpriseUrl } from 'dsh-desktop-enterprise/deep-link'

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

export class HostedAppWindows {
  private readonly windows = new Set<BrowserWindow>()

  constructor(private readonly note: (line: string) => void) {}

  private external(url: string): void {
    if (/^https?:\/\//u.test(url)) void shell.openExternal(url).catch(() => this.note('[enterprise-chat] external_link_failed'))
  }

  open(source: string, url: string, base: string, session: Session, owner: BrowserWindow): void {
    const root = appRoot(source, url, base)
    if (!root) return this.external(url)

    // Do not inherit the workspace preload or an opener reference.
    const { width, height } = owner.getBounds()
    const child = new BrowserWindow({
      width, height, autoHideMenuBar: true,
      webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true }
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
    const guard = (event: Electron.Event, destination: string): void => {
      try { resolveEnterpriseUrl(destination, root.href) }
      catch { event.preventDefault() }
    }
    child.webContents.on('will-navigate', guard)
    child.webContents.on('will-redirect', guard)
    child.webContents.setWindowOpenHandler(({ url }) => {
      this.external(url)
      return { action: 'deny' }
    })
    void child.loadURL(url).catch(() => {
      if (child.isDestroyed()) return
      this.note('[enterprise-chat] hosted_app_load_failed')
      child.destroy()
    })
  }

  clear(): void {
    for (const child of this.windows) if (!child.isDestroyed()) child.destroy()
    this.windows.clear()
  }
}
