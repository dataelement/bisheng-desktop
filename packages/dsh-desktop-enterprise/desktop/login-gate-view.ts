import { randomBytes } from 'node:crypto'
import { loginGatePage } from './login-gate-page'
import { usesDesktopCaption } from '../../../src/shared/desktop-menu'
import { BrowserWindow, WebContentsView, type Event } from 'electron'

export type LoginGateState = 'locked' | 'checking' | 'open'
export type LoginGateAction = 'login' | 'confirmHttp' | 'dismissHttp' | 'retry' | 'cancel' | 'manual' | 'reopen' | 'passwordLogin' | 'mode' | 'captcha' | 'about' | 'checkForUpdates'
export interface LoginGateActionPayload { base?: string; identityTicket?: string; confirmationId?: string; submissionId?: string; mode?: string }
export interface LoginGateSnapshot { gateState: LoginGateState; canRetry?: boolean; phase?: string; error?: string; errorCode?: string; base?: string; confirmationId?: string; mode?: string; captchaImage?: string }
export interface LoginGateOptions { chinese?: boolean }
export type LoginGateActionHandler = (action: LoginGateAction, payload?: LoginGateActionPayload) => void

const ACTIONS = new Set<LoginGateAction>(['login', 'confirmHttp', 'dismissHttp', 'retry', 'cancel', 'manual', 'reopen', 'passwordLogin', 'mode', 'captcha', 'about', 'checkForUpdates'])

function parseAction(url: string): { action: LoginGateAction; payload?: LoginGateActionPayload } | undefined {
  let parsed: URL
  try { parsed = new URL(url) } catch { return undefined }
  if (parsed.protocol !== 'login-gate:' || parsed.hostname !== 'action' || parsed.pathname !== ''
    || parsed.username || parsed.password || parsed.port || parsed.hash) return undefined
  const value = parsed.searchParams.get('action')
  if (!value || !ACTIONS.has(value as LoginGateAction)) return undefined
  const action = value as LoginGateAction
  const decision = action === 'confirmHttp' || action === 'dismissHttp'
  const expectedKeys = decision ? ['action', 'confirmationId']
    : action === 'login' || action === 'captcha' ? ['action', 'base']
    : action === 'manual' ? ['action', 'identityTicket']
    : action === 'passwordLogin' ? ['action', 'submissionId', 'base']
    : action === 'mode' ? ['action', 'mode']
    : ['action']
  const keys = [...parsed.searchParams.keys()]
  if (keys.length !== expectedKeys.length || new Set(keys).size !== keys.length || keys.some(key => !expectedKeys.includes(key))) return undefined
  if (decision) {
    const confirmationId = parsed.searchParams.get('confirmationId')
    return confirmationId && /^[a-f0-9]{32}$/u.test(confirmationId) ? { action, payload: { confirmationId } } : undefined
  }
  if (action === 'login' || action === 'captcha') {
    const base = parsed.searchParams.get('base')
    if (!base || base.length > 2048) return undefined
    try { const baseUrl = new URL(base); if (baseUrl.protocol !== 'https:' && baseUrl.protocol !== 'http:') return undefined } catch { return undefined }
    return { action, payload: { base } }
  }
  if (action === 'manual') {
    const identityTicket = parsed.searchParams.get('identityTicket')
    return identityTicket && identityTicket.length <= 32768 ? { action, payload: { identityTicket } } : undefined
  }
  if (action === 'passwordLogin') {
    const submissionId = parsed.searchParams.get('submissionId')
    const base = parsed.searchParams.get('base')
    if (!submissionId || !/^[a-f0-9]{32}$/u.test(submissionId) || !base || base.length > 2048) return undefined
    return { action, payload: { submissionId, base } }
  }
  if (action === 'mode') {
    const mode = parsed.searchParams.get('mode')
    return mode === 'browser' || mode === 'password' ? { action, payload: { mode } } : undefined
  }
  return { action }
}

export class EnterpriseLoginGateView {
  private readonly view: WebContentsView
  private readonly dataUrl: string
  private attached = false
  private overlayVisible = false
  private disposed = false
  private snapshot: LoginGateSnapshot = { gateState: 'locked', canRetry: false }
  private readonly resizeHandler = (): void => this.resize()
  private readonly closedHandler = (): void => this.dispose()
  private readonly navigateHandler = (event: Event, url: string): void => {
    event.preventDefault()
    const result = parseAction(url)
    if (result && !this.disposed) this.onAction(result.action, result.payload)
  }

