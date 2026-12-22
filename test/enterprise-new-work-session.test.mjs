// @vitest-environment jsdom
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'

const source = await readFile('packages/dsh-desktop-enterprise/work-ui-client.js', 'utf8')
const implementation = source.slice(source.indexOf('function createChatNavigation('), source.indexOf('function useHistoryTitleMarquee('))

afterEach(() => { delete window.dshEnterpriseChat })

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
function navigationWith({ panel = null } = {}) {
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
  const selectPanel = vi.fn(id => { current = { activePanelId: id }; panelListeners.forEach(fn => fn()) })
  const store = snapshot => ({ getSnapshot: () => snapshot, subscribe: () => () => {} })
  const navigation = context.createChatNavigation({ uiWorkspace: { startSession() {}, openSession() {} },
    layout: { panelInfo, selectPanel }, sessions: { list: store({ phase: 'ready', byId: {} }) } })
  let workbench = { enabled: true, state: { active: null } }
  const listeners = new Set()
  const service = { getSnapshot: () => workbench, subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) }, setMarketOpen: vi.fn() }
  const restore = id => { workbench = { enabled: true, state: { active: id } }; listeners.forEach(fn => fn()) }
  const dispose = navigation.start()
  const unbind = navigation.bindWorkbench(service)
  const signIn = (patch = {}) => onChatState({ connected: true, epoch: 1, phase: 'idle', navigation: { entries: [{ id: 'knowledge', active: false }] }, ...patch })
  // Logout destroys the Chat view, which reports the disconnect before it goes.
  const signOut = () => onChatState({ connected: false, epoch: 1, phase: 'idle' })
  return { navigation, service, restore, selectPanel, signIn, signOut, state: patch => onChatState({ connected: true, epoch: 1, phase: 'idle', navigation: { entries: [{ id: 'knowledge', active: false }] }, ...patch }), dispose: () => { unbind(); dispose() } }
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

// Logging out keeps this document mounted: the login gate only detaches its overlay. Only a first
// sign-in lands on Chat, so signing in again restores the mode the employee signed out from.
it('returns to Work after signing in again from Work', () => {
  const ctx = navigationWith()
  try {
    ctx.signIn()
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
