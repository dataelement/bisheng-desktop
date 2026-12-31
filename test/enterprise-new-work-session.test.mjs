// @vitest-environment jsdom
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'
import { chatDialogViewportScript } from '../packages/dsh-desktop-enterprise/desktop/chat-dialog-viewport.ts'

const source = await readFile('packages/dsh-desktop-enterprise/work-ui-client.js', 'utf8')
const implementation = source.slice(source.indexOf('function createChatNavigation('), source.indexOf('function useHistoryTitleMarquee('))

afterEach(() => {
  delete window.dshEnterpriseChat
  window.sessionStorage.clear()
  window.localStorage.clear()
  vi.restoreAllMocks()
})

it.each(['before', 'after'])('reveals a blank repair session when its preset arrives %s enterprise state', arrival => {
  const observable = initial => {
    let value = initial
    const listeners = new Set()
    return { getSnapshot: () => value, subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) },
      set: next => { value = next; listeners.forEach(fn => fn()) }, listeners }
  }
  let onChatState
  window.dshEnterpriseChat = {
    state: () => new Promise(() => {}),
    subscribe: callback => { onChatState = callback; return () => {} },
    history: async () => ({ epoch: 1, items: [], hasMore: false })
  }
  const preset = observable(arrival === 'before' ? 'desktop-repair' : undefined)
  const session = observable({ blank: true, pendingSubmissions: [], running: false })
  session.projections = { faceOf: key => { expect(key).toBe('agentPreset'); return preset } }
  const list = observable({ phase: 'ready', byId: { repair: { id: 'repair', blank: true, retainedBy: { mainView: 1 } } } })
  const projects = { setScope() {}, snapshot: () => ({ revision: 0 }), apply() {} }
  const context = vm.createContext({ window, document, CustomEvent, createChatProjects: () => projects,
    createSessionRequest: () => ({ reset() {} }) })
  vm.runInContext(implementation, context)
  const navigation = context.createChatNavigation({
    uiWorkspace: { startSession: vi.fn(), registerNavigationHandler: () => () => {} },
    layout: { panelInfo: observable({ activePanelId: null }) },
    sessions: { list, binding: () => ({ session }) }
  })
  const dispose = navigation.start()
  try {
    const state = { connected: true, epoch: 1, phase: 'idle', navigation: { entries: [] } }
    onChatState(state)
    if (arrival === 'after') {
      expect(navigation.snapshot().mode).toBe('chat')
      preset.set('desktop-repair')
    }
    expect(navigation.snapshot().mode).toBe('work')
    expect(navigation.snapshot().workLanding).toBe(true)
    onChatState(state)
    expect(navigation.snapshot().mode).toBe('work')
    // Once opened, an explicit user switch still wins over ordinary session updates.
    navigation.select('chat')
    session.set({ blank: false, pendingSubmissions: [], running: true })
    expect(navigation.snapshot().mode).toBe('chat')
  } finally { dispose() }
  expect(preset.listeners.size).toBe(0)
  expect(session.listeners.size).toBe(0)
})

it('reveals the host before the legacy sidebar starts a session and restores the service on disposal', () => {
  let onChatState
  window.dshEnterpriseChat = {
    state: () => new Promise(() => {}),
    subscribe: callback => { onChatState = callback; return () => {} },
    history: async () => ({ epoch: 1, items: [], hasMore: false }),
  }
  const projects = { setScope() {}, snapshot: () => ({ revision: 0 }), apply() {} }
  const context = vm.createContext({ window, document, CustomEvent, createChatProjects: () => projects,
    createSessionRequest: () => ({ reset() {} }) })
  vm.runInContext(implementation, context)
  const start = vi.fn(function (...args) { return { receiver: this, args, mode: navigation.snapshot().mode } })
  const uiWorkspace = { startSession: start, openSession() {} }
  const store = snapshot => ({ getSnapshot: () => snapshot, subscribe: () => () => {} })
  const ctx = { uiWorkspace, layout: { panelInfo: store({ activePanelId: null }) },
    sessions: { list: store({ phase: 'ready', byId: {} }) } }
  const navigation = context.createChatNavigation(ctx)
  const dispose = navigation.start()
  onChatState({ connected: true, epoch: 1, phase: 'idle', navigation: { entries: [] } })
  expect(navigation.snapshot().mode).toBe('chat')
  const result = uiWorkspace.startSession('workspace', { prompt: 'hello' })
  expect(result.mode).toBe('work')
  expect(result.receiver).toBe(uiWorkspace)
  expect(result.args).toEqual(['workspace', { prompt: 'hello' }])
  expect(navigation.snapshot().pageId).toBeUndefined()
  dispose()
  expect(uiWorkspace.startSession).toBe(start)
  delete window.dshEnterpriseChat
})

// V1.6.0: the sidebar keeps showing an open workbench or the workbench market after a reload or a
// sign-in, so the main area must not land on Chat under it (亚运 12-14; Callum 12-15 自测).
function navigationWith({ panel = null, panels = [], ready = true, late = false, sidebarRight } = {}) {
  let onChatState
  window.dshEnterpriseChat = {
    state: () => new Promise(() => {}),
    subscribe: callback => { onChatState = callback; return () => {} },
    history: async () => ({ epoch: 1, items: [], hasMore: false }),
    open: async () => {}, openPage: async () => {}
  }
  const projects = { setScope() {}, snapshot: () => ({ revision: 0 }), apply() {} }
  const context = vm.createContext({ window, document, CustomEvent, createChatProjects: () => projects,
    createSessionRequest: () => ({ reset() {} }) })
  vm.runInContext(implementation, context)
  let current = { activePanelId: panel }
  const panelListeners = new Set()
  const panelInfo = { getSnapshot: () => current, subscribe: fn => { panelListeners.add(fn); return () => panelListeners.delete(fn) } }
  let controller = new AbortController()
  const beginNavigation = () => { controller.abort(); controller = new AbortController(); return controller.signal }
  const selectPanel = vi.fn(id => { controller.abort(); current = { activePanelId: id }; panelListeners.forEach(fn => fn()) })
  const store = snapshot => ({ getSnapshot: () => snapshot, subscribe: () => () => {} })
  const opened = vi.fn()
  const uiWorkspace = { startSession() {}, openSession: opened }
  const layout = { panelInfo, selectPanel, beginNavigation }
  const navigation = context.createChatNavigation({ uiWorkspace,
    get: name => name === 'sidebarRight' ? sidebarRight : undefined,
    slots: { entries: name => name === 'main' ? panels.map(key => ({ options: { key } })) : [] },
    layout, sessions: { list: store({ phase: 'ready', byId: {} }) } })
  let workbench = { ready, enabled: true, state: { active: null } }
  const listeners = new Set()
  const service = { getSnapshot: () => workbench, subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) }, setMarketOpen: vi.fn() }
  const restore = id => { workbench = { ready: true, enabled: true, state: { active: id } }; listeners.forEach(fn => fn()) }
  const dispose = navigation.start()
  let unbind = late ? () => {} : navigation.bindWorkbench(service)
  const signIn = (patch = {}) => onChatState({ connected: true, epoch: 1, phase: 'idle', navigation: { entries: [{ id: 'knowledge', active: false }] }, ...patch })
  const signOut = () => onChatState({ connected: false, epoch: 1, phase: 'idle' })
  return { navigation, service, restore, selectPanel, signIn, signOut, layout, uiWorkspace, opened, bind: (source = service) => { unbind = navigation.bindWorkbench(source) }, state: patch => onChatState({ connected: true, epoch: 1, phase: 'idle', navigation: { entries: [{ id: 'knowledge', active: false }] }, ...patch }), dispose: () => { unbind(); dispose() } }
}

