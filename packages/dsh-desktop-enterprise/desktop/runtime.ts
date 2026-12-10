import { createEnterpriseMobileExtension } from './mobile/mobile-extension'
import type { PhoneImagePreview, PhonePromptEchoHost } from './mobile/mobile-rpc'
import { phoneImagePreviewScript } from '../phone-image-preview.js'
import type { PhonePromptEcho } from '../phone-prompt-echo.js'
import { phonePromptAbandonScript, phonePromptEchoScript } from '../phone-prompt-echo.js'
import { join } from 'node:path'
import { adoptLegacyCloudState } from '../legacy-cloud-state.js'
import { app, ipcMain, net, Notification, safeStorage, screen, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { PublishTracker, type TrackerEvent } from './publish-tracker'
import { startEnterpriseDesktop } from './enterprise-desktop'
import { EnterpriseChatView } from './chat-view'
import { createElectronEnterpriseFetch } from './platform-fetch'
import { assertEnterpriseSender, isEnterpriseAppUrl } from './ipc-policy'
import { parseDesktopSettingsAction } from './shared/desktop-settings'
import { bundledHarnessVersion } from '../../../src/main/version-info'
import { allowInsecureEnterpriseLoopback, enterpriseLoginFromArgv, parseEnterpriseLoginLink, parseWorkbenchLink, registerEnterpriseLoginProtocol, workbenchLinkFromArgv } from './login-link'
import { handleWorkbenchLink } from './workbench-link'
import type { WorkbenchDeepLink } from 'dsh-desktop-enterprise/deep-link'
import { appendWindowLayoutLog, startWindowLayoutProbe } from './window-layout-probe'

export interface EnterpriseProductContext {
  userDataPath: string
  dshHome: string
  safeMode: boolean
  version: string
}

export interface EnterpriseHostActions {
  checkForUpdates(): Promise<void>
  showLogs(): Promise<void>
  restartInSafeMode(): void
}

/** Initialized by the shell before Host launch; never mutates the shell environment. */
export async function createEnterpriseProductRuntime(context: EnterpriseProductContext) {
  if (context.safeMode) return { hostEnvironment: () => ({}), attachWindow() {}, async dispose() {} }
  adoptLegacyCloudState(join(context.dshHome, 'desktop-workbenches'))
  let mainWindow: BrowserWindow | undefined
  let layoutProbe: { stop(): void } | undefined
  let enterpriseChat: EnterpriseChatView | undefined
  let disposed = false
  let actions: EnterpriseHostActions | undefined
  const channels = new Set<string>()
  const enterpriseDesktop = await startEnterpriseDesktop({
    userDataPath: context.userDataPath,
    desktopVersion: context.version,
    productName: app.getName(),
    activateDesktop: () => { mainWindow?.show(); mainWindow?.focus() },
    safeStorage,
    fetchImpl: createElectronEnterpriseFetch(net.fetch.bind(net)),
    allowInsecureLoopback: allowInsecureEnterpriseLoopback(),
    note: line => console.info(line)
  })
  // F009 F1: follow in-flight publishes and applications; notify on change; hand "online" to the Harness for the version swap.
  const chinese = () => app.getLocale().startsWith('zh')
  const pendingOnline: Array<{ path: string; packageName: string }> = []
  const relayOnline = (): void => {
    if (!mainWindow || mainWindow.isDestroyed() || !isEnterpriseAppUrl(mainWindow.webContents.getURL())) return
    for (const item of pendingOnline.splice(0)) mainWindow.webContents.send('enterprise:workbench-publish-online', item)
  }
  const notifyPublishChange = (event: TrackerEvent): void => {
    const zh = chinese()
    const name = event.item.name || event.item.packageName || (zh ? '工作台' : 'Workbench')
    const approvers = Array.isArray(event.progress.approvers) ? (event.progress.approvers as unknown[]).filter((value): value is string => typeof value === 'string') : []
    const reason = typeof event.progress.rejectReason === 'string' ? event.progress.rejectReason : ''
    const labels: Record<string, [string, string]> = event.item.action === 'apply'
      ? { approved: ['权限申请已通过', 'Permission application approved'], rejected: ['权限申请被驳回', 'Permission application rejected'], cancelled: ['权限申请已取消', 'Permission application cancelled'], failed: ['权限申请出错', 'Permission application failed'] }
      : { waiting_approval: ['等待审批', 'Waiting for approval'], online: ['已上线', 'Online'], rejected: ['被驳回', 'Rejected'], failed: ['上线失败', 'Failed to go online'], checking: ['平台检查中', 'Platform checks running'] }
    const label = labels[event.item.state]
    if (!label) return
    const body = reason ? (zh ? `原因：${reason}` : `Reason: ${reason}`) : approvers.length ? (zh ? `审批人：${approvers.join('、')}` : `Approvers: ${approvers.join(', ')}`) : undefined
    if (typeof Notification?.isSupported === 'function' && !Notification.isSupported()) return
    try {
      const notification = new Notification({ title: `${name} · ${label[zh ? 0 : 1]}`, ...(body ? { body } : {}) })
      notification.on('click', () => { mainWindow?.show(); mainWindow?.focus() })
      notification.show()
    } catch (error) { console.warn('[enterprise] publish notification failed', error) }
  }
  const tracker = new PublishTracker({
    file: join(context.userDataPath, 'cloud-publish-tracking.json'),
    poll: async item => {
      const state = enterpriseDesktop.snapshot()
      if (!state.connected || !state.connectionKey) return null
      const result = await enterpriseDesktop.cloudPublish({ action: 'status', path: item.path, connectionKey: state.connectionKey })
      return result && typeof result === 'object' ? result as Record<string, unknown> : null
    },
    changed: event => {
      notifyPublishChange(event)
      if (event.item.action === 'publish' && event.item.state === 'online' && event.item.packageName) {
        pendingOnline.push({ path: event.item.path, packageName: event.item.packageName })
        relayOnline()
      }
    },
    log: line => console.warn(line)
  })
  const unsubscribePublish = enterpriseDesktop.onCloudPublish(({ path, progress }) => {
    if (progress.action !== 'publish' && progress.action !== 'apply') return
    void tracker.track(path, progress.action, progress.state, { ...(progress.slug ? { name: progress.slug } : {}), ...(progress.packageName ? { packageName: progress.packageName } : {}) })
  })
  void tracker.restore()
  // A missing broker must not silently activate Web/session authentication in Desktop.
  const environment = enterpriseDesktop.harnessEnvironment()
  if (!environment.DSH_DESKTOP_ENTERPRISE_BROKER_URL || !environment.DSH_DESKTOP_ENTERPRISE_BROKER_CAPABILITY) {
    unsubscribePublish(); tracker.stop()
    await enterpriseDesktop.stop()
    throw new Error('Enterprise desktop broker failed to initialize.')
  }
  function requireChat(): EnterpriseChatView {
    if (disposed || !enterpriseChat) throw new Error('Enterprise desktop is not ready.')
    return enterpriseChat
  }
  function assertTrustedMainWindowEvent(event: IpcMainInvokeEvent): BrowserWindow {
    if (disposed) throw new Error('Enterprise desktop is stopping.')
    return assertEnterpriseSender(mainWindow, event)
  }
  function deliverPendingEnterpriseLogin(): void {
    drainWorkbenchLinks()
    relayOnline()
    if (!pendingLoginUrl || !mainWindow || mainWindow.isDestroyed()) return
    if (!isEnterpriseAppUrl(mainWindow.webContents.getURL())) return
    mainWindow.webContents.send('enterprise:login-link', pendingLoginUrl)
    pendingLoginUrl = undefined
  }
  // F009 D1: one link at a time, only with a live main window to host the native confirmation.
  let drainingWorkbenchLinks = false
  function drainWorkbenchLinks(): void {
    if (drainingWorkbenchLinks || disposed || !mainWindow || mainWindow.isDestroyed() || !pendingWorkbenchLinks.length) return
    const link = pendingWorkbenchLinks.shift() as WorkbenchDeepLink
    const parent = mainWindow
    drainingWorkbenchLinks = true
    parent.show(); parent.focus()
    void handleWorkbenchLink(link, {
      desktop: enterpriseDesktop, parent, chinese: app.getLocale().startsWith('zh'),
      notifyDevInstall: ticket => { if (!parent.isDestroyed() && isEnterpriseAppUrl(parent.webContents.getURL())) parent.webContents.send('enterprise:workbench-dev-install', { ticket }) }
    })
      .then(outcome => console.info(`[enterprise] workbench link ${link.action}: ${outcome.outcome}`))
      .catch(error => console.warn('[enterprise] workbench link failed', error))
      .finally(() => { drainingWorkbenchLinks = false; drainWorkbenchLinks() })
  }
  function registerEnterpriseChatHandlers(): void {
    for (const channel of [
      'enterprise-chat:present',
      'enterprise-chat:capture',
      'enterprise-chat:landing-geometry',
      'enterprise-chat:landing-text-motion',
      'enterprise-chat:state',
      'enterprise-chat:retry',
      'enterprise-chat:usage',
      'enterprise-chat:history',
      'enterprise-chat:open',
      'enterprise-chat:remove',
      'enterprise-chat:rename',
      'enterprise-chat:open-page',
      'enterprise-chat:focus-settings',
      'enterprise-chat:projects-state',
      'enterprise-chat:project-action',
      'enterprise-chat:project-conversations'
    ]) {
      channels.add(channel)
    }

    ipcMain.handle('enterprise-chat:projects-state', (event) => {
      assertTrustedMainWindowEvent(event)
      return requireChat().projectsState()
    })
    ipcMain.handle('enterprise-chat:project-action', (event, action: unknown, epoch: unknown) => {
      assertTrustedMainWindowEvent(event)
      if (!enterpriseChat) throw new Error('Project sync unavailable.')
      return enterpriseChat.projectAction(action, epoch)
    })
    ipcMain.handle('enterprise-chat:project-conversations', (event, page: unknown, epoch: unknown) => {
      assertTrustedMainWindowEvent(event)
      if (!enterpriseChat) throw new Error('Project sync unavailable.')
      return enterpriseChat.projectConversations(page, epoch)
    })
    ipcMain.handle('enterprise-chat:landing-geometry', event => {
      const window = assertTrustedMainWindowEvent(event)
      return requireChat().landingGeometry(window)
    })
    ipcMain.handle('enterprise-chat:landing-text-motion', (event, direction: unknown) => {
      assertTrustedMainWindowEvent(event)
      if (direction !== 'in' && direction !== 'out') throw new Error('Invalid landing motion.')
      return requireChat().landingTextMotion(assertTrustedMainWindowEvent(event), direction)
    })
    ipcMain.handle('enterprise-chat:capture', (event) => {
      const window = assertTrustedMainWindowEvent(event)
      return requireChat().capture(window)
    })
    ipcMain.handle('enterprise-chat:focus-settings', (event) => {
      assertTrustedMainWindowEvent(event)
      requireChat().focusSettings()
    })
    ipcMain.handle('enterprise-chat:present', (event, presentation: unknown) => {
      const window = assertTrustedMainWindowEvent(event)
      return requireChat().present(window, presentation)
    })
    ipcMain.handle('enterprise-chat:state', (event) => {
      assertTrustedMainWindowEvent(event)
      return requireChat().snapshot()
    })
    ipcMain.handle('enterprise-chat:retry', (event) => {
      assertTrustedMainWindowEvent(event)
      requireChat().retry()
    })
    ipcMain.handle('enterprise-chat:usage', (event) => {
      assertTrustedMainWindowEvent(event)
      if (!enterpriseChat) throw new Error('Enterprise usage unavailable.')
      return enterpriseChat.usage()
    })
    ipcMain.handle('enterprise-chat:history', (event, page: unknown) => {
      assertTrustedMainWindowEvent(event)
      return requireChat().history(page)
    })
    ipcMain.handle('enterprise-chat:open-page', (event, id: unknown) => {
      assertTrustedMainWindowEvent(event)
      return requireChat().openPage(id)
    })
    ipcMain.handle('enterprise-chat:open', (event, id: unknown, projectId: unknown) => {
      assertTrustedMainWindowEvent(event)
      return requireChat().open(id, projectId)
    })
    ipcMain.handle('enterprise-chat:remove', (event, id: unknown, epoch: unknown) => {
      assertTrustedMainWindowEvent(event)
      if (!enterpriseChat) throw new Error('Enterprise Chat unavailable.')
      return enterpriseChat.remove(id, epoch)
    })
    ipcMain.handle('enterprise-chat:rename', (event, id: unknown, name: unknown, epoch: unknown) => {
      assertTrustedMainWindowEvent(event)
      if (!enterpriseChat) throw new Error('Enterprise Chat unavailable.')
      return enterpriseChat.rename(id, name, epoch)
    })
  }


  const stopLayoutProbe = (): void => { layoutProbe?.stop(); layoutProbe = undefined }
  const closeWindow = (): void => {
    stopLayoutProbe()
    enterpriseChat?.dispose()
    enterpriseChat = undefined
    mainWindow = undefined
  }
  // `closed` and updater restart can run after Electron has destroyed the native window.
  const releaseMainWindow = (window: BrowserWindow | undefined): void => {
    if (!window) return
    window.removeListener('closed', closeWindow)
    if (window.isDestroyed()) return
    window.webContents.removeListener('did-finish-load', deliverPendingEnterpriseLogin)
  }
  try {
    registerEnterpriseChatHandlers()
    for (const channel of ['enterprise:settings-info', 'enterprise:settings-action']) channels.add(channel)
    ipcMain.handle('enterprise:settings-info', event => {
      assertTrustedMainWindowEvent(event)
      return { desktopVersion: context.version, harnessVersion: bundledHarnessVersion(app.getAppPath()) }
    })
    ipcMain.handle('enterprise:settings-action', async (event, value: unknown) => {
      assertTrustedMainWindowEvent(event)
      if (!actions) throw new Error('Desktop settings are not ready.')
      switch (parseDesktopSettingsAction(value)) {
        case 'check-for-updates': await actions.checkForUpdates(); return
        case 'show-harness-log': await actions.showLogs(); return
        case 'safe-mode': actions.restartInSafeMode(); return
      }
    })
    registerEnterpriseLoginProtocol()
    const link = await enterpriseLoginFromArgv(process.argv)
    if (link) pendingLoginUrl = link.url
    const workbenchLink = await workbenchLinkFromArgv(process.argv)
    if (workbenchLink) pendingWorkbenchLinks.push(workbenchLink)
  } catch (error) {
    for (const channel of channels) ipcMain.removeHandler(channel)
    unsubscribePublish(); tracker.stop()
    await enterpriseDesktop.stop()
    throw error
  }
  const onLogin = (): void => { deliverPendingEnterpriseLogin() }
  loginListeners.add(onLogin)
  return {
    hostEnvironment: () => disposed ? {} : { ...enterpriseDesktop.harnessEnvironment(), DSH_ENTERPRISE_LEGACY_CLOUD_PROJECTS: join(context.userDataPath, 'cloud-development') },
    mobileExtension: () => createEnterpriseMobileExtension(
      enterpriseDesktop,
      context.userDataPath,
      app.getName(),
      preview => deliverPhoneImagePreview(mainWindow, preview),
      phonePromptEchoHost(() => mainWindow)
    ),
    attachWindow(window: BrowserWindow, services: EnterpriseHostActions): void {
      if (disposed) throw new Error('Enterprise desktop is stopping.')
      actions = services
      if (mainWindow === window) return
      if (mainWindow) {
        stopLayoutProbe()
        releaseMainWindow(mainWindow)
        enterpriseChat?.dispose()
      }
      mainWindow = window
      // Work mode may never create the Chat view. Watch the host window itself.
      layoutProbe = startWindowLayoutProbe({
        window,
        readScaleFactor: () => screen.getDisplayMatching(window.getBounds()).scaleFactor,
        writeLog: line => appendWindowLayoutLog(join(app.getPath('logs'), 'window-layout.log'), line)
      })
      enterpriseChat = new EnterpriseChatView(enterpriseDesktop, line => console.info(line), () => mainWindow)
      window.webContents.on('did-finish-load', deliverPendingEnterpriseLogin)
      window.once('closed', closeWindow)
      deliverPendingEnterpriseLogin()
    },
    async dispose(): Promise<void> {
      if (disposed) return
      disposed = true
      loginListeners.delete(onLogin)
      for (const channel of channels) ipcMain.removeHandler(channel)
      releaseMainWindow(mainWindow)
      closeWindow()
      unsubscribePublish(); tracker.stop()
      await enterpriseDesktop.stop()
    }
  }
}

const PHONE_IMAGE_PREVIEW_MS = 1_500

/** Push a phone upload's local preview into the open conversation before the model stream paints. */
async function deliverPhoneImagePreview(window: BrowserWindow | undefined, preview: PhoneImagePreview): Promise<void> {
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return
  if (!isEnterpriseAppUrl(window.webContents.getURL())) return
  const script = phoneImagePreviewScript(preview)
  if (script === undefined) return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      window.webContents.executeJavaScript(script, false).then(() => undefined),
      new Promise<void>(resolve => { timer = setTimeout(resolve, PHONE_IMAGE_PREVIEW_MS) })
    ])
  } catch {
    // The page seeds again when the user message is folded.
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function phonePromptEchoHost(currentWindow: () => BrowserWindow | undefined): PhonePromptEchoHost {
  return {
    begin: echo => beginPhonePromptEcho(currentWindow(), echo),
    abandon: requestId => abandonPhonePromptEcho(currentWindow(), requestId)
  }
}

/** Register the desktop's own send echo before the host prompt, using the upload's local jpeg. */
async function beginPhonePromptEcho(window: BrowserWindow | undefined, echo: PhonePromptEcho): Promise<string | undefined> {
  const value = await runPhonePromptScript(window, phonePromptEchoScript(echo))
  return typeof value === 'string' && value !== '' ? value : undefined
}

async function abandonPhonePromptEcho(window: BrowserWindow | undefined, requestId: string): Promise<void> {
  await runPhonePromptScript(window, phonePromptAbandonScript(requestId))
}

async function runPhonePromptScript(window: BrowserWindow | undefined, script: string | undefined): Promise<unknown> {
  if (script === undefined || !window || window.isDestroyed() || window.webContents.isDestroyed()) return undefined
  if (!isEnterpriseAppUrl(window.webContents.getURL())) return undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      window.webContents.executeJavaScript(script, false),
      new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), PHONE_IMAGE_PREVIEW_MS) })
    ])
  } catch {
    return undefined
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

// Capture deep links before Electron ready; no credentials or native runtime are created here.
let pendingLoginUrl: string | undefined
const pendingWorkbenchLinks: WorkbenchDeepLink[] = []
const recentWorkbenchLinks = new Map<string, number>()
const MAX_PENDING_WORKBENCH_LINKS = 8
const loginListeners = new Set<() => void>()
async function acceptLogin(value: string): Promise<void> {
  try {
    pendingLoginUrl = (await parseEnterpriseLoginLink(value)).url
    for (const listener of loginListeners) listener()
  } catch {
    console.warn('[enterprise] invalid login link rejected')
  }
}
async function acceptWorkbenchLink(value: string): Promise<boolean> {
  let link: WorkbenchDeepLink
  try { link = await parseWorkbenchLink(value) } catch { return false }
  // A burst of identical links (double click, retrying tool) asks once.
  const now = Date.now()
  const last = recentWorkbenchLinks.get(link.url)
  if (pendingWorkbenchLinks.some(pending => pending.url === link.url) || (last !== undefined && now - last < 3_000)) return true
  recentWorkbenchLinks.set(link.url, now)
  for (const [url, seen] of recentWorkbenchLinks) if (now - seen >= 3_000) recentWorkbenchLinks.delete(url)
  if (pendingWorkbenchLinks.length >= MAX_PENDING_WORKBENCH_LINKS) { console.warn('[enterprise] workbench link dropped: queue full'); return true }
  pendingWorkbenchLinks.push(link)
  for (const listener of loginListeners) listener()
  return true
}
async function acceptDeepLink(value: string): Promise<void> {
  if (await acceptWorkbenchLink(value)) return
  await acceptLogin(value)
}
app.on('open-url', (event, value) => { event.preventDefault(); void acceptDeepLink(value) })
app.on('second-instance', (_event, argv) => {
  void workbenchLinkFromArgv(argv).then(async link => {
    if (link) { await acceptWorkbenchLink(link.url); return }
    const login = await enterpriseLoginFromArgv(argv)
    if (login) await acceptLogin(login.url)
  }).catch(() => { console.warn('[enterprise] invalid link arguments rejected') })
})
