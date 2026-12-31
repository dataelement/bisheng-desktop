import { resolveEnterpriseUrl } from 'dsh-desktop-enterprise/deep-link'
import { enterpriseChatPathname } from './shared/enterprise-chat-path'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { app, session, shell, WebContentsView, type BrowserWindow, type Session, type WebContents } from 'electron'
import { parseEnterpriseNavigation, parseEnterpriseSettingsSection, parseChatPage, parseChatId, parseChatName, parseChatPresentation, parseRunningConversations, type EnterpriseSettingsSection, type EnterpriseChatFrame, type EnterpriseChatHistory, type EnterpriseChatLandingGeometry, type EnterpriseChatPresentation, type EnterpriseChatViewState } from './shared/enterprise-chat-view'
import type { EnterpriseWebSession } from './web-session'
import type { EnterpriseDesktopRuntime } from './enterprise-desktop'
import { SidebarWorkspace, sidebarLayout } from './sidebar-workspace'
import { HostedAppWindows } from './hosted-app-window'
import { MODULE_ROUTE_PATTERN, MODULE_THEME_CSS, moduleThemeScript } from './chat-module-theme'
import { chatDialogViewportScript, guardChatDialogViewportScript } from './chat-dialog-viewport'
import { ChatDialogBacking } from './chat-dialog-backing'
import { chatLocaleScript } from './chat-locale'
import { chatLayoutCss } from './chat-layout'
import { playChatLandingCasesScript, prepareChatLandingCasesScript } from './chat-landing-case-motion'
import { chatLandingGeometryScript, parseChatLandingGeometry } from './chat-landing-geometry'
import { chatLandingTextMotionScript } from './chat-landing-text-motion'
import { parseUsageSummary, parseUsageStorage, type EnterpriseUsage, type UsageSection } from './shared/enterprise-usage'
import { EnterprisePlatformError, isEnterprisePlatformError } from './enterprise-request'
import { EnterpriseChatProjects } from './chat-projects'
import { projectUuid, type ChatProjectsState, type ProjectConversationPage } from './shared/chat-projects'

/** Remote Chat gets its own in-memory browser session and a presentation-only preload. */
const DOCUMENT_LOAD_TIMEOUT_MS = 45_000
const CHAT_PRESENTATION_WORLD = 1001
const LANDING_GEOMETRY_TIMEOUT_MS = 120
const LANDING_HANDOFF_TIMEOUT_MS = 120
const LANDING_CASE_PREPARE_TIMEOUT_MS = 70
const LANDING_TEXT_MOTION_TIMEOUT_MS = 155
const INITIAL_BACKOFF_MS = [2_000, 5_000, 10_000]
const RENEWAL_BACKOFF_MS = [2_000, 5_000, 10_000, 30_000]
const PROFILE_FOCUS_FLOOR_MS = 1_000
const PROFILE_WRITE_METHODS = new Map([
  ['/api/v1/user/avatar', 'POST'],
  ['/api/v1/user/profile/nickname', 'PATCH']
])
const RETRYABLE_NETWORK_CODES = new Set([
  'ERR_CONNECTION_RESET',
  'ERR_CONNECTION_REFUSED',
  'ERR_INTERNET_DISCONNECTED',
  'ERR_NETWORK_CHANGED',
  'ERR_NAME_NOT_RESOLVED',
  'ERR_TIMED_OUT',
])

type ExchangeStage = 'session' | 'cookie' | 'load' | 'renew'

/**
 * Retry only listed transport failures. isTransientPlatformError treats every Error as transient,
 * which would also retry identity changes and keep a dead session alive.
 */
function isRetryableChatExchangeError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  if (error.message === 'Enterprise account changed.' || error.message === 'Enterprise login required.') return false
  const status = (error instanceof EnterprisePlatformError || 'status' in error) ? (error as { status?: unknown }).status : undefined
  if (status === 401 || status === 409) return false
  if (status === 'timeout') return true
  if (typeof status === 'number' && (status === 408 || status === 429 || status >= 500)) return true
  if (isEnterprisePlatformError(error) && (error.code === 'network_error' || error.uncertain)) return true
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' && RETRYABLE_NETWORK_CODES.has(code)
}

/**
 * macOS quitAndInstall destroys the host window and its child views, then emits `closed`.
 * The webContents getter throws once that native object is gone.
 */
function liveWebContents(view: WebContentsView): WebContents | undefined {
  try {
    const contents = view.webContents
    return contents.isDestroyed() ? undefined : contents
  } catch (error) {
    if (error instanceof TypeError && error.message === 'Object has been destroyed') return undefined
    throw error
  }
}

function exchangeErrorLabel(error: unknown): string {
  const value = error && typeof error === 'object' ? error as { status?: unknown, code?: unknown } : {}
  const status = typeof value.status === 'number' || typeof value.status === 'string' ? String(value.status).slice(0, 16) : 'transport'
  const code = typeof value.code === 'string' && /^[A-Za-z0-9_-]{1,64}$/u.test(value.code) ? value.code : ''
  return `status=${status}${code ? ` code=${code}` : ''}`
}

function backoffStep(steps: readonly number[], attempt: number): number {
  const index = Math.min(Math.max(attempt, 0), steps.length - 1)
  return steps[index] ?? 30_000
}

/** Spread retries so chat renewal does not line up with the work poll or other windows. */
function backoffDelay(baseMs: number): number {
  return Math.round(baseMs * (0.8 + Math.random() * 0.4))
}

function normalizePath(p: string): string {
  return p.replace(/\/+$/u, '')
}

function resolvePreloadPath(): string {
  const candidates = [
    fileURLToPath(new URL('../preload/enterprise-chat.cjs', import.meta.url)),
    join(app.getAppPath(), 'out/preload/enterprise-chat.cjs'),
    join(process.cwd(), 'out/preload/enterprise-chat.cjs'),
    join(import.meta.dirname, '../preload/enterprise-chat.cjs')
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return candidates[0]!
}

/** A document load that never settles (platform stalls mid-deploy) must not pin the exchange forever. */
async function loadWithin<T>(operation: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([operation, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('Chat document load timed out.'), { status: 'timeout' })), ms) })])
  } finally { clearTimeout(timer) }
}