it.each(['before', 'after'])('keeps a workbench restored %s sign-in in the main area', when => {
  const ctx = navigationWith()
  try {
    if (when === 'before') ctx.restore('xhs-note')
    ctx.signIn()
    if (when === 'after') {
      expect(ctx.navigation.snapshot().mode).toBe('chat')
      ctx.restore('xhs-note')
    }
    expect(ctx.navigation.snapshot().mode).toBe('work')
  } finally { ctx.dispose() }
})

it.each([
  ['same account', 'tenant:a', 'work'],
  ['different account', 'tenant:b', 'chat'],
  ['unknown account', undefined, 'chat']
])('handles a native view generation change during startup for the %s', (_, projectScope, expected) => {
  const ctx = navigationWith({ ready: false })
  try {
    ctx.signIn({ epoch: 0, projectScope: 'tenant:a' })
    expect(ctx.navigation.snapshot().restoring).toBe(true)
    ctx.state({ epoch: 1, projectScope })
    ctx.restore('xhs-note')
    expect(ctx.navigation.snapshot().mode).toBe(expected)
    expect(ctx.navigation.snapshot().restoring).toBe(false)
  } finally { ctx.dispose() }
})

it('does not reclaim an explicitly selected chat when the same account recreates its native view', async () => {
  const ctx = navigationWith({ ready: false })
  try {
    ctx.signIn({ epoch: 0, projectScope: 'tenant:a' })
    await ctx.navigation.open('new')
    ctx.state({ epoch: 1, projectScope: 'tenant:a', conversationId: 'new' })
    ctx.restore('xhs-note')
    expect(ctx.navigation.snapshot().mode).toBe('chat')
  } finally { ctx.dispose() }
})

it('still lands on Chat after sign-in when no workbench or panel is open', () => {
  const ctx = navigationWith()
  try {
    ctx.signIn()
    expect(ctx.navigation.snapshot().mode).toBe('chat')
  } finally { ctx.dispose() }
})

it('keeps the workbench market in the main area through a sign-in', () => {
  const ctx = navigationWith({ panel: 'desktop-workbenches' })
  try {
    ctx.selectPanel('desktop-workbenches')
    ctx.signIn()
    expect(ctx.navigation.snapshot().mode).toBe('work')
  } finally { ctx.dispose() }
})

it.each(['a chat', 'an enterprise page'])('closes the market panel when %s opens', async target => {
  const ctx = navigationWith()
  try {
    ctx.signIn()
    ctx.selectPanel('desktop-workbenches')
    expect(ctx.navigation.snapshot().mode).toBe('work')
    if (target === 'a chat') await ctx.navigation.open('chat-1')
    else await ctx.navigation.openPage('knowledge')
    expect(ctx.navigation.snapshot().mode).toBe('chat')
    expect(ctx.navigation.snapshot().panelOpen).toBe(false)
    // The host's own market state is left as is: its switcher still decides from it (round 12).
    expect(ctx.service.setMarketOpen).not.toHaveBeenCalled()
    // The sidebar's 「工作台」 selects the market again and the main area follows.
    ctx.selectPanel('desktop-workbenches')
    expect(ctx.navigation.snapshot().mode).toBe('work')
  } finally { ctx.dispose() }
})

it('leaves a Chat the employee chose alone when a workbench is restored afterwards', async () => {
  const ctx = navigationWith()
  try {
    ctx.signIn()
    await ctx.navigation.open('chat-1')
    ctx.restore('xhs-note')
    expect(ctx.navigation.snapshot().mode).toBe('chat')
  } finally { ctx.dispose() }
})

it.each([
  ['a conversation started in it', { conversationId: 'chat-1' }],
  ['a conversation running in it', { conversationId: 'new', running: ['chat-1'] }]
])('leaves the Chat signing in landed on alone once it has %s', (_, patch) => {
  const ctx = navigationWith()
  try {
    ctx.signIn({ conversationId: 'new' })
    expect(ctx.navigation.snapshot().mode).toBe('chat')
    ctx.state(patch)
    ctx.restore('xhs-note')
    expect(ctx.navigation.snapshot().mode).toBe('chat')
  } finally { ctx.dispose() }
})

it('still gives the main area back to a late workbench while the landed Chat is untouched', () => {
  const ctx = navigationWith()
  try {
    ctx.signIn({ conversationId: 'new' })
    ctx.state({ conversationId: 'new' })
    ctx.restore('xhs-note')
    expect(ctx.navigation.snapshot().mode).toBe('work')
  } finally { ctx.dispose() }
})

it.each([
  ['a conversation', { conversationId: 'chat-1' }],
  ['a running conversation', { conversationId: 'chat-1', running: ['chat-1'] }]
])('leaves a Chat that already shows %s in its first state to the employee', (_, patch) => {
  const ctx = navigationWith()
  try {
    ctx.signIn(patch)
    expect(ctx.navigation.snapshot().mode).toBe('chat')
    ctx.restore('xhs-note')
    expect(ctx.navigation.snapshot().mode).toBe('chat')
  } finally { ctx.dispose() }
})

it('leaves an enterprise page signing in opened on alone when a workbench is restored afterwards', () => {
  const ctx = navigationWith()
  try {
    ctx.signIn({ navigation: { entries: [{ id: 'knowledge', active: true }] } })
    ctx.restore('xhs-note')
    expect(ctx.navigation.snapshot().mode).toBe('chat')
  } finally { ctx.dispose() }
})

