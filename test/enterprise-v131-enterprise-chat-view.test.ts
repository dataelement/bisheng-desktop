import { runInNewContext } from 'node:vm'
import { EventEmitter } from 'node:events'
import { app, shell } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EnterpriseChatView } from '../packages/dsh-desktop-enterprise/desktop/chat-view'
import { chatLandingTextMotionScript } from '../packages/dsh-desktop-enterprise/desktop/chat-landing-text-motion'
import { chatLayoutCss } from '../packages/dsh-desktop-enterprise/desktop/chat-layout'
import { MODULE_THEME_CSS } from '../packages/dsh-desktop-enterprise/desktop/chat-module-theme'
import { EnterprisePlatformError } from '../packages/dsh-desktop-enterprise/desktop/enterprise-request'
import { parseChatPresentation } from '../packages/dsh-desktop-enterprise/desktop/shared/enterprise-chat-view'
import { parseWebSession } from '../packages/dsh-desktop-enterprise/desktop/web-session'

interface AppWindowFixture {
  options: Electron.BrowserWindowConstructorOptions
  webContents: EventEmitter
  loadURL: (url: string) => Promise<void>
  close: () => void
  destroy: () => void
}
const fake = vi.hoisted(() => ({ windows: [] as AppWindowFixture[], views: [] as any[], sessions: [] as any[], appFailures: 0, hangLoads: false, loadFailures: 0, loadErrorCode: 'ERR_CONNECTION_RESET', emitCloseAsGone: false, loadLanding: undefined as string | undefined }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    // chat-view re-reads projects on browser-window-focus.
    app: Object.assign(new EventEmitter(), { getAppPath: () => process.cwd() }),
    session: { fromPartition: () => {
      const records = new Map<string, Electron.Cookie>()
      const isolated = { webRequest: { onCompleted: vi.fn(), onErrorOccurred: vi.fn(), onBeforeSendHeaders: vi.fn(), onHeadersReceived: vi.fn() }, fetch: vi.fn(async (url: string) => url.endsWith('usage-summary') || url.endsWith('quota/effective') ? usageResponse(url) : ({ ok: true, json: async () => ({ data: [{ chat_id: 'cloud-a', name: 'Cloud A', flow_type: 15, update_time: '2026-10-16' }] }) })), cookies: { set: vi.fn(async (value: Electron.CookiesSetDetails) => {
        records.set(value.name!, { ...value, name: value.name!, value: value.value!, sameSite: value.sameSite ?? 'unspecified', domain: new URL(value.url).hostname, hostOnly: true, session: false, httpOnly: !!value.httpOnly, secure: !!value.secure })
      }), get: vi.fn(async () => [...records.values()]) }, clearStorageData: vi.fn(async () => {}), closeAllConnections: vi.fn(async () => {}), setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() }
      fake.sessions.push(isolated)
      return isolated
    } },
    shell: { openExternal: vi.fn(async () => {}) },
    BrowserWindow: class extends EventEmitter {
      constructor(public options: Electron.BrowserWindowConstructorOptions) {
        super()
        fake.windows.push(this)
      }
      webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() })
      loadURL = vi.fn(async (url: string) => {
        if (fake.appFailures && url.startsWith('https:')) {
          fake.appFailures -= 1
          throw new Error('offline')
        }
        Object.assign(this.webContents, { getURL: () => url })
      })
      isDestroyed = () => false
      close = vi.fn(() => this.emit('closed'))
      destroy = vi.fn(() => this.emit('closed'))
    },
    WebContentsView: class {
      webContents: any
      bounds = { x: 0, y: 0, width: 0, height: 0 }
      visible = false
      setBounds = vi.fn((bounds: { x: number; y: number; width: number; height: number }) => { this.bounds = { ...bounds } })
      setVisible = vi.fn((visible: boolean) => { this.visible = visible })
      getBounds = () => this.bounds
      getVisible = () => this.visible
      setBackgroundColor = vi.fn()
      constructor(public options: any) {
        let url = ''
        let zoom = 1
        this.webContents = Object.assign(new EventEmitter(), { id: fake.views.length + 100, session: options.webPreferences.session, isDestroyed: () => false, setWindowOpenHandler: vi.fn(), focus: vi.fn(), send: vi.fn(), mainFrame: {}, getURL: () => url, setURL: (next: string) => { url = next }, getZoomFactor: () => zoom, setZoomFactor: vi.fn((value: number) => { zoom = value }), capturePage: vi.fn(async () => ({ isEmpty: () => false, toDataURL: () => 'data:image/png;base64,fixture' })), close: vi.fn(() => { if (fake.emitCloseAsGone) { const contents = this.webContents; setTimeout(() => contents.emit('render-process-gone'), 0) } }), executeJavaScript: vi.fn(async () => {}), executeJavaScriptInIsolatedWorld: vi.fn(async () => {}), insertCSS: vi.fn(async () => 'key'), loadURL: vi.fn(async (next: string) => {
          if (fake.hangLoads) return await new Promise<void>(() => {})
          if (fake.loadFailures > 0) { fake.loadFailures -= 1; throw Object.assign(new Error('load failed'), { code: fake.loadErrorCode }) }
          url = fake.loadLanding ?? next
          this.webContents.emit('did-finish-load')
        }) })
        fake.views.push(this)
      }
    }
  }
})

afterEach(() => { fake.appFailures = 0; fake.windows.length = 0; fake.views.length = 0; fake.sessions.length = 0; fake.hangLoads = false; fake.loadFailures = 0; fake.loadErrorCode = 'ERR_CONNECTION_RESET'; fake.emitCloseAsGone = false; fake.loadLanding = undefined })
const networkError = () => new EnterprisePlatformError('Could not reach the BiSheng platform.', { code: 'network_error' })
const elapse = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await flush() }
const presentation = { visible: true, theme: 'dark', bounds: { x: 0, y: 56, width: 1100, height: 700 } }
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
function fixture(hasMainWindow = false) {
  let state: { connected: boolean; connectionKey: string; revision?: number; user?: { id: string; display_name: string; avatar?: string } } = { connected: true, connectionKey: 'tenant-a' }
  let change: (state: any) => void = () => {}
  const enterprise = { snapshot: () => state, subscribe: (listener: typeof change) => { change = listener; return vi.fn() }, profileUpdated: vi.fn(async () => {}), profileWindowFocused: vi.fn(async () => {}), webSession: vi.fn(async () => ({ base: 'https://enterprise.example', cookie: 'test-cookie', cookieName: 'bs_credits_3007', connectionKey: 'tenant-a', expiresAt: Date.now() + 300_000 })) }
  const owner: any = Object.assign(new EventEmitter(), { isDestroyed: () => false, getBounds: vi.fn(() => ({ x: 80, y: 50, width: 1280, height: 860 })), getContentSize: () => [1100, 800], contentView: { addChildView: vi.fn(), removeChildView: vi.fn() }, webContents: Object.assign(new EventEmitter(), { send: vi.fn(), focus: vi.fn(), getZoomFactor: () => 1, isDestroyed: () => false, executeJavaScript: vi.fn(async () => true) }) })
  const host = new EnterpriseChatView(enterprise as any, vi.fn(), hasMainWindow ? () => owner : undefined)
  return { host, owner, enterprise, change: (next: typeof state) => { state = next; change(next) } }
}