  constructor(private readonly window: BrowserWindow, private readonly onAction: LoginGateActionHandler, options: LoginGateOptions = {}) {
    const nonce = randomBytes(16).toString('base64url')
    const desktopCaption = usesDesktopCaption(process.platform)
    this.dataUrl = 'data:text/html;charset=utf-8,' + encodeURIComponent(loginGatePage(nonce, options.chinese === true, desktopCaption, process.platform === 'darwin'))
    this.view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, webSecurity: true, nodeIntegration: false } })
    this.view.setBackgroundColor('#0c121c')
    this.view.webContents.on('will-navigate', this.navigateHandler)
    this.view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    this.view.webContents.on('render-process-gone', () => { if (!this.disposed) { this.snapshot = { ...this.snapshot, gateState: 'locked' }; this.attach(); this.view.webContents.focus(); void this.load() } })
    this.window.on('resize', this.resizeHandler)
    this.window.once('closed', this.closedHandler)
    this.attach()
    this.overlayVisible = true
    void this.load()
  }

  update(snapshot: LoginGateSnapshot): void {
    if (this.disposed) return
    this.snapshot = {
      gateState: snapshot.gateState, canRetry: snapshot.canRetry === true,
      ...(snapshot.phase ? { phase: snapshot.phase.slice(0, 32) } : {}),
      ...(snapshot.error ? { error: snapshot.error.slice(0, 2000) } : {}),
      ...(snapshot.base ? { base: snapshot.base.slice(0, 2048) } : {}),
      ...(snapshot.confirmationId ? { confirmationId: snapshot.confirmationId } : {}),
      ...(snapshot.errorCode && /^[a-z0-9_]{1,64}$/u.test(snapshot.errorCode) ? { errorCode: snapshot.errorCode } : {}),
      ...(snapshot.mode === 'password' || snapshot.mode === 'browser' ? { mode: snapshot.mode } : {}),
      ...(snapshot.captchaImage && snapshot.captchaImage.startsWith('data:image/') ? { captchaImage: snapshot.captchaImage.slice(0, 400000) } : {})
    }
    const locked = snapshot.gateState !== 'open'
    if (locked !== this.overlayVisible) {
      this.overlayVisible = locked
      if (locked) this.attach()
      else this.detach()
    } else if (locked) this.resize()
    try { void this.view.webContents.executeJavaScript('window.__setGateState(' + JSON.stringify(this.snapshot) + ')').catch(() => undefined) } catch { /* renderer may have been destroyed */ }
  }

  takePasswordSubmission(id: string): Promise<unknown> {
    if (!/^[a-f0-9]{32}$/u.test(id) || this.disposed) return Promise.resolve(undefined)
    return this.view.webContents.executeJavaScript(
      'window.__takePasswordSubmission && window.__takePasswordSubmission(' + JSON.stringify(id) + ')'
    ).catch(() => undefined)
  }

  clearPasswordSubmissions(): void {
    if (this.disposed) return
    void this.view.webContents.executeJavaScript('window.__clearPasswordSubmissions && window.__clearPasswordSubmissions()').catch(() => undefined)
  }

  setDialogOpen(open: boolean): void {
    if (this.disposed) return
    try { void this.view.webContents.executeJavaScript('window.__setDialogOpen && window.__setDialogOpen(' + JSON.stringify(open) + ')').catch(() => undefined) } catch { /* renderer may have been destroyed */ }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.window.off('resize', this.resizeHandler)
    this.window.off('closed', this.closedHandler)
    this.detach()
    try {
      const contents = this.view.webContents
      if (!contents.isDestroyed()) {
        contents.removeAllListeners()
        contents.close()
      }
    } catch {
      // The updater or native owner may destroy child views before emitting closed.
    }
  }

  private async load(): Promise<void> { try { await this.view.webContents.loadURL(this.dataUrl); this.update(this.snapshot) } catch { if (!this.disposed) this.attach() } }
  private attach(): void { if (this.disposed || this.window.isDestroyed()) return; if (!this.attached) { this.window.contentView.addChildView(this.view); this.attached = true; this.view.webContents.focus() } this.resize() }
  private detach(): void { if (!this.attached || this.window.isDestroyed()) return; this.window.contentView.removeChildView(this.view); this.attached = false }
  private resize(): void { if (!this.attached || this.disposed || this.window.isDestroyed()) return; const [width = 0, height = 0] = this.window.getContentSize(); this.view.setBounds({ x: 0, y: 0, width: Math.max(0, width ?? 0), height: Math.max(0, height ?? 0) }) }
}