const account = { projectScope: 'tenant-a-user-1' }
const hide = () => window.dispatchEvent(new Event('pagehide'))
function reloadFrom(mode, { panel, workbench = true } = {}) {
  const first = navigationWith()
  try {
    first.signIn(account)
    if (workbench) first.restore('bench')
    first.navigation.select(mode)
    if (panel) first.selectPanel(panel)
    hide()
  } finally { first.dispose() }
}

it.each(['early', 'late'])('never presents the old enterprise page while restoring an %s workbench', order => {
  reloadFrom('work')
  const ctx = navigationWith({ ready: false })
  const visible = []
  const off = ctx.navigation.subscribe(() => visible.push(ctx.navigation.snapshot().mode))
  try {
    expect(ctx.navigation.snapshot().restoring).toBe(true)
    if (order === 'early') ctx.restore('bench')
    ctx.signIn({ ...account, navigation: { entries: [{ active: true, id: 'subscription' }] } })
    if (order === 'late') {
      expect(ctx.navigation.snapshot().restoring).toBe(true)
      ctx.restore('bench')
    }
    expect(visible).not.toContain('chat')
    expect(ctx.navigation.snapshot()).toMatchObject({ restoring: false, mode: 'work', nativeWork: false })
  } finally { off(); ctx.dispose() }
})

it.each(['early', 'late'])('keeps a deliberately selected enterprise page over an %s workbench', order => {
  reloadFrom('chat')
  const ctx = navigationWith()
  try {
    if (order === 'early') ctx.restore('bench')
    ctx.signIn({ ...account, conversationId: 'new' })
    if (order === 'late') ctx.restore('bench')
    expect(ctx.selectPanel).toHaveBeenCalledWith(null)
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: 'chat', restoring: false })
  } finally { ctx.dispose() }
})

it.each(['plugins', 'automation', 'desktop-workbenches'])('restores only a registered %s panel', panel => {
  reloadFrom('work', { panel })
  const ctx = navigationWith({ panels: [panel] })
  try {
    ctx.signIn(account)
    ctx.restore('bench')
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: 'work', activePanelId: panel })
    ctx.selectPanel(null)
    ctx.state(account)
    expect(ctx.navigation.snapshot().panelOpen).toBe(false)
  } finally { ctx.dispose() }
})

it.each(['missing', 'different tenant', 'signed out'])('does not replay an old panel when %s', reason => {
  reloadFrom('work', { panel: 'plugins' })
  const ctx = navigationWith({ panels: reason === 'missing' ? [] : ['plugins'] })
  try {
    if (reason === 'signed out') ctx.state({ connected: false })
    ctx.signIn(reason === 'different tenant' ? { projectScope: 'b' } : account)
    expect(ctx.selectPanel).not.toHaveBeenCalled()
    if (reason !== 'missing') expect(ctx.navigation.snapshot().mode).toBe('chat')
    expect(ctx.navigation.snapshot().restoring).toBe(false)
  } finally { ctx.dispose() }
})

it('respects a newer panel click before account and workbench readiness', () => {
  reloadFrom('chat')
  const ctx = navigationWith({ ready: false })
  try {
    ctx.navigation.select('work')
    ctx.selectPanel('plugins')
    ctx.signIn(account)
    ctx.restore('bench')
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: 'work', activePanelId: 'plugins', restoring: false })
  } finally { ctx.dispose() }
})

it('retains ordinary local work through consecutive reloads and disposes the old pagehide listener', () => {
  reloadFrom('work', { workbench: false })
  for (let i = 0; i < 3; i++) {
    const ctx = navigationWith()
    try {
      ctx.signIn(account)
      expect(ctx.navigation.snapshot().mode).toBe('work')
      hide()
    } finally { ctx.dispose() }
  }
  window.sessionStorage.clear()
  hide()
  expect(window.sessionStorage.length).toBe(0)
})

it.each([true, false])('honors only a matching, recent explicit repair request (valid %s)', valid => {
  reloadFrom('chat')
  window.localStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId: 'fix' }))
  window.localStorage.setItem('dsh.desktop.repair-navigation.v1', JSON.stringify({
    sessionId: 'fix', createdAt: Date.now() - (valid ? 0 : 310000)
  }))
  const ctx = navigationWith()
  try {
    ctx.signIn(account)
    expect(ctx.navigation.snapshot().mode).toBe(valid ? 'work' : 'chat')
    expect(window.localStorage.getItem('dsh.desktop.repair-navigation.v1')).toBeTruthy()
  } finally { ctx.dispose() }
})

it('still opens normally with inaccessible storage', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
  const ctx = navigationWith()
  try {
    ctx.signIn(account)
    expect(ctx.navigation.snapshot().mode).toBe('chat')
    hide()
  } finally { ctx.dispose() }
})

it('retains the original work destination on a second refresh before the workbench is ready', () => {
  reloadFrom('work')
  const pending = navigationWith({ ready: false })
  try {
    pending.signIn(account)
    expect(pending.navigation.snapshot().restoring).toBe(true)
    hide()
  } finally { pending.dispose() }
  const next = navigationWith()
  try {
    next.signIn({ ...account, conversationId: 'hidden-chat' })
    expect(next.navigation.snapshot().mode).toBe('work')
  } finally { next.dispose() }
})

it('lets the employee leave a loading workbench for an enterprise page', async () => {
  reloadFrom('work')
  const ctx = navigationWith({ ready: false })
  try {
    ctx.signIn(account)
    await ctx.navigation.openPage('knowledge')
    ctx.restore('bench')
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: 'chat', pageId: 'knowledge', restoring: false })
  } finally { ctx.dispose() }
})

it('lets the employee leave a loading workbench for a new chat', () => {
  reloadFrom('work')
  const ctx = navigationWith({ ready: false })
  try {
    ctx.signIn(account)
    ctx.navigation.select('chat')
    expect(ctx.selectPanel).toHaveBeenCalledWith(null)
    ctx.restore('bench')
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: 'chat', restoring: false })
  } finally { ctx.dispose() }
})

it('releases the loading placeholder if the workbench service is removed mid-restore', () => {
  reloadFrom('work')
  const ctx = navigationWith({ ready: false })
  ctx.signIn(account)
  expect(ctx.navigation.snapshot().restoring).toBe(true)
  ctx.dispose()
  expect(ctx.navigation.snapshot().restoring).toBe(false)
})

it('does not replay a previous panel on reauthentication after logout', () => {
  reloadFrom('work', { panel: 'plugins' })
  const ctx = navigationWith({ panels: ['plugins'] })
  try {
    ctx.signIn(account)
    expect(ctx.navigation.snapshot().activePanelId).toBe('plugins')
    ctx.selectPanel(null)
    ctx.state({ connected: false, epoch: 2 })
    ctx.signIn({ ...account, epoch: 3 })
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: 'chat', panelOpen: false })
  } finally { ctx.dispose() }
})