describe('enterprise Chat host boundary', () => {
  it('binds the desktop project scope to the account key used by the audit broker across switches', () => {
    const f = fixture(true)
    try {
      for (const connectionKey of ['tenant-a', 'tenant-b', 'tenant-a']) {
        f.change({ connected: true, connectionKey })
        expect(f.host.snapshot().projectScope).toBe(f.enterprise.snapshot().connectionKey)
        expect(f.owner.webContents.send).toHaveBeenCalledWith('enterprise-chat:changed', expect.objectContaining({ projectScope: connectionKey }))
      }
      f.change({ connected: false, connectionKey: 'tenant-a' })
      expect(f.host.snapshot().projectScope).toBeUndefined()
    } finally { f.host.dispose() }
  })

  it('opens hosted apps in isolated desktop windows and closes them on logout', async () => {
    const f = fixture()
    const base = 'https://enterprise.example/team'
    f.enterprise.webSession.mockResolvedValue({ ...await f.enterprise.webSession(), base })
    try {
      f.host.present(f.owner, presentation)
      await flush()
      const contents = fake.views[0].webContents
      const open = contents.setWindowOpenHandler.mock.calls[0][0]
      const url = base + '/apps/app-d3509cc2/?view=grid#logos'
      contents.setURL(base + '/workspace/apps?embed=dsh')
      expect(open({ url })).toEqual({ action: 'deny' })
      expect(shell.openExternal).not.toHaveBeenCalled()
      const child = fake.windows[0]
      if (!child) throw new Error('Missing hosted app window')
      expect(child.loadURL).toHaveBeenCalledWith(url)
      expect(child.options).toMatchObject({ width: 1280, height: 860 })
      const prefs = child.options.webPreferences
      expect(prefs?.session).toBe(contents.session)
      expect(prefs?.preload).toBeUndefined()
      expect(prefs).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false })
      const event = { preventDefault: vi.fn() }
      child.webContents.emit('will-navigate', event, base + '/apps/app-d3509cc2/logo')
      expect(event.preventDefault).not.toHaveBeenCalled()
      child.webContents.emit('will-redirect', event, base + '/apps/app-d3509cc2-other/')
      expect(event.preventDefault).toHaveBeenCalledOnce()
      for (const link of ['https://other.example/team/apps/demo/', 'https://enterprise.example/apps/demo/', base + '/workspace/chat']) {
        open({ url: link })
        expect(shell.openExternal).toHaveBeenCalledWith(link)
      }
      contents.setURL(base + '/workspace/c/new')
      open({ url })
      expect(shell.openExternal).toHaveBeenCalledWith(url)
      expect(fake.windows).toHaveLength(1)
      f.change({ connected: false, connectionKey: '' })
      expect(child.destroy).toHaveBeenCalledOnce()
    } finally { f.host.dispose() }
  })

  it.each(['retry', 'crash', 'network retry'])('preserves the hosted document and refreshes its session on Chat %s', async reason => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      const contents = fake.views[0].webContents
      contents.setURL('https://enterprise.example/workspace/apps')
      const open = contents.setWindowOpenHandler.mock.calls[0][0]
      open({ url: 'https://enterprise.example/apps/editor/' })
      const child = fake.windows[0]
      if (!child) throw new Error('Missing editor')
      if (reason === 'crash') {
        contents.emit('render-process-gone')
        expect(f.host.snapshot().phase).toBe('error')
      }
      if (reason === 'network retry') {
        fake.loadFailures = 1
        f.host.retry()
        await flush()
      }
      f.host.retry()
      await flush()
      expect(f.host.snapshot().phase).toBe('ready')
      expect(contents.close).toHaveBeenCalledOnce()
      expect(fake.views.at(-1).webContents.session).toBe(contents.session)
      expect(contents.session.cookies.set.mock.calls.length).toBeGreaterThan(1)
      expect(contents.session.clearStorageData).not.toHaveBeenCalled()
      expect(contents.session.closeAllConnections).not.toHaveBeenCalled()
      expect(child.destroy).not.toHaveBeenCalled()
      expect(child.loadURL).toHaveBeenCalledOnce()
      open({ url: 'https://enterprise.example/apps/stale/' })
      expect(fake.windows).toHaveLength(1)
      f.change({ connected: false, connectionKey: '' })
      await flush()
      expect(child.destroy).toHaveBeenCalledOnce()
      expect(contents.session.clearStorageData).toHaveBeenCalledOnce()
      expect(contents.session.closeAllConnections).toHaveBeenCalledOnce()
    } finally { f.host.dispose() }
  })

  it('keeps the hosted window across refresh and 503 retry but revokes it on account switch', async () => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      const view = fake.views[0], wc = view.webContents, shell = f.owner.webContents
      wc.setURL('https://enterprise.example/workspace/apps')
      wc.setWindowOpenHandler.mock.calls[0][0]({ url: 'https://enterprise.example/apps/editor/' })
      const child = fake.windows[0]
      if (!child) throw new Error('Expected the hosted editor window to open')
      shell.emit('did-start-navigation', {}, 'dsh-app://app/', false, true)
      expect(view.getVisible()).toBe(false)
      shell.emit('did-navigate', {}, 'dsh-app://app/')
      f.host.present(f.owner, presentation)
      expect(view.getVisible()).toBe(true)
      wc.emit('did-navigate', {}, wc.getURL(), 503, '')
      wc.emit('did-finish-load')
      wc.reload = vi.fn()
      wc.isLoadingMainFrame = vi.fn(() => false)
      expect(view.getVisible()).toBe(false)
      f.host.retry()
      expect(wc.reload).toHaveBeenCalledOnce()
      wc.emit('did-navigate', {}, wc.getURL(), 200, '')
      wc.emit('did-finish-load')
      expect(f.host.snapshot().documentFailed).toBe(false)
      expect(child.destroy).not.toHaveBeenCalled()
      expect(wc.close).not.toHaveBeenCalled()
      f.host.retry()
      await flush()
      expect(fake.views.at(-1).webContents.session).toBe(wc.session)
      expect(child.destroy).not.toHaveBeenCalled()
      f.enterprise.webSession.mockResolvedValue({ ...await f.enterprise.webSession(), connectionKey: 'tenant-b' })
      f.change({ connected: true, connectionKey: 'tenant-b' })
      await flush()
      expect(child.destroy).toHaveBeenCalledOnce()
      expect(wc.session.clearStorageData).toHaveBeenCalledOnce()
      expect(fake.views.at(-1).webContents.session).not.toBe(wc.session)
    } finally { f.host.dispose() }
  })

  it('drops the retained session if the account changes before Chat recovers', async () => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      const contents = fake.views[0].webContents
      contents.setURL('https://enterprise.example/workspace/apps')
      contents.setWindowOpenHandler.mock.calls[0][0]({ url: 'https://enterprise.example/apps/editor/' })
      contents.emit('render-process-gone')
      expect(fake.windows[0]?.destroy).not.toHaveBeenCalled()
      f.enterprise.webSession.mockResolvedValue({ ...await f.enterprise.webSession(), connectionKey: 'tenant-b' })
      f.change({ connected: true, connectionKey: 'tenant-b' })
      await flush()
      expect(fake.windows[0]?.destroy).toHaveBeenCalledOnce()
      expect(contents.session.clearStorageData).toHaveBeenCalledOnce()
      expect(fake.views[1].webContents.session).not.toBe(contents.session)
    } finally { f.host.dispose() }
  })

  it('shows offline artwork and retries the original hosted URL in the same window', async () => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      const contents = fake.views[0].webContents
      contents.setURL('https://enterprise.example/workspace/apps')
      const url = 'https://enterprise.example/apps/editor/?draft=private#tab'
      fake.appFailures = 2
      contents.setWindowOpenHandler.mock.calls[0][0]({ url })
      await flush()
      const child = fake.windows[0]
      if (!child) throw new Error('Missing editor')
      const loads = vi.mocked(child.loadURL)
      const page = decodeURIComponent(loads.mock.lastCall?.[0] ?? '')
      expect(page).toContain('<svg')
      expect(page).toContain('重新加载')
      expect(page).toContain('class="dark"')
      expect(page).not.toContain('private')
      const retry = page.match(/<a href="([^"]+)"/u)?.[1]
      if (!retry) throw new Error('Missing retry link')
      const event = { preventDefault: vi.fn() }
      for (let i = 0; i < 3; i++) {
        child.webContents.emit('will-navigate', event, retry)
        await new Promise<void>(resolve => setImmediate(resolve))
      }
      expect(event.preventDefault).toHaveBeenCalledTimes(3)
      expect(loads).toHaveBeenCalledTimes(5)
      expect(loads).toHaveBeenLastCalledWith(url)
      expect(fake.windows).toHaveLength(1)
      expect(child.destroy).not.toHaveBeenCalled()
    } finally { f.host.dispose() }
  })

  it('uses the current outer workspace size for each new hosted window', async () => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      const contents = fake.views[0].webContents
      contents.setURL('https://enterprise.example/workspace/apps')
      const open = contents.setWindowOpenHandler.mock.calls[0][0]
      open({ url: 'https://enterprise.example/apps/one/' })
      f.owner.getBounds.mockReturnValue({ x: 120, y: 60, width: 1030, height: 720 })
      open({ url: 'https://enterprise.example/apps/two/' })
      expect(fake.windows.map(({ options }) => [options.width, options.height])).toEqual([[1280, 860], [1030, 720]])
    } finally { f.host.dispose() }
  })

  it.each([
    { os: 'darwin', meta: true, control: false },
    { os: 'win32', meta: false, control: true },
    { os: 'linux', meta: false, control: true }
  ])('handles the close shortcut only in the receiving hosted window on $os', async ({ os, meta, control }) => {
    const f = fixture()
    const platform = process.platform
    Object.defineProperty(process, 'platform', { value: os })
    try {
      f.host.present(f.owner, presentation)
      await flush()
      const contents = fake.views[0].webContents
      contents.setURL('https://enterprise.example/workspace/apps')
      const open = contents.setWindowOpenHandler.mock.calls[0][0]
      for (const slug of ['one', 'two']) open({ url: 'https://enterprise.example/apps/' + slug + '/' })
      const [first, second] = fake.windows
      if (!first || !second) throw new Error('Missing hosted app windows')
      const event = { preventDefault: vi.fn() }
      const input = { type: 'keyDown', meta, control, key: 'w' }
      for (const extra of [
        { meta: false, control: false }, { meta: !meta, control: !control }, { meta: true, control: true },
        { shift: true }, { alt: true }, { key: 'q' }, { type: 'keyUp' },
        { meta: false, control: false, alt: true, key: 'F4' }
      ]) {
        second.webContents.emit('before-input-event', event, { ...input, ...extra })
      }
      expect(event.preventDefault).not.toHaveBeenCalled()
      second.webContents.emit('before-input-event', event, { ...input, isAutoRepeat: true })
      expect(second.close).not.toHaveBeenCalled()
      second.webContents.emit('before-input-event', event, input)
      expect(event.preventDefault).toHaveBeenCalledTimes(2)
      expect(second.close).toHaveBeenCalledOnce()
      expect(first.close).not.toHaveBeenCalled()
      f.change({ connected: false, connectionKey: '' })
      expect(second.destroy).not.toHaveBeenCalled()
      expect(first.destroy).toHaveBeenCalledOnce()
    } finally { Object.defineProperty(process, 'platform', { value: platform }); f.host.dispose() }
  })

  it('releases owner listeners across repeated Chat replacements and hidden presentations', () => {
    const first = fixture()
    const owner = first.owner
    first.host.dispose()
    const baseline = {
      closed: owner.listenerCount('closed'),
      resize: owner.listenerCount('resize'),
      navigation: owner.webContents.listenerCount('did-start-navigation')
    }
    for (let index = 0; index < 12; index++) {
      const f = fixture()
      try {
        f.host.present(owner, { ...presentation, visible: false })
        f.host.present(owner, { ...presentation, visible: false })
        expect(owner.listenerCount('closed')).toBe(baseline.closed + 1)
        expect(owner.listenerCount('resize')).toBe(baseline.resize + 1)
        expect(owner.webContents.listenerCount('did-start-navigation')).toBe(baseline.navigation + 1)
      } finally { f.host.dispose() }
      expect(owner.listenerCount('closed')).toBe(baseline.closed)
      expect(owner.listenerCount('resize')).toBe(baseline.resize)
      expect(owner.webContents.listenerCount('did-start-navigation')).toBe(baseline.navigation)
    }
  })

  it('detaches listeners from a previous owner without letting its navigation hide the new view', async () => {
    const f = fixture()
    const next = fixture()
    next.host.dispose()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      f.host.present(next.owner, presentation)
      await flush()
      expect(f.owner.listenerCount('closed')).toBe(0)
      expect(f.owner.listenerCount('resize')).toBe(0)
      expect(f.owner.webContents.listenerCount('did-start-navigation')).toBe(0)
      expect(next.owner.listenerCount('closed')).toBe(1)
      expect(next.owner.webContents.listenerCount('did-start-navigation')).toBe(1)
      const view = fake.views.at(-1)
      expect(view.visible).toBe(true)
      f.owner.webContents.emit('did-start-navigation', {}, 'https://old.example/', false, true)
      f.owner.emit('closed')
      expect(view.visible).toBe(true)
      expect(view.webContents.close).not.toHaveBeenCalled()
      next.owner.webContents.emit('did-start-navigation', {}, 'https://current.example/', false, false)
      expect(view.visible).toBe(true)
      next.owner.webContents.emit('did-start-navigation', {}, 'https://current.example/', false, true)
      expect(view.visible).toBe(false)
      f.host.present(next.owner, presentation)
      expect(view.visible).toBe(false)
      next.owner.webContents.emit('did-navigate', {}, 'https://current.example/')
      f.host.present(next.owner, presentation)
      expect(view.visible).toBe(true)
    } finally { f.host.dispose() }
    expect(next.owner.listenerCount('closed')).toBe(0)
    expect(next.owner.listenerCount('resize')).toBe(0)
    expect(next.owner.webContents.listenerCount('did-start-navigation')).toBe(0)
  })

  it('releases owner listeners when its window closes and tolerates later disposal', async () => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      const view = fake.views[0]
      f.owner.emit('closed')
      expect(f.owner.listenerCount('closed')).toBe(0)
      expect(f.owner.listenerCount('resize')).toBe(0)
      expect(f.owner.webContents.listenerCount('did-start-navigation')).toBe(0)
      expect(view.webContents.close).toHaveBeenCalledOnce()
      f.host.dispose()
      expect(view.webContents.close).toHaveBeenCalledOnce()
    } finally { f.host.dispose() }
  })

  it('refreshes on native main window focus even before a workspace view exists', () => {
    vi.useFakeTimers()
    const f = fixture(true)
    const unrelatedWindow = { isDestroyed: () => false }
    try {
      app.emit('browser-window-focus', {}, unrelatedWindow)
      expect(f.enterprise.profileWindowFocused).not.toHaveBeenCalled()
      app.emit('browser-window-focus', {}, f.owner)
      expect(fake.views).toHaveLength(0)
      expect(f.enterprise.profileWindowFocused).toHaveBeenCalledTimes(1)
    } finally { f.host.dispose(); vi.useRealTimers() }
    app.emit('browser-window-focus', {}, f.owner)
    expect(f.enterprise.profileWindowFocused).toHaveBeenCalledTimes(1)
  })

  it('collapses a focus burst into one profile read and releases the floor a second later', () => {
    vi.useFakeTimers()
    const f = fixture(true)
    try {
      app.emit('browser-window-focus', {}, f.owner)
      vi.advanceTimersByTime(999)
      app.emit('browser-window-focus', {}, f.owner)
      expect(f.enterprise.profileWindowFocused).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(1)
      app.emit('browser-window-focus', {}, f.owner)
      expect(f.enterprise.profileWindowFocused).toHaveBeenCalledTimes(2)
    } finally { f.host.dispose(); vi.useRealTimers() }
  })

  it('does not let the focus floor outlive the signed-out account', () => {
    vi.useFakeTimers()
    const f = fixture(true)
    try {
      app.emit('browser-window-focus', {}, f.owner)
      expect(f.enterprise.profileWindowFocused).toHaveBeenCalledTimes(1)
      f.change({ connected: false, connectionKey: 'tenant-a' })
      app.emit('browser-window-focus', {}, f.owner)
      expect(f.enterprise.profileWindowFocused).toHaveBeenCalledTimes(2)
    } finally { f.host.dispose(); vi.useRealTimers() }
  })

  it('notifies a profile revision change through the existing subscription without changing the view epoch', async () => {
    const f = fixture()
    try {
      f.change({ connected: true, connectionKey: 'tenant-a', revision: 3 })
      f.host.present(f.owner, { ...presentation, visible: false })
      await flush()
      const before = f.host.snapshot()
      expect(before).toMatchObject({ connected: true, accountRevision: 3 })
      f.owner.webContents.send.mockClear()

      // A delayed profile warmup changes account display metadata, not the Chat identity.
      f.change({ connected: true, connectionKey: 'tenant-a', revision: 4 })

      expect(f.owner.webContents.send).toHaveBeenCalledExactlyOnceWith('enterprise-chat:changed', expect.objectContaining({
        connected: true,
        epoch: before.epoch,
        accountRevision: 4
      }))
      expect(f.host.snapshot()).toMatchObject({ connected: true, epoch: before.epoch, accountRevision: 4 })
      expect(f.enterprise.webSession).not.toHaveBeenCalled()
      expect(fake.views).toHaveLength(0)
    } finally { f.host.dispose() }
  })

  // Logout locks the gate, which destroys this view; the desktop page stays mounted and would
  // otherwise keep the previous connected snapshot, so the next login looks like no change at all.
  it('publishes the disconnected account when logout destroys the view', async () => {
    const f = fixture(true)
    f.host.present(f.owner, { ...presentation, visible: false })
    await flush()
    f.owner.webContents.send.mockClear()
    // The account is already signed out when the gate tears the view down.
    f.enterprise.snapshot = () => ({ connected: false, connectionKey: 'tenant-a' })
    f.host.dispose()
    expect(f.owner.webContents.send).toHaveBeenLastCalledWith('enterprise-chat:changed', expect.objectContaining({
      connected: false,
      projectScope: undefined
    }))
  })

  it('refreshes both workspace documents on profile changes, including parked settings, but skips foreign pages', async () => {
    const f = fixture()
    const session = { connected: true, connectionKey: 'tenant-a' }
    const user = { id: '7', display_name: 'Before' }
    const signal = 'enterprise-chat:profile-changed'
    try {
      f.change({ ...session, user })
      f.host.present(f.owner, presentation)
      await flush()
      await f.host.open('new')
      f.host.present(f.owner, { ...presentation, settings: 'ai-access' })
      await flush()
      const chat = fake.views[0].webContents
      const settings = fake.views[1].webContents
      settings.emit('ipc-message', { senderFrame: settings.mainFrame }, 'enterprise-chat:settings-ready', { section: 'ai-access', path: '/workspace/settings/ai-access' })
      expect(fake.views[1].getVisible()).toBe(true)
      const renamed = { ...user, display_name: 'After' }
      f.change({ ...session, user: renamed })
      expect(chat.send).toHaveBeenCalledWith(signal)
      expect(settings.send).toHaveBeenCalledWith(signal)
      f.host.present(f.owner, presentation)
      settings.send.mockClear()
      f.change({ ...session, user: { ...renamed, avatar: 'new.png' } })
      expect(settings.send).toHaveBeenCalledWith(signal)
      settings.send.mockClear()
      settings.setURL('https://unrelated.example/workspace/settings/ai-access')
      f.change({ ...session, user })
      expect(settings.send).not.toHaveBeenCalledWith(signal)
    } finally { f.host.dispose() }
  })

  it('refreshes the active embedded profile only when its display data changes', async () => {
    const f = fixture()
    const session = { connected: true, connectionKey: 'tenant-a' }
    const previous = { id: '7', display_name: 'Kinyoo' }
    const renamed = { ...previous, display_name: 'admin' }
    const uploaded = { ...renamed, avatar: 'https://enterprise.example/avatar.png' }
    const signal = 'enterprise-chat:profile-changed'
    fake.loadLanding = 'https://enterprise.example/workspace/knowledge?embed=dsh'
    try {
      f.change({ ...session, user: previous })
      f.host.present(f.owner, presentation)
      await flush()
      const epoch = f.host.snapshot().epoch
      const contents = fake.views[0].webContents

      f.change({ ...session, revision: 2, user: previous })
      expect(contents.send).not.toHaveBeenCalledWith(signal)
      f.change({ ...session, revision: 3, user: renamed })
      f.change({ ...session, revision: 4, user: uploaded })
      expect(contents.send.mock.calls.filter(([channel]: string[]) => channel === signal)).toEqual([[signal], [signal]])
      expect(contents.loadURL).toHaveBeenCalledTimes(1)
      expect(f.host.snapshot()).toMatchObject({ epoch, path: '/knowledge' })

      contents.setURL('https://unrelated.example/workspace/knowledge')
      f.change({ ...session, user: renamed })
      expect(contents.send.mock.calls.filter(([channel]: string[]) => channel === signal)).toHaveLength(2)
      contents.setURL(fake.loadLanding)
      f.change({ ...session, connectionKey: 'tenant-b', user: previous })
      expect(contents.send.mock.calls.filter(([channel]: string[]) => channel === signal)).toHaveLength(2)
    } finally { f.host.dispose() }
  })

  it('keeps the visible view inside a shrinking native window before the host updates its panel', async () => {
    const f = fixture()
    try {
      const region = { x: 264, y: 56, width: 836, height: 744 }
      f.host.present(f.owner, { ...presentation, bounds: region })
      await flush()
      const view = fake.views[0]
      expect(view.getBounds()).toEqual(region)

      f.owner.getContentSize = () => [849, 600]
      f.owner.emit('resize')
      expect(view.getBounds()).toEqual({ x: 264, y: 56, width: 585, height: 544 })

      const collapsed = { x: 0, y: 56, width: 849, height: 544 }
      f.host.present(f.owner, { ...presentation, bounds: collapsed })
      expect(view.getBounds()).toEqual(collapsed)
    } finally { f.host.dispose() }
    expect(f.owner.listenerCount('resize')).toBe(0)
  })

  it('delivers the viewport to a new module document even when its native bounds are unchanged', async () => {
    const f = fixture()
    const url = 'https://enterprise.example/workspace/knowledge?embed=dsh'
    fake.loadLanding = url
    try {
      f.host.present(f.owner, { ...presentation, bounds: { x: 0, y: 48, width: 1100, height: 752 } })
      await flush()
      const contents = fake.views[0].webContents
      contents.emit('did-start-navigation', {}, url, false, true)
      contents.executeJavaScript.mockClear()
      contents.emit('did-finish-load')
      expect(contents.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('--dsh-chat-viewport-top: 48px'))
    } finally { f.host.dispose() }
  })

  it('inherits host zoom on creation, menu changes, hidden presentation and reconnect', async () => {
    const f = fixture()
    let zoom = 0.8
    f.owner.webContents.getZoomFactor = () => zoom
    try {
      f.host.present(f.owner, presentation)
      await flush()
      const view = fake.views[0]
      expect(view.webContents.getZoomFactor()).toBe(0.8)
      for (const value of [0.7, 1.2, 1]) {
        zoom = value
        f.host.syncZoom(f.owner)
        expect(view.webContents.getZoomFactor()).toBe(value)
        expect(view.setBounds).toHaveBeenLastCalledWith({ x: 0, y: Math.round(56 * value), width: Math.min(1100, Math.round(1100 * value)), height: Math.min(800 - Math.round(56 * value), Math.round(700 * value)) })
      }
      zoom = 1.25
      f.host.present(f.owner, { ...presentation, visible: false })
      expect(view.webContents.getZoomFactor()).toBe(1.25)
      f.host.present(f.owner, presentation)
      await f.host.open('new')
      expect(view.webContents.getZoomFactor()).toBe(1.25)
      f.host.retry()
      await flush()
      expect(fake.views[1].webContents.getZoomFactor()).toBe(1.25)
      zoom = 0.5
      const other = fixture()
      try {
        f.host.syncZoom(other.owner)
        expect(fake.views[1].webContents.getZoomFactor()).toBe(1.25)
      } finally { other.host.dispose() }
    } finally { f.host.dispose() }
  })

  it('reads fixed self-service usage with the isolated session and discards logout races', async () => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      const totals = { message_count: 2, input_tokens: 10, output_tokens: 5, total_tokens: 15, missing_usage_count: 0 }
      const summary = { start_at: '2026-10-22T00:00:00+08:00', end_at: '2026-10-22T12:00:00+08:00', timezone: 'Asia/Shanghai', granularity: 'day', totals, points: [] }
      fake.sessions[0].fetch.mockImplementation(async (url: string) => new Response(JSON.stringify({ status_code: 200, data: url.endsWith('usage-summary') ? summary : [{ resource_type: 'knowledge_space_file', user_used: 0.1, effective: -1 }] })))
      expect(await f.host.usage()).toMatchObject({ summary: { status: 'ready', data: { totals } }, storage: { status: 'ready', data: { used: 0.1, limit: -1 } } })
      expect(fake.sessions[0].fetch.mock.calls.map((call: unknown[]) => call[0])).toEqual(['https://enterprise.example/api/v1/dsh/me/usage-summary', 'https://enterprise.example/api/v1/quota/effective'])
      const finishes: Array<(response: Response) => void> = []
      fake.sessions[0].fetch.mockImplementation(() => new Promise<Response>(resolve => { finishes.push(resolve) }))
      const pending = f.host.usage()
      const rejected = expect(pending).rejects.toThrow('identity changed')
      f.change({ connected: false, connectionKey: 'tenant-a' })
      // Both requests must settle before the identity check.
      for (const finish of finishes) finish(new Response(JSON.stringify({ status_code: 200, data: [] })))
      await rejected
    } finally { f.host.dispose() }
  })

  it('sets a host-only cookie before loading Chat and keeps Work switches reversible', async () => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      expect(f.host.snapshot().phase).toBe('ready')
      expect(fake.views[0].webContents.insertCSS).toHaveBeenCalledExactlyOnceWith(`${MODULE_THEME_CSS}\n${chatLayoutCss(process.platform)}`)
      expect(fake.views[0].options.webPreferences).toMatchObject({ sandbox: true, nodeIntegration: false, contextIsolation: true, webSecurity: true })
      expect(fake.views[0].options.webPreferences.preload).toMatch(/enterprise-chat\.cjs$/u)
      expect(fake.sessions[0].cookies.set).toHaveBeenCalledWith(expect.objectContaining({ httpOnly: true, sameSite: 'lax', secure: true, name: 'bs_credits_3007' }))
      expect(fake.views[0].webContents.loadURL).toHaveBeenCalledWith('https://enterprise.example/workspace/?embed=dsh&dshTheme=dark')
      f.host.present(f.owner, { ...presentation, visible: false })
      expect(fake.views[0].setVisible).toHaveBeenLastCalledWith(false)
      f.host.present(f.owner, presentation)
      expect(fake.views).toHaveLength(1)
      expect(fake.views[0].setVisible).toHaveBeenLastCalledWith(true)
      f.change({ connected: false, connectionKey: 'tenant-a' })
      await flush()
      expect(fake.views[0].webContents.close).toHaveBeenCalledOnce()
      expect(fake.sessions[0].clearStorageData).toHaveBeenCalledOnce()
    } finally { f.host.dispose() }
  })

  it('disposes after the updater has destroyed the host window and its chat view', async () => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      const view = fake.views[0]
      f.owner.isDestroyed = () => true
      const ownerContents = f.owner.webContents
      Object.defineProperty(f.owner, 'webContents', { configurable: true, get() { throw new TypeError('Object has been destroyed') } })
      Object.defineProperty(view, 'webContents', { configurable: true, get() { throw new TypeError('Object has been destroyed') } })
      expect(() => f.host.dispose()).not.toThrow()
      expect(ownerContents.listenerCount('did-start-navigation')).toBe(0)
      expect(f.owner.listenerCount('closed')).toBe(0)
      expect(f.owner.contentView.removeChildView).not.toHaveBeenCalled()
      expect(fake.sessions[0].clearStorageData).toHaveBeenCalledOnce()
    } finally { f.host.dispose() }
  })

  it('does not exchange or replace the cookie on unchanged connected publishes', async () => {
    vi.useFakeTimers()
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      const view = fake.views[0]
      f.change({ connected: true, connectionKey: 'tenant-a' })
      f.change({ connected: true, connectionKey: 'tenant-a' })
      await flush()
      expect(f.enterprise.webSession).toHaveBeenCalledTimes(1)
      expect(fake.sessions[0].cookies.set).toHaveBeenCalledTimes(1)
      expect(view.webContents.loadURL).toHaveBeenCalledTimes(1)
      expect(view.webContents.close).not.toHaveBeenCalled()
      await elapse(270_000)
      expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
      expect(fake.sessions[0].cookies.set).toHaveBeenCalledTimes(2)
      expect(view.webContents.loadURL).toHaveBeenCalledTimes(1)
    } finally { f.host.dispose(); vi.useRealTimers() }
  })

  it('discards an exchange finishing after logout', async () => {
    const f = fixture()
    let finish!: (value: any) => void
    f.enterprise.webSession.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    try {
      f.host.present(f.owner, presentation)
      f.change({ connected: false, connectionKey: 'tenant-a' })
      finish({ base: 'https://enterprise.example', cookie: 'stale', expiresAt: Date.now() + 300_000 })
      await flush()
      expect(fake.views).toHaveLength(0)
      expect(f.host.snapshot().connected).toBe(false)
    } finally { f.host.dispose() }
  })

  it('rejects malformed geometry and long-lived server credentials', () => {
    expect(() => parseChatPresentation({ ...presentation, bounds: { ...presentation.bounds, width: NaN } })).toThrow()
    expect(() => parseWebSession({ cookie: 'a'.repeat(40), expires_in: 3600 }, 'https://enterprise.example', 'a')).toThrow()
    for (const locale of ['ja', 'zh-Hans', '', 0, null, { value: 'zh' }]) {
      expect(() => parseChatPresentation({ ...presentation, locale })).toThrow('locale')
    }
  })

  it('accepts only an explicit true landing handoff flag', () => {
    expect(parseChatPresentation(presentation)).not.toHaveProperty('landingHandoff')
    expect(parseChatPresentation({ ...presentation, landingHandoff: true }).landingHandoff).toBe(true)
    for (const landingHandoff of [false, 'true', null, 1, {}]) {
      expect(() => parseChatPresentation({ ...presentation, landingHandoff })).toThrow('landing handoff')
    }
  })

  it('validates Work landing width and center at the presentation boundary', () => {
    expect(parseChatPresentation({ ...presentation, landingComposerWidth: 858.21875 }).landingComposerWidth).toBe(858.21875)
    for (const landingComposerWidth of [0, -1, NaN, Infinity, '858', null, 20001]) {
      expect(() => parseChatPresentation({ ...presentation, landingComposerWidth })).toThrow('landing composer width')
    }
    const withWidth = { ...presentation, landingComposerWidth: 858.21875 }
    expect(parseChatPresentation({ ...withWidth, landingComposerCenter: 670.25 }).landingComposerCenter).toBe(670.25)
    expect(() => parseChatPresentation({ ...presentation, landingComposerCenter: 670.25 })).toThrow('landing composer center')
    for (const landingComposerCenter of [-1, NaN, Infinity, '670', null, 20001]) {
      expect(() => parseChatPresentation({ ...withWidth, landingComposerCenter })).toThrow('landing composer center')
    }
  })

  it('validates the ingress cookie name and supports the existing server default', () => {
    const body = { cookie: 'a'.repeat(40), expires_in: 300 }
    expect(parseWebSession(body, 'https://enterprise.example', 'a').cookieName).toBe('access_token_cookie')
    expect(parseWebSession({ ...body, cookie_name: 'bs_credits_3007' }, 'https://enterprise.example', 'a').cookieName).toBe('bs_credits_3007')
    for (const cookie_name of ['', 'a=b', 'a; b', '\r\nCookie: x', null, 3, 'a'.repeat(65)]) {
      expect(() => parseWebSession({ ...body, cookie_name }, 'https://enterprise.example', 'a')).toThrow('cookie name')
    }
  })
})

it('carries host language on first load and updates a hidden document without reloading it', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, { ...presentation, locale: 'zh' })
    await flush()
    const view = fake.views[0]
    expect(view.webContents.loadURL).toHaveBeenLastCalledWith('https://enterprise.example/workspace/?embed=dsh&dshTheme=dark&dshLocale=zh')
    view.setBounds.mockClear()
    f.host.present(f.owner, { ...presentation, visible: false, locale: 'en' })
    expect(view.webContents.executeJavaScript).toHaveBeenLastCalledWith(expect.stringContaining('dshHostLocale = "en"'))
    expect(view.setBounds).not.toHaveBeenCalled()
    expect(view.webContents.loadURL).toHaveBeenCalledTimes(1)
    await f.host.open('new')
    expect(view.webContents.loadURL).toHaveBeenLastCalledWith('https://enterprise.example/workspace/c/new?embed=dsh&dshTheme=dark&dshLocale=en')
    const loads = view.webContents.loadURL.mock.calls.length
    await f.host.open('new')
    // New conversation is a reset action even if the document URL is unchanged.
    expect(view.webContents.loadURL).toHaveBeenCalledTimes(loads + 1)
    view.webContents.executeJavaScript.mockClear()
    view.webContents.emit('did-navigate-in-page', {}, 'https://enterprise.example/workspace/c/new', true)
    expect(view.webContents.executeJavaScript).toHaveBeenLastCalledWith(expect.stringContaining('dshHostLocale = "en"'))
  } finally { f.host.dispose() }
})

it('reads cloud history through a fixed host endpoint and validates selection against that identity', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const list = await f.host.history(1)
    expect(list.items[0]).toMatchObject({ id: 'cloud-a', title: 'Cloud A' })
    expect(fake.sessions[0].fetch).toHaveBeenCalledWith('https://enterprise.example/api/v1/chat/list?page=1&limit=40', expect.objectContaining({ redirect: 'error' }))
    await f.host.open('cloud-a')
    expect(fake.views[0].webContents.loadURL).toHaveBeenLastCalledWith('https://enterprise.example/workspace/c/cloud-a?embed=dsh&dshTheme=dark')
    const calls = fake.views[0].webContents.loadURL.mock.calls.length
    await f.host.open('cloud-a')
    expect(fake.views[0].webContents.loadURL.mock.calls).toHaveLength(calls)
    await expect(f.host.open('unknown')).rejects.toThrow()
    await expect(f.host.open('../admin')).rejects.toThrow()
    await expect(f.host.history(-1)).rejects.toThrow()
    let finish!: (value: any) => void
    fake.sessions[0].fetch.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const stale = f.host.history(1)
    f.change({ connected: false, connectionKey: 'tenant-a' })
    finish({ ok: true, json: async () => ({ data: [{ chat_id: 'stale' }] }) })
    await expect(stale).rejects.toThrow('identity changed')
  } finally { f.host.dispose() }
})

