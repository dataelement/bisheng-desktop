import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { emptyState } from '../packages/dsh-desktop-enterprise/cloud-workbench-state.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const root = '../packages/dsh-desktop-enterprise/desktop/'
const context = { userDataPath: '/fixture/product', dshHome: '/fixture/product/harness', safeMode: false, version: '1.2.3' }
const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }

function fakeWindow(url = 'dsh-app://app/') {
  const window = new EventEmitter()
  const contents = new EventEmitter()
  Object.assign(contents, { mainFrame: { url }, getURL: () => contents.mainFrame.url, send: vi.fn() })
  return Object.assign(window, { webContents: contents, isDestroyed: vi.fn(() => false), show: vi.fn(), focus: vi.fn() })
}
const eventFor = window => ({ sender: window.webContents, senderFrame: window.webContents.mainFrame })

let createRuntime, mocks, runtimes
beforeEach(async () => {
  vi.resetModules()
  runtimes = []
  const app = Object.assign(new EventEmitter(), { getAppPath: vi.fn(() => '/fixture/app'), getPath: vi.fn(() => '/fixture/logs'), getLocale: () => 'en', getName: () => 'Example Dev' })
  const handlers = new Map()
  const views = []
  const gateViews = []
  const probes = []
  const environment = { DSH_DESKTOP_ENTERPRISE_BROKER_URL: 'http://127.0.0.1:1', DSH_DESKTOP_ENTERPRISE_BROKER_CAPABILITY: 'test-only-capability' }
  const accountListeners = new Set()
  const unsubscribePublish = vi.fn()
  const gateListeners = new Set()
  const desktop = {
    snapshot: vi.fn(() => ({ connected: true, phase: 'connected', connectionKey: 'account' })),
    authGateState: vi.fn(() => 'open'),
    refreshIfExpiring: vi.fn(async () => desktop.snapshot()),
    subscribeAuthGateState: vi.fn(listener => { gateListeners.add(listener); return () => gateListeners.delete(listener) }),
    startLogin: vi.fn(async base => ({ authorizationUrl: `${base}/authorize`, base, expiresIn: 300 })),
    cancelLogin: vi.fn(async () => desktop.snapshot()),
    submitManualTicket: vi.fn(async () => desktop.snapshot()),
    retryAuthGate: vi.fn(async () => desktop.authGateState()),
    invalidateCaptcha: vi.fn(),
    abandonLoginAttempt: vi.fn(),
    cloudPublish: vi.fn(async () => ({})), onCloudPublish: vi.fn(() => unsubscribePublish),
    subscribe: listener => { accountListeners.add(listener); return () => accountListeners.delete(listener) },
    harnessEnvironment: vi.fn(() => ({ ...environment })), stop: vi.fn(async () => {})
  }
  const publishGate = state => { desktop.authGateState.mockReturnValue(state); for (const listener of gateListeners) listener(state) }
  class LoginGateView {
    constructor(window, action, options) { Object.assign(this, { window, action, options }); gateViews.push(this) }
    update = vi.fn()
    dispose = vi.fn()
    setDialogOpen = vi.fn()
    clearPasswordSubmissions = vi.fn()
    takePasswordSubmission = vi.fn(async () => undefined)
  }
  const openExternal = vi.fn(async () => {})
  const start = vi.fn(async () => desktop)
  const ipcMain = {
    handle: vi.fn((channel, handler) => { if (handlers.has(channel)) throw new Error('duplicate handler'); handlers.set(channel, handler) }),
    removeHandler: vi.fn(channel => handlers.delete(channel))
  }
  class Chat {
    constructor(...args) { this.args = args; views.push(this) }
    publishAccount = vi.fn()
    resumeNativeSession = vi.fn()
    snapshot = vi.fn(() => ({ phase: 'ready', connected: true, epoch: 3 }))
    present = vi.fn((_window, presentation) => ({ phase: 'ready', presentation }))
    capture = vi.fn(async () => ({ dataURL: 'fixture-frame' }))
    landingGeometry = vi.fn(() => ({}))
    landingTextMotion = vi.fn()
    retry = vi.fn()
    usage = vi.fn(async () => ({ used: 2 }))
    history = vi.fn(async page => ({ page }))
    open = vi.fn(async () => {})
    openPage = vi.fn(async () => {})
    remove = vi.fn(async () => ({ epoch: 4 }))
    rename = vi.fn(async () => {})
    projectsState = vi.fn(() => ({ epoch: 3 }))
    projectAction = vi.fn(async () => ({}))
    projectConversations = vi.fn(async () => ({}))
    focusSettings = vi.fn()
    dispose = vi.fn()
  }
  const parseLink = vi.fn(async value => ({ url: value, serverUrl: 'https://enterprise.example' }))
  const argvLink = vi.fn(async () => undefined)
  const protocol = vi.fn()
  const harnessVersion = vi.fn(() => '0.2.2-test')
  class FakeNotification { static isSupported() { return false } constructor() {} on() {} show() {} }
  vi.doMock('electron', () => ({
    app, ipcMain, net: { fetch: vi.fn() }, safeStorage: {}, Notification: FakeNotification, shell: { openExternal },
    powerMonitor: { on: vi.fn(), removeListener: vi.fn() },
    screen: { getDisplayMatching: vi.fn(() => ({ scaleFactor: 1 })) }
  }))
  vi.doMock(root + 'enterprise-desktop', () => ({ startEnterpriseDesktop: start }))
  vi.doMock(root + 'chat-view', () => ({ EnterpriseChatView: Chat }))
  // Keep runtime/controller integration independent of native login view rendering.
  vi.doMock(root + 'login-gate-view', () => ({ EnterpriseLoginGateView: LoginGateView }))
  vi.doMock(root + 'window-layout-probe', () => ({
    startWindowLayoutProbe: vi.fn(() => { const probe = { stop: vi.fn() }; probes.push(probe); return probe }),
    appendWindowLayoutLog: vi.fn()
  }))
  vi.doMock(root + 'platform-fetch', () => ({ createElectronEnterpriseFetch: () => vi.fn() }))
  const diagnosticLog = { note: vi.fn(), close: vi.fn(async () => {}) }
  vi.doMock(root + 'enterprise-diagnostic-log', () => ({ createEnterpriseDiagnosticLog: () => diagnosticLog }))
  const parseWorkbench = vi.fn(async value => { const url = new URL(value); if (url.hostname !== 'workbench') throw new Error('not a workbench link'); return { url: value, action: url.pathname.slice(1), path: url.searchParams.get('path') } })
  const workbenchArgv = vi.fn(async () => undefined)
  const handleWorkbench = vi.fn(async () => ({ outcome: 'done' }))
  vi.doMock(root + 'login-link', () => ({ allowInsecureEnterpriseLoopback: () => false, enterpriseLoginFromArgv: argvLink, parseEnterpriseLoginLink: parseLink, registerEnterpriseLoginProtocol: protocol, parseWorkbenchLink: parseWorkbench, workbenchLinkFromArgv: workbenchArgv }))
  vi.doMock(root + 'workbench-link', () => ({ handleWorkbenchLink: handleWorkbench }))
  vi.doMock('../src/main/version-info', () => ({ bundledHarnessVersion: harnessVersion }))
  createRuntime = (await import('../packages/dsh-desktop-enterprise/desktop/runtime')).createEnterpriseProductRuntime
  mocks = { diagnosticLog, unsubscribePublish, handleWorkbench, parseWorkbench, accountListeners, gateListeners, publishGate, gateViews, probes, openExternal, app, handlers, views, desktop, start, ipcMain, environment, argvLink, parseLink, protocol, harnessVersion }
})
afterEach(async () => {
  for (const runtime of runtimes) await runtime.dispose()
  mocks.app.removeAllListeners()
  vi.restoreAllMocks()
})