it('does not save a URL or a conversation identifier in the resume record', () => {
  const ctx = navigationWith()
  try {
    ctx.signIn({ ...account, path: '/channel/private', conversationId: 'private-id', running: ['private-id'] })
    hide()
    const saved = JSON.parse(window.sessionStorage.getItem('dsh.enterprise.navigation.v1'))
    expect(saved).toEqual({ scope: account.projectScope, mode: 'chat', workbench: false, panel: null })
  } finally { ctx.dispose() }
})

// Exercise the synchronous slot reservation independently from network timing.
const client = await readFile('packages/dsh-desktop-enterprise/client.js', 'utf8')
const boot = client.slice(client.indexOf('function bindEnterpriseWorkUi('), client.indexOf('function bindEnterpriseWelcomeCases('))
  .replace("import('/api/enterprise.workbenches/work-ui-client.js')", 'moduleReady')
  .replace("import('/api/enterprise.workbenches/work-files-client.js')", 'filesReady')

it.each(['ready', 'failed', 'disposed'])('releases the navigation cover before loading the library (%s)', async outcome => {
  window.dshEnterpriseChat = {}
  reloadFrom('work')
  const seats = new Set()
  const scoped = { slots: {
    inject: (_, run) => run(),
    register: ({ name }) => { seats.add(name); return () => seats.delete(name) }
  } }
  const navigation = { enableWorkFiles: vi.fn() }
  const apply = vi.fn(() => navigation)
  const installWorkFiles = vi.fn()
  const files = Promise.withResolvers()
  const context = vm.createContext({
    window, React: {}, primitives: {}, console: { error: vi.fn() },
    moduleReady: Promise.resolve({ createWorkUi: () => ({ apply }) }), filesReady: files.promise
  })
  vm.runInContext(boot, context)
  const stop = context.bindEnterpriseWorkUi({ inject: (_, run) => run(scoped) })
  try {
    expect(seats.size).toBe(2)
    await Promise.resolve()
    expect(apply).toHaveBeenCalledExactlyOnceWith(scoped)
    expect(seats.size).toBe(0)
    expect(navigation.enableWorkFiles).not.toHaveBeenCalled()
    if (outcome === 'disposed') stop()
    if (outcome === 'failed') files.reject(new Error('library unavailable'))
    else files.resolve({ installWorkFiles })
    await Promise.resolve()
    expect(installWorkFiles).toHaveBeenCalledTimes(outcome === 'ready' ? 1 : 0)
    expect(navigation.enableWorkFiles).toHaveBeenCalledTimes(outcome === 'ready' ? 1 : 0)
    if (outcome === 'ready') {
      expect(installWorkFiles).toHaveBeenCalledWith(scoped, context.React, context.primitives, navigation)
      expect(installWorkFiles).toHaveBeenCalledBefore(navigation.enableWorkFiles)
    }
    expect(seats.size).toBe(0)
  } finally { stop() }
})

it.each(['loaded', 'failure', 'disposed', 'timeout', 'cold', 'cold-failure', 'cold-timeout', 'blocked-storage'])(
  'keeps native plugin-only More out of the sidebar until enterprise navigation is ready or unavailable (%s)', async outcome => {
    vi.useFakeTimers()
    try {
      const reload = !outcome.startsWith('cold') && outcome !== 'blocked-storage'
      if (reload) reloadFrom('work')
      if (outcome === 'blocked-storage') vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => { throw new Error('unavailable') })
      const occupants = new Map()
      const dispose = vi.fn(name => occupants.delete(name))
      const slots = { inject: (_, run) => run(), register: ({ name }, component) => {
        occupants.set(name, component)
        return () => dispose(name)
      } }
      const apply = vi.fn(() => { expect(occupants.size).toBe(0) })
      const { promise, resolve, reject } = Promise.withResolvers()
      const h = (type, props) => ({ type, props })
      const context = vm.createContext({ window, h, moduleReady: promise, React: {}, primitives: {}, console: { error: vi.fn() } })
      vm.runInContext(boot, context)
      const stop = context.bindEnterpriseWorkUi({ inject: (_, run) => run({ slots }) })
      expect(occupants.has('desktop.mode.content')).toBe(reload)
      const sidebar = occupants.get('sidebar.primaryNavigation')
      for (const wide of [true, false]) {
        const seat = sidebar({ wide })
        expect(seat.type).toBe('div')
        expect(seat.props['aria-hidden']).toBe(true)
        expect(seat.props.onClick).toBeUndefined()
      }
      if (outcome === 'disposed') stop()
      if (outcome.endsWith('timeout')) {
        vi.advanceTimersByTime(10001)
        expect(occupants.size).toBe(0)
      }
      if (outcome.endsWith('failure')) reject(new Error('module unavailable'))
      else resolve({ createWorkUi: () => ({ apply }) })
      await Promise.resolve()
      await Promise.resolve()
      expect(occupants.size).toBe(0)
      expect(apply).toHaveBeenCalledTimes(outcome.endsWith('failure') || outcome === 'disposed' ? 0 : 1)
      stop()
      expect(dispose).toHaveBeenCalledTimes(reload ? 2 : 1)
    } finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })

const sidebarRegistration = source.slice(source.indexOf('function PrimaryNavigation('), source.indexOf('const RESOURCE_NS ='))