function createWorkspaceView(isolated: Session, base: string, note: (line: string) => void, openFromChat?: (source: WebContentsView, url: string) => void): WebContentsView {
  const view = new WebContentsView({ webPreferences: { session: isolated, preload: resolvePreloadPath(), additionalArguments: ['--dsh-enterprise-base-path=' + encodeURIComponent(new URL(base).pathname)], contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true } })
  view.setVisible(false)
  view.webContents.setWindowOpenHandler(({ url }) => {
    if (openFromChat) openFromChat(view, url)
    else if (/^https?:\/\//u.test(url)) void shell.openExternal(url).catch(() => note('[enterprise-chat] external_link_failed'))
    return { action: 'deny' }
  })
  const allowNavigation = (event: Electron.Event, url: string): void => {
    try { resolveEnterpriseUrl(url, base) }
    catch { event.preventDefault() }
  }
  view.webContents.on('will-navigate', allowNavigation)
  view.webContents.on('will-redirect', allowNavigation)
  view.webContents.on('will-attach-webview', event => event.preventDefault())
  return view
}

export class EnterpriseChatView {
  private projects?: EnterpriseChatProjects
  private projectsRequested = false
  // Projects have no server push; re-read when any Desktop window regains focus.
  private readonly refreshProjectsOnFocus = (): void => { this.projects?.refreshIfStale() }
  private profileFocusAt = -Infinity
  // The short floor only absorbs focus bursts, the same way refreshIfStale does for projects.
  private readonly refreshProfileOnFocus = (_event: Electron.Event, window: BrowserWindow): void => {
    const main = this.notificationWindow?.()
    if (main !== window || window.isDestroyed()) return
    if (Date.now() - this.profileFocusAt < PROFILE_FOCUS_FLOOR_MS) return
    this.profileFocusAt = Date.now()
    void this.enterprise.profileWindowFocused().catch(() => this.note('[enterprise-chat] foreground_profile_refresh_failed'))
  }
  private projectFocusBound = false
  private modalOpen = false
  private modalRequest = 0
  private modalOpening = false
  private modalBacking?: ChatDialogBacking
  private viewBackground?: string
  private dialogViewport?: { pathname: string; script: string; ready: Promise<void> }
  private dialogViewportRevision = 0
  private preparingLanding?: { view: WebContentsView; url: string }
  private landingCaseRevision = 0
  private landing?: boolean
  private landingPath?: string
  private navigation?: ReturnType<typeof parseEnterpriseNavigation>
  private navigationRequest = 0
  private pendingRoutePaint?: Promise<boolean>
  private paintingRoute?: Promise<boolean>
  private origin?: string
  private base?: string
  private routes = new Map<string, string>()
  private deletedConversations = new Set<string>()
  /** Reported by the current enterprise document; a new document starts empty and reports again. */
  private running: string[] = []
  private view?: WebContentsView
  // A response may commit to the right URL but contain only a server error.
  // This belongs to the document, independently of the signed-in session.
  private documentFailed = false
  private isolated?: Session
  private sidebar?: SidebarWorkspace
  private closeSidebar(): void {
    if (!this.sidebar) return
    const { view } = this.sidebar
    if (this.owner && !this.owner.isDestroyed()) this.owner.contentView.removeChildView(view)
    this.sidebar.dispose()
    this.sidebar = undefined
  }
  private readonly hostedApps = new HostedAppWindows(line => this.note(line))
  private owner?: BrowserWindow
  private ownerContents?: WebContents
  private readonly ownerClosed = (): void => {
    this.releaseOwnerListeners()
    this.clear()
    this.owner = undefined
  }
  private ownerNavigating = false
  private readonly acceptPresentation = (): void => { this.ownerNavigating = false }
  private readonly ownerNavigation = (_event: Electron.Event, _url: string, inPlace: boolean, isMainFrame: boolean): void => {
    if (isMainFrame && !inPlace && this.presentation) {
      // The outgoing document can send one last layout before the next document commits.
      this.ownerNavigating = true
      this.preparingLanding = undefined
      this.presentation.visible = false
      this.presentation.settings = undefined
      this.closeSettings()
      this.layout()
    }
  }
  private key?: string
  private generation = 0
  private timer?: NodeJS.Timeout
  private pending?: Promise<void>
  private initialAttempt = 0
  private renewalAttempt = 0
  private backoffScheduled = false
  /** True after a workspace document has been ready, so later redirects stay on the renewal schedule. */
  private renewalMode = false
  /** Finite recovery budget after the document leaves /workspace. Independent of the on-workspace renewal counter. */
  private offWorkspaceAttempt = 0
  /** Set while a recovery load is in flight, so its login redirect is not treated as a terminal navigation. */
  private offWorkspaceRecovery = false
  private unsubscribe: () => void
  private state: EnterpriseChatViewState = { phase: 'idle' }
  private connectionError?: unknown
  private presentation?: EnterpriseChatPresentation
  private settingsSection?: EnterpriseSettingsSection
  private settingsView?: WebContentsView
  private brandPrimary?: string
  private settingsReady = false
  private settingsFailure?: 'load' | 'unsupported'
  private settingsTimer?: NodeJS.Timeout
  private settingsIdle?: NodeJS.Timeout
  private spareSettingsView?: WebContentsView
  private spareTimer?: NodeJS.Timeout
  private settingsRequest = 0
  private settingsStarted = 0
  private parkedSection?: EnterpriseSettingsSection
  private appearance?: string
  private landingTextMotionRevision = 0

  constructor(private enterprise: EnterpriseDesktopRuntime, private note: (line: string) => void, private notificationWindow?: () => BrowserWindow | undefined, private restackDesktopDialog?: () => void) {
    app.on('browser-window-focus', this.refreshProfileOnFocus)
    let profile = enterprise.snapshot().user
    this.unsubscribe = enterprise.subscribe((state) => {
      const nextProfile = state.user
      const profileChanged = profile?.username !== nextProfile?.username ||
        profile?.display_name !== nextProfile?.display_name || profile?.avatar !== nextProfile?.avatar
      profile = nextProfile
      if (!state.connected || (this.key !== undefined && state.connectionKey !== this.key)) this.clear()
      else if (profileChanged && nextProfile) this.notifyWorkspaceProfileChanged()
      this.notify()
      if (state.connected && !this.view && this.state.phase !== 'error' && this.presentation?.visible && this.owner && !this.owner.isDestroyed()) {
        void this.connect()
      }
    })
  }

  /** Login opens this view after the connected publish, so the shell needs that snapshot immediately. */
  publishAccount(): void {
    this.notify()
  }

  snapshot(): EnterpriseChatViewState {
    const account = this.enterprise.snapshot()
    const url = this.view ? this.pageURL(this.view.webContents.getURL() || 'about:blank') : undefined
    const projectId = url?.pathname === '/workspace/c/new' ? url.searchParams.get('projectId') : undefined
    return {
      ...this.state,
      documentFailed: this.documentFailed,
      settingsProtocolVersion: 1,
      brandPrimary: this.brandPrimary,
      settingsSection: this.presentation?.settings === this.settingsSection ? this.settingsSection : undefined,
      settingsReady: Boolean(this.presentation?.settings && this.presentation.settings === this.settingsSection && this.isSettingsReady()),
      settingsFailure: this.presentation?.settings === this.settingsSection ? this.settingsFailure : undefined,
      navigation: this.sidebar && this.navigation ? {
        ...this.navigation, entries: this.navigation.entries.map(entry => ({ ...entry, active: entry.id === this.sidebar?.entry.id }))
      } : this.navigation,
      path: url?.pathname.replace(/^\/workspace/u, ''),
      landing: this.landing,
      epoch: this.generation,
      // Profile warmup publishes can arrive after the first connected snapshot.
      // Carry their revision through the existing notification, without resetting the view.
      accountRevision: account.revision,
      conversationId: url?.pathname.match(/\/workspace\/(?:c|chat|linsight)\/([a-zA-Z0-9_-]+)/u)?.[1],
      connected: account.connected,
      projectScope: account.connected ? account.connectionKey : undefined,
      draftProjectId: projectId && /^[a-zA-Z0-9_-]{1,128}$/u.test(projectId) ? projectId : undefined,
      ...(this.running.length ? { running: this.running } : {})
    }
  }

  private notify(): void {
    const window = this.notificationWindow?.() ?? this.owner
    if (window && !window.isDestroyed()) window.webContents.send('enterprise-chat:changed', this.snapshot())
  }

  private notifyWorkspaceProfileChanged(): void {
    // Each document owns its query cache, including settings parked for reuse.
    for (const view of [this.view, this.settingsView]) {
      const contents = view?.webContents
      if (!contents || contents.isDestroyed()) continue
      const url = this.pageURL(contents.getURL() || 'about:blank')
      if (url.origin !== this.origin || !/^\/workspace(?:\/|$)/u.test(url.pathname)) continue
      contents.send('enterprise-chat:profile-changed')
    }
  }

  present(window: BrowserWindow, input: unknown): EnterpriseChatViewState {
    return this.applyPresentation(window, parseChatPresentation(input))
  }

  private applyPresentation(window: BrowserWindow, presentation: EnterpriseChatPresentation): EnterpriseChatViewState {
    if (this.ownerNavigating && this.owner === window && presentation.visible) return this.snapshot()
    const adopting = presentation.settings && !this.presentation?.settings && presentation.settings === this.settingsSection
    this.presentation = presentation
    if (!presentation.visible || presentation.settings) this.preparingLanding = undefined
    if (this.owner !== window) {
      this.releaseOwnerListeners()
      this.clear()
      this.owner = window
      this.ownerContents = window.webContents
      window.on('resize', this.fitVisibleViewToWindow)
      window.once('closed', this.ownerClosed)
      this.ownerContents.on('did-start-navigation', this.ownerNavigation)
      this.ownerContents.on('did-navigate', this.acceptPresentation)
      // A cancelled navigation has no commit.
      this.ownerContents.on('did-stop-loading', this.acceptPresentation)
    }
    this.layout()
    if (this.presentation.visible && this.state.phase !== 'error' && this.enterprise.snapshot().connected && !this.view) void this.connect()
    if (this.view) this.syncSettings()
    if (adopting) this.notify()
    return this.snapshot()
  }

  /** The host keeps Work painted until the newly shown Chat renderer has had a frame. */
  async presentWithLandingHandoff(window: BrowserWindow, input: unknown): Promise<EnterpriseChatViewState> {
    const presentation = parseChatPresentation(input)
    const view = this.view, epoch = this.generation
    if (this.ownerNavigating || !presentation.visible || !presentation.landingHandoff || presentation.settings ||
        !view || view.getVisible() || this.preparingLanding || this.owner !== window || window.isDestroyed() ||
        window.webContents.isDestroyed() || view.webContents.isDestroyed() || this.state.phase !== 'ready' ||
        this.landing !== true || this.landingPath !== '/workspace/c/new' || this.modalOpen || this.settingsSection ||
        presentation.bounds.width <= 0 || presentation.bounds.height <= 0) return this.applyPresentation(window, presentation)
    const url = view.webContents.getURL(), page = this.pageURL(url || 'about:blank')
    if (page.origin !== this.origin || page.pathname !== '/workspace/c/new') return this.applyPresentation(window, presentation)
    const frame = view.webContents.mainFrame
    const handoff = { view, url }
    const revision = ++this.landingCaseRevision
    const ready = () => this.owner === window && !window.isDestroyed() && !window.webContents.isDestroyed() &&
      this.view === view && epoch === this.generation && !view.webContents.isDestroyed() &&
      view.webContents.mainFrame === frame && view.webContents.getURL() === url &&
      this.presentation?.visible && !this.presentation.settings && this.state.phase === 'ready' &&
      this.landing === true && this.landingPath === '/workspace/c/new' && !this.modalOpen && !this.settingsSection
    const deadline = Date.now() + LANDING_HANDOFF_TIMEOUT_MS
    this.preparingLanding = handoff
    this.applyPresentation(window, presentation)
    try {
      const code = prepareChatLandingCasesScript(url, revision, Date.now() + LANDING_CASE_PREPARE_TIMEOUT_MS)
      await loadWithin(view.webContents.executeJavaScriptInIsolatedWorld(CHAT_PRESENTATION_WORLD, [{ code }]), LANDING_CASE_PREPARE_TIMEOUT_MS)
    } catch {
      if (this.preparingLanding === handoff && ready()) this.note('[enterprise-chat] landing_case_prepare_unavailable')
    }
    // Bounds, theme and presenter updates can arrive while the hidden renderer is preparing.
    // A newer hide or navigation must not reveal the old landing when this promise settles.
    if (this.preparingLanding !== handoff) return this.snapshot()
    this.preparingLanding = undefined
    this.layout()
    if (!ready() || !view.getVisible()) return this.snapshot()
    const code = playChatLandingCasesScript(url, revision)
    try {
      await loadWithin(view.webContents.executeJavaScriptInIsolatedWorld(CHAT_PRESENTATION_WORLD, [{ code }]), Math.max(1, deadline - Date.now()))
    } catch {
      if (ready() && view.getVisible()) this.note('[enterprise-chat] landing_handoff_unavailable')
    }
    return this.snapshot()
  }

  async capture(window: BrowserWindow): Promise<EnterpriseChatFrame | undefined> {
    const view = this.presentedView(), epoch = this.generation
    if (window !== this.owner || window.isDestroyed() || !view?.getVisible() || this.state.phase !== 'ready') return
    const bounds = view.getBounds()
    const url = view.webContents.getURL()
    const zoom = window.webContents.getZoomFactor()
    try {
      const image = await loadWithin(view.webContents.capturePage(), 1_500)
      // Navigation, logout and native resizing invalidate a frame captured for the old surface.
      if (epoch !== this.generation || view !== this.presentedView() || (view === this.view && this.documentFailed) || !this.presentation?.visible || window.isDestroyed() ||
        url !== view.webContents.getURL() || zoom !== window.webContents.getZoomFactor() ||
        JSON.stringify(bounds) !== JSON.stringify(view.getBounds()) || image.isEmpty()) return
      return { dataURL: image.toDataURL(), bounds: { x: bounds.x / zoom, y: bounds.y / zoom, width: bounds.width / zoom, height: bounds.height / zoom } }
    } catch (error) {
      // A failed backing must not prevent the host menu from receiving input.
      this.note(`[enterprise-chat] overlay_capture_failed: ${error instanceof Error ? error.message : 'unknown capture error'}`)
      return undefined
    }
  }

  /** Measure the landing and its bottom controls without capturing or exposing draft content. */
  async landingGeometry(window: BrowserWindow): Promise<EnterpriseChatLandingGeometry | undefined> {
    const view = this.view, presentation = this.presentation, epoch = this.generation
    if (!view || !presentation || presentation.bounds.width <= 0 || presentation.bounds.height <= 0) return
    const ready = () => this.view === view && epoch === this.generation && this.owner === window && !window.isDestroyed() &&
      !window.webContents.isDestroyed() && !view.webContents.isDestroyed() && this.state.phase === 'ready' &&
      this.landing === true && this.landingPath === '/workspace/c/new' && !this.modalOpen && !this.settingsSection && !this.presentation?.settings
    if (!ready()) return
    const url = view.webContents.getURL(), page = this.pageURL(url || 'about:blank')
    if (page.origin !== this.origin || page.pathname !== '/workspace/c/new') return
    // A cached Chat can be measured from Work. Keep it hidden but put its current seat in place.
    if (!presentation.visible) this.layout(true)
    const bounds = view.getBounds(), hostZoom = window.webContents.getZoomFactor(), viewZoom = view.webContents.getZoomFactor()
    if (bounds.width <= 0 || bounds.height <= 0) return
    const seatWidth = bounds.width / viewZoom, seatHeight = bounds.height / viewZoom
    const frame = view.webContents.mainFrame, contentSize = window.getContentSize().join(',')
    const current = () => ready() && view.webContents.mainFrame === frame && view.webContents.getURL() === url &&
      window.webContents.getZoomFactor() === hostZoom && view.webContents.getZoomFactor() === viewZoom &&
      window.getContentSize().join(',') === contentSize && JSON.stringify(view.getBounds()) === JSON.stringify(bounds) &&
      this.presentation?.visible === presentation.visible && this.presentation.theme === presentation.theme &&
      this.presentation.locale === presentation.locale && this.presentation.landingComposerWidth === presentation.landingComposerWidth &&
      this.presentation.landingComposerCenter === presentation.landingComposerCenter &&
      JSON.stringify(this.presentation.bounds) === JSON.stringify(presentation.bounds)
    const code = chatLandingGeometryScript(url, seatWidth, seatHeight)
    const deadline = Date.now() + LANDING_GEOMETRY_TIMEOUT_MS
    const sample = async (): Promise<unknown> => {
      // Geometry must include the current Work width before it becomes an animation endpoint.
      if (presentation.landingComposerWidth !== undefined) await this.dialogViewport?.ready
      for (let attempt = 0; attempt < 4 && Date.now() < deadline && current(); attempt++) {
        const value: unknown = await view.webContents.executeJavaScriptInIsolatedWorld(CHAT_PRESENTATION_WORLD, [{ code }])
        if (value !== null) return value
        // Native resize lands asynchronously. Wait in main so a hidden Chromium timer cannot stall the retry.
        if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 16))
      }
    }
    try {
      const measured = parseChatLandingGeometry(await loadWithin(sample(), LANDING_GEOMETRY_TIMEOUT_MS), seatWidth, seatHeight)
      if (!measured || !current()) return
      const inHost = ({ x, y, width, height }: EnterpriseChatPresentation['bounds']) => ({
        x: (bounds.x + x * viewZoom) / hostZoom, y: (bounds.y + y * viewZoom) / hostZoom,
        width: width * viewZoom / hostZoom, height: height * viewZoom / hostZoom
      })
      return {
        title: inHost(measured.title), composer: inHost(measured.composer),
        seat: inHost({ x: 0, y: 0, width: seatWidth, height: seatHeight }),
        ...(measured.model ? { model: { label: measured.model.label, width: measured.model.width * viewZoom / hostZoom } } : {}),
        ...(measured.sendOpacity !== undefined ? { sendOpacity: measured.sendOpacity } : {})
      }
    } catch {
      // Geometry is optional for the visual transition; the normal mode switch remains available.
      this.note('[enterprise-chat] landing_geometry_unavailable')
      return undefined
    }
  }

  /** Fade the real writing region around a mode handoff, without changing view visibility. */
  async landingTextMotion(window: BrowserWindow, phase: unknown): Promise<void> {
    if (phase !== 'out' && phase !== 'in') throw new Error('Invalid Chat landing text motion.')
    const view = this.view, epoch = this.generation, visible = phase === 'out'
    if (!view || this.owner !== window || window.isDestroyed() || window.webContents.isDestroyed() || view.webContents.isDestroyed() ||
        view.getVisible() !== visible || this.presentation?.visible !== visible || this.state.phase !== 'ready' ||
        this.landing !== true || this.landingPath !== '/workspace/c/new' || this.modalOpen || this.settingsSection || this.presentation.settings) return
    const frame = view.webContents.mainFrame
    const url = view.webContents.getURL(), page = this.pageURL(url || 'about:blank')
    if (page.origin !== this.origin || page.pathname !== '/workspace/c/new') return
    const revision = ++this.landingTextMotionRevision
    const code = chatLandingTextMotionScript(url, phase, revision, Date.now() + LANDING_TEXT_MOTION_TIMEOUT_MS)
    try {
      await loadWithin(view.webContents.executeJavaScriptInIsolatedWorld(CHAT_PRESENTATION_WORLD, [{ code }]), LANDING_TEXT_MOTION_TIMEOUT_MS)
    } catch {
      // The animation is optional. Navigation and late renderer responses must not block the switch.
      if (epoch === this.generation && view === this.view && !view.webContents.isDestroyed() &&
          frame === view.webContents.mainFrame && url === view.webContents.getURL() && revision === this.landingTextMotionRevision) {
        this.note('[enterprise-chat] landing_text_motion_unavailable')
      }
    }
  }

  retry(): void {
    if (this.presentation?.settings && this.state.phase === 'ready') {
      this.closeSettings()
      this.syncSettings()
      return
    } else if (this.documentFailed && this.view && this.onWorkspace()) {
      const account = this.enterprise.snapshot()
      if (account.connected && this.key === account.connectionKey && !this.view.webContents.isLoadingMainFrame()) {
        this.view.webContents.reload()
      }
      return
    }
    this.clear('chat'); void this.connect()
  }

  private presentedView(): WebContentsView | undefined {
    return this.presentation?.settings ? this.settingsView : this.view
  }

  private isSettingsReady(): boolean {
    if (!this.settingsView || !this.settingsSection || !this.settingsReady) return false
    const url = this.pageURL(liveWebContents(this.settingsView)?.getURL() || 'about:blank')
    return url.origin === this.origin && url.pathname === `/workspace/settings/${this.settingsSection}` && url.searchParams.get('dshSettings') === '1'
  }

  focusSettings(): void {
    if (this.presentation?.visible && this.presentation.settings === this.settingsSection && this.isSettingsReady() && this.settingsView?.getVisible()) this.settingsView.webContents.focus()
  }

  /** Fixed self-service reads reuse the identity-owned cookie session, never renderer URLs. */
  async usage(): Promise<EnterpriseUsage> {
    const epoch = this.generation
    if (this.state.phase !== 'ready') await this.connect(true)
    if (epoch !== this.generation || !this.isolated || !this.origin || !this.enterprise.snapshot().connected) throw new Error('Usage identity changed.')
    const isolated = this.isolated, origin = this.origin
    const assertCurrent = () => {
      if (epoch !== this.generation || isolated !== this.isolated || !this.enterprise.snapshot().connected) throw new Error('Usage identity changed.')
    }
    let renewal: Promise<void> | undefined
    const read = async (path: string): Promise<unknown> => {
      const request = () => {
        assertCurrent()
        return isolated.fetch(resolveEnterpriseUrl(path, this.base ?? origin).href, { redirect: 'error', signal: AbortSignal.timeout(15_000) })
      }
      let response = await request()
      if (response.status === 401) {
        await response.body?.cancel()
        assertCurrent()
        renewal ??= this.connect()
        await renewal
        assertCurrent()
        response = await request()
      }
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error(`Usage request failed (${response.status}).`)
      }
      const reader = response.body?.getReader()
      if (!reader) throw new Error('Usage response is empty.')
      const chunks: Uint8Array[] = []
      let length = 0
      try {
        while (true) {
          const next = await reader.read()
          if (next.done) break
          length += next.value.byteLength
          if (length > 512 * 1024) throw new Error('Usage response is too large.')
          chunks.push(next.value)
        }
      } finally { await reader.cancel(); reader.releaseLock() }
      const result: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (!result || typeof result !== 'object' || !('status_code' in result) || result.status_code !== 200 || !('data' in result)) throw new Error('Usage unavailable.')
      return result.data
    }
    const section = async <T>(name: 'summary' | 'storage', path: string, parse: (value: unknown) => T): Promise<UsageSection<T>> => {
      try {
        return { status: 'ready', data: parse(await read(path)) }
      } catch (error) {
        // Fixed host stages retain diagnostics while response bodies stay in the host.
        const status = error instanceof Error ? error.message.match(/^Usage request failed \((\d{3})\)\.$/u)?.[1] : undefined
        this.note(`[enterprise-chat] usage_failed section=${name} status=${status ?? 'transport-or-response'}`)
        return { status: 'error' }
      }
    }
    const [summary, storage] = await Promise.all([
      section('summary', '/api/v1/dsh/me/usage-summary', parseUsageSummary),
      section('storage', '/api/v1/quota/effective', parseUsageStorage)
    ])
    assertCurrent()
    return { summary, storage }
  }

  /** Fixed read-only endpoint. The isolated cookie stays in the host session. */
  async projectsState(): Promise<ChatProjectsState> {
    this.projectsRequested = true
    if (!this.projects) await this.connect()
    this.projects?.start()
    // A sidebar read (including its retry button) also re-reads a failed or stale projection.
    this.projects?.refreshIfStale()
    const user = this.enterprise.snapshot().user
    return this.projects ? { ...this.projects.state(), identityLabel: user?.display_name || user?.username || user?.name || user?.id } : { epoch: this.generation, phase: 'idle', connection: 'live', revision: '0', projects: [], assignments: {} }
  }

  async projectAction(input: unknown, epoch: unknown) {
    if (epoch !== this.generation) throw new Error('Project identity changed.')
    await this.projectsState()
    if (!this.projects) throw new Error('Project sync unavailable.')
    return this.projects.action(input, epoch)
  }

  async projectConversations(input: unknown, epoch: unknown): Promise<ProjectConversationPage> {
    if (epoch !== this.generation) throw new Error('Project identity changed.')
    await this.projectsState()
    if (!this.projects) throw new Error('Project sync unavailable.')
    const page = await this.projects.conversations(input, epoch)
    if (epoch !== this.generation) throw new Error('Project identity changed.')
    for (const row of page.items) {
      const route = row.flowType === 20 ? `/workspace/linsight/${row.id}` : [1, 5, 10].includes(row.flowType) ? `/workspace/chat/${row.id}/${parseChatId(row.flowId)}/${row.flowType}` : `/workspace/c/${row.id}`
      if (!this.deletedConversations.has(row.id)) this.routes.set(row.id, route)
    }
    return { ...page, items: page.items.filter(row => !this.deletedConversations.has(row.id)) }
  }

  async history(input: unknown): Promise<EnterpriseChatHistory> {
    if (this.navigation?.v2 && this.navigation.v2.homeAccess !== 'granted') throw new Error('Home is unavailable.')
    const page = parseChatPage(input)
    const epoch = this.generation
    if (this.state.phase !== 'ready') await this.connect()
    if (epoch !== this.generation || !this.isolated || !this.origin || !this.enterprise.snapshot().connected) throw new Error('Chat identity changed.')
    const response = await this.isolated.fetch(resolveEnterpriseUrl(`/api/v1/chat/list?page=${page}&limit=40`, this.base ?? this.origin).href, { redirect: 'error', signal: AbortSignal.timeout(15_000) })
    if (!response.ok) throw new Error('Chat history unavailable.')
    const result = await response.json() as { data?: unknown }
    if (epoch !== this.generation) throw new Error('Chat identity changed.')
    if (this.navigation?.v2 && this.navigation.v2.homeAccess !== 'granted') throw new Error('Home is unavailable.')
    if (!Array.isArray(result.data) || result.data.length > 40) throw new Error('Invalid Chat history.')
    const items = result.data.filter((row: Record<string, unknown>) => !this.deletedConversations.has(String(row.chat_id))).map((row: Record<string, unknown>) => {
      const id = parseChatId(row.chat_id)
      const flowType = Number(row.flow_type)
      const route = flowType === 20 ? `/workspace/linsight/${id}` : [1, 5, 10].includes(flowType) ? `/workspace/chat/${id}/${parseChatId(String(row.flow_id))}/${flowType}` : `/workspace/c/${id}`
      this.routes.set(id, route)
      return { id, title: String(row.name || row.flow_name || '').slice(0, 500), updatedAt: String(row.update_time || row.create_time || '').slice(0, 50) }
    })
    return { epoch, items, hasMore: result.data.length === 40 }
  }

  /** The history grant and confirmation belong to one authenticated identity. */
  async remove(input: unknown, expectedEpoch: unknown): Promise<{ epoch: number }> {
    const id = parseChatId(input)
    const epoch = this.generation
    if (expectedEpoch !== epoch || !this.enterprise.snapshot().connected || !this.routes.has(id)) {
      throw new Error('Select a conversation from current Chat history.')
    }
    if (this.state.phase !== 'ready') await this.connect()
    if (epoch !== this.generation || !this.isolated || !this.origin) throw new Error('Chat identity changed.')
    const response = await this.isolated.fetch(resolveEnterpriseUrl(`/api/v1/chat/${id}`, this.base ?? this.origin).href, {
      method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(15_000)
    })
    if (!response.ok) throw new Error(`Chat deletion failed (${response.status}).`)
    const result: unknown = await response.json()
    if (epoch !== this.generation) throw new Error('Chat identity changed.')
    if (!result || typeof result !== 'object' || !('status_code' in result) || result.status_code !== 200) {
      throw new Error('Chat deletion failed.')
    }
    this.deletedConversations.add(id)
    this.routes.delete(id)
    this.note('[enterprise-chat] conversation deleted')
    // The server unbinds the project membership in the delete commit; with no push
    // channel, re-read so the sidebar drops the stale assignment.
    void this.projects?.refresh().catch(() => this.note('[project-sync] post_delete_refresh_failed'))
    if (this.snapshot().conversationId === id) {
      try { await this.navigate('/workspace/c/new') }
      catch {
        // Deletion is already committed. navigate restores a document that stayed
        // in the workspace, or starts the same limited recovery as a login redirect.
        // Only an unsettled loading phase still needs the error page.
        if (epoch === this.generation && !this.backoffScheduled && this.state.phase === 'loading') {
          this.state = { phase: 'error', error: 'Chat navigation failed.' }
          this.layout()
          this.notify()
        }
      }
    }
    return { epoch }
  }

  /** Same history grant as deletion. The server also stamps the conversation's update time. */
  async rename(input: unknown, nameInput: unknown, expectedEpoch: unknown): Promise<{ epoch: number }> {
    const id = parseChatId(input)
    const name = parseChatName(nameInput)
    const epoch = this.generation
    if (expectedEpoch !== epoch || !this.enterprise.snapshot().connected || !this.routes.has(id)) {
      throw new Error('Select a conversation from current Chat history.')
    }
    if (this.state.phase !== 'ready') await this.connect()
    if (epoch !== this.generation || !this.isolated || !this.origin) throw new Error('Chat identity changed.')
    const response = await this.isolated.fetch(resolveEnterpriseUrl('/api/v1/chat/conversation/rename', this.base ?? this.origin).href, {
      method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ conversationId: id, name }), signal: AbortSignal.timeout(15_000)
    })
    if (!response.ok) throw new Error(`Chat rename failed (${response.status}).`)
    const result: unknown = await response.json()
    if (epoch !== this.generation) throw new Error('Chat identity changed.')
    if (!result || typeof result !== 'object' || !('status_code' in result) || result.status_code !== 200) {
      throw new Error('Chat rename failed.')
    }
    this.note('[enterprise-chat] conversation renamed')
    // The open document loads a conversation's name once; tell it to read the new one.
    if (this.view && !this.view.webContents.isDestroyed()) this.view.webContents.send('enterprise-chat:conversation-renamed', { conversationId: id })
    return { epoch }
  }

  async open(input: unknown, projectInput?: unknown): Promise<void> {
    const id = parseChatId(input)
    if (this.navigation?.v2 && this.navigation.v2.homeAccess !== 'granted') {
      if (id === 'new' && this.navigation.v2.homeAccess === 'apply') return this.navigate('/workspace/menu-unavailable?plugin=home')
      throw new Error('Home is unavailable.')
    }
    const projectId = projectInput === undefined ? undefined : projectUuid(projectInput)
    if (projectId && id !== 'new') throw new Error('A project can only be selected for a new Chat draft.')
    const epoch = this.generation
    if (this.state.phase !== 'ready') await this.connect()
    if (epoch !== this.generation || !this.view || !this.origin) throw new Error('Chat unavailable.')
    const route = id === 'new' ? `/workspace/c/new${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}` : this.routes.get(id)
    if (!route) throw new Error('Select a conversation from current Chat history.')
    await this.navigate(route, id === 'new')
  }

  private editingSidebar = false

  /** Edit only the authenticated workspace's layout, even while an app covers it. */
  async editSidebar(input: unknown): Promise<boolean> {
    const nav = this.navigation?.v2
    const account = this.enterprise.snapshot()
    const view = this.view
    if (this.editingSidebar || !view || !nav?.inlineEditor || nav.state !== 'ready' || !account.connected ||
        nav.userId !== account.user?.id || nav.tenantId !== account.tenant?.id ||
        !input || typeof input !== 'object') return false
    const page = this.pageURL(view.webContents.getURL() || 'about:blank')
    if (page.origin !== this.origin || !page.pathname.startsWith('/workspace/')) return false
    const { tenantId, userId, revision, action, id, group, index } = input as Record<string, unknown>
    if (tenantId !== nav.tenantId || userId !== nav.userId || revision !== nav.revision ||
        (action !== 'move' && action !== 'reset')) return false
    const rows = this.navigation?.entries ?? []
    const key = rows.find(row => row.id === id)?.layoutKey
    if (action === 'move' && (!key || (group !== 'sidebar' && group !== 'more') ||
        typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 ||
        index > rows.filter(row => row.id !== id && row.primary === (group === 'sidebar')).length)) return false
    const edit = action === 'reset' ? { action } : { action, key, group, index }
    const detail = JSON.stringify({ tenantId, userId, revision, edit })
    this.editingSidebar = true
    try {
      const result = await view.webContents.executeJavaScript(`(() => {
        const detail = ${detail}
        window.dispatchEvent(new CustomEvent('dsh:edit-sidebar', { detail }))
        return detail.result
      })()`)
      return result === true && view === this.view
    } finally {
      this.editingSidebar = false
    }
  }

  /** Only current, account-published module identities can be opened by the host. */
  async openPage(input: unknown): Promise<void> {
    const id = parseChatId(input)
    const nav = this.navigation?.v2
    if (id === 'closeSidebar' && this.sidebar) {
      this.closeSidebar()
      this.layout()
      this.notify()
      return
    }
    if (id === 'retrySidebar' && nav?.state === 'error' && this.view) {
      const view = this.view
      const unhandled = await view.webContents.executeJavaScript("window.dispatchEvent(new CustomEvent('dsh:retry-sidebar', { cancelable: true }))")
      // Only legacy documents need a reload. A handled retry preserves the active draft.
      if (unhandled === true && this.view === view && this.navigation?.v2 === nav && !view.webContents.isDestroyed()) {
        view.webContents.reload()
      }
      return
    }
    if (id === 'customizeSidebar' && nav?.state === 'ready' && this.view && this.enterprise.snapshot().connected) {
      this.closeSidebar()
      this.layout()
      this.notify()
      await this.view.webContents.executeJavaScript("window.dispatchEvent(new CustomEvent('dsh:customize-sidebar'))")
      return
    }
    const entry = this.navigation?.entries.find(item => item.id === id)
    if (!entry || !this.enterprise.snapshot().connected) throw new Error('Enterprise page unavailable.')
    if (entry.applicationId) {
      if (!nav || !this.owner || !this.isolated || !this.base || this.owner.isDestroyed()) throw new Error('Application unavailable.')
      this.closeSidebar()
      const scope = 'sidebar:' + nav.tenantId + ':' + nav.userId + ':desktop'
      const workspace: SidebarWorkspace = new SidebarWorkspace(entry, scope, this.isolated, this.base, this.owner, () => {
        if (workspace !== this.sidebar) return
        this.closeSidebar()
        this.layout()
        this.notify()
      }, this.presentation?.locale === 'en')
      this.sidebar = workspace
      this.layout()
      this.notify()
      await workspace.load()
      return
    }
    await this.navigate(`/workspace${entry.path}`)
  }

  private releaseSpare(): void {
    clearTimeout(this.spareTimer)
    if (this.spareSettingsView) liveWebContents(this.spareSettingsView)?.close()
    this.spareSettingsView = undefined
  }

  // Allocate only a blank seat. Loading a real route here could fetch private
  // data or mark notifications read before the user opens the dialog.
  private scheduleSettingsSeat(): void {
    if (this.settingsView || this.spareSettingsView) return
    this.spareTimer = setTimeout(() => {
      if (this.settingsView || !this.isolated || !this.base || !this.onWorkspace() ||
          !this.enterprise.snapshot().connected || !this.owner || this.owner.isDestroyed()) return
      try {
        this.spareSettingsView = createWorkspaceView(this.isolated, this.base, this.note)
        this.spareTimer = setTimeout(() => this.releaseSpare(), 60_000)
      } catch { this.note('[enterprise-settings] seat_warmup_failed') }
    }, 1500)
  }

  private closeSettings(): void {
    this.settingsRequest++
    clearTimeout(this.settingsIdle)
    this.parkedSection = undefined
    clearTimeout(this.settingsTimer)
    const view = this.settingsView
    this.settingsView = undefined
    this.settingsSection = undefined
    this.settingsReady = false
    this.settingsFailure = undefined
    if (!view) return
    if (this.owner && !this.owner.isDestroyed()) this.owner.contentView.removeChildView(view)
    liveWebContents(view)?.close()
  }

  /** Start the document during Chat capture, without changing the visible native seat. */
  prepareSettings(input: unknown): void {
    const section = parseEnterpriseSettingsSection(input)
    if (!this.presentation?.visible || this.presentation.settings || this.settingsSection === section) return
    this.syncSettings(section)
    if (this.settingsSection === section) this.expireSettings()
  }

  private expireSettings(): void {
    clearTimeout(this.settingsIdle)
    this.settingsIdle = setTimeout(() => {
      if (!this.presentation?.settings) this.closeSettings()
    }, 30_000)
  }

  private setSessionCookie(target: Session, credential: EnterpriseWebSession): Promise<void> {
    return target.cookies.set({ url: credential.base, name: credential.cookieName, value: credential.cookie, path: '/', httpOnly: true, secure: new URL(credential.base).protocol === 'https:', sameSite: 'lax', expirationDate: credential.expiresAt / 1000 })
  }

  // A settings-only exchange must never tear down a healthy chat on failure.
  private async renewSettingsSession(): Promise<void> {
    const key = this.key, isolated = this.isolated
    if (!key || !isolated) throw new Error('Enterprise login required.')
    const credential = await this.enterprise.webSession(key)
    if (this.isolated !== isolated || this.key !== key) return
    await this.setSessionCookie(isolated, credential)
    if (this.isolated === isolated && this.key === key && this.onWorkspace()) {
      this.armTimer(Math.max(1000, credential.expiresAt - Date.now() - 30_000), key, false)
    }
  }

  /** Share the authenticated session, never the chat document, history or draft. */
  private syncSettings(section = this.presentation?.settings): void {
    if (section) clearTimeout(this.settingsIdle)
    if (section === this.settingsSection) return
    const previous = this.parkedSection ?? (this.isSettingsReady() ? this.settingsSection : undefined)
    if (!section) {
      if (previous && this.settingsView && !this.settingsFailure) {
        this.settingsView.setVisible(false)
        this.parkedSection = previous
        this.settingsSection = undefined
        this.settingsReady = false
        this.settingsRequest++
        clearTimeout(this.settingsTimer)
        this.expireSettings()
      } else this.closeSettings()
      this.notify()
      return
    }
    const owner = this.owner, base = this.base
    if (!owner || owner.isDestroyed() || !base || !this.isolated || !this.onWorkspace() || !this.enterprise.snapshot().connected) { this.closeSettings(); return }
    if (!previous || !this.settingsView || !liveWebContents(this.settingsView)) this.closeSettings()
    this.parkedSection = undefined
    this.settingsSection = section
    const request = ++this.settingsRequest
    this.settingsStarted = performance.now()
    const route = `/settings/${section}?dshSettings=1`
    const cached = this.settingsView
    if (cached) {
      cached.setVisible(false)
      this.settingsReady = false
      this.settingsFailure = undefined
      this.notify()
      const current = () => request === this.settingsRequest && cached === this.settingsView && !this.settingsReady && !this.settingsFailure
      let reloading = false
      const reload = () => {
        if (!current() || reloading) return
        reloading = true
        clearTimeout(this.settingsTimer)
        this.settingsTimer = setTimeout(() => {
          if (current()) { this.settingsFailure = 'unsupported'; this.notify() }
        }, DOCUMENT_LOAD_TIMEOUT_MS)
        void cached.webContents.loadURL(this.entryURL(`/workspace${route}`, base)).catch(error => {
          if (!current()) return
          clearTimeout(this.settingsTimer)
          this.note(`[enterprise-settings] navigation_failed ${exchangeErrorLabel(error)}`)
          this.settingsFailure = 'load'; this.notify()
        })
      }
      // Older clients acknowledge identical routes without remounting. Never
      // reveal the parked pane without a fresh ready report from its main frame.
      this.settingsTimer = setTimeout(reload, previous === section ? 500 : 2500)
      void cached.webContents.executeJavaScript(`!window.dispatchEvent(new CustomEvent('dsh:navigate', { detail: { path: ${JSON.stringify(route)}, resetDraft: false }, cancelable: true }))`).then(accepted => {
        if (accepted !== true) reload()
      }, reload)
      return
    }
    clearTimeout(this.spareTimer)
    const spare = this.spareSettingsView
    this.spareSettingsView = undefined
    const view = spare && liveWebContents(spare) ? spare : createWorkspaceView(this.isolated, base, this.note)
    this.settingsView = view
    const contents = view.webContents
    const current = () => this.settingsView === view && !owner.isDestroyed() && !contents.isDestroyed()
    const matches = () => {
      const url = this.pageURL(contents.getURL() || 'about:blank')
      return url.origin === this.origin && url.pathname === `/workspace/settings/${this.settingsSection}` && url.searchParams.get('dshSettings') === '1'
    }
    const fail = (reason: string) => {
      if (!current()) return
      if (!this.settingsSection) { this.closeSettings(); return }
      clearTimeout(this.settingsTimer)
      this.settingsReady = false
      this.settingsFailure = 'load'
      this.note(`[enterprise-settings] ${reason}`)
      this.layout(); this.notify()
    }
    const waitForReady = () => {
      clearTimeout(this.settingsTimer)
      this.settingsReady = false
      this.settingsFailure = undefined
      this.settingsTimer = setTimeout(() => {
        if (!current() || this.settingsReady) return
        this.settingsFailure = 'unsupported'
        this.note('[enterprise-settings] content_ready_timeout')
        this.layout(); this.notify()
      }, DOCUMENT_LOAD_TIMEOUT_MS)
      this.layout(); this.notify()
    }
    // One automatic attempt per pane request, even if the app reports ready before redirecting.
    let renewal: 'pending' | 'attempted' | undefined
    let renewalRequest = this.settingsRequest
    const unexpectedPath = async () => {
      const url = this.pageURL(contents.getURL() || 'about:blank')
      const login = url.origin === this.origin && (url.pathname === '/login' ||
        (url.pathname === '/' && url.searchParams.has('return_to')))
      if (!login || !this.settingsSection) { fail('unexpected_path'); return }
      if (renewalRequest !== this.settingsRequest) {
        renewalRequest = this.settingsRequest
        renewal = undefined
      }
      if (renewal === 'attempted') { fail('login_redirect_after_renewal'); return }
      if (renewal === 'pending') return
      renewal = 'pending'
      const id = this.settingsRequest
      const section = this.settingsSection
      const active = () => current() && id === this.settingsRequest && !this.settingsFailure && !this.settingsReady
      waitForReady()
      try {
        // Initial chat load can still be finishing when the pane first redirects.
        if (this.pending) await this.pending
        if (!active()) return
        const operation = this.renewSettingsSession()
        // Other chat callers wait for the cookie write, but only this pane handles its error.
        const pending = operation.catch(() => {
          // A scheduled chat renewal may have joined this operation and consumed its timer.
          if (this.pending === pending && !this.timer && this.key && this.onWorkspace()) {
            this.armTimer(backoffDelay(backoffStep(RENEWAL_BACKOFF_MS, this.renewalAttempt)), this.key, true)
          }
        })
        this.pending = pending
        try { await operation } finally { if (this.pending === pending) this.pending = undefined }
        if (!active()) return
        renewal = 'attempted'
        await contents.loadURL(this.entryURL(`/workspace/settings/${section}?dshSettings=1`, base))
      } catch (error) {
        if (id === this.settingsRequest) fail(`session_recovery_failed ${exchangeErrorLabel(error)}`)
      }
    }
    contents.on('ipc-message', (event, channel, input: unknown) => {
      if (!current() || event.senderFrame !== contents.mainFrame || !input || typeof input !== 'object') return
      const report = input as Record<string, unknown>
      const section = this.settingsSection
      if (!section || report.path !== `/workspace/settings/${section}` || !matches()) return
      if (channel === 'enterprise-chat:settings-ready' && report.section === section) {
        if (!this.settingsReady) this.note(`[enterprise-settings] pane_ready section=${section} elapsed_ms=${Math.round(performance.now() - this.settingsStarted)}`)
        this.settingsReady = true
        this.settingsFailure = undefined
        clearTimeout(this.settingsTimer)
        this.layout(); this.notify()
      } else if (view.getVisible() && channel === 'enterprise-chat:settings-close') {
        owner.webContents.focus()
        owner.webContents.send('enterprise-chat:close-settings')
      } else if (view.getVisible() && channel === 'enterprise-chat:settings-focus' && (report.direction === 'previous' || report.direction === 'next')) {
        owner.webContents.focus()
        owner.webContents.send('enterprise-chat:settings-focus', { section, direction: report.direction })
      }
    })
    contents.on('render-process-gone', () => fail('renderer_gone'))
    contents.on('did-start-navigation', (_event, _url, inPlace, main) => {
      if (main && current() && this.parkedSection) { this.closeSettings(); return }
      if (main && !inPlace && current()) waitForReady()
    })
    contents.on('did-navigate-in-page', (_event, _url, main) => {
      if (main && current() && !matches()) void unexpectedPath()
    })
    contents.on('did-finish-load', () => {
      if (!current()) return
      if (!matches()) { void unexpectedPath(); return }
      void contents.insertCSS(`${MODULE_THEME_CSS}\n${chatLayoutCss(process.platform)}`).catch(() => this.note('[enterprise-settings] module_style_failed'))
      this.layout(); this.notify()
    })
    owner.contentView.addChildView(view)
    this.restackDesktopDialog?.()
    waitForReady()
    void contents.loadURL(this.entryURL(`/workspace${route}`, base)).catch(error => {
      if (request === this.settingsRequest) fail(`navigation_failed ${exchangeErrorLabel(error)}`)
    })
  }

  private async navigate(route: string, resetDraft = false): Promise<void> {
    if (this.sidebar) {
      this.closeSidebar()
      this.layout()
      this.notify()
    }
    const view = this.view, origin = this.origin, epoch = this.generation
    if (!view || !origin) throw new Error('Enterprise page unavailable.')
    const current = this.pageURL(view.webContents.getURL())
    current.searchParams.delete('embed')
    current.searchParams.delete('dshTheme')
    current.searchParams.delete('dshLocale')
    // A new-conversation action must reset the web draft even at the same URL.
    // Existing conversations and module pages retain their idempotent navigation.
    if (!this.documentFailed && !resetDraft && current.pathname + current.search === route) return
    const request = ++this.navigationRequest
    // Routing a parked WebContentsView changes its URL before the compositor
    // replaces the cached frame. Its first visible frame can still be the old page.
    const parked = !view.getVisible() || Boolean(this.paintingRoute)
    // Error responses have no trusted SPA navigation handler. Load the validated
    // destination directly, including a second selection of the failed page.
    const navigation: Promise<boolean> = this.documentFailed ? Promise.resolve(false) : view.webContents.executeJavaScript(`(() => {
      // The router can update history before KeepAlive detaches the previous panel.
      const panel = ${parked} && document.querySelector('main [data-workbench-panel]')
      const event = new CustomEvent('dsh:navigate', { detail: { path: ${JSON.stringify(route.slice('/workspace'.length))}, resetDraft: ${resetDraft} }, cancelable: true });
      window.dispatchEvent(event);
      if (!event.defaultPrevented || !panel || !panel.isConnected) return event.defaultPrevented;
      return new Promise(resolve => {
        const finish = () => { observer.disconnect(); clearTimeout(timer); resolve(true) };
        const observer = new MutationObserver(() => { if (!panel.isConnected) finish() });
        const timer = setTimeout(finish, 450);
        observer.observe(document.body, { childList: true, subtree: true });
      });
    })()`)
    this.pendingRoutePaint = parked ? navigation : undefined
    if (this.paintingRoute) this.paintRoute(view, navigation)
    const accepted = await navigation
    if (request !== this.navigationRequest || epoch !== this.generation || this.view !== view) return
    if (accepted === true) return
    this.state = { phase: 'loading' }
    this.layout()
    try {
      await loadWithin(view.webContents.loadURL(this.entryURL(route, this.base ?? origin)), DOCUMENT_LOAD_TIMEOUT_MS)
    } catch (error) {
      if (request === this.navigationRequest && epoch === this.generation && this.view === view) {
        if (this.onWorkspace()) {
          this.state = { phase: 'ready' }
          this.layout()
          this.notify()
        } else {
          this.noteDocumentLeftWorkspace()
        }
      }
      throw error
    }
  }

  /** Native menu zoom changes do not necessarily trigger a renderer presentation. */
  syncZoom(window: BrowserWindow): void {
    if (window === this.owner) this.layout()
  }

  private readonly fitVisibleViewToWindow = (): void => {
    const owner = this.owner
    const view = this.presentedView()
    if (!owner || owner.isDestroyed() || !view?.getVisible() || this.paintingRoute) return
    if (this.modalOpen) { this.layout(); return }
    const [width = 0, height = 0] = owner.getContentSize()
    const bounds = view.getBounds()
    // Resize the surface in place. The window can shrink before the host
    // commits its responsive sidebar, so only the host may move the top/left edges.
    const nextWidth = Math.max(0, Math.min(width - bounds.x, bounds.width))
    const nextHeight = Math.max(0, Math.min(height - bounds.y, bounds.height))
    if (nextWidth !== bounds.width || nextHeight !== bounds.height) view.setBounds({ ...bounds, width: nextWidth, height: nextHeight })
  }

  private paintRoute(view: WebContentsView, navigation: Promise<boolean>): void {
    this.pendingRoutePaint = undefined
    this.paintingRoute = navigation
    const code = 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))'
    const wait = async () => {
      await navigation
      if (this.paintingRoute !== navigation) return
      await view.webContents.executeJavaScriptInIsolatedWorld(CHAT_PRESENTATION_WORLD, [{ code }])
      // Wait for a compositor copy after the renderer callbacks. Discard the pixel.
      if (this.paintingRoute === navigation) await view.webContents.capturePage({ x: 0, y: 0, width: 1, height: 1 })
    }
    void loadWithin(wait(), 1000)
      .catch(() => this.note('[enterprise-chat] route_paint_unavailable'))
      .finally(() => {
        if (this.paintingRoute !== navigation || this.view !== view) return
        this.paintingRoute = undefined
        this.layout()
      })
  }

  private layout(measureHiddenLanding = false): void {
    if (!this.view || !this.owner || this.owner.isDestroyed() || !this.presentation) return
    // A WebContentsView has independent Chromium zoom. Resize alone only changes
    // its native bounds, leaving remote text and controls at their original size.
    const zoom = this.owner.webContents.getZoomFactor()
    const { bounds, visible, theme } = this.presentation
    if (!visible || this.presentation.settings || this.state.phase !== 'ready') this.paintingRoute = undefined
    const [width = 0, height = 0] = this.owner.getContentSize()
    const x = Math.max(0, Math.round(bounds.x * zoom))
    const y = Math.max(0, Math.round(bounds.y * zoom))
    const contentBounds = { x, y, width: Math.max(0, Math.min(width - x, Math.round(bounds.width * zoom))), height: Math.max(0, Math.min(height - y, Math.round(bounds.height * zoom))) }
    if (this.sidebar) {
      const surface = this.sidebar.view
      const show = visible && !this.presentation.settings && this.state.phase === 'ready'
      surface.setVisible(show)
      if (show) {
        this.discardDialogBacking()
        this.view.setVisible(false)
        surface.setBounds(contentBounds)
        if (surface.webContents.getZoomFactor() !== zoom) surface.webContents.setZoomFactor(zoom)
        return
      }
    }
    const fallback = theme === 'dark' ? '#141416' : '#ffffff'
    const surface = this.presentation.palette?.surface
    const moduleBackground = surface ? `#${surface.map(channel => channel.toString(16).padStart(2, '0')).join('')}` : fallback
    if (this.presentation.settings) {
      this.discardDialogBacking()
      if (this.view.getVisible()) this.view.setVisible(false)
      const settings = this.settingsView
      if (!settings || this.settingsSection !== this.presentation.settings || !liveWebContents(settings)) return
      if (settings.webContents.getZoomFactor() !== zoom) settings.webContents.setZoomFactor(zoom)
      settings.setBounds(contentBounds)
      settings.setBackgroundColor(moduleBackground)
      if (this.settingsFailure || !visible || !this.isSettingsReady()) {
        if (settings.getVisible()) settings.setVisible(false)
        return
      }
      this.applyTheme(settings)
      this.applyLocale(settings)
      if (!settings.getVisible()) settings.setVisible(true)
      return
    }
    if (this.view.webContents.getZoomFactor() !== zoom) this.view.webContents.setZoomFactor(zoom)
    if (this.documentFailed) {
      this.paintingRoute = undefined
      if (this.view.getVisible()) this.view.setVisible(false)
      return
    }
    const shown = visible && this.state.phase === 'ready' && !/\/workspace\/settings\//u.test(this.view.webContents.getURL())
    if (!shown) this.discardDialogBacking()
    if (!shown && this.view.getVisible()) this.view.setVisible(false)
    // Settings hides the view while changing locale; its navigation labels still need updates.
    if (this.state.phase === 'ready') this.applyLocale()
    const pathname = this.pageURL(this.view.webContents.getURL() || 'about:blank').pathname
    const landingComposerWidth = pathname === '/workspace/c/new' ? this.presentation.landingComposerWidth : undefined
    if (!visible && !measureHiddenLanding && landingComposerWidth === undefined) return
    const windowDialog = this.modalOpen && !this.modalOpening
    const modulePage = new RegExp(MODULE_ROUTE_PATTERN, 'u').test(pathname)
    const background = modulePage ? moduleBackground : fallback
    const viewZoom = this.view.webContents.getZoomFactor()
    const hostCenter = this.presentation.landingComposerCenter
    // Native bounds are clipped for the resize handle and rounded in DIPs.
    const center = hostCenter === undefined ? undefined : (hostCenter * zoom - x) / viewZoom
    const landingComposerCenter = landingComposerWidth !== undefined && center !== undefined &&
      center - landingComposerWidth / 2 >= 0 && center + landingComposerWidth / 2 <= contentBounds.width / viewZoom
      ? center : undefined
    // Install the seat before any modal appears. CSS follows native resizing in the same paint;
    // opening/closing a dialog must not asynchronously replace root positioning or transparency.
    const viewportScript = chatDialogViewportScript({
      x: x / viewZoom, y: y / viewZoom, width: contentBounds.width / viewZoom, height: contentBounds.height / viewZoom,
      windowWidth: width / viewZoom, windowHeight: height / viewZoom, background,
      landingComposerWidth, landingComposerCenter
    })
    if (this.state.phase === 'ready' &&
        (this.dialogViewport?.pathname !== pathname || this.dialogViewport.script !== viewportScript)) {
      const script = guardChatDialogViewportScript(viewportScript, new URL(this.view.webContents.getURL()).pathname, ++this.dialogViewportRevision)
      const ready = this.view.webContents.executeJavaScript(script).then(() => {}, () => {
        if (this.dialogViewport?.ready === ready) this.dialogViewport = undefined
        this.note('[enterprise-chat] dialog_viewport_failed')
      })
      this.dialogViewport = { pathname, script: viewportScript, ready }
    }
    if (!visible && !measureHiddenLanding) return
    const target = windowDialog ? { x: 0, y: 0, width, height } : contentBounds
    // macOS can present a retained WebContentsView above a sibling cover for
    // one frame. Keep its full viewport outside the window until it has painted.
    // Recompute from the current presentation on reveal, including any resize.
    const park = shown && (this.paintingRoute || (this.pendingRoutePaint && !this.view.getVisible()))
    const nextBounds = park ? { ...target, x: -target.width - 1 } : target
    const currentBounds = this.view.getBounds()
    if (!currentBounds || currentBounds.x !== nextBounds.x || currentBounds.y !== nextBounds.y ||
      currentBounds.width !== nextBounds.width || currentBounds.height !== nextBounds.height) this.view.setBounds(nextBounds)
    // The seat paints the previous backing color; the native view stays transparent across modals.
    const backing = this.state.phase === 'ready' ? '#00000000' : background
    if (this.viewBackground !== backing) { this.view.setBackgroundColor(backing); this.viewBackground = backing }
    if (this.state.phase === 'ready') this.applyTheme()
    // A newly visible native view can otherwise composite with its previous bounds or backing.
    const preparing = this.preparingLanding?.view === this.view && this.preparingLanding.url === this.view.webContents.getURL()
    if (shown && !preparing && !this.view.getVisible()) {
      if (this.pendingRoutePaint) this.paintRoute(this.view, this.pendingRoutePaint)
      this.view.setVisible(true)
    }
  }

  /** Theme reaches the document on every presentation, load and in-page route change. */
  private applyTheme(view = this.view): void {
    const theme = this.presentation?.theme
    if (!view || !theme) return
    const palette = this.presentation?.palette
    void view.webContents.executeJavaScript(moduleThemeScript(theme, palette, this.base ? new URL(this.base).pathname : '/')).then((result: unknown) => {
      const summary = `theme=${theme} palette=${palette ? palette.surface.join(' ') : 'absent'} ${typeof result === 'string' ? result : 'unreported'}`
      if (summary === this.appearance) return
      this.appearance = summary
      this.note(`[enterprise-chat] appearance ${summary}`)
    }).catch(() => this.note('[enterprise-chat] appearance_delivery_failed'))
  }

  /** Business routing uses a base-relative pathname; physical URLs stay at the browser boundary. */
  private pageURL(value: string): URL {
    const url = new URL(value)
    const pathname = this.base && url.origin === this.origin ? enterpriseChatPathname(url.pathname, new URL(this.base).pathname) : ''
    url.pathname = pathname || '/'
    return url
  }

  private entryURL(path: string, base: string): string {
    const url = resolveEnterpriseUrl(path, base)
    url.searchParams.set('embed', 'dsh')
    url.searchParams.set('dshTheme', this.presentation?.theme ?? 'light')
    if (this.presentation?.locale) url.searchParams.set('dshLocale', this.presentation.locale)
    return url.href
  }

  private applyLocale(view = this.view): void {
    const locale = this.presentation?.locale
    if (!view || !locale) return
    void view.webContents.executeJavaScript(chatLocaleScript(locale)).catch(() => this.note('[enterprise-chat] locale_delivery_failed'))
  }

  private connect(explicitRetry = false): Promise<void> {
    // Sidebar/history reads retain the failure. User and scheduled retries may
    // leave it; logout and account changes discard the old connection entirely.
    if (this.backoffScheduled) return this.pending ?? Promise.resolve()
    if (this.pending) return this.pending
    if (this.state.phase === 'error' && !explicitRetry) {
      return Promise.reject(this.connectionError ?? new Error('Enterprise Chat connection failed.'))
    }
    const state = this.enterprise.snapshot()
    if (!state.connected || !state.connectionKey || !this.owner || this.owner.isDestroyed()) return Promise.resolve()
    const generation = this.generation
    const key = state.connectionKey
    this.key = key
    this.connectionError = undefined
    if (!this.view || this.state.phase === 'error') this.state = { phase: 'loading' }
    this.layout()
    this.notify()
    const operation = this.exchange(key, generation)
    this.pending = operation
    void operation.finally(() => { if (this.pending === operation) this.pending = undefined })
    return operation
  }

  private async exchange(key: string, generation: number): Promise<void> {
    let stage: ExchangeStage = 'session'
    try {
      const credential = await this.enterprise.webSession(key)
      if (generation !== this.generation || this.key !== key || !this.owner || this.owner.isDestroyed()) return
      if (!this.view) {
        const origin = new URL(credential.base).origin
        this.origin = origin
        this.base = credential.base
        const isolated = this.isolated ?? session.fromPartition(`enterprise-chat-${randomUUID()}`)
        isolated.setPermissionRequestHandler((_contents, permission, callback, details) => {
          callback(permission === 'clipboard-sanitized-write' && details.requestingUrl.startsWith(origin + '/'))
        })
        isolated.setPermissionCheckHandler((_contents, permission, requestingOrigin) => permission === 'clipboard-sanitized-write' && requestingOrigin === origin)
        const view = createWorkspaceView(isolated, credential.base, this.note, (source, url) => {
          if (generation !== this.generation || this.view !== source || !this.owner || this.owner.isDestroyed()) return
          this.hostedApps.open(source.webContents.getURL(), url, credential.base, isolated, this.owner, this.presentation)
        })
        // Observe successful saves on this identity-owned browser session. Use the
        // server's current profile and permissions rather than request data.
        isolated.webRequest.onCompleted({ urls: [
          resolveEnterpriseUrl('/api/v1/dsh/capabilities/*/availability', credential.base).href,
          ...[...PROFILE_WRITE_METHODS.keys()].flatMap(path => [resolveEnterpriseUrl(path, credential.base).href, resolveEnterpriseUrl('/workspace' + path, credential.base).href])
        ] }, details => {
          if (generation !== this.generation || this.view !== view || this.key !== key) return
          if (details.statusCode !== 200 || (details.webContentsId !== view.webContents.id &&
            (!this.settingsView || details.webContentsId !== liveWebContents(this.settingsView)?.id))) return
          const saved = this.pageURL(details.url)
          if (saved.origin !== origin) return
          const apiPath = saved.pathname.replace(/^\/workspace\//u, '/')
          if (PROFILE_WRITE_METHODS.get(apiPath) === details.method) {
            void this.enterprise.profileUpdated(key).catch(() => this.note('[enterprise-chat] saved_profile_refresh_failed'))
          } else if (details.method === 'PUT' && /^\/api\/v1\/dsh\/capabilities\/[1-9][0-9]*\/availability$/u.test(saved.pathname)) {
            if (this.owner && !this.owner.isDestroyed()) this.owner.webContents.send('enterprise-chat:tools-changed')
          }
        })
        view.setBackgroundColor(this.presentation?.theme === 'dark' ? '#141416' : '#ffffff')
        view.webContents.ipc?.handle('enterprise-chat:sidebar-layout', (event, scope: unknown, value?: unknown) => {
          const user = this.enterprise.snapshot()
          const url = this.pageURL(view.webContents.getURL())
          if (this.view !== view || generation !== this.generation || event.senderFrame !== view.webContents.mainFrame ||
              url.origin !== origin || !url.pathname.startsWith('/workspace/') || !user.connected || !user.tenant?.id || !user.user?.id ||
              scope !== 'sidebar:' + user.tenant.id + ':' + user.user.id + ':desktop') throw new Error('Sidebar scope mismatch.')
          return sidebarLayout(credential.base, String(scope), value)
        })
        view.webContents.on('ipc-message', (event, channel, input: unknown) => {
          if (generation !== this.generation || this.view !== view || event.senderFrame !== view.webContents.mainFrame) return
          const url = this.pageURL(view.webContents.getURL())
          if (url.origin !== origin || !url.pathname.startsWith('/workspace/')) return
          if (!input || typeof input !== 'object') return
          const report = input as Record<string, unknown>
          // Creation can race the SPA promotion from /c/new to the persisted id.
          // Accept that one transition; all other stale-path reports stay rejected.
          const creation = report.creation && typeof report.creation === 'object' ? report.creation as Record<string, unknown> : undefined
          const promotedCreation = channel === 'enterprise-chat:project-conversation-created' &&
            report.path === '/workspace/c/new' && typeof creation?.conversationId === 'string' &&
            url.pathname === `/workspace/c/${creation.conversationId}`
          if (report.path !== url.pathname && !promotedCreation) return
          if (channel === 'enterprise-chat:primary') {
            const value = report.primary
            if (typeof value !== 'string' || value.length > 64) return
            const match = /^(-?\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%$/u.exec(value)
            const primary = match && Number(match[2]) <= 100 && Number(match[3]) <= 100 ? `hsl(${value})` : undefined
            if (primary !== this.brandPrimary) { this.brandPrimary = primary; this.notify() }
            return
          }
          if (channel === 'enterprise-chat:modal') {
            if (typeof report.open !== 'boolean') return
            const changed = report.open !== this.modalOpen
            const request = changed ? ++this.modalRequest : this.modalRequest
            const opening = report.open && changed
            this.modalOpen = report.open
            const owner = this.owner
            if (opening && owner && this.presentation?.visible && !this.presentation.settings) {
              const backing = this.modalBacking ??= new ChatDialogBacking(owner, () => this.capture(owner),
                () => loadWithin(view.webContents.capturePage(), 1_500), this.note)
              this.modalOpening = true
              void backing.hold().then(() => {
                if (request !== this.modalRequest || this.modalBacking !== backing || !this.modalOpen || this.view !== view) return
                this.modalOpening = false
                this.layout()
                if (this.presentation?.visible) view.webContents.focus()
              })
            } else {
              if (!report.open) this.modalOpening = false
              this.layout()
              if (!report.open) void this.modalBacking?.release()
              if (opening && this.presentation?.visible && !this.presentation.settings) view.webContents.focus()
            }
            return
          }
          if (channel === 'enterprise-chat:navigation') {
            try {
              const initial = !this.navigation
              const next = parseEnterpriseNavigation(report.navigation)
              const nav = next.v2
              const account = this.enterprise.snapshot()
              if (nav?.state === 'ready' && (nav.tenantId !== account.tenant?.id || nav.userId !== account.user?.id)) {
                throw new Error('Invalid sidebar account.')
              }
              this.navigation = next
              if (nav && nav.homeAccess !== 'granted') this.routes.clear()
              if (this.sidebar && (!nav || this.sidebar.scope !== 'sidebar:' + nav.tenantId + ':' + nav.userId + ':desktop' ||
                !this.navigation.entries.some(row => row.id === this.sidebar?.entry.id))) {
                this.closeSidebar()
                this.layout()
              }
              if (initial) this.scheduleSettingsSeat()
              this.notify()
            }
            catch {
              if (this.navigation?.v2 || (report.navigation && typeof report.navigation === 'object' && 'navigationV2' in report.navigation)) {
                this.closeSidebar()
                this.navigation = { entries: [], homeLabel: '', v2: { tenantId: '', userId: '', revision: '', state: 'error', homeAccess: 'hidden' } }
                this.layout()
                this.notify()
              }
              this.note('[enterprise-chat] invalid_navigation_report')
            }
            return
          }
          if (channel === 'enterprise-chat:running') {
            try {
              const running = parseRunningConversations(report.ids)
              if (running.join() === this.running.join()) return
              this.running = running
              this.notify()
            } catch { this.note('[enterprise-chat] invalid_running_report') }
            return
          }
          if (channel === 'enterprise-chat:project-conversation-created') {
            try { this.projects?.conversationCreated(report.creation) }
            catch { this.note('[enterprise-chat] invalid_project_creation_report') }
            return
          }
          if (channel !== 'enterprise-chat:landing' || !/^\/workspace\/c\/[a-zA-Z0-9_-]+$/u.test(url.pathname) || typeof report.landing !== 'boolean') return
          this.landing = url.pathname === '/workspace/c/new' && report.landing
          this.landingPath = url.pathname
          this.notify()
        })
        view.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
          if (isMainFrame && !isInPlace && generation === this.generation && this.view === view) {
            this.resetModalPresentation()
            this.dialogViewport = undefined
            this.landing = undefined
            this.landingPath = undefined
            this.layout()
            // Streams belong to the outgoing document; the next one reports its own.
            if (this.running.length) { this.running = []; this.notify() }
          }
        })
        view.webContents.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
          if (isMainFrame && generation === this.generation && this.view === view) {
            if (!this.onWorkspace()) {
              this.noteDocumentLeftWorkspace()
              return
            }
            this.resetModalPresentation()
            view.webContents.send('enterprise-chat:sync-modal')
            // New Chat can navigate to the same blank route without changing
            // React's landing value, so the page may not report it a second time.
            // A report already delivered for the current path also survives the
            // navigation event; other routes must establish their own state.
            if (this.landingPath !== this.pageURL(view.webContents.getURL()).pathname) {
              this.landing = undefined
              this.landingPath = undefined
            }
            this.layout()
            if (this.state.phase === 'ready') this.applyTheme()
            if (this.state.phase === 'ready') this.applyLocale()
            this.notify()
          }
        })
        view.webContents.on('render-process-gone', () => {
          if (generation !== this.generation || this.view !== view) return
          this.clear('chat'); this.state = { phase: 'error' }; this.note('[enterprise-chat] renderer_gone'); this.notify()
        })
        // did-navigate reports only committed main-frame responses. A failed
        // API request, iframe or settings view must not blank a healthy page.
        let serverError = false
        view.webContents.on('did-navigate', (_event, url, status) => {
          if (generation !== this.generation || this.view !== view) return
          serverError = status >= 500 && status < 600 && /^\/workspace(?:\/|$)/u.test(this.pageURL(url).pathname)
          if (!serverError) return
          this.documentFailed = true
          this.resetModalPresentation()
          this.layout()
          this.notify()
        })
        view.webContents.on('did-finish-load', () => {
          if (generation !== this.generation || this.view !== view) return
          // Keep the error visible throughout a retry until the replacement loads.
          this.documentFailed = serverError
          if (this.pageURL(view.webContents.getURL()).pathname.match(/^\/workspace(?:\/|$)/u) !== null) {
            // Host-owned module styles live in this document until the next full load replaces it.
            if (!serverError) void view.webContents.insertCSS(`${MODULE_THEME_CSS}\n${chatLayoutCss(process.platform)}`).catch(() => this.note('[enterprise-chat] module_style_failed'))
            this.dialogViewport = undefined
            this.state = { phase: 'ready' }; this.syncSettings(); this.layout(); this.notify()
          } else {
            this.noteDocumentLeftWorkspace()
          }
        })
        this.isolated = isolated
        this.view = view
        this.owner.contentView.addChildView(view)
        this.restackDesktopDialog?.()
      }
      const view = this.view
      if (!view) throw new Error('Enterprise page unavailable.')
      stage = 'cookie'
      await this.setSessionCookie(view.webContents.session, credential)
      if (generation !== this.generation) return
      if (!this.projects && this.isolated && this.origin) {
        const isolated = this.isolated, origin = this.origin
        const account = this.enterprise.snapshot()
        this.projects = new EnterpriseChatProjects({
          epoch: generation, expectedUserId: account.user?.id, expectedTenantId: account.tenant?.id,
          fetch: (path, init) => {
            if (generation !== this.generation || isolated !== this.isolated || !this.enterprise.snapshot().connected) throw new Error('Project identity changed.')
            return isolated.fetch(resolveEnterpriseUrl(path, this.base ?? origin).href, init)
          },
          renew: () => this.connect(), note: this.note,
          changed: state => {
            if (generation !== this.generation) return
            const owner = this.notificationWindow?.() ?? this.owner
            if (owner && !owner.isDestroyed()) owner.webContents.send('enterprise-chat:projects-changed', { ...state, identityLabel: account.user?.display_name || account.user?.username || account.user?.name || account.user?.id })
            if (this.view && !this.view.webContents.isDestroyed()) this.view.webContents.send('enterprise-chat:projects-changed')
          }
        })
        if (this.projectsRequested) this.projects.start()
        if (!this.projectFocusBound) { app.on('browser-window-focus', this.refreshProjectsOnFocus); this.projectFocusBound = true }
      }
      stage = this.renewalMode ? 'renew' : 'load'
      const reloaded = !this.onWorkspace()
      if (reloaded) {
        this.offWorkspaceRecovery = this.renewalMode
        try {
          await loadWithin(view.webContents.loadURL(this.entryURL('/workspace/', credential.base)), DOCUMENT_LOAD_TIMEOUT_MS)
        } finally { this.offWorkspaceRecovery = false }
      }
      if (generation !== this.generation) return
      if (!this.onWorkspace()) {
        this.noteDocumentLeftWorkspace()
        return
      }
      // The workspace shell finishes before the client decides it is logged in.
      // A recovery reload must keep its attempt count until a later renewal
      // finds the document still here; otherwise every login redirect starts over.
      const recovering = reloaded && this.offWorkspaceAttempt > 0
      this.renewalMode = true
      this.initialAttempt = 0
      this.renewalAttempt = 0
      if (!recovering) this.offWorkspaceAttempt = 0
      if (this.state.phase !== 'ready') {
        this.state = { phase: 'ready' }
        this.notify()
      }
      this.layout()
      this.syncSettings()
      if (generation !== this.generation) return
      if (!this.onWorkspace()) {
        if (!this.backoffScheduled) this.noteDocumentLeftWorkspace()
        return
      }
      if (!recovering) this.offWorkspaceAttempt = 0
      this.armTimer(Math.max(1000, credential.expiresAt - Date.now() - 30_000), key, false)
      this.note('[enterprise-chat] session_ready')
    } catch (error) {
      if (generation !== this.generation) return
      this.recoverExchange(key, error, stage)
    }
  }

  private onWorkspace(): boolean {
    const view = this.view
    if (!view || view.webContents.isDestroyed()) return false
    try { return this.pageURL(view.webContents.getURL()).pathname.match(/^\/workspace(?:\/|$)/u) !== null }
    catch { return false }
  }

  private cancelTimer(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.backoffScheduled = false
  }

  /** One timer owns both the normal renewal and failure backoff. The callback drops its own mutex before connecting. */
  private armTimer(delayMs: number, key: string, backoff: boolean): void {
    clearTimeout(this.timer)
    const generation = this.generation
    this.backoffScheduled = backoff
    this.timer = setTimeout(() => {
      this.backoffScheduled = false
      this.timer = undefined
      if (generation !== this.generation || this.key !== key) return
      const state = this.enterprise.snapshot()
      if (!state.connected || state.connectionKey !== key) return
      void this.connect(true)
    }, delayMs)
  }

  private failExchange(key: string, error: unknown, stage: ExchangeStage): void {
    this.clear(isRetryableChatExchangeError(error) ? 'chat' : 'account')
    this.connectionError = error
    this.key = key
    this.state = { phase: 'error' }
    this.note(`[enterprise-chat] session_failed stage=${stage} ${exchangeErrorLabel(error)}`)
    this.notify()
  }

  private recoverExchange(key: string, error: unknown, stage: ExchangeStage): void {
    const keepDocument = this.renewalMode && !!this.view && !this.view.webContents.isDestroyed()
    if (!isRetryableChatExchangeError(error)) {
      this.failExchange(key, error, stage)
      return
    }
    if (keepDocument) {
      if (!this.onWorkspace()) {
        if (!this.continueOffWorkspace(key, error, stage)) this.failExchange(key, error, stage)
        return
      }
      this.offWorkspaceAttempt = 0
      this.note(`[enterprise-chat] session_renew_failed stage=${stage} ${exchangeErrorLabel(error)}`)
      const delay = backoffDelay(backoffStep(RENEWAL_BACKOFF_MS, this.renewalAttempt))
      this.renewalAttempt += 1
      this.armTimer(delay, key, true)
      this.notify()
      return
    }
    if (this.initialAttempt >= INITIAL_BACKOFF_MS.length) {
      this.failExchange(key, error, stage)
      return
    }
    const delay = backoffDelay(backoffStep(INITIAL_BACKOFF_MS, this.initialAttempt))
    this.initialAttempt += 1
    this.note(`[enterprise-chat] session_retry stage=${stage} attempt=${this.initialAttempt} ${exchangeErrorLabel(error)}`)
    if (this.view) {
      const attempt = this.initialAttempt
      this.clear('chat')
      this.initialAttempt = attempt
      this.key = key
    }
    this.state = { phase: 'loading' }
    this.armTimer(delay, key, true)
    this.notify()
  }

  /**
   * A document that has reached /workspace can recover from a later login redirect.
   * A redirect during an in-flight recovery must not spend another attempt.
   * The first load, before any workspace document, stays a terminal error.
   */
  private noteDocumentLeftWorkspace(): void {
    const key = this.key
    const state = this.enterprise.snapshot()
    const sameAccount = Boolean(key) && state.connected && state.connectionKey === key
    const canRecover = this.renewalMode && sameAccount && !!this.view && !this.view.webContents.isDestroyed()
    if (canRecover && (this.backoffScheduled || this.offWorkspaceRecovery)) {
      this.renewalMode = true
      this.state = { phase: 'loading' }
      this.layout()
      this.note('[enterprise-chat] renewal_left_workspace')
      this.notify()
      return
    }
    if (canRecover && key) {
      const redirect = new Error('Chat left the workspace.')
      if (!this.continueOffWorkspace(key, redirect, 'renew')) this.failExchange(key, redirect, 'renew')
      return
    }
    this.cancelTimer()
    if (this.state.phase !== 'error') {
      this.state = { phase: 'error' }
      this.layout()
      this.note('[enterprise-chat] unexpected_login_redirect')
      this.notify()
    }
  }

  /** did-finish-load must not reset this counter; only success and clear() do. */
  private continueOffWorkspace(key: string, error: unknown, stage: ExchangeStage): boolean {
    if (this.offWorkspaceAttempt >= INITIAL_BACKOFF_MS.length) return false
    const delay = backoffDelay(backoffStep(INITIAL_BACKOFF_MS, this.offWorkspaceAttempt))
    this.offWorkspaceAttempt += 1
    this.state = { phase: 'loading' }
    this.layout()
    this.note(`[enterprise-chat] session_renew_failed stage=${stage} ${exchangeErrorLabel(error)}`)
    this.armTimer(delay, key, true)
    this.notify()
    return true
  }

  private discardDialogBacking(): void {
    this.modalOpening = false
    this.modalBacking?.dispose()
    this.modalBacking = undefined
  }

  private resetModalPresentation(): void {
    this.modalRequest++
    this.modalOpen = false
    this.discardDialogBacking()
  }

  private clear(scope: 'chat' | 'account' = 'account'): void {
    // Hosted documents share the cookie jar. Keep its identity key while Chat is
    // down so an account change still invalidates the partition before reconnect.
    const account = this.enterprise.snapshot()
    const retainSession = scope === 'chat' && this.hostedApps.hasOpenWindows &&
      account.connected && !!this.key && account.connectionKey === this.key
    this.releaseSpare()
    this.documentFailed = false
    this.pendingRoutePaint = undefined
    this.paintingRoute = undefined
    this.connectionError = undefined
    // A new account must not inherit the previous session's focus floor.
    this.profileFocusAt = -Infinity
    if (this.projectFocusBound) { app.removeListener('browser-window-focus', this.refreshProjectsOnFocus); this.projectFocusBound = false }
    this.projects?.dispose()
    this.projects = undefined
    this.projectsRequested = false
    this.resetModalPresentation()
    this.viewBackground = undefined
    this.dialogViewport = undefined
    this.preparingLanding = undefined
    this.closeSettings()
    this.brandPrimary = undefined
    this.landing = undefined
    this.landingPath = undefined
    this.closeSidebar()
    this.navigation = undefined
    this.navigationRequest++
    this.generation += 1
    this.initialAttempt = 0
    this.renewalAttempt = 0
    this.offWorkspaceAttempt = 0
    this.offWorkspaceRecovery = false
    this.backoffScheduled = false
    this.renewalMode = false
    clearTimeout(this.timer)
    this.timer = undefined
    this.pending = undefined
    if (!retainSession) this.key = undefined
    this.origin = undefined
    this.base = undefined
    this.routes.clear()
    this.deletedConversations.clear()
    this.running = []
    const view = this.view
    const isolated = this.isolated
    this.view = undefined
    if (!retainSession) {
      this.isolated = undefined
      this.hostedApps.clear()
    }
    if (view) {
      if (this.owner && !this.owner.isDestroyed()) this.owner.contentView.removeChildView(view)
      liveWebContents(view)?.close()
    }
    isolated?.webRequest.onCompleted(null)
    if (isolated && !retainSession) {
      void isolated.clearStorageData().then(() => isolated.closeAllConnections()).catch(() => this.note('[enterprise-chat] session_cleanup_failed'))
    }
    this.state = { phase: 'idle' }
  }

  private releaseOwnerListeners(): void {
    this.owner?.off('resize', this.fitVisibleViewToWindow)
    this.owner?.off('closed', this.ownerClosed)
    // Keep the original WebContents reference: a destroyed native window may
    // no longer allow its webContents getter to be read during updater cleanup.
    this.ownerContents?.removeListener('did-start-navigation', this.ownerNavigation)
    this.ownerContents?.removeListener('did-navigate', this.acceptPresentation)
    // A cancelled navigation has no commit.
    this.ownerContents?.removeListener('did-stop-loading', this.acceptPresentation)
    this.ownerNavigating = false
    this.ownerContents = undefined
  }

  dispose(): void {
    app.removeListener('browser-window-focus', this.refreshProfileOnFocus)
    this.releaseOwnerListeners()
    this.unsubscribe()
    this.clear()
    // Logout destroys this view instead of publishing a disconnect of its own. The page
    // stays mounted, so without this snapshot the next login repeats the previous
    // connected state and account-scoped surfaces keep the old account's data.
    this.notifyDisposed()
    this.owner = undefined
  }

  private notifyDisposed(): void {
    const window = this.notificationWindow?.() ?? this.owner
    if (!window || window.isDestroyed()) return
    try {
      const contents = window.webContents
      if (!contents.isDestroyed()) contents.send('enterprise-chat:changed', this.snapshot())
    } catch {
      // Window teardown can revoke the webContents getter; a shutting-down page needs no snapshot.
    }
  }
}