it('scopes desktop projects to the enterprise identity and routes only validated project drafts', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    expect(f.host.snapshot().projectScope).toBe('tenant-a')
    await f.host.open('new', '11111111-1111-4111-8111-111111111111')
    expect(fake.views[0].webContents.loadURL).toHaveBeenLastCalledWith('https://enterprise.example/workspace/c/new?projectId=11111111-1111-4111-8111-111111111111&embed=dsh&dshTheme=dark')
    expect(f.host.snapshot()).toMatchObject({ draftProjectId: '11111111-1111-4111-8111-111111111111', conversationId: 'new' })
    await expect(f.host.open('new', '../admin')).rejects.toThrow('identity')
    await expect(f.host.open('cloud-a', '11111111-1111-4111-8111-111111111111')).rejects.toThrow('new Chat draft')
    await f.host.open('new')
    expect(f.host.snapshot().draftProjectId).toBeUndefined()
    f.host.retry()
    await flush()
    expect(f.host.snapshot().projectScope).toBe('tenant-a')
    f.change({ connected: false, connectionKey: 'tenant-a' })
    expect(f.host.snapshot().projectScope).toBeUndefined()
  } finally { f.host.dispose() }
})

it('requests a fresh project conversation even when the same draft URL is already open', async () => {
  const f = fixture()
  const projectId = '11111111-1111-4111-8111-111111111111'
  try {
    f.host.present(f.owner, presentation)
    await flush()
    await f.host.open('new', projectId)
    const view = fake.views[0]
    const loads = view.webContents.loadURL.mock.calls.length
    view.webContents.executeJavaScript.mockClear()
    view.webContents.executeJavaScript.mockResolvedValue(true)
    await f.host.open('new', projectId)
    expect(view.webContents.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining(`path: "/c/new?projectId=${projectId}"`))
    expect(view.webContents.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('resetDraft: true'))
    expect(view.webContents.loadURL).toHaveBeenCalledTimes(loads)
  } finally { f.host.dispose() }
})

it('uses in-document conversation navigation and preserves view geometry while Work is visible', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    await f.host.history(1)
    const view = fake.views[0]
    view.webContents.executeJavaScript.mockResolvedValue(true)
    view.setBounds.mockClear()
    view.setBackgroundColor.mockClear()
    f.host.present(f.owner, { ...presentation, visible: false, theme: 'light', bounds: { x: 0, y: 48, width: 0, height: 0 } })
    expect(view.setBounds).not.toHaveBeenCalled()
    expect(view.setBackgroundColor).not.toHaveBeenCalled()
    f.host.present(f.owner, presentation)
    await f.host.open('cloud-a')
    expect(view.webContents.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining("dsh:navigate"))
    expect(view.webContents.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('resetDraft: false'))
    expect(view.webContents.loadURL).toHaveBeenCalledTimes(1)
    expect(f.host.snapshot().phase).toBe('ready')
    expect(fake.views).toHaveLength(1)
    expect(view.setVisible).toHaveBeenLastCalledWith(true)
  } finally { f.host.dispose() }
})

it('discards a navigation completion after the enterprise identity changes', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    await f.host.history(1)
    const view = fake.views[0]
    let finish!: (accepted: boolean) => void
    view.webContents.executeJavaScript.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const pending = f.host.open('cloud-a')
    f.change({ connected: false, connectionKey: 'tenant-a' })
    finish(false)
    await pending
    expect(view.webContents.loadURL).toHaveBeenCalledTimes(1)
    expect(f.host.snapshot().connected).toBe(false)
  } finally { f.host.dispose() }
})

it('fills the conversation area when the new-conversation picker closes', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views[0]
    f.host.present(f.owner, { ...presentation, bounds: { x: 280, y: 0, width: 820, height: 800 } })
    expect(view.setBounds).toHaveBeenLastCalledWith({ x: 280, y: 0, width: 820, height: 800 })
    expect(view.webContents.loadURL).toHaveBeenCalledTimes(1)
    expect(fake.views).toHaveLength(1)
  } finally { f.host.dispose() }
})

it('pushes landing state from the current remote main frame and rejects stale or foreign presentation reports', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views[0], wc = view.webContents
    await wc.loadURL('https://enterprise.example/workspace/c/new')
    const report = (frame: unknown, input: unknown) => wc.emit('ipc-message', { senderFrame: frame }, 'enterprise-chat:landing', input)
    report(wc.mainFrame, { landing: false, path: '/workspace/c/new' })
    expect(f.host.snapshot()).toMatchObject({ landing: false, conversationId: 'new' })
    expect(f.owner.webContents.send).toHaveBeenLastCalledWith('enterprise-chat:changed', expect.objectContaining({ landing: false }))
    report({}, { landing: true, path: '/workspace/c/new' })
    report(wc.mainFrame, { landing: true, path: '/workspace/c/old' })
    report(wc.mainFrame, { landing: 'true', path: '/workspace/c/new' })
    expect(f.host.snapshot().landing).toBe(false)
    expect(wc.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
    report(wc.mainFrame, { landing: true, path: '/workspace/c/new' })
    expect(f.host.snapshot().landing).toBe(true)
    f.host.present(f.owner, { ...presentation, visible: false })
    expect(view.getVisible()).toBe(false)
    f.host.present(f.owner, presentation)
    expect(view.getVisible()).toBe(true)
    report(wc.mainFrame, { landing: false, path: '/workspace/c/new' })
    expect(f.host.snapshot().landing).toBe(false)
    f.change({ connected: false, connectionKey: 'tenant-a' })
    report(wc.mainFrame, { landing: false, path: '/workspace/c/new' })
    expect(f.host.snapshot().landing).toBeUndefined()
    expect(wc.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
  } finally { f.host.dispose() }
})

it('preserves the verified landing state when New Chat reopens the same page without another report', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const wc = fake.views[0].webContents
    await wc.loadURL('https://enterprise.example/workspace/c/new')
    wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:landing', { landing: true, path: '/workspace/c/new' })
    wc.executeJavaScript.mockResolvedValueOnce(true)
    await f.host.open('new')
    expect(wc.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('resetDraft: true'))
    wc.emit('did-navigate-in-page', {}, wc.getURL(), true)
    expect(f.host.snapshot().landing).toBe(true)
    expect(wc.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
  } finally { f.host.dispose() }
})

it.each(['before', 'after'])('keeps a current-path landing report delivered %s the in-page navigation event and clears it on other routes', async order => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const wc = fake.views[0].webContents
    const report = (landing: boolean, path = '/workspace/c/new') => wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:landing', { landing, path })
    wc.setURL('https://enterprise.example/workspace/c/old')
    wc.emit('did-navigate-in-page', {}, wc.getURL(), true)
    report(false, '/workspace/c/old')
    wc.setURL('https://enterprise.example/workspace/c/new')
    if (order === 'before') report(true)
    wc.emit('did-navigate-in-page', {}, wc.getURL(), true)
    if (order === 'after') report(true)
    expect(f.host.snapshot().landing).toBe(true)
    report(false)
    wc.emit('did-navigate-in-page', {}, wc.getURL(), true)
    expect(f.host.snapshot().landing).toBe(false)
    report(true)
    wc.setURL('https://enterprise.example/workspace/c/old')
    wc.emit('did-navigate-in-page', {}, wc.getURL(), true)
    expect(f.host.snapshot().landing).toBeUndefined()
    report(true)
    expect(f.host.snapshot().landing).toBeUndefined()
    wc.setURL('https://enterprise.example/workspace/c/new')
    wc.emit('did-navigate-in-page', {}, wc.getURL(), true)
    expect(f.host.snapshot().landing).toBeUndefined()
    report(true)
    expect(f.host.snapshot().landing).toBe(true)
    wc.emit('did-start-navigation', {}, wc.getURL(), false, true)
    expect(f.host.snapshot().landing).toBeUndefined()
    expect(wc.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
  } finally { f.host.dispose() }
})

it.each(['paint', 'timeout', 'hide', 'logout', 'reject', 'resize'])('keeps a retained page outside the window until the web renderer paints (%s)', async reason => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views[0], wc = view.webContents
    const report = { path: '/workspace/', navigation: { entries: [{ id: 'knowledge', label: 'Knowledge', path: '/knowledge', primary: true, active: false }] } }
    wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:navigation', report)
    f.host.present(f.owner, { ...presentation, visible: false })
    wc.executeJavaScript.mockResolvedValueOnce(true)
    await f.host.openPage('knowledge')
    wc.setURL('https://enterprise.example/workspace/knowledge')
    wc.emit('did-navigate-in-page', {}, wc.getURL(), true)
    let finishPaint!: (value: boolean) => void
    let failPaint!: (error: Error) => void
    const painted = new Promise<boolean>((resolve, reject) => { finishPaint = resolve; failPaint = reject })
    wc.executeJavaScriptInIsolatedWorld.mockReturnValueOnce(painted)
    const expected = { ...view.getBounds() }
    view.setBounds.mockClear()
    view.setVisible.mockClear()
    f.host.present(f.owner, presentation)
    expect(view.getVisible()).toBe(true)
    const parked = view.getBounds()
    expect(parked.x + parked.width).toBeLessThan(0)
    expect(view.setBounds.mock.invocationCallOrder[0]).toBeLessThan(view.setVisible.mock.invocationCallOrder[0])
    f.host.present(f.owner, presentation)
    expect(view.getBounds()).toEqual(parked)
    await flush()
    expect(wc.executeJavaScriptInIsolatedWorld.mock.calls.at(-1)[1][0].code).toContain('requestAnimationFrame')
    if (reason === 'timeout') await elapse(1001)
    if (reason === 'hide') f.host.present(f.owner, { ...presentation, visible: false })
    if (reason === 'logout') f.change({ connected: false, connectionKey: 'tenant-a' })
    if (reason === 'paint') {
      let copied!: () => void
      wc.capturePage.mockImplementationOnce(() => new Promise<void>(resolve => { copied = resolve }))
      finishPaint(true)
      await flush()
      expect(wc.capturePage).toHaveBeenCalledWith({ x: 0, y: 0, width: 1, height: 1 })
      expect(view.getBounds()).toEqual(parked)
      copied()
    }
    if (reason === 'reject') failPaint(new Error('renderer gone'))
    await flush()
    if (reason === 'resize') {
      expected.width -= 70
      f.host.present(f.owner, { ...presentation, bounds: { ...presentation.bounds, width: presentation.bounds.width - 70 } })
      expect(view.getBounds().x + view.getBounds().width).toBeLessThan(0)
    }
    finishPaint(true)
    await flush()
    if (reason === 'logout') { expect(wc.close).toHaveBeenCalled(); expect(view.getBounds()).toEqual(parked) }
    else if (reason === 'hide') expect(view.getVisible()).toBe(false)
    else expect(view.getBounds()).toEqual(expected)
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it('opens only account-published module entries and clears them with the identity', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views[0].webContents
    const report = { path: '/workspace/', navigation: { entries: [{ id: 'knowledge', label: 'Knowledge', path: '/knowledge', primary: true, active: false }] } }
    view.emit('ipc-message', { senderFrame: {} }, 'enterprise-chat:navigation', report)
    await expect(f.host.openPage('knowledge')).rejects.toThrow('unavailable')
    view.emit('ipc-message', { senderFrame: view.mainFrame }, 'enterprise-chat:navigation', report)
    await f.host.openPage('knowledge')
    expect(view.loadURL).toHaveBeenLastCalledWith('https://enterprise.example/workspace/knowledge?embed=dsh&dshTheme=dark')
    await expect(f.host.openPage('skills')).rejects.toThrow('unavailable')
    await expect(f.host.openPage('../admin')).rejects.toThrow()
    const count = view.loadURL.mock.calls.length
    await f.host.openPage('knowledge')
    expect(view.loadURL).toHaveBeenCalledTimes(count)
    f.change({ connected: false, connectionKey: 'tenant-a' })
    expect(f.host.snapshot().navigation).toBeUndefined()
    await expect(f.host.openPage('knowledge')).rejects.toThrow('unavailable')
  } finally { f.host.dispose() }
})

it('publishes a reported approval backlog and rejects a malformed one without dropping the identity', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views[0].webContents
    const entries = [{ id: 'knowledge', label: 'Knowledge', path: '/knowledge', primary: true, active: false }]
    view.emit('ipc-message', { senderFrame: view.mainFrame }, 'enterprise-chat:navigation', { path: '/workspace/', navigation: { entries } })
    expect(f.host.snapshot().navigation?.approvals).toBeUndefined()
    view.emit('ipc-message', { senderFrame: view.mainFrame }, 'enterprise-chat:navigation', { path: '/workspace/', navigation: { entries, approvals: { pending: 7 } } })
    expect(f.host.snapshot().navigation?.approvals).toEqual({ pending: 7 })
    for (const approvals of [{ pending: -1 }, { pending: 1.5 }, { pending: '3' }, { pending: 10_000 }, {}, null]) {
      view.emit('ipc-message', { senderFrame: view.mainFrame }, 'enterprise-chat:navigation', { path: '/workspace/', navigation: { entries, approvals } })
      expect(f.host.snapshot().navigation?.approvals).toEqual({ pending: 7 })
    }
    view.emit('ipc-message', { senderFrame: view.mainFrame }, 'enterprise-chat:navigation', { path: '/workspace/', navigation: { entries, approvals: { pending: 0 } } })
    expect(f.host.snapshot().navigation?.approvals).toEqual({ pending: 0 })
  } finally { f.host.dispose() }
})

it('delivers the host palette to module pages, backs the view with it, and rejects a malformed one', async () => {
  const f = fixture()
  try {
    const palette = {
      surface: [44, 44, 46], raised: [53, 54, 56], strong: [97, 102, 107],
      labelPrimary: [249, 250, 251], labelSecondary: [207, 211, 214], labelTertiary: [173, 178, 184],
      borderBase: [69, 69, 71], borderDeep: [78, 78, 79], squareBanner: [48, 50, 54]
    }
    f.host.present(f.owner, { ...presentation, palette })
    await flush()
    const view = fake.views[0], wc = view.webContents
    // Chat keeps its backing color in the content seat; the native layer stays transparent.
    expect(view.setBackgroundColor).toHaveBeenLastCalledWith('#00000000')
    expect(wc.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('background: #141416'))
    f.host.present(f.owner, { ...presentation, palette, settings: 'desktop-usage' })
    await flush()
    const settings = fake.views[1]
    settings.webContents.emit('ipc-message', { senderFrame: settings.webContents.mainFrame }, 'enterprise-chat:settings-ready', { section: 'desktop-usage', path: '/workspace/settings/desktop-usage' })
    expect(settings.webContents.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('--bg-page:44 44 46'))
    expect(settings.webContents.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('.bs-tick-spinner{color:hsl(var(--primary))}'))
    expect(settings.webContents.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('--text-1:249 250 251'))
    expect(settings.webContents.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('background-color:rgb(48 50 54)'))
    // The module page paints the host surface, so the view backs it with the same color.
    expect(settings.setBackgroundColor).toHaveBeenLastCalledWith('#2c2c2e')
    // Approvals open in a Modal on the same layer-2 surface; its pages take the same backing.
    for (const section of ['my-tasks', 'my-requests', 'notifications'] as const) {
      f.host.present(f.owner, { ...presentation, palette, settings: section })
      await flush()
      const current = fake.views.at(-1)
      expect(current.webContents.loadURL).toHaveBeenLastCalledWith(`https://enterprise.example/workspace/settings/${section}?dshSettings=1&embed=dsh&dshTheme=dark`)
      expect(current.setBackgroundColor).toHaveBeenLastCalledWith('#2c2c2e')
    }
    for (const invalid of [{ ...palette, surface: [44, 44] }, { ...palette, surface: [44, 44, 256] }, { ...palette, raised: ['53', 54, 56] }, { ...palette, strong: undefined }, { ...palette, composer: [1, 2] }, { ...palette, composer: [0, 0, 256] }, { ...palette, composer: ['40', 41, 45] }, { ...palette, squareBanner: [48, 50, -1] }, 'dark']) {
      expect(() => f.host.present(f.owner, { ...presentation, palette: invalid })).toThrow('Invalid Chat palette.')
    }
  } finally { f.host.dispose() }
})

it('installs the host module stylesheet and theme script once the document is ready', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views[0]
    expect(view.webContents.insertCSS).toHaveBeenCalledWith(expect.stringContaining('html.dsh-module-dark'))
    const script = view.webContents.executeJavaScript.mock.calls.at(-1)?.[0] as string
    expect(script).toContain("root.dataset.dshHostTheme = 'dark'")
    expect(script).toContain('new MutationObserver(apply)')
  } finally { f.host.dispose() }
})

it('turns a stalled module navigation into a rejected open instead of a document pinned in loading', async () => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views[0]
    expect(f.host.snapshot().phase).toBe('ready')
    view.webContents.loadURL.mockImplementation(() => new Promise<void>(() => {}))
    const pending = f.host.open('new')
    const outcome = expect(pending).rejects.toThrow('timed out')
    await flush()
    expect(f.host.snapshot().phase).toBe('loading')
    await vi.advanceTimersByTimeAsync(45_000)
    await outcome
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it('retries a stalled first document load and exposes Reconnect only after the attempts are exhausted', async () => {
  vi.useFakeTimers()
  const f = fixture()
  const note = vi.fn()
  const host = new EnterpriseChatView(f.enterprise as any, note)
  fake.hangLoads = true
  try {
    host.present(f.owner, presentation)
    await flush()
    expect(host.snapshot().phase).toBe('loading')
    await elapse(45_000)
    expect(host.snapshot().phase).toBe('loading')
    expect(note).toHaveBeenCalledWith('[enterprise-chat] session_retry stage=load attempt=1 status=timeout')
    expect(fake.views[0].webContents.close).toHaveBeenCalled()
    await elapse(2_400)
    await elapse(45_000)
    await elapse(6_000)
    await elapse(45_000)
    await elapse(12_000)
    await elapse(45_000)
    expect(host.snapshot().phase).toBe('error')
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(4)
    expect(note).toHaveBeenCalledWith('[enterprise-chat] session_failed stage=load status=timeout')
  } finally { host.dispose(); f.host.dispose(); vi.useRealTimers() }
})

it('opens a separate settings document in the same session without navigating or resizing chat', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    await f.host.open('new')
    const chat = fake.views[0]
    const primary = (value: string) => chat.webContents.emit('ipc-message', { senderFrame: chat.webContents.mainFrame }, 'enterprise-chat:primary', { path: '/workspace/c/new', primary: value })
    primary('120 60% 40%')
    expect(f.host.snapshot().brandPrimary).toBe('hsl(120 60% 40%)')
    primary('0 100% 50%);color:red')
    expect(f.host.snapshot().brandPrimary).toBeUndefined()
    primary('280 72% 51%')
    chat.webContents.emit('ipc-message', { senderFrame: chat.webContents.mainFrame }, 'enterprise-chat:landing', { path: '/workspace/c/new', landing: true })
    chat.webContents.loadURL.mockClear()
    const remote = { ...presentation, settings: 'desktop-usage', bounds: { x: 250, y: 150, width: 500, height: 400 } }
    f.host.present(f.owner, remote)
    await flush()
    const view = fake.views[1], wc = view.webContents
    expect(wc.session).toBe(chat.webContents.session)
    expect(f.host.snapshot().brandPrimary).toBe('hsl(280 72% 51%)')
    expect(chat.getVisible()).toBe(false)
    expect(chat.getBounds()).toEqual(presentation.bounds)
    expect(f.host.snapshot()).toMatchObject({ phase: 'ready', conversationId: 'new', path: '/c/new', landing: true })
    expect(wc.loadURL).toHaveBeenLastCalledWith('https://enterprise.example/workspace/settings/desktop-usage?dshSettings=1&embed=dsh&dshTheme=dark')
    expect(view.setVisible).toHaveBeenLastCalledWith(false)
    const report = (frame: unknown, section: string, path = '/workspace/settings/desktop-usage') => wc.emit('ipc-message', { senderFrame: frame }, 'enterprise-chat:settings-ready', { section, path })
    report({}, 'desktop-usage')
    report(wc.mainFrame, 'notifications')
    report(wc.mainFrame, 'desktop-usage', '/workspace/settings/notifications')
    expect(f.host.snapshot().settingsReady).toBe(false)
    report(wc.mainFrame, 'desktop-usage')
    expect(f.host.snapshot()).toMatchObject({ settingsSection: 'desktop-usage', settingsReady: true })
    expect(view.setVisible).toHaveBeenLastCalledWith(true)
    f.host.focusSettings()
    expect(wc.focus).toHaveBeenCalledOnce()
    f.host.present(f.owner, { ...remote, visible: false })
    expect(view.getVisible()).toBe(false)
    f.host.focusSettings()
    expect(wc.focus).toHaveBeenCalledOnce()
    f.host.present(f.owner, remote)
    expect(view.getVisible()).toBe(true)
    expect(wc.loadURL).toHaveBeenCalledOnce()
    expect(wc.close).not.toHaveBeenCalled()
    wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:settings-focus', { path: '/workspace/settings/desktop-usage', direction: 'previous' })
    expect(f.owner.webContents.send).toHaveBeenLastCalledWith('enterprise-chat:settings-focus', { section: 'desktop-usage', direction: 'previous' })
    wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:settings-close', { path: '/workspace/settings/desktop-usage' })
    expect(f.owner.webContents.send).toHaveBeenLastCalledWith('enterprise-chat:close-settings')
    f.host.present(f.owner, { ...presentation, visible: false })
    await flush()
    expect(wc.close).not.toHaveBeenCalled()
    expect(view.getVisible()).toBe(false)
    f.host.present(f.owner, presentation)
    expect(chat.getVisible()).toBe(true)
    expect(chat.webContents.loadURL).not.toHaveBeenCalled()
    expect(fake.views).toHaveLength(2)
    expect(f.host.snapshot().settingsSection).toBeUndefined()
  } finally { f.host.dispose() }
})