// Mirror the shipped SidebarRoot fallback: PanelMoreMenu owns the button state,
// and the list lives in a portal outside the sidebar. The enterprise plugin
// may observe the native button but must never handle or replay its actions.
it.each(['item', 'outside', 'escape', 'remove', 'dispose', 'cancel', 'closed', 'other-menu', 'enterprise'])(
  'hands over the sidebar after a late module load without interrupting native More (%s)', async action => {
    vi.useFakeTimers()
    const host = document.createElement('div')
    document.body.append(host)
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    menu.innerHTML = '<button role="menuitem">Browse plugins</button>'
    let stop, unmount
    try {
      const owners = new Map()
      const slots = {
        inject: (_, run) => run(),
        register: ({ name }, component) => {
          expect(owners.has(name)).toBe(false)
          owners.set(name, component)
          return () => owners.delete(name)
        }
      }
      const { promise, resolve } = Promise.withResolvers()
      const context = vm.createContext({ window, document, MutationObserver, moduleReady: promise, React: {}, primitives: {},
        createChatNavigation: () => ({}), createSidebarSections: () => ({}), DesktopModes: () => {} })
      vm.runInContext(boot + '\n' + sidebarRegistration, context)
      stop = context.bindEnterpriseWorkUi({ inject: (_, run) => run({ slots }) })
      const slot = 'sidebar.primaryNavigation'
      expect(owners.has(slot)).toBe(true)
      vi.advanceTimersByTime(10001)
      expect(owners.has(slot)).toBe(false)
      host.innerHTML = '<aside data-dsh-sidebar-root><div data-dsh-sidebar-quick-switcher></div><nav><div><button aria-haspopup="menu" aria-expanded="false">More</button></div></nav></aside><button>Outside</button>'
      const trigger = host.querySelector('nav button')
      const close = () => { trigger.setAttribute('aria-expanded', 'false'); menu.remove() }
      const select = vi.fn(close)
      trigger.onclick = () => { trigger.setAttribute('aria-expanded', 'true'); document.body.append(menu) }
      menu.firstChild.onclick = select
      host.lastChild.onclick = close
      menu.onkeydown = event => { if (event.key === 'Escape') close() }
      if (action !== 'closed') trigger.click()
      if (action === 'other-menu') host.querySelector('nav').before(document.createElement('section'))
      if (action === 'enterprise') trigger.setAttribute('data-navigation-id', 'more')
      const apply = vi.fn(ctx => context.installDesktopModes({
        ...ctx, effect: () => {}, slots: { ...slots, inject(name, run) {
          if (name === slot) unmount = run()
          if (name === 'desktop.mode.content') run()
        } }
      }))
      resolve({ createWorkUi: () => ({ apply }) })
      await Promise.resolve()
      await Promise.resolve()
      expect(apply).toHaveBeenCalledOnce()
      expect(owners.get('desktop.mode.content')).toBe(context.DesktopModes)
      if (['closed', 'other-menu', 'enterprise'].includes(action)) {
        expect(owners.get(slot)).toBe(context.PrimaryNavigation)
        return
      }
      expect(owners.has(slot)).toBe(false)
      expect(menu.isConnected).toBe(true)
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      if (action === 'item') menu.firstChild.click()
      if (action === 'outside') host.lastChild.click()
      if (action === 'escape') menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      if (action === 'remove') host.remove()
      if (action === 'dispose' || action === 'cancel') {
        if (action === 'cancel') close() // queued mutation must not register after disposal
        unmount()
        close()
        await Promise.resolve()
        expect(owners.has(slot)).toBe(false)
        return
      }
      await Promise.resolve()
      expect(select).toHaveBeenCalledTimes(action === 'item' ? 1 : 0)
      expect(owners.get(slot)).toBe(context.PrimaryNavigation)
      unmount()
      expect(owners.has(slot)).toBe(false)
    } finally {
      unmount?.()
      stop?.()
      menu.remove()
      host.remove()
      vi.useRealTimers()
    }
  })

function retainedChannel() {
  reloadFrom('work')
  const ctx = navigationWith({ ready: false })
  const navigation = { entries: [{ id: 'channel', path: '/channel', active: true }, { id: 'knowledge', path: '/knowledge', active: false }] }
  ctx.signIn({ ...account, phase: 'ready', path: '/channel', navigation })
  return { ...ctx, navigationState: navigation }
}

it.each(['page', 'history'])('waits for the retained view to change route and paint before revealing %s', async kind => {
  vi.useFakeTimers()
  const ctx = retainedChannel()
  try {
    if (kind === 'page') await ctx.navigation.openPage('knowledge')
    else await ctx.navigation.open('next-chat')
    ctx.restore('bench')
    ctx.state({ ...account, phase: 'ready', path: '/channel', navigation: ctx.navigationState })
    vi.advanceTimersByTime(100)
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: 'chat', awaitingRoute: true })
    ctx.state({ ...account, phase: 'ready', ...(kind === 'page' ? { path: '/knowledge' } : { path: '/c/next-chat', conversationId: 'next-chat' }) })
    expect(ctx.navigation.snapshot().awaitingRoute).toBe(true)
    vi.advanceTimersByTime(17)
    expect(ctx.navigation.snapshot().awaitingRoute).toBe(true)
    vi.advanceTimersByTime(32)
    expect(ctx.navigation.snapshot().awaitingRoute).toBe(false)
  } finally { ctx.dispose(); vi.useRealTimers() }
})

it('holds the old conversation through a double click until the delayed route paints', async () => {
  vi.useFakeTimers()
  const ctx = retainedChannel()
  try {
    ctx.state({ ...account, phase: 'ready', path: '/c/old', conversationId: 'old' })
    window.dshEnterpriseChat.open = vi.fn(async () => {})
    await ctx.navigation.open('next')
    await ctx.navigation.open('next')
    expect(window.dshEnterpriseChat.open).toHaveBeenCalledTimes(1)
    expect(ctx.navigation.snapshot()).toMatchObject({ path: '/c/old', conversationId: 'old', awaitingRoute: true })
    vi.advanceTimersByTime(6000)
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: 'chat', awaitingRoute: true })
    ctx.state({ ...account, phase: 'ready', path: '/c/next', conversationId: 'next' })
    vi.advanceTimersByTime(50)
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: 'chat', conversationId: 'next', awaitingRoute: false })
  } finally { ctx.dispose(); vi.useRealTimers() }
})

it('does not collapse new conversations in different projects into one request', async () => {
  const ctx = retainedChannel()
  try {
    window.dshEnterpriseChat.open = vi.fn(async () => {})
    await ctx.navigation.open('new', 'project-a')
    await ctx.navigation.open('new', 'project-b')
    expect(window.dshEnterpriseChat.open.mock.calls).toEqual([['new', 'project-a'], ['new', 'project-b']])
    expect(ctx.navigation.snapshot()).toMatchObject({ awaitingRoute: true, draftProjectId: 'project-b' })
  } finally { ctx.dispose() }
})

it.each([
  ['project-a', 'project-b'],
  ['project-a', undefined],
  [undefined, 'project-b']
])('waits for the new draft in %s → %s and two matching paint frames', async (from, to) => {
  vi.useFakeTimers()
  const ctx = retainedChannel()
  try {
    const draft = draftProjectId => ctx.state({ ...account, phase: 'ready', path: '/c/new', conversationId: 'new', draftProjectId })
    draft(from)
    window.dshEnterpriseChat.open = vi.fn(async () => {})
    await ctx.navigation.open('new', to)
    expect(ctx.navigation.snapshot().awaitingRoute).toBe(true)
    draft(from)
    vi.advanceTimersByTime(80)
    expect(ctx.navigation.snapshot()).toMatchObject({ awaitingRoute: true, draftProjectId: to })
    draft(to ?? null)
    vi.advanceTimersToNextFrame()
    expect(ctx.navigation.snapshot().awaitingRoute).toBe(true)
    vi.advanceTimersToNextFrame()
    expect(ctx.navigation.snapshot().awaitingRoute).toBe(false)
  } finally { ctx.dispose(); vi.useRealTimers() }
})