async function startRuntime(overrides = {}) {
  const runtime = await createRuntime({ ...context, ...overrides })
  runtimes.push(runtime)
  return runtime
}
function handler(channel) {
  const callback = mocks.handlers.get(channel)
  if (!callback) throw new Error('Missing IPC handler: ' + channel)
  return callback
}
function attach(runtime, window = fakeWindow()) {
  const actions = { checkForUpdates: vi.fn(async () => {}), showAbout: vi.fn(async () => {}), dismissDesktopDialog: vi.fn(), restackDesktopDialog: vi.fn(), setDesktopOverlayVisible: vi.fn(), showLogs: vi.fn(async () => {}), restartInSafeMode: vi.fn() }
  runtime.attachWindow(window, actions)
  return { window, actions, event: eventFor(window) }
}

describe('enterprise desktop product runtime', () => {
  it('distinguishes a window focus from waking the machine when recovering a workspace', async () => {
    const runtime = await startRuntime()
    const { window } = attach(runtime)
    const { powerMonitor } = await import('electron')
    window.emit('focus')
    await tick()
    expect(mocks.views[0].resumeNativeSession).toHaveBeenCalledWith('focus')
    powerMonitor.on.mock.calls.find(([event]) => event === 'resume')[1]()
    await tick()
    expect(mocks.views[0].resumeNativeSession).toHaveBeenLastCalledWith('wake')
    expect(mocks.desktop.refreshIfExpiring).toHaveBeenCalledTimes(2)
  })

  it('notifies only the active authenticated desktop document on account polls', async () => {
    const runtime = await startRuntime()
    const { onAccountPoll } = mocks.start.mock.calls[0][0]
    const { window } = attach(runtime)
    const sent = () => window.webContents.send.mock.calls.filter(([name]) => name === 'enterprise-chat:account-poll')
    onAccountPoll()
    expect(sent()).toEqual([['enterprise-chat:account-poll']])
    mocks.publishGate('locked')
    onAccountPoll()
    mocks.publishGate('open')
    window.webContents.mainFrame.url = 'https://example.org/'
    onAccountPoll()
    await runtime.dispose()
    onAccountPoll()
    expect(sent()).toHaveLength(1)
  })

  it('persists enterprise notes and drains pending diagnostics on disposal', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const runtime = await startRuntime()
    expect(mocks.diagnosticLog.note).toHaveBeenCalledWith('[enterprise] diagnostics_ready schemaVersion=1 desktopVersion=1.2.3')
    console.info.mockImplementation(() => { throw new Error('console unavailable') })
    expect(() => mocks.start.mock.calls[0][0].note('[enterprise] catalog_unavailable requestId=fixture-trace')).not.toThrow()
    expect(mocks.diagnosticLog.note).toHaveBeenCalledWith('[enterprise] catalog_unavailable requestId=fixture-trace')
    await runtime.dispose()
    expect(mocks.unsubscribePublish).toHaveBeenCalledOnce()
    expect(mocks.diagnosticLog.close).toHaveBeenCalledTimes(1)
  })

  it('does not parse corrupt legacy data or acquire migration locks before authentication', async () => {
    const root = await mkdtemp(join(tmpdir(), 'enterprise-deferred-corrupt-'))
    const directory = join(root, 'desktop-workbenches')
    await mkdir(directory)
    const path = join(directory, 'state.json')
    const original = '{unreadable legacy state'
    await writeFile(path, original)
    try {
      mocks.publishGate('locked')
      const runtime = await startRuntime({ dshHome: root })
      expect(await readFile(path, 'utf8')).toBe(original)
      expect(await readdir(directory)).toEqual(['state.json'])
      mocks.publishGate('open')
      const cancellation = new AbortController()
      cancellation.abort()
      await expect(runtime.prepareForHost(cancellation.signal)).rejects.toMatchObject({ name: 'AbortError' })
      expect(await readFile(path, 'utf8')).toBe(original)
      await expect(runtime.prepareForHost()).rejects.toThrow()
      expect(await readFile(path, 'utf8')).toBe(original)
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  it.each([false, true])('defers legacy data migration until authenticated Host preparation (safe mode: %s)', async safeMode => {
    const root = await mkdtemp(join(tmpdir(), 'enterprise-deferred-adoption-'))
    const directory = join(root, 'desktop-workbenches')
    await mkdir(directory)
    const path = join(directory, 'state.json')
    const original = JSON.stringify({ revision: 1, state: { ...emptyState(), cloudWorkbenches: {} } })
    await writeFile(path, original)
    try {
      mocks.publishGate('locked')
      const runtime = await startRuntime({ dshHome: root, safeMode })
      expect(await readFile(path, 'utf8')).toBe(original)
      expect(await readdir(directory)).toEqual(['state.json'])
      await expect(runtime.prepareForHost()).rejects.toThrow('Enterprise login required')
      expect(await readFile(path, 'utf8')).toBe(original)
      mocks.publishGate('open')
      await runtime.prepareForHost()
      if (safeMode) {
        expect(await readFile(path, 'utf8')).toBe(original)
        expect(await readdir(directory)).toEqual(['state.json'])
      } else {
        expect(await readFile(join(directory, 'enterprise-cloud-v131.json'), 'utf8')).toBe(original)
        expect(JSON.parse(await readFile(path, 'utf8')).state.cloudWorkbenches).toBeUndefined()
        await runtime.prepareForHost()
      }
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  it('awaits broker initialization and returns Host environment without mutating process.env', async () => {
    const started = deferred()
    mocks.start.mockReturnValue(started.promise)
    const before = { ...process.env }
    let completed = false
    const pending = startRuntime().then(runtime => { completed = true; return runtime })
    await tick()
    expect(completed).toBe(false)
    expect(mocks.handlers.size).toBe(0)
    started.resolve(mocks.desktop)
    const runtime = await pending
    expect(completed).toBe(true)
    expect(mocks.start).toHaveBeenCalledWith(expect.objectContaining({ userDataPath: context.userDataPath, desktopVersion: context.version, productName: 'Example Dev' }))
    expect(Object.keys(runtime.hostEnvironment()).sort()).toEqual([...Object.keys(mocks.environment), 'DSH_ENTERPRISE_LEGACY_CLOUD_PROJECTS'].sort())
    expect(runtime.hostEnvironment().DSH_DESKTOP_ENTERPRISE_BROKER_URL).toBe(mocks.environment.DSH_DESKTOP_ENTERPRISE_BROKER_URL)
    // Assert booleans so failures cannot print the caller's real environment values.
    expect(JSON.stringify(process.env) === JSON.stringify(before)).toBe(true)
    const { window } = attach(runtime)
    mocks.start.mock.calls[0][0].activateDesktop()
    expect(window.show).toHaveBeenCalledOnce()
    expect(window.focus).toHaveBeenCalledOnce()
  })

  it.each(['DSH_DESKTOP_ENTERPRISE_BROKER_URL', 'DSH_DESKTOP_ENTERPRISE_BROKER_CAPABILITY'])('rejects a missing %s and stops the partial runtime', async key => {
    delete mocks.environment[key]
    await expect(createRuntime(context)).rejects.toThrow('broker failed to initialize')
    expect(mocks.desktop.stop).toHaveBeenCalledOnce()
    expect(mocks.unsubscribePublish).toHaveBeenCalledOnce()
    expect(mocks.diagnosticLog.close).toHaveBeenCalledOnce()
    expect(mocks.handlers.size).toBe(0)
    expect(mocks.protocol).not.toHaveBeenCalled()
  })

  it('propagates startup failure without registering IPC', async () => {
    mocks.start.mockRejectedValue(new Error('fixture startup failed'))
    await expect(createRuntime(context)).rejects.toThrow('fixture startup failed')
    expect(mocks.diagnosticLog.close).toHaveBeenCalledOnce()
    expect(mocks.handlers.size).toBe(0)
  })

  it('awaits login initialization and rolls back handlers if it fails', async () => {
    const login = deferred()
    mocks.argvLink.mockReturnValue(login.promise)
    let completed = false
    const pending = startRuntime().then(runtime => { completed = true; return runtime })
    await tick()
    expect(completed).toBe(false)
    login.resolve(undefined)
    await pending
    expect(completed).toBe(true)
  })

  it('cleans registered handlers and stops runtime when setup fails after broker startup', async () => {
    mocks.argvLink.mockRejectedValue(new Error('fixture login initialization failed'))
    await expect(createRuntime(context)).rejects.toThrow('fixture login initialization failed')
    expect(mocks.handlers.size).toBe(0)
    expect(mocks.desktop.stop).toHaveBeenCalledOnce()
    expect(mocks.unsubscribePublish).toHaveBeenCalledOnce()
    expect(mocks.diagnosticLog.close).toHaveBeenCalledOnce()
  })

  it('initializes the broker and enforces the login gate in Safe Mode', async () => {
    mocks.publishGate('locked')
    const runtime = await startRuntime({ safeMode: true })
    expect(runtime.hostEnvironment()).toMatchObject(mocks.environment)
    const { event } = attach(runtime)
    expect(mocks.start).toHaveBeenCalledOnce()
    expect(mocks.gateViews).toHaveLength(1)
    expect(mocks.gateViews[0].update).toHaveBeenLastCalledWith(expect.objectContaining({ gateState: 'locked' }))
    expect(mocks.views).toHaveLength(0)
    expect(() => handler('enterprise-chat:state')(event)).toThrow('Enterprise login required')
    const granted = vi.fn()
    const waiting = runtime.waitForAccess().then(granted)
    await tick()
    expect(granted).not.toHaveBeenCalled()
    mocks.publishGate('open')
    await waiting
    expect(granted).toHaveBeenCalledOnce()
    expect(mocks.views).toHaveLength(1)
    expect(handler('enterprise-chat:state')(event).phase).toBe('ready')
    expect(mocks.protocol).toHaveBeenCalledOnce()
    await runtime.dispose()
    expect(mocks.desktop.stop).toHaveBeenCalledOnce()
  })

  it('reports the login overlay as hidden only after the gate publishes open', async () => {
    const runtime = await startRuntime()
    const { actions } = attach(runtime)
    expect(actions.setDesktopOverlayVisible).toHaveBeenCalledWith(false)
  })

  it('dismisses the desktop dialog only when the login overlay locks or unlocks', async () => {
    mocks.publishGate('locked')
    const runtime = await startRuntime()
    const { actions } = attach(runtime)
    expect(actions.dismissDesktopDialog).toHaveBeenCalled()
    expect(actions.setDesktopOverlayVisible).toHaveBeenCalledWith(true)
    actions.dismissDesktopDialog.mockClear()
    actions.setDesktopOverlayVisible.mockClear()
    mocks.publishGate('checking')
    expect(actions.dismissDesktopDialog).not.toHaveBeenCalled()
    expect(actions.setDesktopOverlayVisible).toHaveBeenCalledWith(true)
    actions.dismissDesktopDialog.mockClear()
    actions.setDesktopOverlayVisible.mockClear()
    mocks.publishGate('open')
    expect(actions.dismissDesktopDialog).toHaveBeenCalledOnce()
    expect(actions.setDesktopOverlayVisible).toHaveBeenCalledWith(false)
    actions.dismissDesktopDialog.mockClear()
    actions.setDesktopOverlayVisible.mockClear()
    mocks.publishGate('locked')
    expect(actions.dismissDesktopDialog).toHaveBeenCalledOnce()
    expect(actions.setDesktopOverlayVisible).toHaveBeenCalledWith(true)
    mocks.app.emit('dsh-desktop-dialog-visibility', true)
    expect(mocks.gateViews[0].setDialogOpen).toHaveBeenCalledWith(true)
  })

  it('forwards login-page About and update actions to the shell instead of the login controller', async () => {
    mocks.publishGate('locked')
    const runtime = await startRuntime()
    const { actions } = attach(runtime)
    mocks.gateViews[0].update.mockClear()
    mocks.gateViews[0].action('about')
    mocks.gateViews[0].action('checkForUpdates')
    expect(actions.showAbout).toHaveBeenCalledOnce()
    expect(actions.checkForUpdates).toHaveBeenCalledOnce()
    expect(mocks.desktop.startLogin).not.toHaveBeenCalled()
    expect(mocks.gateViews[0].update).not.toHaveBeenCalled()
  })

  it('keeps the corner update notice behind a hidden login overlay', async () => {
    const source = await readFile('src/main/shell/app.ts', 'utf8')
    expect(source).toContain("let desktopOverlayState: 'unknown' | 'visible' | 'hidden' = 'unknown'")
    expect(source).toContain("noticeReady: () => !safeMode && aboutUsesPage(window.webContents.getURL(), SCHEME) && desktopOverlayState === 'hidden'")
    expect(source).toContain("setDesktopOverlayVisible: visible => { desktopOverlayState = visible ? 'visible' : 'hidden' }")
  })

  it('requires an explicitly attached main window before serving any IPC', async () => {
    await startRuntime()
    const stranger = fakeWindow()
    for (const [channel, callback] of mocks.handlers) {
      await expect(Promise.resolve().then(() => callback(eventFor(stranger), 'safe-mode'))).rejects.toThrow('unowned window or frame')
    }
    expect(mocks.views).toHaveLength(0)
  })

  it('requires attachment before access waits and follows gate publications after attachment', async () => {
    mocks.publishGate('locked')
    const runtime = await startRuntime()
    await expect(runtime.waitForAccess()).rejects.toThrow('not ready')
    const { window } = attach(runtime)
    expect(mocks.gateViews[0].window).toBe(window)
    expect(mocks.gateViews[0].options).toEqual({ chinese: false })
    const granted = vi.fn()
    const waiting = runtime.waitForAccess().then(granted)
    mocks.publishGate('checking')
    await tick()
    expect(granted).not.toHaveBeenCalled()
    mocks.publishGate('open')
    await waiting
    await expect(runtime.waitForAccess()).resolves.toBeUndefined()
    expect(mocks.gateViews[0].update).toHaveBeenLastCalledWith(expect.objectContaining({ gateState: 'open' }))
  })

  it.each([
    ['present', [{}]], ['capture', []], ['landing-geometry', []], ['landing-text-motion', ['in']],
    ['state', []], ['retry', []], ['usage', []], ['history', [1]], ['open', ['conversation']],
    ['remove', ['conversation', 3]], ['rename', ['conversation', 'Title', 3]], ['open-page', ['page']],
    ['focus-settings', []], ['projects-state', []], ['project-action', [{ kind: 'select' }, 3]],
    ['project-conversations', [1, 3]]
  ])('blocks chat %s after an open gate becomes locked', async (channel, args) => {
    const runtime = await startRuntime()
    const { event } = attach(runtime)
    await runtime.waitForAccess()
    mocks.publishGate('locked')
    const chat = mocks.views[0]
    expect(chat.dispose).toHaveBeenCalledOnce()
    for (const method of Object.values(chat)) if (vi.isMockFunction(method)) method.mockClear()
    await expect(Promise.resolve().then(() => handler('enterprise-chat:' + channel)(event, ...args))).rejects.toThrow('Enterprise login required')
    for (const method of Object.values(chat)) if (vi.isMockFunction(method)) expect(method).not.toHaveBeenCalled()
  })

  it('keeps the current Chat instance while the gate remains open', async () => {
    const runtime = await startRuntime()
    attach(runtime)
    await runtime.waitForAccess()
    const chat = mocks.views[0]
    expect(chat).toBeDefined()
    mocks.publishGate('open')
    expect(chat.dispose).not.toHaveBeenCalled()
    expect(mocks.views).toHaveLength(1)
    expect(mocks.views[0]).toBe(chat)
  })

  it.each(['locked', 'checking'])('disposes Chat when the gate becomes %s and rebuilds it only on open', async state => {
    const runtime = await startRuntime()
    const { event } = attach(runtime)
    const oldChat = mocks.views[0]
    const retainedState = handler('enterprise-chat:state')
    const retainedUsage = handler('enterprise-chat:usage')
    expect(retainedState(event).phase).toBe('ready')
    oldChat.snapshot.mockClear()
    mocks.publishGate(state)
    expect(oldChat.dispose).toHaveBeenCalledOnce()
    expect(mocks.views).toHaveLength(1)
    expect(() => retainedState(event)).toThrow('Enterprise login required')
    await expect(Promise.resolve().then(() => retainedUsage(event))).rejects.toThrow('Enterprise login required')
    mocks.publishGate('locked')
    mocks.publishGate('checking')
    expect(oldChat.dispose).toHaveBeenCalledOnce()
    expect(mocks.views).toHaveLength(1)
    const waiting = runtime.waitForAccess()
    mocks.publishGate('open')
    await waiting
    expect(mocks.views).toHaveLength(2)
    const freshChat = mocks.views[1]
    expect(freshChat).not.toBe(oldChat)
    expect(freshChat.present).not.toHaveBeenCalled()
    expect(retainedState(event).phase).toBe('ready')
    await retainedUsage(event)
    expect(freshChat.snapshot).toHaveBeenCalledOnce()
    expect(freshChat.usage).toHaveBeenCalledOnce()
    expect(oldChat.snapshot).not.toHaveBeenCalled()
    expect(oldChat.usage).not.toHaveBeenCalled()
    mocks.publishGate('open')
    expect(mocks.views).toHaveLength(2)
    await runtime.dispose()
    expect(oldChat.dispose).toHaveBeenCalledOnce()
    expect(freshChat.dispose).toHaveBeenCalledOnce()
  })

  it('replays the last successful presentation on a new Chat after unlocking', async () => {
    const runtime = await startRuntime()
    const { window, event } = attach(runtime)
    const present = handler('enterprise-chat:present')
    const oldChat = mocks.views[0]
    present(event, { visible: false })
    const presentation = { visible: true, bounds: { x: 20, y: 40, width: 900, height: 600 } }
    present(event, presentation)
    oldChat.present.mockImplementationOnce(() => { throw new Error('fixture invalid presentation') })
    expect(() => present(event, { visible: false, invalid: true })).toThrow('fixture invalid presentation')
    mocks.publishGate('locked')
    expect(oldChat.dispose).toHaveBeenCalledOnce()
    const count = oldChat.present.mock.calls.length
    mocks.publishGate('open')
    expect(mocks.views).toHaveLength(2)
    const freshChat = mocks.views[1]
    expect(freshChat.present).toHaveBeenCalledExactlyOnceWith(window, presentation)
    expect(freshChat.present.mock.calls[0][1]).toBe(presentation)
    expect(oldChat.present).toHaveBeenCalledTimes(count)
    mocks.publishGate('open')
    expect(freshChat.present).toHaveBeenCalledOnce()
  })

  it.each(['replacement', 'close'])('clears the old presentation on window %s', async lifecycle => {
    const runtime = await startRuntime()
    const first = attach(runtime)
    const presentation = { visible: true }
    handler('enterprise-chat:present')(first.event, presentation)
    const oldChat = mocks.views[0]
    if (lifecycle === 'close') first.window.emit('closed')
    const second = attach(runtime)
    expect(mocks.views).toHaveLength(2)
    expect(oldChat.dispose).toHaveBeenCalledOnce()
    const replacement = mocks.views[1]
    expect(replacement.present).not.toHaveBeenCalled()
    mocks.publishGate('locked')
    mocks.publishGate('open')
    expect(mocks.views).toHaveLength(3)
    expect(mocks.views[2].present).not.toHaveBeenCalled()
    expect(oldChat.present).toHaveBeenCalledExactlyOnceWith(first.window, presentation)
    expect(handler('enterprise-chat:state')(second.event).phase).toBe('ready')
  })

  it('routes native gate actions through the controller and external browser', async () => {
    mocks.publishGate('locked')
    const runtime = await startRuntime()
    attach(runtime)
    const view = mocks.gateViews[0]
    view.action('login', { base: '  https://enterprise.example  ' })
    await tick()
    expect(mocks.desktop.startLogin).toHaveBeenCalledWith('https://enterprise.example')
    expect(mocks.openExternal).toHaveBeenCalledWith('https://enterprise.example/authorize')
    view.action('manual', { identityTicket: '  fixture-ticket  ' })
    view.action('cancel')
    view.action('retry')
    await tick()
    expect(mocks.desktop.submitManualTicket).toHaveBeenCalledWith('fixture-ticket')
    expect(mocks.desktop.cancelLogin).toHaveBeenCalledOnce()
    expect(mocks.desktop.retryAuthGate).toHaveBeenCalledOnce()
  })

  it('only prefills the server base from login deep links while locked', async () => {
    mocks.publishGate('locked')
    const runtime = await startRuntime()
    const { window } = attach(runtime)
    const preventDefault = vi.fn()
    const link = 'bisheng://login/fixture?ticket=fixture-link-ticket'
    mocks.app.emit('open-url', { preventDefault }, link)
    await tick()
    expect(mocks.parseLink).toHaveBeenCalledWith(link)
    expect(mocks.gateViews[0].update).toHaveBeenLastCalledWith(expect.objectContaining({ gateState: 'locked', base: 'https://enterprise.example' }))
    expect(JSON.stringify(mocks.gateViews[0].update.mock.calls)).not.toContain('fixture-link-ticket')
    expect(mocks.desktop.startLogin).not.toHaveBeenCalled()
    expect(mocks.desktop.submitManualTicket).not.toHaveBeenCalled()
    expect(mocks.openExternal).not.toHaveBeenCalled()
    expect(window.webContents.send).not.toHaveBeenCalled()
    mocks.publishGate('open')
    expect(window.webContents.send).not.toHaveBeenCalled()
  })

  it('rejects pending access waits and releases gate resources on disposal', async () => {
    mocks.publishGate('locked')
    const runtime = await startRuntime()
    attach(runtime)
    const waiting = expect(runtime.waitForAccess()).rejects.toThrow('stopping')
    await runtime.dispose()
    await waiting
    await expect(runtime.waitForAccess()).rejects.toThrow('not ready')
    expect(mocks.gateViews[0].dispose).toHaveBeenCalledOnce()
    expect(mocks.probes[0].stop).toHaveBeenCalledOnce()
    expect(mocks.accountListeners.size).toBe(0)
    expect(mocks.gateListeners.size).toBe(0)
    const count = mocks.gateViews[0].update.mock.calls.length
    mocks.publishGate('open')
    expect(mocks.gateViews[0].update).toHaveBeenCalledTimes(count)
  })

  it('cancels old access waits and cleans gate subscriptions when replacing the window', async () => {
    mocks.publishGate('locked')
    const runtime = await startRuntime()
    const first = attach(runtime)
    const oldWaiting = expect(runtime.waitForAccess()).rejects.toThrow('stopping')
    const second = attach(runtime)
    await oldWaiting
    expect(mocks.gateViews[0].dispose).toHaveBeenCalledOnce()
    expect(mocks.probes[0].stop).toHaveBeenCalledOnce()
    expect(mocks.views).toHaveLength(0)
    expect(mocks.gateListeners.size).toBe(1)
    expect(mocks.accountListeners.size).toBe(1)
    expect(first.window.listenerCount('closed')).toBe(0)
    expect(first.window.webContents.listenerCount('did-finish-load')).toBe(0)
    const count = mocks.gateViews[0].update.mock.calls.length
    const waiting = runtime.waitForAccess()
    mocks.publishGate('open')
    await waiting
    expect(mocks.views).toHaveLength(1)
    expect(mocks.gateViews[0].update).toHaveBeenCalledTimes(count)
    expect(mocks.gateViews[1].update).toHaveBeenLastCalledWith(expect.objectContaining({ gateState: 'open' }))
    attach(runtime, second.window)
    expect(mocks.gateViews).toHaveLength(2)
    second.window.emit('closed')
    expect(mocks.gateViews[1].dispose).toHaveBeenCalledOnce()
    expect(mocks.probes[1].stop).toHaveBeenCalledOnce()
    expect(mocks.views[0].dispose).toHaveBeenCalledOnce()
    expect(mocks.gateListeners.size).toBe(0)
  })

  it('accepts the attached application main frame and rejects other windows, subframes and origins', async () => {
    const runtime = await startRuntime()
    const { window, event } = attach(runtime)
    const state = handler('enterprise-chat:state')
    expect(state(event)).toEqual({ phase: 'ready', connected: true, epoch: 3 })
    const foreign = fakeWindow()
    for (const bad of [eventFor(foreign), { sender: window.webContents, senderFrame: null }, { sender: window.webContents, senderFrame: { url: 'dsh-app://app/' } }]) {
      expect(() => state(bad)).toThrow('unowned window or frame')
    }
    for (const url of ['https://app/', 'dsh-app://other/', 'dsh-app://app:99/', 'dsh-app://fixture@app/']) {
      window.webContents.mainFrame.url = url
      expect(() => state(event)).toThrow('untrusted application origin')
    }
    window.webContents.mainFrame.url = 'dsh-app://app/'
    window.isDestroyed.mockReturnValue(true)
    expect(() => state(event)).toThrow('unowned window or frame')
    expect(mocks.views[0].snapshot).toHaveBeenCalledOnce()
  })

  it('routes each named chat operation and its arguments to the attached view', async () => {
    const runtime = await startRuntime()
    const { window, event } = attach(runtime)
    const chat = mocks.views[0]
    const presentation = { visible: true }
    const rows = [
      ['present', [presentation], [window, presentation]], ['capture', [], [window]], ['retry', [], []], ['usage', [], []],
      ['history', [2], [2]], ['open-page', ['page'], ['page']], ['open', ['conversation', 'project'], ['conversation', 'project']],
      ['remove', ['conversation', 3], ['conversation', 3]], ['rename', ['conversation', 'Title', 3], ['conversation', 'Title', 3]],
      ['projects-state', [], []], ['project-action', [{ kind: 'select' }, 3], [{ kind: 'select' }, 3]],
      ['project-conversations', [2, 3], [2, 3]], ['focus-settings', [], []]
    ]
    const method = { 'open-page': 'openPage', 'projects-state': 'projectsState', 'project-action': 'projectAction', 'project-conversations': 'projectConversations', 'focus-settings': 'focusSettings' }
    for (const [channel, args, expected] of rows) {
      await handler('enterprise-chat:' + channel)(event, ...args)
      expect(chat[method[channel] ?? channel]).toHaveBeenLastCalledWith(...expected)
    }
  })

  it('returns product versions and permits only the three settings actions', async () => {
    const runtime = await startRuntime()
    const { event, actions } = attach(runtime)
    expect(handler('enterprise:settings-info')(event)).toEqual({ desktopVersion: context.version, harnessVersion: '0.2.2-test' })
    expect(mocks.harnessVersion).toHaveBeenCalledWith('/fixture/app')
    const action = handler('enterprise:settings-action')
    await action(event, 'check-for-updates')
    await action(event, 'show-harness-log')
    await action(event, 'safe-mode')
    expect(actions.checkForUpdates).toHaveBeenCalledOnce()
    expect(actions.showLogs).toHaveBeenCalledOnce()
    expect(actions.restartInSafeMode).toHaveBeenCalledOnce()
    for (const value of ['install', '', {}, null, 42]) await expect(action(event, value)).rejects.toThrow('Invalid Desktop settings action')
    expect(actions.checkForUpdates).toHaveBeenCalledOnce()
    actions.showLogs.mockRejectedValueOnce(new Error('fixture action failed'))
    await expect(action(event, 'show-harness-log')).rejects.toThrow('fixture action failed')
  })

  it('does not adopt windows from Electron creation events and reattaches only explicitly', async () => {
    const runtime = await startRuntime()
    const first = attach(runtime)
    const other = fakeWindow()
    mocks.app.emit('browser-window-created', {}, other)
    expect(mocks.views).toHaveLength(1)
    expect(() => handler('enterprise-chat:state')(eventFor(other))).toThrow()
    attach(runtime, other)
    expect(mocks.views).toHaveLength(2)
    expect(mocks.views[0].dispose).toHaveBeenCalledOnce()
    expect(mocks.views[0].snapshot).not.toHaveBeenCalled()
    expect(first.window.listenerCount('closed')).toBe(0)
    expect(first.window.webContents.listenerCount('did-finish-load')).toBe(0)
    expect(() => handler('enterprise-chat:state')(first.event)).toThrow()
    expect(handler('enterprise-chat:state')(eventFor(other)).phase).toBe('ready')
    expect(mocks.views[1].snapshot).toHaveBeenCalledOnce()
    expect(mocks.views[0].snapshot).not.toHaveBeenCalled()
    attach(runtime, other)
    expect(mocks.views).toHaveLength(2)
  })

  it('ignores closed after the updater has destroyed the window', async () => {
    const runtime = await startRuntime()
    const { window } = attach(runtime)
    window.isDestroyed.mockReturnValue(true)
    Object.defineProperty(window, 'webContents', { configurable: true, get() { throw new TypeError('Object has been destroyed') } })
    expect(() => window.emit('closed')).not.toThrow()
    expect(mocks.views[0].dispose).toHaveBeenCalledOnce()
  })

  it('detaches a window the updater already destroyed', async () => {
    const runtime = await startRuntime()
    const { window } = attach(runtime)
    window.isDestroyed.mockReturnValue(true)
    Object.defineProperty(window, 'webContents', { configurable: true, get() { throw new TypeError('Object has been destroyed') } })
    await expect(runtime.dispose()).resolves.toBeUndefined()
    expect(mocks.views[0].dispose).toHaveBeenCalledOnce()
  })

  it('disposes views on window close and rejects calls until another window is attached', async () => {
    const runtime = await startRuntime()
    const { window, event } = attach(runtime)
    window.emit('closed')
    expect(mocks.views[0].dispose).toHaveBeenCalledOnce()
    expect(() => handler('enterprise-chat:state')(event)).toThrow('unowned window or frame')
    expect(mocks.desktop.stop).not.toHaveBeenCalled()
    attach(runtime)
    expect(mocks.views).toHaveLength(2)
  })

  it('removes owned IPC and listeners, rejects retained handlers and stops once on disposal', async () => {
    const runtime = await startRuntime()
    const { window, event, actions } = attach(runtime)
    const state = handler('enterprise-chat:state')
    const action = handler('enterprise:settings-action')
    await runtime.dispose()
    expect(mocks.handlers.size).toBe(0)
    expect(window.listenerCount('closed')).toBe(0)
    expect(window.webContents.listenerCount('did-finish-load')).toBe(0)
    expect(mocks.views[0].dispose).toHaveBeenCalledOnce()
    expect(mocks.desktop.stop).toHaveBeenCalledOnce()
    expect(mocks.unsubscribePublish).toHaveBeenCalledOnce()
    expect(mocks.diagnosticLog.close).toHaveBeenCalledOnce()
    expect(runtime.hostEnvironment()).toEqual({})
    expect(() => state(event)).toThrow('stopping')
    await expect(action(event, 'safe-mode')).rejects.toThrow('stopping')
    expect(() => runtime.attachWindow(window, actions)).toThrow('stopping')
    await runtime.dispose()
    expect(mocks.desktop.stop).toHaveBeenCalledOnce()
    expect(mocks.unsubscribePublish).toHaveBeenCalledOnce()
    expect(mocks.diagnosticLog.close).toHaveBeenCalledOnce()
  })

  it('queues login links until a trusted application page is attached, then releases once', async () => {
    const runtime = await startRuntime()
    const preventDefault = vi.fn()
    mocks.app.emit('open-url', { preventDefault }, 'bisheng://login/fixture')
    await tick()
    const window = fakeWindow('file:///fixture/splash.html')
    attach(runtime, window)
    expect(window.webContents.send).not.toHaveBeenCalled()
    window.webContents.mainFrame.url = 'dsh-app://app/'
    window.webContents.emit('did-finish-load')
    expect(window.webContents.send).toHaveBeenCalledWith('enterprise:login-link', 'bisheng://login/fixture')
    window.webContents.emit('did-finish-load')
    expect(window.webContents.send).toHaveBeenCalledOnce()
    expect(preventDefault).toHaveBeenCalledOnce()
    await runtime.dispose()
    mocks.app.emit('open-url', { preventDefault }, 'bisheng://login/next')
    await tick()
    expect(window.webContents.send).toHaveBeenCalledOnce()
  })
})

it('runs workbench links one at a time against the attached window and keeps login links separate', async () => {
  const runtime = await startRuntime()
  const preventDefault = vi.fn()
  mocks.app.emit('open-url', { preventDefault }, 'bisheng://workbench/publish?path=%2Fp')
  await tick()
  expect(mocks.handleWorkbench).not.toHaveBeenCalled()
  const { window } = attach(runtime)
  await tick()
  expect(mocks.handleWorkbench).toHaveBeenCalledOnce()
  expect(mocks.handleWorkbench.mock.calls[0][0]).toMatchObject({ action: 'publish', path: '/p' })
  expect(mocks.handleWorkbench.mock.calls[0][1]).toMatchObject({ parent: window, chinese: false })
  expect(window.show).toHaveBeenCalled()
  // The same link twice in a burst asks once; a different one queues behind it.
  mocks.app.emit('open-url', { preventDefault }, 'bisheng://workbench/status?path=%2Fp')
  mocks.app.emit('open-url', { preventDefault }, 'bisheng://workbench/status?path=%2Fp')
  await tick()
  expect(mocks.handleWorkbench).toHaveBeenCalledTimes(2)
  expect(mocks.handleWorkbench.mock.calls[1][0]).toMatchObject({ action: 'status' })
  expect(window.webContents.send).not.toHaveBeenCalled()
  await runtime.dispose()
})

it('releases account listeners on dispose', async () => {
  const runtime = await startRuntime()
  attach(runtime)
  await runtime.dispose()
  expect(mocks.accountListeners.size).toBe(0)
})
