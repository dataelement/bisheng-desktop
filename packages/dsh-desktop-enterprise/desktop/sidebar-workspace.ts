import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, session, shell, WebContentsView, type Session, type BrowserWindow } from 'electron'
import { resolveEnterpriseUrl } from 'dsh-desktop-enterprise/deep-link'
import type { EnterpriseNavigationEntry } from './shared/enterprise-chat-view'

/** The web session is memory-only. Keep just the layout, outside its cookies. */
export async function sidebarLayout(base: string, scope: string, value?: unknown): Promise<string | null> {
  const directory = join(app.getPath('userData'), 'enterprise-sidebar')
  const key = createHash('sha256').update(JSON.stringify([base, scope])).digest('hex')
  const path = join(directory, key + '.json')
  if (value === undefined) {
    try { return await readFile(path, 'utf8') }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }
  if (value === null) {
    await rm(path, { force: true })
    return null
  }
  if (typeof value !== 'string' || value.length > 1024 * 1024 || !JSON.parse(value)) throw new Error('Invalid sidebar layout')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = path + '.' + randomUUID()
  await writeFile(temporary, value, { mode: 0o600, flag: 'wx' })
  try { await rename(temporary, path) }
  finally { await rm(temporary, { force: true }) }
  return null
}

export function webTarget(url: string): URL {
  const parsed = new URL(url)
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('Invalid application URL')
  return parsed
}
class Denied extends Error {}

// Alpha4 returns HTTP 200 even for some authorization and app lifecycle errors.
// Missing or unknown responses must also stop the launch, without claiming access was revoked.
const deniedCodes = new Set([401, 403, 404, 10604, 10609, 10611, 10620, 16101, 16141, 16142, 16143, 16144, 16145])

async function readAppData(account: Session, base: string, signal: AbortSignal, path: string, method: string) {
  const response = await account.fetch(resolveEnterpriseUrl('/api/v1/workstation/' + path, base).href,
    { method, signal, redirect: 'error', cache: 'no-store' })
  if ([401, 403, 404].includes(response.status)) throw new Denied()
  if (!response.ok) throw new Error('Application service unavailable')
  const body: unknown = await response.json()
  if (!body || typeof body !== 'object' || !('status_code' in body) || typeof body.status_code !== 'number') {
    throw new Error('Invalid application response')
  }
  if (deniedCodes.has(body.status_code)) throw new Denied()
  if (body.status_code !== 200 || !('data' in body) || !body.data || typeof body.data !== 'object') {
    throw new Error('Application service unavailable')
  }
  return body.data as Record<string, unknown>
}

export async function resolveExternalTarget(account: Session, base: string, id: string, signal: AbortSignal) {
  const { url } = await readAppData(account, base, signal, 'external-apps/' + encodeURIComponent(id) + '/open', 'POST')
  if (typeof url !== 'string') throw new Denied()
  return webTarget(url)
}

export async function resolveSidebarTarget(account: Session, base: string, scope: string, entry: EnterpriseNavigationEntry, signal: AbortSignal) {
  const data = await readAppData(account, base, signal, 'navigation', 'GET')
  if (scope !== 'sidebar:' + String(data.tenant_id) + ':' + String(data.user_id) + ':desktop' || !Array.isArray(data.entries)) throw new Denied()
  const item = data.entries.find(row => row && row.id === entry.applicationId && row.kind === entry.kind && row.access === 'granted')
  if (!item || !entry.applicationId) throw new Denied()
  if (entry.kind === 'hosted') {
    if (typeof item.slug !== 'string' || !/^[a-zA-Z0-9_-]+$/u.test(item.slug)) throw new Denied()
    return resolveEnterpriseUrl('/apps/' + item.slug + '/', base)
  }
  if (entry.kind !== 'external') throw new Denied()
  return resolveExternalTarget(account, base, entry.applicationId, signal)
}