it('does not reselect A or reveal its late draft while waiting for B', async () => {
  vi.useFakeTimers()
  const ctx = retainedChannel()
  try {
    window.dshEnterpriseChat.open = vi.fn(async () => {})
    const draft = draftProjectId => ctx.state({ ...account, phase: 'ready', path: '/c/new', conversationId: 'new', draftProjectId })
    await ctx.navigation.open('new', 'A')
    await ctx.navigation.open('new', 'B')
    draft('A')
    vi.advanceTimersByTime(80)
    expect(ctx.navigation.snapshot()).toMatchObject({ awaitingRoute: true, draftProjectId: 'B' })
    draft('B')
    vi.advanceTimersToNextFrame()
    draft('A')
    vi.advanceTimersByTime(80)
    expect(ctx.navigation.snapshot()).toMatchObject({ awaitingRoute: true, draftProjectId: 'B' })
    draft('B')
    vi.advanceTimersToNextFrame()
    expect(ctx.navigation.snapshot().awaitingRoute).toBe(true)
    vi.advanceTimersToNextFrame()
    expect(ctx.navigation.snapshot()).toMatchObject({ awaitingRoute: false, draftProjectId: 'B' })
  } finally { ctx.dispose(); vi.useRealTimers() }
})

it('ignores a delayed dispatch failure after switching to another conversation', async () => {
  const ctx = retainedChannel()
  try {
    let reject
    window.dshEnterpriseChat.open = vi.fn().mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
    const original = ctx.navigation.open('slow')
    await ctx.navigation.open('next')
    reject(new Error('late failure'))
    await original
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: 'chat', awaitingRoute: true })
  } finally { ctx.dispose() }
})

it.each(['work', 'other', 'page'])('keeps the latest selection when a slow navigation finishes after switching to %s', async target => {
  vi.useFakeTimers()
  const ctx = retainedChannel()
  try {
    await ctx.navigation.open('slow')
    vi.advanceTimersByTime(6000)
    if (target === 'work') ctx.navigation.select('work')
    else if (target === 'other') await ctx.navigation.open('other')
    else await ctx.navigation.openPage('knowledge')
    ctx.state({ ...account, phase: 'ready', path: '/c/slow', conversationId: 'slow' })
    vi.advanceTimersByTime(50)
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: target === 'work' ? 'work' : 'chat', awaitingRoute: target !== 'work' })
    if (target !== 'work') {
      ctx.state({ ...account, phase: 'ready', ...(target === 'other' ? { path: '/c/other', conversationId: 'other' } : { path: '/knowledge' }) })
      vi.advanceTimersByTime(46_000)
      expect(ctx.navigation.snapshot()).toMatchObject({ mode: 'chat', awaitingRoute: false })
    }
  } finally { ctx.dispose(); vi.useRealTimers() }
})

it.each(['panel', 'work', 'timeout', 'error', 'disconnect', 'rejected'])('releases a pending native view transition on %s', async cause => {
  vi.useFakeTimers()
  const ctx = retainedChannel()
  try {
    if (cause === 'rejected') window.dshEnterpriseChat.openPage = async () => { throw new Error('unavailable') }
    await ctx.navigation.openPage('knowledge')
    if (cause !== 'rejected') expect(ctx.navigation.snapshot().awaitingRoute).toBe(true)
    if (cause === 'work') ctx.navigation.select('work')
    if (cause === 'panel') ctx.selectPanel('plugins')
    if (cause === 'timeout') vi.advanceTimersByTime(46_001)
    if (cause === 'error') ctx.state({ ...account, phase: 'error' })
    if (cause === 'disconnect') ctx.state({ connected: false })
    expect(ctx.navigation.snapshot().awaitingRoute).toBe(false)
    if (['panel', 'work', 'timeout', 'rejected'].includes(cause)) expect(ctx.navigation.snapshot().mode).toBe('work')
  } finally { ctx.dispose(); vi.useRealTimers() }
})

it('does not delay the retained page when the requested location is already current', async () => {
  const ctx = retainedChannel()
  try {
    await ctx.navigation.openPage('channel')
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: 'chat', awaitingRoute: false, pageId: 'channel' })
  } finally { ctx.dispose() }
})

it('does not let an obsolete route completion reveal the next selection', async () => {
  vi.useFakeTimers()
  const ctx = retainedChannel()
  try {
    await ctx.navigation.openPage('knowledge')
    ctx.state({ ...account, phase: 'ready', path: '/knowledge', navigation: ctx.navigationState })
    await ctx.navigation.openPage('channel')
    vi.advanceTimersByTime(100)
    expect(ctx.navigation.snapshot().awaitingRoute).toBe(true)
    ctx.state({ ...account, phase: 'ready', path: '/channel', navigation: ctx.navigationState })
    vi.advanceTimersByTime(50)
    expect(ctx.navigation.snapshot().awaitingRoute).toBe(false)
  } finally { ctx.dispose(); vi.useRealTimers() }
})

it.each(['active', 'empty', 'deadline', 'user'])('keeps the provisional cold-start landing covered until a workbench decision (%s)', outcome => {
  vi.useFakeTimers()
  const ctx = navigationWith({ ready: false })
  try {
    ctx.signIn({ ...account, path: '/c/new', conversationId: 'new' })
    expect(ctx.navigation.snapshot().restoring).toBe(true)
    if (outcome === 'deadline') vi.advanceTimersByTime(10001)
    else if (outcome === 'user') {
      ctx.navigation.select('chat')
      ctx.restore('bench')
    } else ctx.restore(outcome === 'active' ? 'bench' : null)
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: outcome === 'active' ? 'work' : 'chat', restoring: false })
  } finally { ctx.dispose(); vi.useRealTimers() }
})

it.each([{ conversationId: 'existing' }, { conversationId: 'new', running: ['task'] },
  { navigation: { entries: [{ id: 'knowledge', active: true }] } }
])('does not delay an already occupied Chat on cold start (%j)', patch => {
  const ctx = navigationWith({ ready: false })
  try {
    ctx.signIn({ ...account, ...patch })
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: 'chat', restoring: false })
    ctx.restore('bench')
    expect(ctx.navigation.snapshot().mode).toBe('chat')
  } finally { ctx.dispose() }
})