it.each(['open', 'logout', 'expiry'])('preallocates one blank settings seat without fetching approvals: %s', async action => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const chat = fake.views[0].webContents
    const report = { path: '/workspace/', navigation: { entries: [] } }
    for (let i = 0; i < 2; i++) chat.emit('ipc-message', { senderFrame: chat.mainFrame }, 'enterprise-chat:navigation', report)
    await elapse(1501)
    expect(fake.views).toHaveLength(2)
    const spare = fake.views[1]
    expect(spare.getVisible()).toBe(false)
    expect(spare.webContents.loadURL).not.toHaveBeenCalled()
    if (action === 'open') {
      f.host.present(f.owner, { ...presentation, settings: 'my-tasks' })
      await flush()
      expect(fake.views).toHaveLength(2)
      expect(spare.webContents.loadURL).toHaveBeenCalledOnce()
    } else {
      if (action === 'logout') f.change({ connected: false, connectionKey: 'tenant-a' })
      else await elapse(60_001)
      expect(spare.webContents.close).toHaveBeenCalledOnce()
    }
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it('prepares in parallel, routes three sections in one document and expires the hidden view', async () => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    await f.host.open('new')
    expect(() => f.host.prepareSettings('../admin')).toThrow()
    f.host.prepareSettings('my-tasks')
    await flush()
    const view = fake.views[1], wc = view.webContents
    const ready = (section: string) => wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:settings-ready', { path: `/workspace/settings/${section}`, section })
    ready('my-tasks')
    expect(fake.views[0].getVisible()).toBe(true)
    expect(view.getVisible()).toBe(false)
    expect(f.host.snapshot().settingsReady).toBe(false)
    f.host.present(f.owner, { ...presentation, settings: 'my-tasks' })
    expect(view.getVisible()).toBe(true)
    for (const settings of ['my-requests', 'notifications']) {
      wc.executeJavaScript.mockResolvedValueOnce(true)
      f.host.present(f.owner, { ...presentation, settings })
      expect(wc.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining(`/settings/${settings}?dshSettings=1`))
      await flush()
      ready('my-tasks')
      expect(view.getVisible()).toBe(false)
      wc.setURL(`https://enterprise.example/workspace/settings/${settings}?dshSettings=1`)
      ready(settings)
      expect(view.getVisible()).toBe(true)
    }
    expect(wc.loadURL).toHaveBeenCalledOnce()
    f.host.present(f.owner, presentation)
    wc.executeJavaScript.mockResolvedValueOnce(true)
    f.host.present(f.owner, { ...presentation, settings: 'notifications' })
    await flush()
    expect(view.getVisible()).toBe(false)
    expect(wc.loadURL).toHaveBeenCalledOnce()
    ready('notifications')
    await elapse(501)
    expect(view.getVisible()).toBe(true)
    expect(wc.loadURL).toHaveBeenCalledOnce()
    f.host.present(f.owner, presentation)
    wc.executeJavaScript.mockResolvedValueOnce(true)
    f.host.present(f.owner, { ...presentation, settings: 'notifications' })
    await elapse(501)
    expect(wc.loadURL).toHaveBeenCalledTimes(2)
    ready('notifications')
    expect(fake.views).toHaveLength(2)
    f.host.present(f.owner, presentation)
    await elapse(30_001)
    expect(wc.close).toHaveBeenCalledOnce()
    expect(f.owner.contentView.removeChildView).toHaveBeenCalledWith(view)
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it.each([false, true])('falls back once if settings navigation is rejected or stalls (accepted=%s)', async accepted => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    await f.host.open('new')
    f.host.present(f.owner, { ...presentation, settings: 'my-tasks' })
    await flush()
    const wc = fake.views[1].webContents
    wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:settings-ready', { path: '/workspace/settings/my-tasks', section: 'my-tasks' })
    wc.executeJavaScript.mockResolvedValueOnce(accepted)
    f.host.present(f.owner, { ...presentation, settings: 'notifications' })
    await flush()
    expect(wc.loadURL).toHaveBeenCalledTimes(accepted ? 1 : 2)
    await elapse(2501)
    expect(wc.loadURL).toHaveBeenCalledTimes(2)
    expect(wc.getURL()).toContain('/workspace/settings/notifications?dshSettings=1')
    expect(f.host.snapshot().settingsReady).toBe(false)
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it('returns from settings to a project draft without requesting a fresh conversation', async () => {
  const f = fixture()
  const projectId = '11111111-1111-4111-8111-111111111111'
  try {
    f.host.present(f.owner, presentation)
    await flush()
    await f.host.open('new', projectId)
    const wc = fake.views[0].webContents
    wc.executeJavaScript.mockClear()
    wc.loadURL.mockClear()
    f.host.present(f.owner, { ...presentation, settings: 'notifications' })
    await flush()
    expect(f.host.snapshot()).toMatchObject({ draftProjectId: projectId, conversationId: 'new' })
    f.host.present(f.owner, presentation)
    await flush()
    expect(wc.executeJavaScript).not.toHaveBeenCalledWith(expect.stringContaining('dsh:navigate'))
    expect(wc.loadURL).not.toHaveBeenCalled()
    expect(f.host.snapshot()).toMatchObject({ draftProjectId: projectId, conversationId: 'new' })
  } finally { f.host.dispose() }
})

it('ignores stale message views and keeps chat streams alive across section changes and crashes', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    await f.host.open('new')
    const chat = fake.views[0].webContents
    chat.emit('ipc-message', { senderFrame: chat.mainFrame }, 'enterprise-chat:running', { path: '/workspace/c/new', ids: ['stream-1'] })
    for (const settings of ['notifications', 'my-tasks', 'notifications']) f.host.present(f.owner, { ...presentation, settings })
    await flush()
    const old = fake.views[1].webContents, current = fake.views[3].webContents
    const report = { section: 'notifications', path: '/workspace/settings/notifications' }
    expect(old.close).toHaveBeenCalledOnce()
    old.emit('ipc-message', { senderFrame: old.mainFrame }, 'enterprise-chat:settings-ready', report)
    old.emit('render-process-gone')
    expect(f.host.snapshot()).toMatchObject({ settingsReady: false, settingsFailure: undefined })
    current.emit('ipc-message', { senderFrame: current.mainFrame }, 'enterprise-chat:settings-ready', report)
    current.emit('ipc-message', { senderFrame: current.mainFrame }, 'enterprise-chat:running', { ...report, ids: [] })
    expect(f.host.snapshot()).toMatchObject({ settingsReady: true, running: ['stream-1'] })
    current.emit('render-process-gone')
    expect(f.host.snapshot()).toMatchObject({ settingsReady: false, settingsFailure: 'load', phase: 'ready', conversationId: 'new', running: ['stream-1'] })
    f.host.present(f.owner, presentation)
    expect(fake.views[0].getVisible()).toBe(true)
    expect(current.close).toHaveBeenCalledOnce()
  } finally { f.host.dispose() }
})

it('restricts settings navigation and rejects stale readiness after an identity change', async () => {
  for (const settings of ['general', '../admin', 'https://other.example/', '', 4, null]) {
    expect(() => parseChatPresentation({ ...presentation, settings })).toThrow('settings')
  }
  const f = fixture()
  try {
    f.host.present(f.owner, { ...presentation, settings: 'desktop-usage' })
    await flush()
    const wc = fake.views[1].webContents
    expect(wc.loadURL).toHaveBeenLastCalledWith(expect.stringContaining('/workspace/settings/desktop-usage?dshSettings=1'))
    f.change({ connected: false, connectionKey: 'tenant-a' })
    expect(wc.close).toHaveBeenCalledOnce()
    wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:settings-ready', { section: 'desktop-usage', path: '/workspace/settings/desktop-usage' })
    expect(f.host.snapshot()).toMatchObject({ connected: false, settingsReady: false })
    expect(f.host.snapshot().settingsSection).toBeUndefined()
  } finally { f.host.dispose() }
})

it('hides settings when the ready document navigates away and requires a new report after reload', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, { ...presentation, settings: 'desktop-usage' })
    await flush()
    const view = fake.views[1], wc = view.webContents
    wc.focus = vi.fn()
    const ready = () => wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:settings-ready', { section: 'desktop-usage', path: '/workspace/settings/desktop-usage' })
    expect(f.host.snapshot().settingsProtocolVersion).toBe(1)
    ready()
    expect(view.setVisible).toHaveBeenLastCalledWith(true)
    await wc.loadURL('https://enterprise.example/workspace/knowledge/space/example')
    wc.emit('did-navigate-in-page', {}, wc.getURL(), true)
    expect(view.setVisible).toHaveBeenLastCalledWith(false)
    expect(f.host.snapshot().settingsReady).toBe(false)
    f.host.focusSettings()
    expect(wc.focus).not.toHaveBeenCalled()
    await wc.loadURL('https://enterprise.example/workspace/settings/desktop-usage?dshSettings=1')
    expect(view.setVisible).toHaveBeenLastCalledWith(false)
    ready()
    expect(view.setVisible).toHaveBeenLastCalledWith(true)
    wc.emit('did-start-navigation', {}, wc.getURL(), false, true)
    expect(view.setVisible).toHaveBeenLastCalledWith(false)
    expect(f.host.snapshot().settingsReady).toBe(false)
  } finally { f.host.dispose() }
})

it('renews a settings login redirect once without navigating the ready chat', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    await f.host.open('new')
    const chat = fake.views[0].webContents
    const loads = chat.loadURL.mock.calls.length
    chat.emit('ipc-message', { senderFrame: chat.mainFrame }, 'enterprise-chat:running', { path: '/workspace/c/new', ids: ['stream-1'] })
    f.host.present(f.owner, { ...presentation, settings: 'desktop-usage' })
    await flush()
    const pane = fake.views[1].webContents
    const target = pane.getURL()
    await pane.loadURL('https://enterprise.example/?return_to=' + encodeURIComponent(target))
    pane.emit('did-navigate-in-page', {}, pane.getURL(), true)
    await flush()
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
    expect(chat.session.cookies.set).toHaveBeenCalledTimes(2)
    expect(pane.getURL()).toBe(target)
    pane.emit('ipc-message', { senderFrame: pane.mainFrame }, 'enterprise-chat:settings-ready', { section: 'desktop-usage', path: '/workspace/settings/desktop-usage' })
    expect(f.host.snapshot()).toMatchObject({ phase: 'ready', settingsReady: true, conversationId: 'new', running: ['stream-1'] })
    expect(chat.loadURL).toHaveBeenCalledTimes(loads)
    expect(chat.close).not.toHaveBeenCalled()
  } finally { f.host.dispose() }
})

it('stops repeated settings login redirects and lets the user retry a failed exchange', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    fake.loadLanding = 'https://enterprise.example/login'
    f.host.present(f.owner, { ...presentation, settings: 'desktop-usage' })
    await flush()
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
    expect(f.host.snapshot()).toMatchObject({ phase: 'ready', settingsFailure: 'load' })
    f.enterprise.webSession.mockRejectedValueOnce(new Error('session unavailable'))
    f.host.retry()
    await flush()
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(3)
    expect(f.host.snapshot()).toMatchObject({ phase: 'ready', settingsFailure: 'load' })
    fake.loadLanding = undefined
    f.host.retry()
    await flush()
    expect(f.host.snapshot().settingsFailure).toBeUndefined()
    expect(fake.views[0].webContents.close).not.toHaveBeenCalled()
  } finally { fake.loadLanding = undefined; f.host.dispose() }
})

it('keeps scheduled chat renewal alive when it overlaps a failed settings exchange', async () => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    await elapse(269_000)
    let reject!: (reason: Error) => void
    f.enterprise.webSession.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
    f.host.present(f.owner, { ...presentation, settings: 'desktop-usage' })
    await flush()
    await fake.views[1].webContents.loadURL('https://enterprise.example/login')
    await elapse(1000)
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
    reject(networkError())
    await flush()
    await elapse(2400)
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(3)
    expect(f.host.snapshot()).toMatchObject({ phase: 'ready', settingsFailure: 'load' })
    expect(fake.views[0].webContents.loadURL).toHaveBeenCalledOnce()
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it('does not reopen a settings pane closed during session renewal', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const initial = f.enterprise.webSession.mock.results[0]!.value
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    f.enterprise.webSession.mockImplementationOnce(async () => { await gate; return initial })
    f.host.present(f.owner, { ...presentation, settings: 'desktop-usage' })
    await flush()
    const pane = fake.views[1].webContents
    pane.setURL('https://enterprise.example/login')
    pane.emit('did-navigate-in-page', {}, pane.getURL(), true)
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
    f.host.present(f.owner, presentation)
    release()
    await flush()
    expect(pane.loadURL).toHaveBeenCalledOnce()
    expect(f.host.snapshot().settingsSection).toBeUndefined()
    expect(fake.views[0].getVisible()).toBe(true)
  } finally { f.host.dispose() }
})

it('leaves failed remote settings without blocking the original conversation', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    await f.host.open('new')
    const view = fake.views[0]
    fake.loadFailures = 1
    f.host.present(f.owner, { ...presentation, settings: 'desktop-usage' })
    await flush()
    expect(f.host.snapshot().settingsFailure).toBe('load')
    expect(view.setVisible).toHaveBeenLastCalledWith(false)
    f.host.retry()
    await flush()
    expect(f.enterprise.webSession).toHaveBeenCalledOnce()
    expect(fake.views[1].webContents.close).toHaveBeenCalledOnce()
    expect(fake.views[2].webContents.session).toBe(view.webContents.session)
    expect(view.webContents.close).not.toHaveBeenCalled()
    expect(f.host.snapshot().settingsFailure).toBeUndefined()
    f.host.present(f.owner, presentation)
    await flush()
    expect(f.host.snapshot().phase).toBe('ready')
    expect(f.host.snapshot().settingsSection).toBeUndefined()
    expect(view.setVisible).toHaveBeenLastCalledWith(true)
  } finally { f.host.dispose() }
})

it('pushes hidden account changes even before a Chat owner exists', async () => {
  const f = fixture()
  let window = undefined as typeof f.owner | undefined
  const host = new EnterpriseChatView(f.enterprise as any, vi.fn(), () => window)
  try {
    f.change({ connected: false, connectionKey: 'tenant-a' })
    expect(host.snapshot().connected).toBe(false)
    window = f.owner
    f.change({ connected: true, connectionKey: 'tenant-a' })
    expect(window.webContents.send).toHaveBeenLastCalledWith('enterprise-chat:changed', expect.objectContaining({ connected: true, phase: 'idle' }))
    expect(f.enterprise.webSession).not.toHaveBeenCalled()
    host.present(window, { ...presentation, visible: false })
    window.webContents.send.mockClear()
    f.change({ connected: true, connectionKey: 'tenant-b' })
    expect(window.webContents.send).toHaveBeenLastCalledWith('enterprise-chat:changed', expect.objectContaining({ connected: true, phase: 'idle' }))
    expect(f.enterprise.webSession).not.toHaveBeenCalled()
    f.change({ connected: false, connectionKey: 'tenant-b' })
    expect(window.webContents.send).toHaveBeenLastCalledWith('enterprise-chat:changed', expect.objectContaining({ connected: false }))
    expect(fake.views).toHaveLength(0)
  } finally { host.dispose(); f.host.dispose() }
})

it('pushes connection failures and logout to mounted settings without waiting for a poll', async () => {
  const f = fixture()
  try {
    f.enterprise.webSession.mockRejectedValueOnce(new Error('Temporary connection failure'))
    f.host.present(f.owner, { ...presentation, settings: 'desktop-usage' })
    await flush()
    expect(f.owner.webContents.send).toHaveBeenLastCalledWith('enterprise-chat:changed', expect.objectContaining({ phase: 'error' }))
    f.host.retry()
    await flush()
    expect(f.host.snapshot().phase).toBe('ready')
    f.change({ connected: false, connectionKey: 'tenant-a' })
    expect(f.owner.webContents.send).toHaveBeenLastCalledWith('enterprise-chat:changed', expect.objectContaining({ connected: false, settingsReady: false }))
  } finally { f.host.dispose() }
})


it.each(['/workspace/c/new', '/workspace/capabilities', '/workspace/skills', '/workspace/knowledge'])('presents body dialogs across the window on %s and restores the content region', async (path) => {
  const f = fixture()
  try {
    const region = { x: 240, y: 56, width: 860, height: 744 }
    f.host.present(f.owner, { ...presentation, bounds: region })
    await flush()
    const view = fake.views[0], wc = view.webContents
    await wc.loadURL('https://enterprise.example' + path)
    const report = (senderFrame: unknown, open: unknown, reportPath = path) =>
      wc.emit('ipc-message', { senderFrame }, 'enterprise-chat:modal', { open, path: reportPath })
    report({}, true)
    report(wc.mainFrame, 'true')
    report(wc.mainFrame, true, '/workspace/c/old')
    expect(view.setBounds).toHaveBeenLastCalledWith(region)
    const viewportDeliveries = () => wc.executeJavaScript.mock.calls.filter(([script]: [string]) => script.includes('dsh-window-dialog-viewport'))
    const prepared = viewportDeliveries().length
    expect(prepared).toBeGreaterThan(0)
    report(wc.mainFrame, true)
    await flush()
    expect(view.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 1100, height: 800 })
    expect(view.setBackgroundColor).toHaveBeenLastCalledWith('#00000000')
    expect(wc.focus).toHaveBeenCalledTimes(1)
    expect(viewportDeliveries()).toHaveLength(prepared)
    report(wc.mainFrame, false)
    expect(view.setBounds).toHaveBeenLastCalledWith(region)
    expect(view.setBackgroundColor).toHaveBeenLastCalledWith('#00000000')
    expect(viewportDeliveries()).toHaveLength(prepared)
    report(wc.mainFrame, true)
    await flush()
    wc.emit('did-navigate-in-page', {}, 'https://enterprise.example/workspace/c/other', true)
    expect(view.setBounds).toHaveBeenLastCalledWith(region)
  } finally { f.host.dispose() }
})

it('prepares the owner backing before changing native bounds and avoids resetting unchanged native state', async () => {
  const f = fixture()
  try {
    const region = { x: 240, y: 56, width: 860, height: 744 }
    f.host.present(f.owner, { ...presentation, bounds: region })
    await flush()
    const view = fake.views[0], wc = view.webContents
    view.setBounds.mockClear()
    view.setVisible.mockClear()
    view.setBackgroundColor.mockClear()
    f.host.present(f.owner, { ...presentation, bounds: region })
    expect(view.setBounds).not.toHaveBeenCalled()
    expect(view.setVisible).not.toHaveBeenCalled()
    expect(view.setBackgroundColor).not.toHaveBeenCalled()
    let painted!: (value: boolean) => void
    f.owner.webContents.executeJavaScript.mockImplementationOnce(() => new Promise(resolve => { painted = resolve }))
    wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:modal', { open: true, path: '/workspace/' })
    await flush()
    expect(f.owner.webContents.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('dsh-chat-dialog-backing'))
    expect(view.getBounds()).toEqual(region)
    f.host.present(f.owner, { ...presentation, bounds: region })
    expect(view.getBounds()).toEqual(region)
    painted(true)
    await flush()
    expect(view.getBounds()).toEqual({ x: 0, y: 0, width: 1100, height: 800 })
    expect(view.setVisible).not.toHaveBeenCalled()
    expect(view.setBackgroundColor).not.toHaveBeenCalled()
    wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:modal', { open: false, path: '/workspace/' })
    await flush()
    expect(view.getBounds()).toEqual(region)
    expect(f.owner.webContents.executeJavaScript).toHaveBeenLastCalledWith(expect.stringContaining('delete window[key]'))
  } finally { f.host.dispose() }
})

