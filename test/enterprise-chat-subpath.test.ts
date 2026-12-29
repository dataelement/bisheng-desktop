import { EventEmitter } from 'node:events'
import { runInNewContext } from 'node:vm'
import type { BrowserWindow } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { CitationPreviewWindow } from '../packages/dsh-desktop-enterprise/desktop/citation-preview'
import { EnterpriseChatView } from '../packages/dsh-desktop-enterprise/desktop/chat-view'
import type { EnterpriseDesktopRuntime } from '../packages/dsh-desktop-enterprise/desktop/enterprise-desktop'
import { enterpriseChatPathname } from '../packages/dsh-desktop-enterprise/desktop/shared/enterprise-chat-path'
import { moduleThemeScript } from '../packages/dsh-desktop-enterprise/desktop/chat-module-theme'
import { chatLandingGeometryScript } from '../packages/dsh-desktop-enterprise/desktop/chat-landing-geometry'
import { chatLandingTextMotionScript } from '../packages/dsh-desktop-enterprise/desktop/chat-landing-text-motion'

const { EventEmitter: HoistedEventEmitter } = await vi.hoisted(async () => await import('node:events'))
const browser = vi.hoisted(() => ({ current: '', settings: Object.assign(new HoistedEventEmitter(), { mainFrame: {}, url: '' }), session: {
  webRequest: { onCompleted: vi.fn() }, cookies: { set: vi.fn(async () => {}) },
  fetch: vi.fn(async () => Response.json({ data: [] })), clearStorageData: vi.fn(async () => {}), closeAllConnections: vi.fn(async () => {}),
  setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn()
}, contents: Object.assign(new HoistedEventEmitter(), {
  executeJavaScriptInIsolatedWorld: vi.fn(async () => true), capturePage: vi.fn(async () => ({})),
  id: 10, mainFrame: {}, getURL: () => '', loadURL: vi.fn(async (_url: string) => {}),
  setWindowOpenHandler: vi.fn(), isDestroyed: () => false, close: vi.fn(), send: vi.fn(),
  getZoomFactor: () => 1, setZoomFactor: vi.fn(), executeJavaScript: vi.fn(async () => false), insertCSS: vi.fn(async () => 'key')
}) }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return { app: Object.assign(new EventEmitter(), { getAppPath: () => process.cwd() }), shell: { openExternal: vi.fn() },
    session: { fromPartition: () => browser.session }, WebContentsView: class {
      webContents = browser.current ? Object.assign(browser.settings, {
        session: browser.session, getURL: () => browser.settings.url, setWindowOpenHandler: vi.fn(), isDestroyed: () => false, close: vi.fn(),
        getZoomFactor: () => 1, executeJavaScript: vi.fn(async () => false), insertCSS: vi.fn(async () => 'key'),
        loadURL: vi.fn(async (url: string) => { browser.settings.url = url; browser.settings.emit('did-finish-load') })
      }) : Object.assign(browser.contents, { session: browser.session, getURL: () => browser.current,
        loadURL: vi.fn(async (url: string) => { browser.current = url; browser.contents.emit('did-finish-load') }) })
      setVisible = vi.fn(); getVisible = () => false; setBounds = vi.fn(); getBounds = () => ({ x: 0, y: 0, width: 1, height: 1 }); setBackgroundColor = vi.fn()
    }
  }
})
describe('enterprise deployment prefixes', () => {
  it('normalizes only complete deployment path segments for host and preload', () => {
    expect(enterpriseChatPathname('/tenant/workspace/c/new', '/tenant/')).toBe('/workspace/c/new')
    expect(enterpriseChatPathname('/tenant-other/workspace/c/new', '/tenant')).toBe('')
    expect(enterpriseChatPathname('/workspace/c/new', '/')).toBe('/workspace/c/new')
  })

  it.each(['', '/tenant/bisheng'])('recognizes module themes within deployment %s', prefix => {
    const classes = new Set<string>()
    const root = { dataset: {} as Record<string, string>, classList: { contains: (name: string) => classes.has(name), toggle: (name: string, on: boolean) => { if (on) classes.add(name); else classes.delete(name) }, add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name) } }
    const location = { pathname: prefix + '/workspace/knowledge' }
    const context = { document: { documentElement: root, getElementById: () => null, querySelectorAll: () => [], querySelector: () => null }, location,
      window: { dispatchEvent: vi.fn() }, MutationObserver: class { observe() {} }, CustomEvent: class {} }
    runInNewContext(moduleThemeScript('dark', undefined, prefix || '/'), context)
    expect(root.dataset.dshPage).toBe('knowledge')
    expect(classes.has('dsh-module-dark')).toBe(true)
    location.pathname = prefix + '-other/workspace/knowledge'
    runInNewContext(moduleThemeScript('dark', undefined, prefix || '/'), context)
    expect(root.dataset.dshPage).toBeUndefined()
  })

  it('runs landing measurements and motion at the exact prefixed document URL', () => {
    const url = 'https://enterprise.example/tenant/workspace/c/new'
    const querySelector = vi.fn(() => null)
    const context = { location: { href: url, pathname: new URL(url).pathname }, innerWidth: 100, innerHeight: 100,
      document: { querySelector }, window: {}, matchMedia: () => ({ matches: false }) }
    runInNewContext(chatLandingGeometryScript(url, 100, 100), context)
    runInNewContext(chatLandingTextMotionScript(url, 'in', 1, Date.now() + 10000), context)
    expect(querySelector).toHaveBeenCalledTimes(2)
    context.location.href += '?stale=1'
    runInNewContext(chatLandingGeometryScript(url, 100, 100), context)
    expect(querySelector).toHaveBeenCalledTimes(2)
  })

  it('keeps initial load, history, navigation, IPC and settings inside a prefixed Chat deployment', async () => {
    browser.current = ''
    browser.contents.removeAllListeners()
    const base = 'https://enterprise.example/tenant/bisheng'
    let update!: Parameters<EnterpriseDesktopRuntime['subscribe']>[0]
    const runtime = {
      snapshot: () => ({ connected: true, connectionKey: 'tenant', secureStorageAvailable: true, phase: 'connected' as const, revision: 1, models: [], modelsAvailable: true }),
      subscribe: listener => { update = listener; return () => {} },
      authGateState: () => 'open' as const,
      subscribeAuthGateState: () => () => {},
      retryAuthGate: async () => 'open' as const,
      passwordLogin: vi.fn(),
      loadCaptcha: vi.fn(),
      invalidateCaptcha: vi.fn(),
      abandonLoginAttempt: vi.fn(),
      refreshIfExpiring: vi.fn(),
      startLogin: vi.fn<EnterpriseDesktopRuntime['startLogin']>(),
      submitManualTicket: vi.fn<EnterpriseDesktopRuntime['submitManualTicket']>(),
      cancelLogin: vi.fn<EnterpriseDesktopRuntime['cancelLogin']>(),
      webSession: vi.fn(async () => ({ base, connectionKey: 'tenant', cookie: 'prefixed-cookie-value-for-chat', cookieName: 'access_token_cookie', expiresAt: Date.now() + 300000 })),
      readMobileAccessAccount: vi.fn<EnterpriseDesktopRuntime['readMobileAccessAccount']>(),
      subscribeMobileAccessAccount: vi.fn<EnterpriseDesktopRuntime['subscribeMobileAccessAccount']>(),
      cloudPublish: vi.fn<EnterpriseDesktopRuntime['cloudPublish']>(),
      workbenchCloudContext: vi.fn<EnterpriseDesktopRuntime['workbenchCloudContext']>(),
      onCloudPublish: vi.fn<EnterpriseDesktopRuntime['onCloudPublish']>(),
      profileUpdated: vi.fn<EnterpriseDesktopRuntime['profileUpdated']>(),
      profileWindowFocused: vi.fn<EnterpriseDesktopRuntime['profileWindowFocused']>(),
      readThirdPartyPolicy: vi.fn<EnterpriseDesktopRuntime['readThirdPartyPolicy']>(),
      harnessEnvironment: vi.fn<EnterpriseDesktopRuntime['harnessEnvironment']>(),
      rotateCapability: vi.fn<EnterpriseDesktopRuntime['rotateCapability']>(),
      stop: vi.fn<EnterpriseDesktopRuntime['stop']>()
    } satisfies EnterpriseDesktopRuntime
    // Native APIs are stubbed at the Electron boundary; only these host methods run here.
    const owner: Pick<BrowserWindow, 'isDestroyed' | 'getContentSize'> & { contentView: unknown; webContents: unknown } = Object.assign(new EventEmitter(), { isDestroyed: () => false, getContentSize: (): [number, number] => [1100, 800],
      contentView: { addChildView: vi.fn(), removeChildView: vi.fn() }, webContents: Object.assign(new EventEmitter(), { getZoomFactor: () => 1, send: vi.fn(), focus: vi.fn(), isDestroyed: () => false }) })
    const openPreview = vi.spyOn(CitationPreviewWindow.prototype, 'open').mockResolvedValue(undefined)
    const closePreview = vi.spyOn(CitationPreviewWindow.prototype, 'close')
    const host = new EnterpriseChatView(runtime, vi.fn())
    const presentation = { visible: true, theme: 'dark' as const, bounds: { x: 0, y: 56, width: 1100, height: 700 } }
    try {
      host.present(owner as BrowserWindow, presentation)
      for (let i = 0; i < 30; i++) await Promise.resolve()
      expect(browser.current).toContain(base + '/workspace/')
      expect(host.snapshot().phase).toBe('ready')
      expect(runtime.webSession).toHaveBeenCalledWith('tenant')
      expect(browser.session.cookies.set).toHaveBeenCalledWith(expect.objectContaining({ url: base, name: 'access_token_cookie', value: 'prefixed-cookie-value-for-chat', httpOnly: true }))
      await host.history(1)
      expect(browser.session.fetch).toHaveBeenCalledWith(base + '/api/v1/chat/list?page=1&limit=40', expect.anything())
      await host.open('new')
      expect(browser.current).toContain(base + '/workspace/c/new')
      browser.contents.emit('ipc-message', { senderFrame: browser.contents.mainFrame }, 'enterprise-chat:landing', { path: '/workspace/c/new', landing: true })
      expect(host.snapshot()).toMatchObject({ path: '/c/new', landing: true })
      host.present(owner as BrowserWindow, { ...presentation, settings: 'desktop-usage' })
      for (let i = 0; i < 30; i++) await Promise.resolve()
      expect(browser.settings.url).toContain(base + '/workspace/settings/desktop-usage?dshSettings=1')
      browser.settings.emit('ipc-message', { senderFrame: browser.settings.mainFrame }, 'enterprise-chat:settings-ready', { path: '/workspace/settings/desktop-usage', section: 'desktop-usage' })
      expect(host.snapshot()).toMatchObject({ settingsReady: true, path: '/c/new', landing: true })
      const ticket = 'x'.repeat(43)
      await host.openCitationPreview(ticket)
      expect(openPreview).toHaveBeenCalledWith(ticket, owner, browser.session, base)
      expect(browser.current).toContain(base + '/workspace/c/new')
      closePreview.mockClear()
      update({ ...runtime.snapshot(), connected: false })
      expect(closePreview).toHaveBeenCalledOnce()
    } finally {
      host.dispose()
      openPreview.mockRestore()
      closePreview.mockRestore()
    }
  })
})