it.each(['new', 'existing'])('collapses the right sidebar when switching from Work to Chat (%s conversation)', conversationId => {
  let expanded = false
  const sidebarRight = { isExpanded: () => expanded, toggleExpanded: () => { expanded = !expanded } }
  const ctx = navigationWith({ sidebarRight })
  try {
    ctx.signIn({ conversationId })
    ctx.navigation.choose('work')
    sidebarRight.toggleExpanded()
    expect(ctx.navigation.snapshot().mode).toBe('work')
    expect(expanded).toBe(true)

    ctx.navigation.choose('chat')
    expect(ctx.navigation.snapshot().mode).toBe('chat')
    expect(expanded).toBe(false)
    ctx.navigation.choose('work')
    expect(ctx.navigation.snapshot().mode).toBe('work')
    expect(expanded).toBe(false)

    sidebarRight.toggleExpanded()
    ctx.state({ conversationId: 'new' })
    expect(expanded).toBe(true)
    sidebarRight.toggleExpanded()
    ctx.navigation.choose('chat')
    expect(expanded).toBe(false)
    ctx.navigation.choose('work')
    expect(expanded).toBe(false)
  } finally { ctx.dispose() }
})

it('leaves the Work sidebar expanded when Chat requires sign-in', () => {
  const sidebarRight = { isExpanded: () => true, toggleExpanded: vi.fn() }
  const ctx = navigationWith({ sidebarRight })
  try {
    expect(ctx.navigation.choose('chat')).toBe(false)
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: 'work', signInPromptOpen: true })
    expect(sidebarRight.toggleExpanded).not.toHaveBeenCalled()
  } finally { ctx.dispose() }
})

it('collapses the right sidebar when entering Chat via sidebar conversation or enterprise page', async () => {
  let expanded = false
  const sidebarRight = { isExpanded: () => expanded, toggleExpanded: () => { expanded = !expanded } }
  const ctx = navigationWith({ sidebarRight })
  window.dshEnterpriseChat.openPage = vi.fn(async () => {})
  try {
    ctx.signIn({
      conversationId: 'new',
      navigation: { entries: [{ id: 'knowledge', label: 'Knowledge', path: '/workspace/knowledge', active: false }] }
    })
    ctx.navigation.choose('work')
    sidebarRight.toggleExpanded()
    expect(expanded).toBe(true)

    await ctx.navigation.open('conv-1')
    expect(ctx.navigation.snapshot().mode).toBe('chat')
    expect(expanded).toBe(false)

    ctx.navigation.choose('work')
    sidebarRight.toggleExpanded()
    expect(expanded).toBe(true)

    await ctx.navigation.openPage('knowledge')
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: 'chat', pageId: 'knowledge' })
    expect(expanded).toBe(false)
  } finally { ctx.dispose() }
})

it('resolves saved Work content width for Chat when Work is not on its landing', () => {
  const helper = source.slice(source.indexOf('function savedWorkComposerGeometry('), source.indexOf('function sameLandingHorizontalGeometry('))
  const context = vm.createContext({ window })
  vm.runInContext(helper, context)

  expect(context.savedWorkComposerGeometry(1200)).toBeUndefined()
  window.localStorage.setItem('dsh.conversation.contentWidth', '900')
  expect(context.savedWorkComposerGeometry(1200)).toEqual({ landingComposerWidth: 932 })
  // Clamps to columnWidth - 176 when the column is narrower than the saved preference.
  expect(context.savedWorkComposerGeometry(900)).toEqual({ landingComposerWidth: 756 })
  // Floors at 640px content width (+32px composer padding).
  window.localStorage.setItem('dsh.conversation.contentWidth', '400')
  expect(context.savedWorkComposerGeometry(1200)).toEqual({ landingComposerWidth: 672 })
})

it('applies synced Work composer width to both Chat landing and active conversation surfaces', () => {
  const script = chatDialogViewportScript({
    x: 260, y: 0, width: 1000, height: 800, windowWidth: 1260, windowHeight: 800,
    background: '#ffffff', landingComposerWidth: 932
  })
  expect(script).toContain('--dsh-welcome-max-width: 964px;')
  expect(script).toContain('.dsh-chat-surface .dsh-chat-content')
  expect(script).toContain('max-width: min(100%, 932px);')
  expect(script).toContain('.dsh-chat-surface .dsh-chat-composer-seat')
  expect(script).toContain('max-width: min(100%, 964px);')
})

it('extends the Work rightbar across the mode header band and pins the collapsed expand button', () => {
  expect(source).toContain('.dshModes:has(>.dshModesHeader) .dshWorkContent>[data-rightbar-col]{margin-top:-56px;height:calc(100% + 56px)}')
  expect(source).toContain('.dshModes:has(>.dshModesHeader) .dshWorkContent>[data-side="rightbar"]{top:-56px}')
  expect(source).toContain('.dshModes:has(>.dshModesHeader) .dshWorkContent:not([hidden]) [data-sidebar-right-expand]{position:fixed;top:calc(var(--dsh-windows-titlebar-height,0px) + 11px);right:12px;z-index:15;-webkit-app-region:no-drag}')
})

it('waits for a new conversation when switching from Work with a retained subscription', () => {
  vi.useFakeTimers()
  const ctx = retainedChannel()
  try {
    expect(ctx.navigation.choose('chat')).toBe(true)
    expect(ctx.navigation.snapshot().awaitingRoute).toBe(true)
    ctx.state({ ...account, phase: 'ready', path: '/c/new', conversationId: 'new' })
    vi.advanceTimersByTime(50)
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: 'chat', awaitingRoute: false })
  } finally { ctx.dispose(); vi.useRealTimers() }
})

it.each(['arrives', 'absent'])('does not flash a default Chat before workbench plugin registration (%s)', state => {
  vi.useFakeTimers()
  const ctx = navigationWith({ ready: false, late: true })
  try {
    ctx.signIn({ ...account, path: '/c/new', conversationId: 'new' })
    expect(ctx.navigation.snapshot().restoring).toBe(true)
    vi.advanceTimersByTime(950)
    expect(ctx.navigation.snapshot().restoring).toBe(true)
    if (state === 'arrives') ctx.bind()
    vi.advanceTimersByTime(1100)
    if (state === 'arrives') {
      expect(ctx.navigation.snapshot().restoring).toBe(true)
      ctx.restore('bench')
    }
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: state === 'arrives' ? 'work' : 'chat', restoring: false })
  } finally { ctx.dispose(); vi.useRealTimers() }
})