it('ignores an earlier opening after close and reopen, and drops backing pixels when hidden', async () => {
  const f = fixture()
  try {
    const region = { x: 240, y: 56, width: 860, height: 744 }
    f.host.present(f.owner, { ...presentation, bounds: region })
    await flush()
    const view = fake.views[0], wc = view.webContents
    const report = (open: boolean) => wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:modal', { open, path: '/workspace/' })
    let first!: (value: boolean) => void
    let second!: (value: boolean) => void
    f.owner.webContents.executeJavaScript.mockImplementationOnce(() => new Promise(resolve => { first = resolve }))
    report(true)
    await flush()
    report(false)
    await flush()
    f.owner.webContents.executeJavaScript.mockImplementationOnce(() => new Promise(resolve => { second = resolve }))
    report(true)
    await flush()
    first(true)
    await flush()
    expect(view.getBounds()).toEqual(region)
    second(true)
    await flush()
    expect(view.getBounds()).toEqual({ x: 0, y: 0, width: 1100, height: 800 })
    f.host.present(f.owner, { ...presentation, visible: false, bounds: region })
    await flush()
    expect(view.getVisible()).toBe(false)
    expect(f.owner.webContents.executeJavaScript).toHaveBeenLastCalledWith(expect.stringContaining('delete window[key]'))
  } finally { f.host.dispose() }
})

it('retains host-owned settings bounds when an embedded settings page reports a modal', async () => {
  const f = fixture()
  try {
    const region = { x: 380, y: 100, width: 600, height: 600 }
    f.host.present(f.owner, { ...presentation, bounds: region, settings: 'desktop-usage' })
    await flush()
    const view = fake.views[1], wc = view.webContents
    wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:modal', { open: true, path: '/workspace/settings/desktop-usage' })
    expect(view.setBounds).toHaveBeenLastCalledWith(region)
    expect(view.setBackgroundColor).toHaveBeenLastCalledWith('#141416')
  } finally { f.host.dispose() }
})

it('captures only its visible owner surface and converts native bounds to host CSS coordinates', async () => {
  const f = fixture()
  try {
    f.owner.webContents.getZoomFactor = () => 1.25
    f.host.present(f.owner, { ...presentation, bounds: { x: 240, y: 48, width: 640, height: 560 } })
    await flush()
    expect(await f.host.capture({ ...f.owner })).toBeUndefined()
    expect(await f.host.capture(f.owner)).toEqual({ dataURL: 'data:image/png;base64,fixture', bounds: { x: 240, y: 48, width: 640, height: 560 } })
    const view = fake.views[0]
    expect(view.webContents.capturePage).toHaveBeenCalledTimes(1)
    f.host.present(f.owner, { ...presentation, visible: false })
    expect(await f.host.capture(f.owner)).toBeUndefined()
    expect(view.webContents.capturePage).toHaveBeenCalledTimes(1)
  } finally { f.host.dispose() }
})

it('measures only a confirmed blank Chat, updating a hidden seat without showing it', async () => {
  const f = fixture()
  try {
    f.owner.webContents.getZoomFactor = () => 1.25
    fake.loadLanding = 'https://enterprise.example/workspace/c/new?embed=dsh'
    f.host.present(f.owner, { ...presentation, bounds: { x: 240, y: 48, width: 640, height: 560 } })
    await flush()
    const view = fake.views[0], wc = view.webContents
    expect(await f.host.landingGeometry(f.owner)).toBeUndefined()
    expect(wc.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
    wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:landing', { landing: true, path: '/workspace/c/new' })
    const seat = { x: 200, y: 64, width: 620, height: 500 }
    f.host.present(f.owner, { ...presentation, visible: false, bounds: seat })
    view.setVisible.mockClear()
    wc.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce({
      title: { x: 200, y: 50, width: 220, height: 32 },
      composer: { x: 10, y: 140, width: 600, height: 140 },
      model: { label: '  DeepSeek   V3  ', width: 108 },
      sendOpacity: 0.4
    })
    expect(await f.host.landingGeometry({ ...f.owner })).toBeUndefined()
    expect(await f.host.landingGeometry(f.owner)).toEqual({
      title: { x: 400, y: 114, width: 220, height: 32 },
      composer: { x: 210, y: 204, width: 600, height: 140 },
      seat,
      model: { label: 'DeepSeek V3', width: 108 },
      sendOpacity: 0.4
    })
    expect(view.setBounds).toHaveBeenLastCalledWith({ x: 250, y: 80, width: 775, height: 625 })
    expect(view.getVisible()).toBe(false)
    expect(view.setVisible).not.toHaveBeenCalled()
    expect(wc.executeJavaScriptInIsolatedWorld).toHaveBeenCalledOnce()
    expect(wc.capturePage).not.toHaveBeenCalled()
  } finally { f.host.dispose() }
})

it('aligns the hidden landing to the Work card before sampling it at a fractional zoom', async () => {
  const f = fixture()
  try {
    f.owner.webContents.getZoomFactor = () => 1.25
    fake.loadLanding = 'https://enterprise.example/workspace/c/new?embed=dsh'
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views[0], wc = view.webContents
    wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:landing', { landing: true, path: '/workspace/c/new' })
    let finishDelivery = () => {}
    const delivery = new Promise<void>(resolve => { finishDelivery = resolve })
    wc.executeJavaScript.mockImplementation(async (script: string) => {
      if (script.includes('--dsh-welcome-max-width: 612.25px')) await delivery
    })
    f.host.present(f.owner, {
      ...presentation, visible: false, bounds: { x: 244.25, y: 56, width: 620, height: 500 },
      landingComposerWidth: 580.25, landingComposerCenter: 554.125
    })
    wc.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce({
      title: { x: 200, y: 50, width: 220, height: 32 },
      composer: { x: 20, y: 140, width: 580.25, height: 140 }
    })
    const measurement = f.host.landingGeometry(f.owner)
    await flush()
    expect(wc.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('--dsh-welcome-max-width: 612.25px'))
    expect(wc.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('@media (min-width: 600.25px)'))
    expect(wc.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('left: calc(310.125px - max('))
    expect(view.setBounds).toHaveBeenLastCalledWith({ x: 305, y: 70, width: 775, height: 625 })
    expect(wc.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
    expect(view.getVisible()).toBe(false)
    finishDelivery()
    expect(await measurement).toMatchObject({ composer: { x: 264, width: 580.25 } })
  } finally { f.host.dispose() }
})

const LANDING_HANDOFF_FRAME_REQUEST = 'requestAnimationFrame(() => resolve())'

it('prepares transparent case rows before showing Chat and plays them on its first visible frame', async () => {
  const f = fixture()
  try {
    const url = 'https://enterprise.example/workspace/c/new?embed=dsh'
    fake.loadLanding = url
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views[0], wc = view.webContents
    expect(view.setBackgroundColor.mock.invocationCallOrder.at(-1)).toBeLessThan(view.setVisible.mock.invocationCallOrder.at(-1))
    wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:landing', { landing: true, path: '/workspace/c/new' })
    f.host.present(f.owner, { ...presentation, visible: false })
    const frames: Array<() => void> = []
    const previous = { id: 'dsh-chat-case-entry-0', cancel: vi.fn() }
    const rows = [0, 1, 2, 3].map(() => {
      const entry = { id: '', currentTime: null, playState: 'paused', pause: vi.fn(), play: vi.fn() }
      return { entry, getAnimations: () => [previous], animate: vi.fn(() => entry) }
    })
    const querySelectorAll = vi.fn(() => rows)
    const querySelector = vi.fn(() => ({ querySelectorAll }))
    wc.executeJavaScriptInIsolatedWorld.mockImplementation(async (_world: number, [script]: Array<{ code: string }>) => {
      const code = script?.code
      if (code?.includes('entry.pause()')) {
        expect(view.getVisible()).toBe(false)
        return Function('window', 'location', 'document', 'matchMedia', 'setTimeout', `return ${code}`)(
          {}, { href: url }, { querySelector }, () => ({ matches: false }), vi.fn()
        )
      }
      if (code?.includes(LANDING_HANDOFF_FRAME_REQUEST)) {
        expect(view.getVisible()).toBe(true)
        expect(rows.every(({ entry }) => entry.pause.mock.calls.length === 1 && entry.currentTime === 0)).toBe(true)
        return Function('location', 'document', 'requestAnimationFrame', `return ${code}`)(
          { href: url }, { getAnimations: () => rows.map(({ entry }) => entry) }, (callback: () => void) => frames.push(callback)
        )
      }
    })
    const bounds = { x: 80, y: 60, width: 900, height: 600 }
    const finish = vi.fn()
    const handoff = f.host.presentWithLandingHandoff(f.owner, { ...presentation, bounds, landingHandoff: true }).then(finish)
    expect(view.getBounds()).toEqual(bounds)
    expect(view.getVisible()).toBe(false)
    await flush()
    expect(view.setBounds.mock.invocationCallOrder.at(-1)).toBeLessThan(view.setVisible.mock.invocationCallOrder.at(-1))
    expect(querySelectorAll).toHaveBeenCalledExactlyOnceWith('.chat-welcome-examples-list > li')
    for (const [index, row] of rows.entries()) {
      expect(row.animate).toHaveBeenCalledExactlyOnceWith(
        [{ opacity: 0, translate: '-8px 0px' }, { opacity: 1, translate: '0px 0px' }],
        expect.objectContaining({ delay: index * 100 })
      )
    }
    expect(previous.cancel).toHaveBeenCalledTimes(rows.length)
    expect(frames).toHaveLength(1)
    expect(rows.every(({ entry }) => !entry.play.mock.calls.length)).toBe(true)
    frames.shift()?.()
    await flush()
    expect(rows.every(({ entry }) => entry.play.mock.calls.length === 1)).toBe(true)
    expect(finish).not.toHaveBeenCalled()
    expect(frames).toHaveLength(1)
    frames.shift()?.()
    await handoff
    expect(finish).toHaveBeenCalledWith(expect.objectContaining({ phase: 'ready', landing: true }))
  } finally { f.host.dispose() }
})

it('keeps Chat hidden through a resize and ignores a handoff interrupted by switching back', async () => {
  const f = fixture()
  try {
    fake.loadLanding = 'https://enterprise.example/workspace/c/new?embed=dsh'
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views[0], wc = view.webContents
    wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:landing', { landing: true, path: '/workspace/c/new' })
    f.host.present(f.owner, { ...presentation, visible: false })
    let finishPrepare = () => {}
    wc.executeJavaScriptInIsolatedWorld.mockImplementationOnce(() => new Promise<void>(resolve => { finishPrepare = resolve }))
    const handoff = f.host.presentWithLandingHandoff(f.owner, { ...presentation, landingHandoff: true })
    f.host.present(f.owner, { ...presentation, bounds: { ...presentation.bounds, width: 900 } })
    expect(view.getBounds().width).toBe(900)
    expect(view.getVisible()).toBe(false)

    f.host.present(f.owner, { ...presentation, visible: false })
    finishPrepare()
    await handoff
    expect(wc.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(1)
    expect(view.getVisible()).toBe(false)
  } finally { f.host.dispose() }
})

it('skips the landing wait for ordinary, hidden, unconfirmed, or navigated presentations', async () => {
  const f = fixture()
  try {
    fake.loadLanding = 'https://enterprise.example/workspace/c/new?embed=dsh'
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views[0], wc = view.webContents
    await f.host.presentWithLandingHandoff(f.owner, { ...presentation, landingHandoff: true })
    wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:landing', { landing: true, path: '/workspace/c/new' })
    await f.host.presentWithLandingHandoff(f.owner, presentation)
    await f.host.presentWithLandingHandoff(f.owner, { ...presentation, visible: false, landingHandoff: true })
    wc.setURL('https://enterprise.example/workspace/c/another')
    await f.host.presentWithLandingHandoff(f.owner, { ...presentation, landingHandoff: true })
    expect(wc.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
  } finally { f.host.dispose() }
})

it.each(['prepare', 'paint'])('releases Work if the native landing stalls during %s', async phase => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    fake.loadLanding = 'https://enterprise.example/workspace/c/new?embed=dsh'
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views[0], wc = view.webContents
    wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:landing', { landing: true, path: '/workspace/c/new' })
    f.host.present(f.owner, { ...presentation, visible: false })
    const blockedScript = phase === 'prepare' ? 'entry.pause()' : LANDING_HANDOFF_FRAME_REQUEST
    wc.executeJavaScriptInIsolatedWorld.mockImplementation((_world: number, [script]: Array<{ code: string }>) =>
      script?.code.includes(blockedScript) ? new Promise(() => {}) : Promise.resolve())
    const finish = vi.fn()
    const handoff = f.host.presentWithLandingHandoff(f.owner, { ...presentation, landingHandoff: true }).then(finish)
    await elapse(phase === 'prepare' ? 69 : 119)
    expect(finish).not.toHaveBeenCalled()
    expect(view.getVisible()).toBe(phase === 'paint')
    await elapse(1)
    await handoff
    expect(finish).toHaveBeenCalledWith(expect.objectContaining({ phase: 'ready', landing: true }))
    expect(view.getVisible()).toBe(true)
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it('prepares Chat text only in the owned landing view, without changing native visibility', async () => {
  const f = fixture()
  try {
    fake.loadLanding = 'https://enterprise.example/workspace/c/new?embed=dsh'
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views[0], wc = view.webContents
    await expect(f.host.landingTextMotion(f.owner, 'invalid')).rejects.toThrow('Invalid Chat landing text motion.')
    await f.host.landingTextMotion(f.owner, 'out')
    expect(wc.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
    wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:landing', { landing: true, path: '/workspace/c/new' })
    view.setVisible.mockClear()
    await f.host.landingTextMotion({ ...f.owner }, 'out')
    await f.host.landingTextMotion(f.owner, 'in')
    expect(wc.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
    await f.host.landingTextMotion(f.owner, 'out')
    expect(wc.executeJavaScriptInIsolatedWorld).toHaveBeenCalledOnce()
    expect(wc.executeJavaScriptInIsolatedWorld).toHaveBeenCalledWith(1001, [{ code: expect.stringContaining(fake.loadLanding) }])
    expect(view.setVisible).not.toHaveBeenCalled()

    f.host.present(f.owner, { ...presentation, visible: false })
    wc.executeJavaScriptInIsolatedWorld.mockClear()
    view.setVisible.mockClear()
    await f.host.landingTextMotion(f.owner, 'out')
    expect(wc.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
    await f.host.landingTextMotion(f.owner, 'in')
    expect(wc.executeJavaScriptInIsolatedWorld).toHaveBeenCalledOnce()
    expect(view.getVisible()).toBe(false)
    expect(view.setVisible).not.toHaveBeenCalled()
    wc.setURL('https://enterprise.example/workspace/c/another')
    await f.host.landingTextMotion(f.owner, 'in')
    expect(wc.executeJavaScriptInIsolatedWorld).toHaveBeenCalledOnce()
  } finally { f.host.dispose() }
})

it('holds outgoing Chat text for the handoff, restores it on interruption, and primes incoming text before reveal', async () => {
  const url = 'https://enterprise.example/workspace/c/new?embed=dsh'
  const cancel = vi.fn()
  const animate = vi.fn((_frames: Keyframe[], _options: KeyframeAnimationOptions) => ({
    cancel, ready: Promise.resolve(), finished: new Promise<void>(() => {})
  }))
  const query = vi.fn(() => ({ animate }))
  const timer = vi.fn((done: () => void) => done())
  const scope = {}
  const run = (phase: 'out' | 'in', revision: number, pathname = '/workspace/c/new', reduce = false): unknown => {
    const code = chatLandingTextMotionScript(url, phase, revision, Date.now() + 10_000)
    return Function('window', 'document', 'location', 'matchMedia', 'setTimeout', `return ${code}`)(
      scope, { querySelector: query }, { href: url, pathname }, () => ({ matches: reduce }), timer
    )
  }
  expect(run('out', 1, '/workspace/c/another')).toBeUndefined()
  expect(run('out', 2, '/workspace/c/new', true)).toBeUndefined()
  expect(query).not.toHaveBeenCalled()
  await run('out', 3)
  expect(query).toHaveBeenLastCalledWith('.dsh-chat-surface .dsh-chat-landing .dsh-chat-composer .dsh-composer-writing')
  expect(timer).toHaveBeenCalledOnce()
  const outgoing = animate.mock.calls[0]
  expect(outgoing?.[0].map(frame => frame.opacity)).toEqual([1, 0, 0, 1])
  expect(outgoing?.[1].fill).toBeUndefined()
  expect(run('in', 4)).toBeUndefined()
  expect(cancel).toHaveBeenCalledOnce()
  expect(animate).toHaveBeenLastCalledWith([{ opacity: 0 }, { opacity: 1 }], expect.objectContaining({ fill: 'backwards', delay: expect.any(Number) }))
  expect(run('out', 3)).toBeUndefined()
  expect(animate).toHaveBeenCalledTimes(2)
})

it.each(['logout', 'navigation', 'resize', 'Work width change', 'Work center change', 'malformed geometry'])('discards a blank Chat measurement invalidated by %s', async change => {
  const f = fixture()
  try {
    fake.loadLanding = 'https://enterprise.example/workspace/c/new?embed=dsh'
    const initial = change === 'Work center change' ? { ...presentation, landingComposerWidth: 600, landingComposerCenter: 540 } : presentation
    f.host.present(f.owner, initial)
    await flush()
    const view = fake.views[0], wc = view.webContents
    wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:landing', { landing: true, path: '/workspace/c/new' })
    let finish: (value: unknown) => void = () => {}
    wc.executeJavaScriptInIsolatedWorld.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const result = f.host.landingGeometry(f.owner)
    await flush()
    if (change === 'logout') f.change({ connected: false, connectionKey: 'tenant-a' })
    if (change === 'navigation') wc.setURL('https://enterprise.example/workspace/c/another')
    if (change === 'resize') f.host.present(f.owner, { ...presentation, bounds: { ...presentation.bounds, width: 800 } })
    if (change === 'Work width change') f.host.present(f.owner, { ...presentation, landingComposerWidth: 700 })
    if (change === 'Work center change') f.host.present(f.owner, { ...initial, landingComposerCenter: 542 })
    finish({
      title: { x: 200, y: 50, width: 220, height: 32 },
      composer: { x: 10, y: 140, width: change === 'malformed geometry' ? 2_000 : 600, height: 140 }
    })
    expect(await result).toBeUndefined()
  } finally { f.host.dispose() }
})

it.each(['logout', 'navigate', 'resize'])('discards native overlay captures invalidated by %s', async change => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation); await flush()
    const view = fake.views[0]
    let finish: (value: unknown) => void = () => {}
    view.webContents.capturePage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const frame = f.host.capture(f.owner)
    if (change === 'logout') f.change({ connected: false, connectionKey: 'tenant-a' })
    if (change === 'navigate') await view.webContents.loadURL('https://enterprise.example/workspace/knowledge')
    if (change === 'resize') f.host.present(f.owner, { ...presentation, bounds: { ...presentation.bounds, width: 800 } })
    finish({ isEmpty: () => false, toDataURL: () => 'stale' })
    expect(await frame).toBeUndefined()
  } finally { f.host.dispose() }
})

it('validates platform cookie names and applies the isolated cookie to embedded Chat', async () => {
  const value = { cookie: 'a'.repeat(40), expires_in: 300, cookie_name: 'bs_credits_3007' }
  expect(parseWebSession(value, 'https://enterprise.example', 'tenant-a').cookieName).toBe('bs_credits_3007')
  for (const name of ['x; injected=value', 'x\r\nHeader:value', '', 42]) {
    expect(() => parseWebSession({ ...value, cookie_name: name }, 'https://enterprise.example', 'tenant-a')).toThrow()
  }
  const f = fixture()
  f.enterprise.webSession.mockResolvedValue(parseWebSession(value, 'https://enterprise.example', 'tenant-a'))
  try {
    f.host.present(f.owner, presentation)
    await flush()
    expect(fake.sessions[0].cookies.set).toHaveBeenCalledWith(expect.objectContaining({ name: 'bs_credits_3007' }))
  } finally { f.host.dispose() }
})


it('refreshes tools only after a current account browser completes an availability save', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views[0], isolated = fake.sessions[0]
    const [filter, completed] = isolated.webRequest.onCompleted.mock.calls[0]
    expect(filter.urls).toContain('https://enterprise.example/api/v1/dsh/capabilities/*/availability')
    const saved = { url: 'https://enterprise.example/api/v1/dsh/capabilities/38/availability',
      method: 'PUT', statusCode: 200, webContentsId: view.webContents.id }
    f.owner.webContents.send.mockClear()
    for (const change of [{ method: 'GET' }, { statusCode: 403 }, { statusCode: 500 },
      { webContentsId: 999 }, { webContentsId: undefined },
      { url: 'https://other.example/api/v1/dsh/capabilities/38/availability' },
      { url: 'https://enterprise.example/api/v1/dsh/capabilities/38/run' }]) completed({ ...saved, ...change })
    expect(f.owner.webContents.send).toHaveBeenCalledTimes(0)
    completed(saved)
    expect(f.owner.webContents.send).toHaveBeenCalledExactlyOnceWith('enterprise-chat:tools-changed')
    f.change({ connected: true, connectionKey: 'tenant-b' })
    expect(isolated.webRequest.onCompleted).toHaveBeenLastCalledWith(null)
    f.owner.webContents.send.mockClear()
    completed(saved)
    expect(f.owner.webContents.send).toHaveBeenCalledTimes(0)
  } finally { f.host.dispose() }
})

it.each([
  ['/api/v1/user/avatar', 'POST'],
  ['/api/v1/user/profile/nickname', 'PATCH']
])('refreshes the signed-in profile after %s is saved from the current workspace view', async (path, method) => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const [filter, completed] = fake.sessions[0].webRequest.onCompleted.mock.calls[0]
    const paths = [path, `/workspace${path}`]
    expect(filter.urls).toEqual(expect.arrayContaining(paths.map(path => `https://enterprise.example${path}`)))
    const saved = { url: `https://enterprise.example${paths[1]}`, method, statusCode: 200,
      webContentsId: fake.views[0].webContents.id }
    for (const change of [{ method: 'GET' }, { statusCode: 403 }, { webContentsId: 999 },
      { url: `https://other.example${paths[1]}` },
      { url: `https://enterprise.example${paths[1]}-other` }]) completed({ ...saved, ...change })
    expect(f.enterprise.profileUpdated).not.toHaveBeenCalled()

    for (const path of paths) completed({ ...saved, url: `https://enterprise.example${path}` })
    expect(f.enterprise.profileUpdated.mock.calls).toEqual([['tenant-a'], ['tenant-a']])
    f.change({ connected: true, connectionKey: 'tenant-b' })
    completed(saved)
    expect(f.enterprise.profileUpdated).toHaveBeenCalledTimes(2)
  } finally { f.host.dispose() }
})

const usageTotals = { message_count: 2, input_tokens: 10, output_tokens: 5, total_tokens: 15, missing_usage_count: 0 }
const usageSummary = { start_at: '2026-10-28T00:00:00+08:00', end_at: '2026-10-28T12:00:00+08:00', timezone: 'Asia/Shanghai', granularity: 'day', totals: usageTotals, points: [] }
const usageResponse = (url: string) => new Response(JSON.stringify({ status_code: 200, data: url.endsWith('usage-summary') ? usageSummary : [{ resource_type: 'knowledge_space_file', user_used: 0.1, effective: -1 }] }))

it.each(['summary', 'storage'])('preserves the other usage section when %s fails', async failed => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation); await flush()
    fake.sessions[0].fetch.mockImplementation(async (url: string) => (url.endsWith('usage-summary') === (failed === 'summary')) ? new Response('service failed', { status: 500 }) : usageResponse(url))
    const result = await f.host.usage()
    expect(result[failed as 'summary' | 'storage']).toEqual({ status: 'error' })
    expect(result[failed === 'summary' ? 'storage' : 'summary'].status).toBe('ready')
  } finally { f.host.dispose() }
})

