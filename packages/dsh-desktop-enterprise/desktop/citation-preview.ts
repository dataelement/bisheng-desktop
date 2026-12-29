import { resolveEnterpriseUrl } from 'dsh-desktop-enterprise/deep-link'
import { BrowserWindow, type Session } from 'electron'

export function assertCitationTicket(ticket: unknown): asserts ticket is string {
  if (typeof ticket !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(ticket)) throw new Error('Invalid citation ticket.')
}

/** One short-lived, cookie-authenticated viewer. It never acquires the desktop preload. */
export class CitationPreviewWindow {
  private current?: BrowserWindow

  close(): void {
    const window = this.current
    this.current = undefined
    if (window && !window.isDestroyed()) window.destroy()
  }

  async open(ticket: unknown, parent: BrowserWindow, session: Session, base: string): Promise<void> {
    assertCitationTicket(ticket)
    const url = resolveEnterpriseUrl('/workspace/knowledge/work-citation', base)
    url.hash = 'ticket=' + ticket
    this.close()
    const window = new BrowserWindow({
      parent, width: 1000, height: 800, show: false,
      webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true }
    })
    this.current = window
    const contents = window.webContents
    const prevent = (event: Electron.Event): void => event.preventDefault()
    const blockDownload = (event: Electron.Event, _item: Electron.DownloadItem, source: Electron.WebContents): void => {
      if (source === contents) event.preventDefault()
    }
    window.once('closed', () => {
      session.removeListener('will-download', blockDownload)
      if (this.current === window) this.current = undefined
    })
    session.on('will-download', blockDownload)
    window.removeMenu()
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', prevent)
    contents.on('will-redirect', prevent)
    contents.on('will-attach-webview', prevent)
    contents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault()
        window.destroy()
      }
    })
    try {
      await window.loadURL(url.href)
      if (this.current === window) window.show()
    } catch {
      if (this.current !== window) return
      this.close()
      // Electron errors can include the complete initial URL, including the one-use ticket.
      throw new Error('Citation preview unavailable.')
    }
  }
}