it('returns to an active workbench after signing in again', () => {
  const ctx = navigationWith()
  try {
    ctx.signIn()
    ctx.restore('writer')
    ctx.navigation.select('work')
    ctx.signOut()
    expect(ctx.navigation.snapshot().mode).toBe('work')
    ctx.signIn()
    expect(ctx.navigation.snapshot().mode).toBe('work')
  } finally { ctx.dispose() }
})

it('returns to Chat after signing in again from an enterprise page', () => {
  const ctx = navigationWith()
  try {
    ctx.signIn({ navigation: { entries: [{ id: 'knowledge', active: true }] } })
    expect(ctx.navigation.snapshot().mode).toBe('chat')
    // Signing out cannot stay on Chat: the enterprise document is gone until the next login.
    ctx.signOut()
    expect(ctx.navigation.snapshot().mode).toBe('work')
    ctx.signIn()
    expect(ctx.navigation.snapshot().mode).toBe('chat')
  } finally { ctx.dispose() }
})

it('keeps the workbench market in the main area across a sign-out and the next sign-in', () => {
  const ctx = navigationWith({ panel: 'desktop-workbenches' })
  try {
    ctx.selectPanel('desktop-workbenches')
    ctx.signIn()
    ctx.signOut()
    ctx.signIn()
    expect(ctx.navigation.snapshot().mode).toBe('work')
  } finally { ctx.dispose() }
})

it.each(['plugins', 'automation', null])('returns to Chat after logout from %s, even with work in the background', panel => {
  const ctx = navigationWith()
  try {
    ctx.signIn(account)
    if (panel) ctx.restore('writer')
    ctx.navigation.select('work')
    ctx.selectPanel(panel)
    hide()
    ctx.signOut()
    ctx.signOut()
    ctx.signIn({ ...account, epoch: 2 })
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: 'chat', panelOpen: false })
    expect(window.sessionStorage.getItem('dsh.enterprise.navigation.v1')).toBeNull()
    ctx.restore('writer')
    expect(ctx.navigation.snapshot().mode).toBe('chat')
  } finally { ctx.dispose() }
})

it('does not restore workbench ownership to a different account', () => {
  const ctx = navigationWith()
  try {
    ctx.signIn(account)
    ctx.restore('writer')
    ctx.signOut()
    ctx.signIn({ epoch: 2, projectScope: 'other' })
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: 'chat', panelOpen: false })
  } finally { ctx.dispose() }
})

// Exercise the shipped loader, including the work it performs AFTER publishing
// ready. Only storage, transport and the surrounding host are test doubles.
const workbenchSource = await readFile('packages/dsh-desktop-workbenches/client.js', 'utf8')
function localWorkbench(ctx, market = false) {
  let Workbenches
  if (market) window.sessionStorage.setItem('dsh-desktop-workbenches.market-open.v1', 'true')
  const loader = { load({ factory }) {
    Workbenches = factory(name => {
      if (name === 'react') return { Component: class {}, createElement() {} }
      if (name === '@deepseek-ai/cordis') return { Service: { tracker: Symbol() } }
      return {}
    }).Workbenches
  } }
  vm.runInNewContext(workbenchSource, { window: { sessionStorage: window.sessionStorage, localStorage: window.localStorage,
    __ModuleLoader__: loader }, document, console, AbortController, setTimeout, clearTimeout })
  const host = {
    layout: ctx.layout, uiWorkspace: ctx.uiWorkspace,
    fiber: { name: 'writer', entry: { options: { name: 'writer' } } },
    sessions: { refresh: async () => {}, list: { getSnapshot: () => ({ byId: { recent: {} } }) } },
    workspaces: { list: { getSnapshot: () => ({ items: [] }) } }
  }
  const state = { version: 1, added: ['writer'], pinned: ['writer'], active: 'writer', favorites: [],
    sessionBindings: { recent: 'writer' }, recentSessions: { writer: 'recent' }, notes: {}, hiddenWorkspaces: {} }
  const request = async (url, options) => {
    if (url.includes('/catalog')) return Response.json({ catalog: { schemaVersion: 2, kind: 'catalog', categories: [], workbenches: [
      { id: 'writer', name: 'Writer', description: { zh: 'Writer' }, screenshots: [], version: '1.0.0', distribution: { name: 'writer' } }
    ] } })
    return Response.json({ state, revision: options?.method === 'POST' ? 1 : 0 })
  }
  const service = new Workbenches(host, request)
  service.register({ title: 'Writer' }, () => null)
  ctx.bind(service)
  return service
}

it.each(['subscription', 'plugins', 'workbench'])('keeps %s through the actual workbench session restore', async destination => {
  const panel = destination === 'plugins' ? 'plugins' : null
  reloadFrom(destination === 'subscription' ? 'chat' : 'work', { panel })
  const ctx = navigationWith({ late: true, panels: ['plugins'] })
  try {
    const service = localWorkbench(ctx)
    ctx.signIn({ ...account, navigation: { entries: [{ id: 'subscription', active: true }] } })
    const opening = vi.spyOn(service, 'open')
    await service.load()
    expect(service.getSnapshot().error).toBe('')
    expect(opening).toHaveBeenCalledWith('writer')
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: destination === 'subscription' ? 'chat' : 'work',
      activePanelId: panel, restoring: false })
    if (destination === 'workbench') expect(ctx.opened.mock.calls.at(-1)?.[0]).toBe('recent')
    else expect(ctx.opened).not.toHaveBeenCalled()
    await service.open('writer')
    expect(ctx.opened.mock.calls.at(-1)?.[0]).toBe('recent')
    expect(ctx.navigation.snapshot().mode).toBe('work')
  } finally { ctx.dispose() }
})

it.each(['chat', 'plugins', 'knowledge'])('ignores only the automatic market reopen over %s', async destination => {
  reloadFrom(destination === 'chat' ? 'chat' : 'work', { panel: destination === 'plugins' ? 'plugins' : null })
  const ctx = navigationWith({ late: true, panels: ['plugins'] })
  try {
    const service = localWorkbench(ctx, true)
    ctx.signIn(account)
    if (destination === 'knowledge') await ctx.navigation.openPage('knowledge')
    await service.load()
    expect(service.getSnapshot().error).toBe('')
    expect(ctx.selectPanel).toHaveBeenCalledWith('desktop-workbenches')
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: destination === 'plugins' ? 'work' : 'chat',
      activePanelId: destination === 'plugins' ? 'plugins' : null, restoring: false })
    service.showMarket()
    ctx.state(account)
    expect(ctx.navigation.snapshot()).toMatchObject({ mode: 'work', activePanelId: 'desktop-workbenches' })
  } finally { ctx.dispose() }
})