it('keeps valid statistics when storage payload validation fails', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation); await flush()
    fake.sessions[0].fetch.mockImplementation(async (url: string) => url.endsWith('usage-summary') ? usageResponse(url) : new Response(JSON.stringify({ status_code: 200, data: [{ resource_type: 'knowledge_space_file', user_used: -2, effective: 1 }] })))
    expect(await f.host.usage()).toMatchObject({ summary: { status: 'ready', data: { totals: usageTotals } }, storage: { status: 'error' } })
  } finally { f.host.dispose() }
})

it('renews one cookie session for concurrent expired usage reads', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation); await flush()
    const attempts = new Map<string, number>()
    fake.sessions[0].fetch.mockImplementation(async (url: string) => {
      const count = (attempts.get(url) ?? 0) + 1; attempts.set(url, count)
      return count === 1 ? new Response('expired', { status: 401 }) : usageResponse(url)
    })
    const result = await f.host.usage()
    expect(result.summary.status).toBe('ready'); expect(result.storage.status).toBe('ready')
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
    expect([...attempts.values()]).toEqual([2, 2])
  } finally { f.host.dispose() }
})

it('bounds authentication retries to one renewal per usage request', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation); await flush()
    fake.sessions[0].fetch.mockImplementation(async () => new Response('expired', { status: 401 }))
    expect(await f.host.usage()).toEqual({ summary: { status: 'error' }, storage: { status: 'error' } })
    expect(fake.sessions[0].fetch).toHaveBeenCalledTimes(4)
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
  } finally { f.host.dispose() }
})

it('recovers a failed Chat session when the user requests usage again', async () => {
  const f = fixture()
  try {
    f.enterprise.webSession.mockRejectedValueOnce(new Error('offline'))
    f.host.present(f.owner, presentation); await flush()
    expect(f.host.snapshot().phase).toBe('error')
    expect(await f.host.usage()).toMatchObject({ summary: { status: 'ready', data: { totals: usageTotals } }, storage: { status: 'ready' } })
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
  } finally { f.host.dispose() }
})

it('discards delayed 401 responses after logout before renewing a session', async () => {
  const f = fixture()
  try {
    f.host.present(f.owner, presentation); await flush()
    const finishers: Array<(value: Response) => void> = []
    fake.sessions[0].fetch.mockImplementation(() => new Promise<Response>(resolve => finishers.push(resolve)))
    const pending = f.host.usage()
    const rejected = expect(pending).rejects.toThrow('identity changed')
    f.change({ connected: false, connectionKey: 'tenant-a' })
    finishers.forEach(finish => finish(new Response('expired', { status: 401 })))
    await rejected
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(1)
  } finally { f.host.dispose() }
})

it('keeps a ready workspace across a transient renewal and ignores publishes until the backoff', async () => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views[0]
    const loads = view.webContents.loadURL.mock.calls.length
    f.enterprise.webSession.mockRejectedValueOnce(networkError())
    await elapse(270_000)
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
    expect(f.host.snapshot().phase).toBe('ready')
    expect(view.webContents.close).not.toHaveBeenCalled()
    expect(view.webContents.loadURL).toHaveBeenCalledTimes(loads)
    f.change({ connected: true, connectionKey: 'tenant-a' })
    f.host.present(f.owner, presentation)
    await elapse(1_599)
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
    await elapse(801)
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(3)
    expect(f.host.snapshot().phase).toBe('ready')
    expect(fake.sessions[0].cookies.set).toHaveBeenCalledTimes(2)
    expect(view.webContents.loadURL).toHaveBeenCalledTimes(loads)
    const renewed = f.enterprise.webSession.mock.calls.length
    await elapse(36_000)
    expect(f.enterprise.webSession.mock.calls.length).toBe(renewed)
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it.each([
  { random: 0, gaps: [1_600, 4_000, 8_000, 24_000, 24_000] },
  { random: 0.5, gaps: [2_000, 5_000, 10_000, 30_000, 30_000] },
  { random: 0.999999, gaps: [2_400, 6_000, 12_000, 36_000, 36_000] }
])('spaces renewal retries at each jitter boundary (random=$random) until recovery', async ({ random, gaps }) => {
  vi.useFakeTimers()
  const jitter = vi.spyOn(Math, 'random').mockReturnValue(random)
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    f.enterprise.webSession.mockRejectedValue(networkError())
    await elapse(270_000)
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
    for (const gap of gaps) {
      const before = f.enterprise.webSession.mock.calls.length
      // Advance from the actual prior retry, not cumulative worst-case windows.
      await elapse(gap - 1)
      expect(f.enterprise.webSession.mock.calls.length).toBe(before)
      await elapse(1)
      expect(f.enterprise.webSession.mock.calls.length).toBe(before + 1)
      expect(f.host.snapshot().phase).toBe('ready')
      expect(fake.views[0].webContents.close).not.toHaveBeenCalled()
    }
    f.enterprise.webSession.mockImplementation(async () => ({ base: 'https://enterprise.example', cookie: 'renewed-cookie', cookieName: 'bs_credits_3007', connectionKey: 'tenant-a', expiresAt: Date.now() + 300_000 }))
    await elapse(gaps.at(-1) ?? 30_000)
    expect(f.host.snapshot().phase).toBe('ready')
    expect(fake.views).toHaveLength(1)
    expect(fake.sessions[0].cookies.set).toHaveBeenLastCalledWith(expect.objectContaining({ value: 'renewed-cookie' }))
  } finally { f.host.dispose(); jitter.mockRestore(); vi.useRealTimers() }
})

it('reloads the workspace when a renewal lands after the document left it', async () => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    f.enterprise.webSession.mockRejectedValueOnce(networkError())
    await elapse(270_000)
    const view = fake.views[0]
    await view.webContents.loadURL('https://enterprise.example/login')
    expect(f.host.snapshot().phase).toBe('loading')
    await elapse(2_400)
    expect(f.host.snapshot().phase).toBe('ready')
    expect(view.webContents.loadURL).toHaveBeenLastCalledWith('https://enterprise.example/workspace/?embed=dsh&dshTheme=dark')
    expect(view.webContents.close).not.toHaveBeenCalled()
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it('drops an open workspace immediately when renewal reports an identity failure', async () => {
  vi.useFakeTimers()
  try {
    for (const failure of [new Error('Enterprise account changed.'), Object.assign(new Error('Enterprise models are unavailable.'), { status: 409 })]) {
      const f = fixture()
      try {
        f.host.present(f.owner, presentation)
        await flush()
        const view = fake.views.at(-1)
        f.enterprise.webSession.mockRejectedValueOnce(failure)
        await elapse(270_000)
        expect(f.host.snapshot().phase).toBe('error')
        expect(view.webContents.close).toHaveBeenCalled()
        const calls = f.enterprise.webSession.mock.calls.length
        await elapse(10_000)
        expect(f.enterprise.webSession.mock.calls.length).toBe(calls)
      } finally { f.host.dispose() }
    }
  } finally { vi.useRealTimers() }
})

it('cancels renewal backoff on manual reconnect, logout, account switch and dispose', async () => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    f.enterprise.webSession.mockRejectedValueOnce(networkError())
    await elapse(270_000)
    f.host.retry()
    await flush()
    expect(f.host.snapshot().phase).toBe('ready')
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(3)

    f.enterprise.webSession.mockRejectedValueOnce(networkError())
    await elapse(270_000)
    const scheduled = f.enterprise.webSession.mock.calls.length
    f.change({ connected: false, connectionKey: 'tenant-a' })
    await elapse(3_000)
    expect(f.enterprise.webSession.mock.calls.length).toBe(scheduled)
  } finally { f.host.dispose(); vi.useRealTimers() }

  vi.useFakeTimers()
  const switched = fixture()
  try {
    switched.host.present(switched.owner, presentation)
    await flush()
    switched.enterprise.webSession.mockRejectedValueOnce(networkError())
    await elapse(270_000)
    switched.change({ connected: true, connectionKey: 'tenant-b' })
    await flush()
    const calls = switched.enterprise.webSession.mock.calls.length
    await elapse(2_400)
    expect(switched.enterprise.webSession.mock.calls.length).toBe(calls)
    expect(switched.enterprise.webSession).toHaveBeenLastCalledWith('tenant-b')
  } finally { switched.host.dispose(); vi.useRealTimers() }

  vi.useFakeTimers()
  const disposed = fixture()
  try {
    disposed.host.present(disposed.owner, presentation)
    await flush()
    disposed.enterprise.webSession.mockRejectedValueOnce(networkError())
    await elapse(270_000)
    const calls = disposed.enterprise.webSession.mock.calls.length
    disposed.host.dispose()
    await elapse(3_000)
    expect(disposed.enterprise.webSession.mock.calls.length).toBe(calls)
  } finally { vi.useRealTimers() }
})

it('retries the first connection in the background and then shows Chat', async () => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.enterprise.webSession.mockRejectedValueOnce(networkError())
    f.host.present(f.owner, presentation)
    await flush()
    expect(f.host.snapshot().phase).toBe('loading')
    expect(fake.views).toHaveLength(0)
    f.host.present(f.owner, presentation)
    f.change({ connected: true, connectionKey: 'tenant-a' })
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(1)
    await elapse(2_400)
    expect(f.host.snapshot().phase).toBe('ready')
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it('shows the error page when the first connection keeps failing', async () => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.enterprise.webSession.mockRejectedValue(networkError())
    f.host.present(f.owner, presentation)
    await flush()
    expect(f.host.snapshot().phase).toBe('loading')
    await elapse(2_400)
    await elapse(6_000)
    await elapse(12_000)
    expect(f.host.snapshot().phase).toBe('error')
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(4)
    expect(f.owner.webContents.send).toHaveBeenCalledWith('enterprise-chat:changed', expect.objectContaining({ phase: 'error' }))
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it('discards a half-initialized view and opens a new one on the next attempt', async () => {
  vi.useFakeTimers()
  const f = fixture()
  fake.loadFailures = 1
  try {
    f.host.present(f.owner, presentation)
    await flush()
    expect(f.host.snapshot().phase).toBe('loading')
    expect(fake.views[0].webContents.close).toHaveBeenCalled()
    await elapse(2_400)
    expect(fake.views).toHaveLength(2)
    expect(f.host.snapshot().phase).toBe('ready')
    expect(fake.views[1].webContents.close).not.toHaveBeenCalled()
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it('treats an aborted document load as terminal', async () => {
  vi.useFakeTimers()
  const f = fixture()
  fake.loadFailures = 1
  fake.loadErrorCode = 'ERR_ABORTED'
  try {
    f.host.present(f.owner, presentation)
    await flush()
    expect(f.host.snapshot().phase).toBe('error')
    const calls = f.enterprise.webSession.mock.calls.length
    await elapse(3_000)
    expect(f.enterprise.webSession.mock.calls.length).toBe(calls)
    expect(fake.views).toHaveLength(1)
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it('reloads the workspace after a ready document redirects to login', async () => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views[0]
    await view.webContents.loadURL('https://enterprise.example/login')
    expect(f.host.snapshot().phase).toBe('loading')
    expect(view.webContents.close).not.toHaveBeenCalled()
    const calls = f.enterprise.webSession.mock.calls.length
    await elapse(2_400)
    expect(f.enterprise.webSession.mock.calls.length).toBe(calls + 1)
    expect(f.host.snapshot().phase).toBe('ready')
    expect(view.webContents.loadURL).toHaveBeenLastCalledWith('https://enterprise.example/workspace/?embed=dsh&dshTheme=dark')
    expect(view.webContents.close).not.toHaveBeenCalled()
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it('stops after the workspace shell redirects to login again', async () => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views[0]
    const leave = () => view.webContents.loadURL('https://enterprise.example/login')
    await leave()
    await elapse(2_400)
    expect(f.host.snapshot().phase).toBe('ready')
    await leave()
    await elapse(6_000)
    expect(f.host.snapshot().phase).toBe('ready')
    await leave()
    await elapse(12_000)
    expect(f.host.snapshot().phase).toBe('ready')
    await leave()
    expect(f.host.snapshot().phase).toBe('error')
    expect(view.webContents.close).toHaveBeenCalled()
    const calls = f.enterprise.webSession.mock.calls.length
    await elapse(36_000)
    expect(f.enterprise.webSession.mock.calls.length).toBe(calls)
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it('shows Reconnect only after a ready document stays off the workspace', async () => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    f.enterprise.webSession.mockRejectedValue(networkError())
    const view = fake.views[0]
    await view.webContents.loadURL('https://enterprise.example/login')
    expect(f.host.snapshot().phase).toBe('loading')
    await elapse(2_400)
    await elapse(6_000)
    await elapse(12_000)
    expect(f.host.snapshot().phase).toBe('error')
    expect(view.webContents.close).toHaveBeenCalled()
    const calls = f.enterprise.webSession.mock.calls.length
    await elapse(36_000)
    expect(f.enterprise.webSession.mock.calls.length).toBe(calls)
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it('reloads the workspace after an in-page leave', async () => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views[0]
    const contents = view.webContents
    let current = contents.getURL()
    const loadURL = contents.loadURL
    contents.getURL = () => current
    contents.loadURL = vi.fn(async (next: string) => {
      current = next
      return loadURL.call(view, next)
    })
    current = 'https://enterprise.example/login'
    contents.emit('did-navigate-in-page', {}, current, true)
    expect(f.host.snapshot().phase).toBe('loading')
    expect(contents.close).not.toHaveBeenCalled()
    await elapse(2_400)
    expect(f.host.snapshot().phase).toBe('ready')
    expect(contents.loadURL).toHaveBeenLastCalledWith('https://enterprise.example/workspace/?embed=dsh&dshTheme=dark')
    expect(contents.close).not.toHaveBeenCalled()
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it('keeps a first login redirect terminal before the workspace has loaded', async () => {
  vi.useFakeTimers()
  const f = fixture()
  fake.loadLanding = 'https://enterprise.example/login'
  try {
    f.host.present(f.owner, presentation)
    await flush()
    expect(f.host.snapshot().phase).toBe('error')
    const calls = f.enterprise.webSession.mock.calls.length
    await elapse(12_000)
    expect(f.enterprise.webSession.mock.calls.length).toBe(calls)
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it('shows Reconnect when the platform stays down after Chat leaves the workspace', async () => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    f.enterprise.webSession.mockRejectedValue(networkError())
    await elapse(270_000)
    const view = fake.views[0]
    await view.webContents.loadURL('https://enterprise.example/login')
    expect(f.host.snapshot().phase).toBe('loading')
    await elapse(2_400)
    await elapse(2_400)
    await elapse(6_000)
    await elapse(12_000)
    expect(f.host.snapshot().phase).toBe('error')
    expect(view.webContents.close).toHaveBeenCalled()
    expect(f.owner.webContents.send).toHaveBeenCalledWith('enterprise-chat:changed', expect.objectContaining({ phase: 'error' }))
    const calls = f.enterprise.webSession.mock.calls.length
    await elapse(36_000)
    expect(f.enterprise.webSession.mock.calls.length).toBe(calls)
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it('reloads the workspace when a later off-workspace retry succeeds', async () => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    f.enterprise.webSession.mockRejectedValueOnce(networkError())
    await elapse(270_000)
    f.enterprise.webSession.mockRejectedValueOnce(networkError())
    const view = fake.views[0]
    await view.webContents.loadURL('https://enterprise.example/login')
    await elapse(2_400)
    expect(f.host.snapshot().phase).toBe('loading')
    expect(view.webContents.close).not.toHaveBeenCalled()
    await elapse(2_400)
    expect(f.host.snapshot().phase).toBe('ready')
    expect(view.webContents.loadURL).toHaveBeenLastCalledWith('https://enterprise.example/workspace/?embed=dsh&dshTheme=dark')
    expect(view.webContents.close).not.toHaveBeenCalled()
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it('ignores render-process-gone emitted by closing the previous view', async () => {
  vi.useFakeTimers()
  const f = fixture()
  fake.loadFailures = 1
  fake.emitCloseAsGone = true
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const closed = fake.views[0]
    await elapse(2_400)
    expect(f.host.snapshot().phase).toBe('ready')
    expect(fake.views).toHaveLength(2)
    closed.webContents.emit('render-process-gone')
    expect(f.host.snapshot().phase).toBe('ready')
    expect(fake.views[1].webContents.close).not.toHaveBeenCalled()
  } finally { f.host.dispose(); vi.useRealTimers() }
})

// Cloud deletion uses the same authenticated endpoint as the web conversation list.
describe('cloud conversation deletion', () => {
  it.each([15, 20, 1, 5, 10])('deletes the selected flow type %s and returns the active view to new Chat', async flowType => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      fake.sessions[0].fetch.mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ chat_id: 'cloud-a', flow_id: 'app-a', flow_type: flowType }] })))
      await f.host.history(1)
      await f.host.open('cloud-a')
      const epoch = f.host.snapshot().epoch
      fake.sessions[0].fetch.mockResolvedValueOnce(new Response(JSON.stringify({ status_code: 200 })))
      expect(await f.host.remove('cloud-a', epoch)).toEqual({ epoch })
      expect(fake.sessions[0].fetch).toHaveBeenCalledWith('https://enterprise.example/api/v1/chat/cloud-a', expect.objectContaining({ method: 'DELETE', redirect: 'error', signal: expect.any(AbortSignal) }))
      // With no push channel, the committed delete is followed by a project snapshot re-read.
      await vi.waitFor(() => expect(fake.sessions[0].fetch).toHaveBeenLastCalledWith('https://enterprise.example/api/v1/chat/projects/snapshot', expect.anything()))
      expect(fake.views[0].webContents.loadURL).toHaveBeenLastCalledWith('https://enterprise.example/workspace/c/new?embed=dsh&dshTheme=dark')
      await expect(f.host.open('cloud-a')).rejects.toThrow('current Chat history')
      // A lagging/in-flight list response cannot restore a deleted row or its grant.
      expect((await f.host.history(1)).items).toEqual([])
      await expect(f.host.open('cloud-a')).rejects.toThrow('current Chat history')
    } finally { f.host.dispose() }
  })

  it('preserves another open conversation and rejects stale or forged deletion grants', async () => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      await f.host.history(1)
      const epoch = f.host.snapshot().epoch
      const fetch = fake.sessions[0].fetch
      fetch.mockClear()
      await expect(f.host.remove('cloud-a', -1)).rejects.toThrow()
      await expect(f.host.remove('unknown', epoch)).rejects.toThrow()
      await expect(f.host.remove('../cloud-a', epoch)).rejects.toThrow()
      expect(fetch).toHaveBeenCalledTimes(0)
      const loads = fake.views[0].webContents.loadURL.mock.calls.length
      fetch.mockResolvedValueOnce(new Response(JSON.stringify({ status_code: 200 })))
      await f.host.remove('cloud-a', epoch)
      expect(fake.views[0].webContents.loadURL).toHaveBeenCalledTimes(loads)
    } finally { f.host.dispose() }
  })

  it.each([new Response('', { status: 403 }), new Response(JSON.stringify({ status_code: 500 })), new Response('invalid')])('keeps the row and navigation grant when deletion fails', async response => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      await f.host.history(1)
      const epoch = f.host.snapshot().epoch
      fake.sessions[0].fetch.mockResolvedValueOnce(response)
      await expect(f.host.remove('cloud-a', epoch)).rejects.toThrow()
      expect((await f.host.history(1)).items).toHaveLength(1)
      await f.host.open('cloud-a')
      fake.sessions[0].fetch.mockResolvedValueOnce(new Response(JSON.stringify({ status_code: 200 })))
      await expect(f.host.remove('cloud-a', epoch)).resolves.toEqual({ epoch })
    } finally { f.host.dispose() }
  })

  it('discards a deletion response after logout', async () => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      await f.host.history(1)
      let finish: (response: Response) => void = () => {}
      fake.sessions[0].fetch.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
      const pending = f.host.remove('cloud-a', f.host.snapshot().epoch)
      const rejected = expect(pending).rejects.toThrow('identity changed')
      f.change({ connected: false, connectionKey: 'tenant-a' })
      finish(new Response(JSON.stringify({ status_code: 200 })))
      await rejected
      expect(f.host.snapshot().connected).toBe(false)
    } finally { f.host.dispose() }
  })

  it('keeps the open workspace when navigation fails after a committed deletion', async () => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      await f.host.history(1)
      await f.host.open('cloud-a')
      fake.sessions[0].fetch.mockResolvedValueOnce(new Response(JSON.stringify({ status_code: 200 })))
      fake.views[0].webContents.executeJavaScript.mockRejectedValueOnce(new Error('navigation failed'))
      // Old contract: the committed deletion still resolved, then the failed navigation painted the reconnect page.
      // New contract: the document never left /workspace, so the session stays ready instead of becoming a dead error.
      await expect(f.host.remove('cloud-a', f.host.snapshot().epoch)).resolves.toBeDefined()
      expect(f.host.snapshot().phase).toBe('ready')
      expect(fake.views[0].webContents.close).not.toHaveBeenCalled()
    } finally { f.host.dispose() }
  })
})