export function externalSession(): Session {
  const partition = session.fromPartition('sidebar-' + randomUUID())
  partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  partition.setPermissionCheckHandler(() => false)
  partition.on('will-download', event => event.preventDefault())
  return partition
}

const retry = 'https://retry.invalid/'
const browser = 'https://browser.invalid/'
const back = 'https://back.invalid/'

/** A sibling of Chat, never a frame in it. Only hosted apps share its authenticated session. */
export class SidebarWorkspace {
  readonly view: WebContentsView
  private readonly controller = new AbortController()
  private failed = false
  private browserAvailable = false
  constructor(readonly entry: EnterpriseNavigationEntry, readonly scope: string, private readonly account: Session,
    private readonly base: string, owner: BrowserWindow, private readonly close: () => void, private readonly english: boolean) {
    const hosted = entry.kind === 'hosted'
    const partition = hosted ? account : externalSession()
    this.view = new WebContentsView({ webPreferences: { session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } })
    this.view.setVisible(false)
    owner.contentView.addChildView(this.view)
    const contents = this.view.webContents
    contents.on('will-attach-webview', event => event.preventDefault())
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('before-input-event', (event, input) => {
      if (input.key === 'Escape' && input.type === 'keyDown') { event.preventDefault(); close() }
    })
    const allow = (event: Electron.Event, url: string) => {
      if (this.failed) {
        event.preventDefault()
        if (url === back) this.close()
        else if (url === retry || (url === browser && this.browserAvailable)) {
          this.failed = false
          setImmediate(() => { if (!this.controller.signal.aborted) void this.load(url === browser) })
        }
        return
      }
      try {
        const next = webTarget(url)
        if (hosted && (!this.target || next.origin !== this.target.origin || !next.pathname.startsWith(this.target.pathname))) event.preventDefault()
      } catch { event.preventDefault() }
    }
    contents.on('will-navigate', allow)
    contents.on('will-redirect', allow)
    contents.on('render-process-gone', () => this.close())
  }
  private target?: URL
  async load(inBrowser = false): Promise<void> {
    const { signal } = this.controller
    const contents = this.view.webContents
    this.failed = false
    this.browserAvailable = false
    this.target = undefined
    try {
      const target = await resolveSidebarTarget(this.account, this.base, this.scope, this.entry, AbortSignal.any([signal, AbortSignal.timeout(15000)]))
      if (signal.aborted) return
      if (inBrowser) { await shell.openExternal(target.href); this.close(); return }
      this.target = target
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([contents.loadURL(target.href), new Promise<never>((_, reject) => {
          timer = setTimeout(() => { reject(new Error('Application timed out')); if (!contents.isDestroyed()) contents.stop() }, 45000)
        })])
      } finally { clearTimeout(timer) }
    } catch (error) {
      if (signal.aborted || contents.isDestroyed()) return
      this.failed = true
      const denied = error instanceof Denied
      const message = denied ? (this.english ? 'Access denied or app unavailable' : '没有访问权限或应用已下线')
        : (this.english ? 'Unable to load the app' : '应用暂时无法打开')
      this.browserAvailable = !denied && this.entry.kind === 'external' && Boolean(this.target)
      const fallback = this.browserAvailable
        ? '<a href="' + browser + '">' + (this.english ? 'Open in browser' : '浏览器打开') + '</a>' : ''
      const html = '<meta charset="utf-8"><style>body{text-align:center;font:16px system-ui;padding-top:30vh}a{margin:12px}</style><p>' + message +
        '</p><a href="' + back + '">' + (this.english ? 'Back' : '返回') + '</a><a href="' + retry + '">' + (this.english ? 'Retry' : '重试') + '</a>' + fallback
      try { await contents.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)) }
      catch { if (!signal.aborted) this.close() }
    }
  }
  dispose(): void {
    this.controller.abort()
    const contents = this.view.webContents
    if (!contents.isDestroyed()) {
      this.view.setVisible(false)
      contents.close({ waitForBeforeUnload: false })
    }
  }
}