// Rename uses BiSheng's own conversation rename endpoint under the history grant deletion uses.
describe('cloud conversation rename', () => {
  it('posts the trimmed name for a listed conversation and tells the open document', async () => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      await f.host.history(1)
      await f.host.open('cloud-a')
      const epoch = f.host.snapshot().epoch
      const fetch = fake.sessions[0].fetch
      fetch.mockResolvedValueOnce(new Response(JSON.stringify({ status_code: 200 })))
      await expect(f.host.rename('cloud-a', '  季度复盘  ', epoch)).resolves.toEqual({ epoch })
      const [url, init] = fetch.mock.lastCall
      expect(url).toBe('https://enterprise.example/api/v1/chat/conversation/rename')
      expect(init).toMatchObject({ method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, signal: expect.any(AbortSignal) })
      expect(JSON.parse(init.body)).toEqual({ conversationId: 'cloud-a', name: '季度复盘' })
      expect(fake.views[0].webContents.send).toHaveBeenCalledWith('enterprise-chat:conversation-renamed', { conversationId: 'cloud-a' })
      // Unlike deletion, rename keeps the open document and the conversation's navigation grant.
      expect(fake.views[0].webContents.loadURL).not.toHaveBeenLastCalledWith(expect.stringContaining('/workspace/c/new'))
      await expect(f.host.open('cloud-a')).resolves.toBeUndefined()
    } finally { f.host.dispose() }
  })

  // The sidebar also offers rename on project pages and search results, which come from this read.
  it.each([
    ['a project page', { project_id: '11111111-1111-4111-8111-111111111111' }],
    ['a search result', { query: 'Older' }]
  ])('renames a conversation listed only by %s', async (_label, page) => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      const json = (data: unknown) => new Response(JSON.stringify({ status_code: 200, data }), { headers: { 'content-type': 'application/json' } })
      const fetch = fake.sessions[0].fetch
      fetch.mockImplementation(async (url: string) => url.includes('/api/v1/chat/projects/snapshot')
        ? json({ identity: { user_id: 7, tenant_id: 2 }, projects: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Research' }], memberships: [{ chat_id: 'cloud-p', project_id: '11111111-1111-4111-8111-111111111111' }] })
        : url.includes('/api/v1/chat/projects/conversations')
          ? json({ data: [{ chat_id: 'cloud-p', name: 'Older', flow_type: 15, update_time: '2026-10-01T00:00:00' }], total: 1, next_cursor: null })
          : new Response(JSON.stringify({ status_code: 200 })))
      const epoch = f.host.snapshot().epoch
      await expect(f.host.rename('cloud-p', 'Renamed', epoch)).rejects.toThrow('current Chat history')
      expect((await f.host.projectConversations(page, epoch)).items.map(item => item.id)).toEqual(['cloud-p'])
      await expect(f.host.rename('cloud-p', 'Renamed', epoch)).resolves.toEqual({ epoch })
      const [url, init] = fetch.mock.lastCall
      expect(url).toBe('https://enterprise.example/api/v1/chat/conversation/rename')
      expect(JSON.parse(init.body)).toEqual({ conversationId: 'cloud-p', name: 'Renamed' })
    } finally { f.host.dispose() }
  })

  it.each([
    ['a stale identity', 'cloud-a', 'Name', -1],
    ['an unlisted conversation', 'unknown', 'Name', undefined],
    ['a forged identity', '../cloud-a', 'Name', undefined],
    ['an empty name', 'cloud-a', '   ', undefined],
    ['a non-string name', 'cloud-a', 42, undefined],
    ['a control character', 'cloud-a', 'line\nbreak', undefined],
    ['a name beyond the column', 'cloud-a', '名'.repeat(256), undefined]
  ])('rejects %s before calling the server', async (_label, id, name, staleEpoch) => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      await f.host.history(1)
      const fetch = fake.sessions[0].fetch
      fetch.mockClear()
      await expect(f.host.rename(id, name, staleEpoch ?? f.host.snapshot().epoch)).rejects.toThrow()
      expect(fetch).toHaveBeenCalledTimes(0)
      expect(fake.views[0].webContents.send).not.toHaveBeenCalledWith('enterprise-chat:conversation-renamed', expect.anything())
    } finally { f.host.dispose() }
  })

  it('accepts a name at the column limit counted in characters', async () => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      await f.host.history(1)
      fake.sessions[0].fetch.mockResolvedValueOnce(new Response(JSON.stringify({ status_code: 200 })))
      const name = '😀'.repeat(255)
      await f.host.rename('cloud-a', name, f.host.snapshot().epoch)
      expect(JSON.parse(fake.sessions[0].fetch.mock.lastCall[1].body).name).toBe(name)
    } finally { f.host.dispose() }
  })

  it.each([new Response('', { status: 403 }), new Response(JSON.stringify({ status_code: 500 })), new Response('invalid')])('reports a failed rename without notifying the document', async response => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      await f.host.history(1)
      const epoch = f.host.snapshot().epoch
      fake.sessions[0].fetch.mockResolvedValueOnce(response)
      await expect(f.host.rename('cloud-a', 'Name', epoch)).rejects.toThrow()
      expect(fake.views[0].webContents.send).not.toHaveBeenCalledWith('enterprise-chat:conversation-renamed', expect.anything())
      fake.sessions[0].fetch.mockResolvedValueOnce(new Response(JSON.stringify({ status_code: 200 })))
      await expect(f.host.rename('cloud-a', 'Name', epoch)).resolves.toEqual({ epoch })
    } finally { f.host.dispose() }
  })

  it('discards a rename response after logout', async () => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      await f.host.history(1)
      let finish: (response: Response) => void = () => {}
      fake.sessions[0].fetch.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
      const pending = f.host.rename('cloud-a', 'Name', f.host.snapshot().epoch)
      const rejected = expect(pending).rejects.toThrow('identity changed')
      f.change({ connected: false, connectionKey: 'tenant-a' })
      finish(new Response(JSON.stringify({ status_code: 200 })))
      await rejected
    } finally { f.host.dispose() }
  })
})

// The enterprise document reports which conversations it is still generating.
describe('project conversation creation reports', () => {
  const projectId = '11111111-1111-4111-8111-111111111111'
  async function ready() {
    const f = fixture()
    f.host.present(f.owner, presentation)
    await flush()
    let membership = false
    fake.sessions[0].fetch.mockImplementation(async () => new Response(JSON.stringify({ status_code: 200, data: {
      identity: { user_id: 7, tenant_id: 2 }, projects: [{ id: projectId, name: 'Research' }],
      memberships: membership ? [{ chat_id: 'created-chat', project_id: projectId }] : []
    } }), { headers: { 'content-type': 'application/json' } }))
    await f.host.projectsState()
    await vi.waitFor(async () => expect((await f.host.projectsState()).phase).toBe('ready'))
    const wc = fake.views[0].webContents
    wc.setURL('https://enterprise.example/workspace/c/new?projectId=' + projectId)
    const report = (detail: unknown, frame: unknown = wc.mainFrame) => wc.emit('ipc-message', { senderFrame: frame }, 'enterprise-chat:project-conversation-created', detail)
    return { f, wc, report, committed: () => { membership = true } }
  }

  it('notifies the native sidebar at creation, including an IPC arriving just after route promotion', async () => {
    const { f, wc, report, committed } = await ready()
    try {
      committed()
      wc.setURL('https://enterprise.example/workspace/c/created-chat')
      f.owner.webContents.send.mockClear()
      report({ creation: { conversationId: 'created-chat', projectId }, path: '/workspace/c/new' })
      expect(f.owner.webContents.send).toHaveBeenCalledWith('enterprise-chat:projects-changed', expect.objectContaining({
        assignments: { 'created-chat': projectId }, epoch: f.host.snapshot().epoch
      }))
      expect(f.host.snapshot().running).toBeUndefined()
    } finally { f.host.dispose() }
  })

  it.each(['subframe', 'stale-path', 'invalid-id', 'unrelated-promotion'])('rejects %s creation reports', async kind => {
    const { f, wc, report } = await ready()
    try {
      if (kind === 'unrelated-promotion') wc.setURL('https://enterprise.example/workspace/c/unrelated')
      f.owner.webContents.send.mockClear()
      report({
        creation: { conversationId: kind === 'invalid-id' ? '../bad' : 'created-chat', projectId },
        path: kind === 'stale-path' ? '/workspace/knowledge' : '/workspace/c/new'
      }, kind === 'subframe' ? {} : wc.mainFrame)
      expect(f.owner.webContents.send).not.toHaveBeenCalled()
    } finally { f.host.dispose() }
  })
})

describe('cloud conversation activity', () => {
  async function ready() {
    const f = fixture()
    f.host.present(f.owner, presentation)
    await flush()
    const wc = fake.views[0].webContents
    await wc.loadURL('https://enterprise.example/workspace/c/cloud-a')
    const report = (input: unknown, frame: unknown = wc.mainFrame) => wc.emit('ipc-message', { senderFrame: frame }, 'enterprise-chat:running', input)
    return { f, wc, report }
  }

  it('publishes a sorted, unique list from the current main frame', async () => {
    const { f, report } = await ready()
    try {
      expect(f.host.snapshot().running).toBeUndefined()
      report({ ids: ['cloud-b', 'cloud-a', 'cloud-b'], path: '/workspace/c/cloud-a' })
      expect(f.host.snapshot().running).toEqual(['cloud-a', 'cloud-b'])
      expect(f.owner.webContents.send).toHaveBeenLastCalledWith('enterprise-chat:changed', expect.objectContaining({ running: ['cloud-a', 'cloud-b'] }))
      const sends = f.owner.webContents.send.mock.calls.length
      report({ ids: ['cloud-a', 'cloud-b'], path: '/workspace/c/cloud-a' })
      expect(f.owner.webContents.send.mock.calls.length).toBe(sends)
      report({ ids: [], path: '/workspace/c/cloud-a' })
      expect(f.host.snapshot().running).toBeUndefined()
    } finally { f.host.dispose() }
  })

  // Only the subframe case leaves the main frame, so every other case reaches the path and list checks.
  it.each([
    ['a subframe', { ids: ['cloud-x'], path: '/workspace/c/cloud-a' }, 'subframe'],
    ['another path', { ids: ['cloud-x'], path: '/workspace/c/other' }, 'main'],
    ['a forged identity', { ids: ['../cloud-x'], path: '/workspace/c/cloud-a' }, 'main'],
    ['a non-array', { ids: 'cloud-x', path: '/workspace/c/cloud-a' }, 'main'],
    ['an oversized list', { ids: Array.from({ length: 101 }, (_, i) => `cloud-${i}`), path: '/workspace/c/cloud-a' }, 'main']
  ])('ignores a report from %s and keeps the previous list', async (_label, input, sender) => {
    const { f, wc, report } = await ready()
    try {
      report({ ids: ['cloud-a'], path: '/workspace/c/cloud-a' })
      report(input, sender === 'main' ? wc.mainFrame : {})
      expect(f.host.snapshot().running).toEqual(['cloud-a'])
    } finally { f.host.dispose() }
  })

  it('clears activity when the document is replaced or the account signs out', async () => {
    const { f, wc, report } = await ready()
    try {
      report({ ids: ['cloud-a'], path: '/workspace/c/cloud-a' })
      wc.emit('did-start-navigation', {}, wc.getURL(), true, true)
      expect(f.host.snapshot().running).toEqual(['cloud-a'])
      wc.emit('did-start-navigation', {}, wc.getURL(), false, true)
      expect(f.host.snapshot().running).toBeUndefined()
      expect(f.owner.webContents.send).toHaveBeenLastCalledWith('enterprise-chat:changed', expect.not.objectContaining({ running: expect.anything() }))
      report({ ids: ['cloud-a'], path: '/workspace/c/cloud-a' })
      f.change({ connected: false, connectionKey: 'tenant-a' })
      expect(f.host.snapshot().running).toBeUndefined()
    } finally { f.host.dispose() }
  })
})

it('keeps a missing web-session endpoint terminal across sidebar reads until explicit retry', async () => {
  const f = fixture()
  try {
    const failure = new EnterprisePlatformError('Missing endpoint', { status: 404, code: 'request_failed' })
    f.enterprise.webSession.mockRejectedValue(failure)
    f.host.present(f.owner, presentation)
    await flush()
    const epoch = f.host.snapshot().epoch
    expect(f.host.snapshot().phase).toBe('error')
    for (let i = 0; i < 5; i++) {
      await expect(f.host.projectsState()).rejects.toBe(failure)
      await expect(f.host.history(1)).rejects.toBe(failure)
      await expect(f.host.open('new')).rejects.toBe(failure)
      f.host.present(f.owner, presentation)
      f.change({ connected: true, connectionKey: 'tenant-a' })
    }
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(1)
    expect(f.host.snapshot()).toMatchObject({ phase: 'error', epoch })
    f.enterprise.webSession.mockResolvedValue({ base: 'https://enterprise.example', cookie: 'test-cookie', cookieName: 'bs_credits_3007', connectionKey: 'tenant-a', expiresAt: Date.now() + 300_000 })
    f.host.retry()
    await flush()
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
    expect(f.host.snapshot().phase).toBe('ready')
  } finally { f.host.dispose() }
})

it('leaves a retained-document error on explicit usage retry and completes its scheduled backoff', async () => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views.at(-1)
    // Model a host presentation error while its existing workspace is still alive.
    Object.assign(f.host, { state: { phase: 'error' } })
    f.enterprise.webSession.mockRejectedValueOnce(networkError())
    await expect(f.host.history(1)).rejects.toThrow('Enterprise Chat connection failed')
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(1)
    await f.host.usage()
    expect(f.host.snapshot().phase).toBe('loading')
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
    await f.host.projectsState()
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
    // A presentation error after scheduling must not consume the queued retry.
    Object.assign(f.host, { state: { phase: 'error' } })
    await elapse(2_400)
    expect(f.enterprise.webSession).toHaveBeenCalledTimes(3)
    expect(f.host.snapshot().phase).toBe('ready')
    expect(view.webContents.close).not.toHaveBeenCalled()
  } finally { f.host.dispose(); vi.useRealTimers() }
})

it.each(['detach', 'reuse', 'refused'])('waits for a parked KeepAlive panel before reveal (%s)', async outcome => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.host.present(f.owner, presentation)
    await flush()
    const wc = fake.views[0].webContents
    const navigation = { entries: [{ id: 'knowledge', label: 'Knowledge', path: '/knowledge', primary: true, active: false }] }
    wc.emit('ipc-message', { senderFrame: wc.mainFrame }, 'enterprise-chat:navigation', { path: '/workspace/', navigation })
    f.host.present(f.owner, { ...presentation, visible: false })
    const panel = { isConnected: true }, disconnected = vi.fn()
    let notify!: () => void
    let accepted: unknown
    wc.executeJavaScript.mockImplementationOnce((code: string) => runInNewContext(code, {
      window: { dispatchEvent: vi.fn() }, document: { querySelector: () => panel, body: {} },
      CustomEvent: class { defaultPrevented = outcome !== 'refused' },
      MutationObserver: class { constructor(callback: () => void) { notify = callback } observe() {} disconnect = disconnected },
      setTimeout, clearTimeout
    })).mockName('dispatch')
    const pending = f.host.openPage('knowledge').then(() => { accepted = true })
    await flush()
    if (outcome !== 'refused') {
      expect(accepted).toBeUndefined()
      notify()
      await flush()
      expect(accepted).toBeUndefined()
      if (outcome === 'detach') { panel.isConnected = false; notify() }
      else await elapse(451)
      expect(disconnected).toHaveBeenCalledTimes(1)
    }
    await pending
    expect(accepted).toBe(true)
  } finally { f.host.dispose(); vi.useRealTimers() }
})

describe('host document reload', () => {
  it.each(['did-navigate', 'did-stop-loading'])('ignores late presentation from the outgoing renderer until %s', async event => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      const view = fake.views[0], shell = f.owner.webContents
      expect(view.getVisible()).toBe(true)
      shell.emit('did-start-navigation', {}, 'dsh-app://app/', false, true)
      expect(view.getVisible()).toBe(false)
      // A ResizeObserver in the old document can send one last layout before commit.
      await f.host.presentWithLandingHandoff(f.owner, presentation)
      expect(view.getVisible()).toBe(false)
      shell.emit(event, {}, 'dsh-app://app/')
      expect(view.getVisible()).toBe(false)
      f.host.present(f.owner, presentation)
      expect(view.getVisible()).toBe(true)
    } finally { f.host.dispose() }
  })

  it.each([[true, true], [false, false]])('does not blank the current surface for in-place=%s main-frame=%s', async (inPlace, mainFrame) => {
    const f = fixture()
    try {
      f.host.present(f.owner, presentation)
      await flush()
      f.owner.webContents.emit('did-start-navigation', {}, 'dsh-app://app/#section', inPlace, mainFrame)
      expect(fake.views[0].getVisible()).toBe(true)
    } finally { f.host.dispose() }
  })
})

describe('workspace document HTTP errors', () => {
  async function openSubscription() {
    const f = fixture()
    f.host.present(f.owner, presentation)
    await flush()
    const view = fake.views[0], wc = view.webContents
    const url = 'https://enterprise.example/workspace/channel?embed=dsh'
    wc.setURL(url)
    wc.reload = vi.fn()
    wc.isLoadingMainFrame = vi.fn(() => false)
    const commit = (status: number, target = url) => {
      wc.setURL(target)
      wc.emit('did-navigate', {}, target, status, '')
    }
    const finish = () => wc.emit('did-finish-load')
    return { ...f, view, wc, url, commit, finish }
  }

  it.each([500, 503, 504, 599])('hides a committed %i until the replacement finishes in the same session', async status => {
    const f = await openSubscription()
    try {
      const epoch = f.host.snapshot().epoch
      f.commit(status)
      expect(f.view.getVisible()).toBe(false)
      f.finish()
      f.host.present(f.owner, presentation)
      expect(f.host.snapshot()).toMatchObject({ documentFailed: true, connected: true, path: '/channel', epoch })
      expect(f.view.getVisible()).toBe(false)
      f.host.retry()
      expect(f.wc.reload).toHaveBeenCalledTimes(1)
      f.wc.isLoadingMainFrame.mockReturnValueOnce(true)
      f.host.retry()
      expect(f.wc.reload).toHaveBeenCalledTimes(1)
      f.commit(503); f.finish()
      expect(f.host.snapshot().documentFailed).toBe(true)
      f.host.retry()
      f.commit(200)
      expect(f.view.getVisible()).toBe(false)
      f.finish()
      expect(f.view.getVisible()).toBe(true)
      expect(f.host.snapshot()).toMatchObject({ epoch, documentFailed: false, path: '/channel', phase: 'ready' })
      expect(f.wc.close).not.toHaveBeenCalled()
      expect(f.enterprise.webSession).toHaveBeenCalledTimes(1)
    } finally { f.host.dispose() }
  })

  it('ignores failures of subframes and requests and discards late captures for the failed URL', async () => {
    const f = await openSubscription()
    try {
      f.wc.emit('did-frame-navigate', {}, f.url, 503, '', false)
      fake.sessions[0].webRequest.onCompleted.mock.calls[0][1]({ statusCode: 503, method: 'GET', webContentsId: f.wc.id, url: f.url })
      expect(f.view.getVisible()).toBe(true)
      const capture = f.host.capture(f.owner)
      f.commit(503)
      expect(await capture).toBeUndefined()
      expect(f.host.snapshot().documentFailed).toBe(true)
      f.change({ connected: false, connectionKey: '' })
      f.commit(503); f.finish()
      expect(f.host.snapshot()).toMatchObject({ connected: false, documentFailed: false })
    } finally { f.host.dispose() }
  })

  it.each(['knowledge', 'channel'])('can leave an error response for an allowed module (%s) without running its SPA handler', async id => {
    const f = await openSubscription()
    try {
      const entries = [{ id, path: '/' + id, label: id, active: id === 'channel', primary: true }]
      f.wc.emit('ipc-message', { senderFrame: f.wc.mainFrame }, 'enterprise-chat:navigation', { path: '/workspace/channel', navigation: { entries } })
      f.commit(503); f.finish()
      f.wc.executeJavaScript.mockClear()
      f.wc.loadURL.mockImplementationOnce(async (target: string) => { f.commit(200, target); f.finish() })
      await expect(f.host.openPage('unpublished')).rejects.toThrow()
      await f.host.openPage(id)
      expect(f.wc.loadURL.mock.lastCall[0]).toContain('/workspace/' + id)
      expect(f.wc.executeJavaScript.mock.calls.some(([s]: [string]) => s.includes('dsh:navigate'))).toBe(false)
      expect(f.host.snapshot()).toMatchObject({ documentFailed: false, path: '/' + id })
    } finally { f.host.dispose() }
  })
})

describe('native desktop workspace', () => {
  const sid = 'a'.repeat(32)
  const base = 'https://enterprise.example'
  const metadata = { session_id: sid, user: { id: 7 }, tenant: { id: '8' }, auth_source: 'platform', refresh_mode: 'host', delivery_state: 'BOUND' }
  async function settle() { await flush(); await flush(); await flush() }
  async function setup(fault?: string, ttl = 300_000) {
    const f = fixture()
    const loggedOut = vi.fn(async () => {})
    const credential = { base, connectionKey: 'tenant-a', cookieName: 'platform_access_' + sid, cookie: 'desktop-AT',
      expiresAt: Date.now() + ttl, native: { sid, userId: '7', tenantId: '8', current: () => true, loggedOut } }
    f.enterprise.webSession.mockResolvedValue(credential)
    f.host.present(f.owner, presentation)
    await Promise.resolve()
    const wc = fake.views[0].webContents
    const jar = wc.session
    if (fault === 'readback') jar.cookies.get.mockResolvedValue([])
    jar.fetch.mockImplementation(async () => Response.json({ status_code: 200, data: { ...metadata,
      ...(fault === 'tenant' ? { tenant: { id: 9 } } : fault === 'mode' ? { refresh_mode: 'native' } : {}) } }))
    await settle()
    const hooks = (session: typeof jar, hook: string, details: object) => {
      const capture = vi.fn()
      session.webRequest[hook].mock.calls[0].at(-1)(details, capture)
      return capture.mock.calls[0]?.[0] ?? capture
    }
    const send = (path: string, id: number, details: object = {}, session = jar) =>
      hooks(session, 'onBeforeSendHeaders', { url: base + path, webContentsId: wc.id, id, method: 'GET',
        resourceType: 'xhr', requestHeaders: { Cookie: 'app=ok; platform_session_hint=browser', Authorization: 'App own' }, ...details })
    const response = (path: string, id: number, statusCode: number, method = 'GET') =>
      hooks(jar, 'onHeadersReceived', { url: base + path, webContentsId: wc.id, id, statusCode, method, resourceType: 'xhr',
        responseHeaders: { 'set-cookie': ['platform_access_bad=evil', 'platform_refresh_bad=evil', 'app=ok'] } })
    const rotate = (cookie: string, expiresAt = credential.expiresAt) => {
      credential.native.current = () => false
      const replacement = { ...credential, cookie, expiresAt, native: { ...credential.native, current: () => true } }
      f.enterprise.webSession.mockResolvedValue(replacement)
    }
    return { ...f, wc, jar, credential, loggedOut, send, response, rotate }
  }

  it('verifies an isolated cookie jar and the host-owned session before opening the original page', async () => {
    const f = await setup()
    try {
      expect(f.host.snapshot().phase).toBe('ready')
      expect(f.jar.cookies.set.mock.calls.map(([cookie]: [Electron.CookiesSetDetails]) => cookie.name)).toEqual(['platform_access_' + sid, 'platform_session_hint'])
      expect(f.jar.cookies.set.mock.calls[0][0]).toMatchObject({ value: 'desktop-AT', secure: true, httpOnly: true, sameSite: 'lax', path: '/' })
      expect(f.jar.cookies.get.mock.invocationCallOrder[0]).toBeLessThan(f.jar.fetch.mock.invocationCallOrder[0])
      expect(f.jar.fetch).toHaveBeenCalledWith(base + '/api/v1/auth/session', expect.objectContaining({ credentials: 'include', redirect: 'error' }))
      expect(f.jar.fetch.mock.invocationCallOrder[0]).toBeLessThan(f.wc.loadURL.mock.invocationCallOrder[0])
      expect([...new URL(f.wc.getURL()).searchParams.keys()]).toEqual(['embed', 'dshTheme'])
      expect(f.send('/workspace/api/v1/chat/list', 1).requestHeaders.Cookie).toContain('platform_access_' + sid + '=desktop-AT')
      expect(f.response('/workspace/api/v1/chat/list', 1, 200).responseHeaders['set-cookie']).toEqual(['app=ok'])
    } finally { f.host.dispose() }
  })

  it.each(['readback', 'tenant', 'mode'])('does not open an unverified workspace on %s failure', async fault => {
    const f = await setup(fault)
    try {
      expect(f.host.snapshot().phase).toBe('error')
      expect(f.wc.loadURL).not.toHaveBeenCalled()
      expect(f.enterprise.webSession).toHaveBeenCalledTimes(1)
      expect(f.loggedOut).not.toHaveBeenCalled()
    } finally { f.host.dispose() }
  })

  it('reuses a verified workspace on focus and wake until the native credential changes', async () => {
    const f = await setup()
    try {
      for (let i = 0; i < 10; i++) {
        f.host.resumeNativeSession()
        await settle()
      }
      expect(f.enterprise.webSession).toHaveBeenCalledOnce()
      expect(f.jar.cookies.set).toHaveBeenCalledTimes(2)
      expect(f.jar.fetch).toHaveBeenCalledOnce()
      expect(f.send('/workspace/api/v1/chat/list', 1).requestHeaders.Cookie).toContain('platform_access_' + sid + '=desktop-AT')
      f.rotate('new')
      f.host.resumeNativeSession()
      await settle()
      expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
      expect(f.jar.fetch).toHaveBeenCalledTimes(2)
      expect(f.jar.cookies.set.mock.calls.at(-2)[0].value).toBe('new')
    } finally { f.host.dispose() }
  })

  it('renews ahead of expiry and picks up a rotation during sleep without reloading', async () => {
    vi.useFakeTimers()
    const f = await setup()
    try {
      f.enterprise.webSession.mockResolvedValue({ ...f.credential, cookie: 'rotated-AT', expiresAt: Date.now() + 700_000 })
      await elapse(271_000)
      expect(f.jar.cookies.set.mock.calls[2][0].value).toBe('rotated-AT')
      f.rotate('after-wake', Date.now() + 800_000)
      f.host.resumeNativeSession()
      await settle()
      expect(f.jar.cookies.set.mock.calls[4][0].value).toBe('after-wake')
      expect(f.wc.loadURL).toHaveBeenCalledOnce()
    } finally { f.host.dispose(); vi.useRealTimers() }
  })

  it('splits a thirty-day lifetime into safe Node delays and still renews ahead of expiry', async () => {
    vi.useFakeTimers()
    const ttl = 30 * 86_400_000
    const f = await setup(undefined, ttl)
    try {
      await elapse(100)
      expect(f.enterprise.webSession).toHaveBeenCalledOnce()
      await elapse(2_147_483_647 - 100)
      expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
      f.enterprise.webSession.mockResolvedValue({ ...f.credential, cookie: 'long-lived', expiresAt: Date.now() + ttl })
      await elapse(ttl - 2_147_483_647 - 30_000)
      expect(f.enterprise.webSession).toHaveBeenCalledTimes(3)
      expect(f.jar.cookies.set.mock.calls.at(-2)[0].value).toBe('long-lived')
      expect(f.wc.loadURL).toHaveBeenCalledOnce()
    } finally { f.host.dispose(); vi.useRealTimers() }
  })

  it('does not constantly rewrite a short-lived credential', async () => {
    vi.useFakeTimers()
    const f = await setup(undefined, 20_000)
    try {
      f.enterprise.webSession.mockResolvedValue({ ...f.credential, cookie: 'short-lived', expiresAt: Date.now() + 300_000 })
      await elapse(5_000)
      expect(f.enterprise.webSession).toHaveBeenCalledOnce()
      await elapse(11_000)
      expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
      expect(f.wc.loadURL).toHaveBeenCalledOnce()
    } finally { f.host.dispose(); vi.useRealTimers() }
  })

  it('preserves the open document and retries a transient cookie synchronization failure', async () => {
    vi.useFakeTimers()
    const f = await setup()
    try {
      f.jar.cookies.set.mockRejectedValueOnce(new Error('temporary store failure'))
      f.rotate('renewed')
      f.host.resumeNativeSession()
      await settle()
      expect(f.wc.close).not.toHaveBeenCalled()
      await elapse(3_000)
      expect(f.jar.cookies.set.mock.calls.at(-2)[0].value).toBe('renewed')
      expect(f.wc.loadURL).toHaveBeenCalledOnce()
      expect(f.loggedOut).not.toHaveBeenCalled()
    } finally { f.host.dispose(); vi.useRealTimers() }
  })

  it('holds the first requests after sleep until the verified replacement is in the jar', async () => {
    const f = await setup()
    try {
      f.rotate('awake-AT')
      const queued = Array.from({ length: 6 }, (_, i) => f.send('/workspace/api/v1/chat/list', i))
      for (const complete of queued) expect(complete).not.toHaveBeenCalled()
      await settle()
      for (const complete of queued) {
        expect(complete).toHaveBeenCalledOnce()
        expect(complete.mock.calls[0][0].requestHeaders.Cookie).toContain('platform_access_' + sid + '=awake-AT')
      }
      expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
      expect(f.wc.loadURL).toHaveBeenCalledOnce()
    } finally { f.host.dispose() }
  })

  it('waits for the cookie write for main documents and hosted apps, dropping superseded navigation', async () => {
    const f = await setup()
    try {
      const path = '/apps/preview/abc12345/'
      f.wc.setURL(base + '/workspace/apps?embed=dsh')
      let release!: () => void
      const write = f.jar.cookies.set.getMockImplementation()!
      f.jar.cookies.set.mockImplementationOnce(async (cookie: Electron.CookiesSetDetails) => {
        await new Promise<void>(resolve => { release = resolve })
        await write(cookie)
      })
      f.rotate('awake-AT')
      f.host.resumeNativeSession()
      await settle()
      const old = f.send('/workspace/apps', 1, { resourceType: 'mainFrame' })
      const page = f.send('/workspace/chat', 2, { resourceType: 'mainFrame' })
      f.wc.setWindowOpenHandler.mock.calls[0][0]({ url: base + path })
      const hosted = fake.windows[0]!.options.webPreferences!.session!
      const app = f.send(path, 3, {}, hosted)
      for (const complete of [old, page, app]) expect(complete).not.toHaveBeenCalled()
      release()
      await settle()
      expect(old).toHaveBeenCalledWith({ cancel: true })
      for (const complete of [page, app]) {
        expect(complete).toHaveBeenCalledOnce()
        expect(complete.mock.calls[0][0].requestHeaders.Cookie).toContain('platform_access_' + sid + '=awake-AT')
      }
      expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
    } finally { f.host.dispose() }
  })

  it('drops old responses after an account change even when a cookie write is pending', async () => {
    const f = await setup()
    try {
      let release!: () => void
      f.jar.cookies.set.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
      const logout = '/api/v1/auth/logout'
      f.send(logout, 41, { method: 'POST', requestHeaders: { 'X-Platform-Session': sid, 'X-CSRF-Token': 'proof' } })
      f.rotate('stale')
      f.host.resumeNativeSession()
      await settle()
      f.change({ connected: false, connectionKey: 'tenant-a' })
      f.response(logout, 41, 200, 'POST')
      release()
      await settle()
      expect(f.jar.clearStorageData).toHaveBeenCalledOnce()
      expect(f.jar.closeAllConnections).toHaveBeenCalledOnce()
      expect(f.loggedOut).not.toHaveBeenCalled()
      expect(f.jar.cookies.set).toHaveBeenCalledTimes(3)
    } finally { f.host.dispose() }
  })

  it('reopens only a committed top-level GET 401 once after installing its successor', async () => {
    const f = await setup()
    try {
      const url = f.wc.getURL()
      const path = url.slice(base.length)
      const commit = (status: number, method = 'GET') => {
        f.send(path, 1, { resourceType: 'mainFrame', method })
        f.wc.emit('did-navigate', {}, url, status, '')
        f.wc.emit('did-finish-load')
      }
      f.wc.emit('did-frame-navigate', {}, url, 401, '', false)
      f.send(path, 2, { resourceType: 'image' })
      f.response(path, 2, 401)
      commit(401, 'POST')
      commit(403)
      await settle()
      expect(f.enterprise.webSession).toHaveBeenCalledOnce()
      expect(f.wc.loadURL).toHaveBeenCalledOnce()
      f.enterprise.webSession.mockResolvedValue({ ...f.credential, cookie: 'renewed' })
      commit(401)
      await settle()
      expect(f.jar.cookies.set.mock.calls.at(-2)[0].value).toBe('renewed')
      expect(f.wc.loadURL).toHaveBeenCalledTimes(2)
      expect(f.wc.loadURL).toHaveBeenLastCalledWith(url)
      commit(401)
      await settle()
      expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
      expect(f.wc.loadURL).toHaveBeenCalledTimes(2)
      commit(200)
      f.enterprise.webSession.mockResolvedValue({ ...f.credential, cookie: 'again' })
      commit(401)
      await settle()
      expect(f.wc.loadURL).toHaveBeenCalledTimes(3)
    } finally { f.host.dispose() }
  })

  it.each(['navigation', 'logout', 'failed verification'])('abandons document recovery on %s', async reason => {
    const f = await setup()
    try {
      const url = f.wc.getURL()
      f.enterprise.webSession.mockResolvedValue({ ...f.credential, cookie: 'renewed' })
      if (reason === 'failed verification') f.jar.cookies.get.mockResolvedValue([])
      f.send(url.slice(base.length), 1, { resourceType: 'mainFrame' })
      f.wc.emit('did-navigate', {}, url, 401, '')
      f.wc.emit('did-finish-load')
      if (reason === 'navigation') f.wc.emit('did-start-navigation', { isMainFrame: true }, url, false, true)
      if (reason === 'logout') f.change({ connected: false, connectionKey: 'tenant-a' })
      await settle()
      expect(f.wc.loadURL).toHaveBeenCalledOnce()
    } finally { f.host.dispose() }
  })

  it('deduplicates concurrent 401s, ignores late failures, never replays a write and blocks web refresh', async () => {
    const f = await setup()
    try {
      const api = '/workspace/api/v1/chat/send'
      for (const id of [1, 2, 3]) f.send(api, id, { method: 'POST' })
      f.enterprise.webSession.mockResolvedValue({ ...f.credential, cookie: 'rotated-AT' })
      f.response(api, 1, 401, 'POST')
      f.response(api, 2, 401, 'POST')
      await settle()
      f.response(api, 3, 401, 'POST')
      await settle()
      expect(f.enterprise.webSession).toHaveBeenCalledTimes(2)
      expect(f.enterprise.webSession).toHaveBeenLastCalledWith('tenant-a', f.credential)
      expect(f.jar.cookies.set.mock.calls[2][0].value).toBe('rotated-AT')
      expect(f.wc.loadURL).toHaveBeenCalledOnce()
      expect(f.jar.fetch.mock.calls.every(([url]: [string]) => url.endsWith('/auth/session'))).toBe(true)
      expect(f.send('/api/v1/auth/refresh', 4, { method: 'POST' }).cancel).toBe(true)
    } finally { f.host.dispose() }
  })

  it.each(['logout', 'logout-all'])('honors the original page %s after it removes the hint, only on successful revocation', async action => {
    const f = await setup()
    try {
      const path = '/api/v1/auth/' + action
      const options = { method: 'POST', requestHeaders: { 'X-Platform-Session': sid, 'X-CSRF-Token': 'proof' } }
      expect(f.send(path, 0, { ...options, requestHeaders: { 'X-Platform-Session': 'other' } }).cancel).toBe(true)
      expect(f.send(path, 1, options).requestHeaders.Cookie).toContain('platform_session_hint=' + sid)
      f.response(path, 1, 403, 'POST')
      expect(f.loggedOut).not.toHaveBeenCalled()
      f.send(path, 2, options)
      f.response(path, 2, 200, 'POST')
      await settle()
      expect(f.loggedOut).toHaveBeenCalledOnce()
    } finally { f.host.dispose() }
  })

  it('scopes requests to first-party documents and keeps hosted preview credentials out of the application jar', async () => {
    const f = await setup()
    try {
      expect(f.send('/api/v1/chat/list', 1, { url: base + ':4433/api/v1/chat/list' }).cancel).toBe(true)
      expect(f.send('/apps/foo/', 2).cancel).toBe(true)
      expect(f.send('/api/v1/chat/list', 3, { webContentsId: 777 }).cancel).toBe(true)
      expect(f.send('/workspace/bisheng/signed', 4).requestHeaders).toEqual({})
      expect(f.send('/workspace/assets/app.js', 5, { resourceType: 'script' }).requestHeaders).toEqual({})
      expect(f.send('/workspace/apps', 6, { resourceType: 'mainFrame' }).requestHeaders).toEqual({
        Cookie: 'platform_access_' + sid + '=desktop-AT; platform_session_hint=' + sid
      })
      expect(f.send('/workspace/assets/app.js', 11, { resourceType: 'mainFrame' }).cancel).toBe(true)
      expect(f.send('/workspace/apps', 12, { resourceType: 'subFrame' }).cancel).toBe(true)
      expect(f.send('/workspace/apps', 13, { resourceType: 'mainFrame', method: 'POST' }).requestHeaders).toEqual({})
      const path = '/apps/preview/abc12345/'
      f.wc.setURL(base + '/workspace/apps?embed=dsh')
      f.wc.setWindowOpenHandler.mock.calls[0][0]({ url: base + path })
      const hosted = fake.windows[0]!.options.webPreferences!.session!
      expect(hosted).not.toBe(f.jar)
      expect(hosted.cookies.set).not.toHaveBeenCalled()
      const headers = f.send(path, 7, {}, hosted).requestHeaders
      expect(headers.Cookie).toContain('platform_access_' + sid + '=desktop-AT')
      expect(headers.Cookie).toContain('app=ok')
      expect(headers.Authorization).toBe('App own')
      expect(f.send('/apps/preview/other123/', 8, {}, hosted).cancel).toBe(true)
      f.change({ connected: false, connectionKey: 'tenant-a' })
      expect(f.send('/api/v1/chat/list', 9).cancel).toBe(true)
      expect(f.send(path, 10, {}, hosted).cancel).toBe(true)
    } finally { f.host.dispose() }
  })
})
