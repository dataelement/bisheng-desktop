import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import { AgentModel, modelSelectionProjectionDefinition } from '@deepseek-ai/dsh-agent'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createEnterpriseDefaultModel,
  parseDefaultModelRequest,
  parseDefaultModelResponse,
  parseDefaultModelState,
  resolveDefaultSelection
} from '../packages/dsh-desktop-enterprise/default-model.js'
import { API_PATHS, parseConfig } from '../packages/dsh-desktop-enterprise/contract.js'
import { serializeEnterpriseRequest } from '../packages/dsh-desktop-enterprise/openai.js'
import { serializeResponsesRequest } from '../packages/dsh-desktop-enterprise/responses.js'
import { SessionCommandController } from '../node_modules/@deepseek-ai/dsh-api-session-controller/lib/types/commands.js'
import { AgentDefaultModelConfig } from '@deepseek-ai/dsh-agent-default-model'

// Default model (spec 2 / 4.3 / 5): server rules up to "last", local "last" and fallbacks here.
const route = id => ({ provider: 'bisheng-enterprise', model: `bisheng:${id}` })
const models = [{ id: 'bisheng:1' }, { id: 'bisheng:2', reasoning: { efforts: [{ id: 'high' }] } }, { id: 'bisheng:3', reasoning: { efforts: [{ id: 'high' }] } }]
const state = (personal, tenant, effective) => ({
  personal: { mode: null, model_id: null, unavailable: false, ...personal },
  tenant: { model_id: null, visible: false, ...tenant },
  effective: { source: 'last', model_id: null, ...effective }
})
const usable = (...ids) => selection => ids.some(id => selection.model === `bisheng:${id}`) || selection.provider === 'local'
const cleanups = []
const delayFor = ms => new Promise(resolve => setTimeout(resolve, ms))

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()()
})

describe('default model store recovery', () => {
  it.each(['{"lastAccount":', 'null', '{}', '{"owners":{},"lastAccount":42}'])('isolates an unowned enterprise pick after reading %s', async raw => {
    const { storePath } = await harness()
    await writeFile(storePath, raw)
    const warn = vi.fn()
    const runtime = createEnterpriseDefaultModel({ storePath, warn })
    runtime.ingest(account('bob', state({ mode: 'last' })))
    runtime.useLastModel({ currentSelection: () => ({ ...route(2), reasoningEffort: 'high' }) })
    expect(warn).toHaveBeenCalledWith('read_failed', expect.any(Error))
    expect(runtime.view().selection).toEqual(route(1))
    const saved = JSON.parse(await readFile(storePath, 'utf8'))
    expect(saved.clearedSelection).toEqual(route(2))
    expect(saved.clearedEffort.reasoningEffort).toBe('high')
  })

  it('keeps first-install behavior and replaces rather than truncates the store', async () => {
    const { storePath, directory } = await harness()
    const warn = vi.fn()
    const runtime = createEnterpriseDefaultModel({ storePath, warn })
    runtime.useLastModel({ currentSelection: () => route(2) })
    runtime.ingest(account('alice', state({ mode: 'last' })))
    expect(runtime.view().selection).toEqual(route(2))
    const before = await stat(storePath)
    runtime.forgetAccountSelection()
    expect((await stat(storePath)).ino).not.toBe(before.ino)
    expect(await readdir(directory)).toEqual(['enterprise-default-model.json'])
    expect(warn).not.toHaveBeenCalled()
  })

  it('keeps isolation in memory and cleans up after a failed rename', async () => {
    const { storePath, directory } = await harness()
    const warn = vi.fn()
    const runtime = createEnterpriseDefaultModel({ storePath, warn })
    await mkdir(storePath)
    runtime.useLastModel({ currentSelection: () => route(2) })
    runtime.ingest(account('alice', state()))
    runtime.ingest(account('bob', state()))
    expect(runtime.view().selection).toEqual(route(1))
    expect(warn).toHaveBeenCalledWith('write_failed', expect.anything())
    expect(await readdir(directory)).toEqual(['enterprise-default-model.json'])
  })
})

describe('parsing', () => {
  it('normalizes the DefaultModelState and the capability', () => {
    const value = { personal: { mode: 'model', model_id: 12, unavailable: true, display_name: ' Qwen ' }, tenant: { model_id: 7, visible: true, display_name: null }, effective: { source: 'tenant', model_id: 7 } }
    expect(parseDefaultModelState(value)).toEqual({
      personal: { mode: 'model', model_id: 12, unavailable: true, display_name: 'Qwen' },
      tenant: { model_id: 7, visible: true },
      effective: { source: 'tenant', model_id: 7 }
    })
    expect(parseDefaultModelState(state({ mode: 'last', model_id: 4, unavailable: true }, { visible: true }, {}))).toEqual(state({ mode: 'last' }, {}, {}))
    expect(parseConfig({ enabled: true, client_id: 'dsh-desktop', contract_version: '0.5.0', default_model: { version: 1 } }).default_model).toEqual({ version: 1 })
    expect(parseConfig({ enabled: true, client_id: 'dsh-desktop', contract_version: '0.5.0', default_model: { version: 2 } })).not.toHaveProperty('default_model')
    expect(API_PATHS.defaultModel).toBe('/api/v1/dsh/me/default-model')
  })

  it('ignores a missing or malformed state so older servers keep the last-model behavior', () => {
    for (const value of [undefined, null, [], {}, { personal: {}, tenant: {} },
      state({ mode: 'other' }, {}, {}), state({ mode: 'model' }, {}, {}),
      state({}, {}, { source: 'tenant' }), state({}, {}, { source: 'company', model_id: 1 })]) {
      expect(parseDefaultModelState(value)).toBeUndefined()
    }
  })

  it('reads the platform envelope of /dsh/me/default-model, including HTTP-200 failures', () => {
    const value = state({}, { model_id: 7, visible: true, display_name: 'Hunyuan' }, { source: 'tenant', model_id: 7 })
    expect(parseDefaultModelResponse({ status_code: 200, status_message: 'SUCCESS', data: value }))
      .toEqual({ state: { ...value, tenant: { model_id: 7, visible: true, display_name: 'Hunyuan' } } })
    expect(parseDefaultModelResponse({ status_code: 26177, status_message: 'not visible', data: null }))
      .toEqual({ failure: { status: 400, code: '26177' } })
    expect(parseDefaultModelResponse({ status_code: 401, status_message: 'expired', data: { code: 'invalid_access_token' } }))
      .toEqual({ failure: { status: 401, code: 'invalid_access_token' } })
    expect(parseDefaultModelResponse(value)).toEqual({ failure: { status: 502, code: 'invalid_response' } })
    expect(parseDefaultModelResponse({ status_code: 200, data: {} })).toEqual({ failure: { status: 502, code: 'invalid_response' } })
  })

  it('accepts only the three PUT bodies of the contract', () => {
    expect(parseDefaultModelRequest({ mode: 'model', model_id: 3 })).toEqual({ mode: 'model', model_id: 3 })
    expect(parseDefaultModelRequest({ mode: 'last' })).toEqual({ mode: 'last' })
    expect(parseDefaultModelRequest({ mode: null })).toEqual({ mode: null })
    for (const body of [{}, { mode: 'model' }, { mode: 'model', model_id: '3' }, { mode: 'last', model_id: 1 }, { mode: null, extra: 1 }, null]) {
      expect(parseDefaultModelRequest(body)).toBeUndefined()
    }
  })
})

describe('new session model', () => {
  const resolve = (value, last, lastUsable = usable(1, 2, 3), list = models) => resolveDefaultSelection({ state: value, models: list, last, lastUsable })

  it('keeps the previous behavior without server state', () => {
    expect(resolve(undefined, route(2))).toBeUndefined()
  })

  it('uses the employee default, then the company default, ahead of the last model', () => {
    expect(resolve(state({ mode: 'model', model_id: 3 }, { model_id: 1, visible: true }, { source: 'personal', model_id: 3 }), route(2)))
      .toEqual({ source: 'personal', selection: route(3) })
    expect(resolve(state({}, { model_id: 1, visible: true }, { source: 'tenant', model_id: 1 }), route(2)))
      .toEqual({ source: 'tenant', selection: route(1) })
    // The effort chosen last time for the same model is kept.
    expect(resolve(state({}, { model_id: 2, visible: true }, { source: 'tenant', model_id: 2 }), { ...route(2), reasoningEffort: 'high' }).selection)
      .toEqual({ ...route(2), reasoningEffort: 'high' })
  })

  it('follows the last model when the server says last (T10, T18, T30, E7)', () => {
    expect(resolve(state({}, {}, {}), route(2))).toEqual({ source: 'last', selection: route(2) })
    expect(resolve(state({ mode: 'last' }, { model_id: 1, visible: true }, {}), route(2))).toEqual({ source: 'last', selection: route(2) })
    expect(resolve(state({}, { model_id: 1, visible: false }, {}), route(2))).toEqual({ source: 'last', selection: route(2) })
    expect(resolve(state({}, {}, {}), { provider: 'local', model: 'my-key' })).toEqual({ source: 'last', selection: { provider: 'local', model: 'my-key' } })
  })

  it('falls back to the company default only for "use last" without a usable last (T37, E5)', () => {
    expect(resolve(state({ mode: 'last' }, { model_id: 3, visible: true }, {}), route(9), usable(1, 2, 3)))
      .toEqual({ source: 'tenant-fallback', selection: route(3) })
    expect(resolve(state({ mode: 'last' }, { model_id: 3, visible: true }, {}), undefined))
      .toEqual({ source: 'tenant-fallback', selection: route(3) })
  })

  it('uses the first visible model when nothing else applies (T35, T36, E3, E4)', () => {
    expect(resolve(state({}, {}, {}), undefined)).toEqual({ source: 'first', selection: route(1) })
    expect(resolve(state({}, {}, {}), route(9))).toEqual({ source: 'first', selection: route(1) })
    expect(resolve(state({ mode: 'last' }, { model_id: 3, visible: false }, {}), route(9))).toEqual({ source: 'first', selection: route(1) })
    expect(resolve(state({}, {}, {}), { provider: 'gone', model: 'x' })).toEqual({ source: 'first', selection: route(1) })
  })

  it('honors updated visibility before a stale Work catalog when resolving last or first', () => {
    const revoked = state({ mode: 'model', model_id: 1, unavailable: true }, { model_id: 2, visible: false }, {})
    for (const last of [route(1), route(2), undefined]) {
      expect(resolve(revoked, last)).toEqual({ source: 'first', selection: route(3) })
    }
    expect(resolve(revoked, route(1), usable(1, 2), models.slice(0, 2))).toBeUndefined()
    const device = { provider: 'local', model: 'bisheng:1' }
    expect(resolve(revoked, device)).toEqual({ source: 'last', selection: device })
  })

  it('does not trust a server default the local catalog no longer lists', () => {
    expect(resolve(state({ mode: 'model', model_id: 8 }, {}, { source: 'personal', model_id: 8 }), route(2)))
      .toEqual({ source: 'last', selection: route(2) })
  })

  it('tries the company default when the employee default is filtered out of Work (E15)', () => {
    // Visible on the platform (source=personal) but not in the Work list: company A next, not last B.
    const filtered = state({ mode: 'model', model_id: 8 }, { model_id: 1, visible: true }, { source: 'personal', model_id: 8 })
    expect(resolve(filtered, route(2))).toEqual({ source: 'tenant', selection: route(1) })
    expect(resolve(filtered, undefined)).toEqual({ source: 'tenant', selection: route(1) })
    // Company default filtered too: last, then first.
    const both = state({ mode: 'model', model_id: 8 }, { model_id: 9, visible: true }, { source: 'personal', model_id: 8 })
    expect(resolve(both, route(2))).toEqual({ source: 'last', selection: route(2) })
    expect(resolve(both, undefined)).toEqual({ source: 'first', selection: route(1) })
    // Company default filtered while the employee follows it: last, then first.
    expect(resolve(state({}, { model_id: 9, visible: true }, { source: 'tenant', model_id: 9 }), route(2))).toEqual({ source: 'last', selection: route(2) })
  })

  it('leaves selection to the existing logic when no enterprise model is visible (E6)', () => {
    expect(resolve(state({}, {}, {}), route(9), usable(), [])).toBeUndefined()
  })
})

class Defaults extends Service {
  saved = route(2)
  saves = []
  constructor(ctx) { super(ctx, 'agentDefaultModel') }
  currentSelection() { return { ...this.saved } }
  async saveSelection(next) { this.saves.push(next); this.saved = { ...next } }
}

/**
 * Harness stand-ins with the upstream contracts the plugin relies on: sessions append events
 * with a sequence and publish them as `session/event`; `agents.turnBoundaryOf` reports a turn as
 * soon as `turn/start` is recorded, before any request header (agent-loop records turn/start,
 * fixes the model in preStep, prepares asynchronously, and only then writes request/header).
 */
function harnessWorld(runtime) {
  let seq = 0
  let count = 0
  const boundaries = new Map()
  const agents = { turnBoundaryOf: session => boundaries.get(session.header.id) ?? { openTurnStartSeq: null, lastTurn: 0 } }
  runtime.useAgents(agents)
  function newAgent(header = {}, { entry = 'work', log = [], plain } = {}) {
    const id = header.id ?? `session-${++count}`
    // A conversation reopened (or branched) after turns: its turn boundary is past the first turn.
    const turns = log.filter(event => event.type === 'turn/start').length
    if (turns > 0) boundaries.set(id, { openTurnStartSeq: null, lastTurn: turns })
    const append = (type, data) => {
      const event = { seq: ++seq, type, data }
      log.push(event)
      runtime.observeEvent(session, event)
      return event
    }
    const session = {
      header: { id, isSeeded: false, ...header },
      ownEvents: () => log,
      append,
      requestHeader: () => log.findLast(event => event.type === 'request/header')?.data.header
    }
    // The api-session controller passes live getters; Webhook / Headless / fork pass a plain selection.
    const options = entry === 'work' ? { get provider() { return 'p' }, get model() { return 'm' } } : { ...plain ?? { provider: 'deepseek-official', model: 'chosen' } }
    // The real AgentModel: select() records nothing when the selection equals the recorded one.
    const readState = () => log.reduce(modelSelectionProjectionDefinition.apply, modelSelectionProjectionDefinition.init())
    const agent = { session, options, model: new AgentModel(readState, { append: (type, data) => append(type, data) }, options) }
    return {
      id,
      agent,
      log,
      selections: () => log.filter(event => event.type === 'model/selection').map(event => event.data),
      startTurn: () => { boundaries.set(id, { openTurnStartSeq: append('turn/start', { turn: 1 }).seq, lastTurn: 1 }) },
      /**
       * A turn as the agent loop runs it: turn/start, the request header with the model it fixed
       * (logged before the adapter checks the login), then assistant/message once the model
       * answered, or only assistant/attempt when the request failed (for example an expired login).
       */
      send: ({ fails = false } = {}) => {
        const turn = (boundaries.get(id)?.lastTurn ?? 0) + 1
        boundaries.set(id, { openTurnStartSeq: append('turn/start', { turn }).seq, lastTurn: turn })
        const { provider, model } = agent.model.current()
        append('request/header', { header: { config: { provider, model } }, reason: 'change' })
        if (fails) append('assistant/attempt', { turn, step: 1, stream: {} })
        else append('assistant/message', { turn, step: 1, message: { role: 'assistant', content: [], source: { provider, model } }, stream: {} })
        append('turn/end', { turn })
        boundaries.set(id, { openTurnStartSeq: null, lastTurn: turn })
      },
      pick: selection => agent.model.select(selection)
    }
  }
  return { newAgent, seqAfter: value => { seq = Math.max(seq, value) } }
}

async function harness(options = {}) {
  const directory = options.directory ?? await mkdtemp(join(tmpdir(), 'enterprise-default-model-'))
  if (!options.directory) cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const storePath = join(directory, 'enterprise-default-model.json')
  const runtime = createEnterpriseDefaultModel({ storePath, enterpriseOnly: options.enterpriseOnly, warn: vi.fn(), checkTimeoutMs: options.checkTimeoutMs, isModelInCatalog: options.isModelInCatalog })
  const root = new Context()
  await root.plugin(Defaults)
  let detach
  let defaults
  // The enterprise plugin only reads the service, through the real cordis service proxy.
  await root.plugin({ inject: ['agentDefaultModel'], apply(ctx) { defaults = ctx.agentDefaultModel; detach = runtime.useLastModel(ctx.agentDefaultModel) } })
  const world = harnessWorld(runtime)
  // Like the Harness: the agent/created listener's promise is awaited before input is taken.
  const open = async (created, source = 'startup') => {
    await runtime.observeSession({ agent: created.agent, source })
    await runtime.settled()
  }
  const ingest = async value => {
    runtime.ingest(value)
    await runtime.settled()
  }
  return { runtime, defaults, storePath, directory, detach: () => detach(), ...world, open, ingest }
}

// Hosts mark a server that declares the capability, with or without this account's state.
const account = (user, value, extra = {}) => ({
  connected: true, phase: 'connected', modelsAvailable: true, models, base: 'https://bisheng.example', user: { id: user }, tenant: { id: 't' }, defaultModel: value,
  ...(value === undefined ? {} : { defaultModelSupported: true }), ...extra
})

const TENANT = state({}, { model_id: 1, visible: true }, { source: 'tenant', model_id: 1 })
const PERSONAL = state({ mode: 'model', model_id: 3 }, { model_id: 1, visible: true }, { source: 'personal', model_id: 3 })

describe('new Work sessions (agent/created)', () => {
  it('records the employee or company default on a blank Work conversation, never as "last used"', async () => {
    const h = await harness()
    await h.ingest(account('alice', TENANT))
    const created = h.newAgent()
    await h.open(created)
    expect(created.selections()).toEqual([route(1)])
    await h.ingest(account('alice', PERSONAL))
    const personal = h.newAgent()
    await h.open(personal)
    expect(personal.selections()).toEqual([route(3)])
    expect(h.defaults.saves).toEqual([])
    expect(h.defaults.currentSelection()).toEqual(route(2))
  })

  it.each([
    ['a fork', { isSeeded: true }, 'work', 'startup'],
    ['a subagent', { origin: 'subagent' }, 'work', 'startup'],
    ['a side conversation', { origin: 'side' }, 'work', 'startup'],
    ['the repair agent', { agentPreset: 'desktop-repair' }, 'work', 'startup'],
    ['a Webhook session with its own model', { id: 'webhook-1' }, 'explicit', 'startup'],
    ['a Headless session', {}, 'explicit', 'startup'],
    ['a compaction', {}, 'work', 'compact']
  ])('leaves %s untouched', async (_name, header, entry, source) => {
    const h = await harness()
    await h.ingest(account('alice', TENANT))
    const created = h.newAgent(header, { entry })
    await h.open(created, source)
    expect(created.selections()).toEqual([])
  })

  it('stops at turn/start, before the first request header exists (P1-4)', async () => {
    const h = await harness()
    await h.ingest(account('alice', TENANT))
    const created = h.newAgent()
    await h.open(created)
    created.startTurn()
    // A default change during the turn's asynchronous preparation must not add a selection.
    await h.ingest(account('alice', PERSONAL))
    expect(created.selections()).toEqual([route(1)])
    // A reopened session whose first turn already started is not adopted either.
    const started = h.newAgent()
    started.startTurn()
    await h.open(started, 'resume')
    expect(started.selections()).toEqual([])
  })

  it('releases a session once the employee picks a model in it', async () => {
    const h = await harness()
    await h.ingest(account('alice', TENANT))
    const created = h.newAgent()
    await h.open(created)
    created.pick(route(2))
    await h.ingest(account('alice', PERSONAL))
    expect(created.selections()).toEqual([route(1), route(2)])
  })

  it.each(['direct', 'logout'])('keeps delayed Work saves with their originating account across a %s switch', async mode => {
    const h = await harness()
    await h.ingest(account('alice', TENANT))
    const previous = h.newAgent()
    await h.open(previous)
    const high = { ...route(3), reasoningEffort: 'high' }
    const queued = [high, route(2), high]
    for (const value of queued) previous.pick(value)
    h.runtime.forgetSession(previous)
    if (mode === 'logout') await h.ingest({ connected: false, phase: 'idle', modelsAvailable: false, models: [] })
    const bob = account('bob', state({ mode: 'last' }, TENANT.tenant, {}))
    await h.ingest(bob)
    const blank = h.newAgent()
    await h.open(blank)
    for (const value of queued) {
      await h.defaults.saveSelection(value)
      expect(h.runtime.view().selection).toEqual(route(1))
      h.runtime.lastModelChanged()
      expect(blank.agent.model.current()).toEqual(route(1))
      expect(h.runtime.view().selection).toEqual(route(1))
    }
    const next = h.newAgent()
    await h.open(next)
    next.send()
    expect(next.agent.session.requestHeader().config).toEqual(route(1))
    const restarted = await harness({ directory: h.directory })
    await restarted.defaults.saveSelection(high)
    await restarted.ingest(bob)
    expect(restarted.runtime.resolve(high)).toEqual({ source: 'tenant-fallback', selection: route(1) })
    const own = restarted.newAgent()
    await restarted.open(own)
    own.pick(high)
    await restarted.defaults.saveSelection(high)
    restarted.runtime.lastModelChanged()
    expect(restarted.runtime.resolve(high)).toEqual({ source: 'last', selection: high })
  })

  it('preserves the new account’s explicit effort even when the previous effort is saved first', async () => {
    const h = await harness()
    await h.ingest(account('alice', TENANT))
    const alice = h.newAgent()
    await h.open(alice)
    const high = { ...route(3), reasoningEffort: 'high' }
    alice.pick(high)
    await h.ingest(account('bob', state({ mode: 'last' }, TENANT.tenant, {})))
    const bob = h.newAgent()
    await h.open(bob)
    bob.pick(route(3))
    await h.defaults.saveSelection(high)
    h.runtime.lastModelChanged()
    expect(h.runtime.view().selection).toEqual(route(1))
    expect(bob.agent.model.current()).toEqual(route(3))
    await h.defaults.saveSelection(route(3))
    h.runtime.lastModelChanged()
    expect(h.runtime.resolve(h.defaults.currentSelection())).toEqual({ source: 'last', selection: route(3) })
  })

  it('retains an explicit /model repeat pick when only the resulting profile change is observable', async () => {
    const h = await harness()
    await h.ingest(account('alice', TENANT))
    const blank = h.newAgent()
    await h.open(blank)
    blank.pick(route(1))
    expect(blank.selections()).toHaveLength(1)
    await h.defaults.saveSelection(route(1))
    h.runtime.lastModelChanged()
    await h.ingest(account('alice', PERSONAL))
    blank.send()
    expect(blank.agent.session.requestHeader().config).toEqual(route(1))
  })

  it('keeps a repeated device choice on the intended blank when the company default changes', async () => {
    const h = await harness({ isModelInCatalog: async () => true })
    const login = { connectionKey: 'active', defaultModelEpoch: 9 }
    const device = { provider: 'local', model: 'device', reasoningEffort: 'high' }
    await h.ingest(account('alice', TENANT, login))
    const chosen = h.newAgent(), other = h.newAgent()
    await h.open(chosen)
    await h.open(other)
    await h.defaults.saveSelection(device)
    h.runtime.lastModelChanged()
    await h.ingest(account('alice', state({ mode: 'last' }, {}, {}), login))
    await h.runtime.prepareView()
    expect(chosen.agent.model.current()).toEqual(device)
    chosen.pick(device)
    expect(h.runtime.reselected({ sessionId: chosen.id, selection: device, connectionKey: login.connectionKey, epoch: 9 })).toBe(true)
    await h.ingest(account('alice', PERSONAL, login))
    expect(chosen.agent.model.current()).toEqual(device)
    expect(other.agent.model.current()).toEqual(route(3))
  })

  it('updates the last model and its effort only on a reusable, auto-selected blank', async () => {
    const h = await harness()
    await h.ingest(account('alice', TENANT))
    const blank = h.newAgent(), manual = h.newAgent(), started = h.newAgent()
    for (const session of [blank, manual, started]) await h.open(session)
    manual.pick(route(2))
    started.startTurn()
    await h.ingest(account('alice', state({ mode: 'last' }, {}, {})))
    expect(blank.agent.model.current()).toMatchObject(route(2))

    for (const next of [route(3), { ...route(3), reasoningEffort: 'high' }, route(3)]) {
      await h.defaults.saveSelection(next)
      h.runtime.lastModelChanged()
      expect(blank.agent.model.current()).toEqual(next)
    }
    expect(manual.selections()).toEqual([route(1), route(2)])
    expect(started.selections()).toEqual([route(1)])
  })

  it.each([
    ['personal', state({ mode: 'model', model_id: 2 }, {}, { source: 'personal', model_id: 2 })],
    ['company', state({}, { model_id: 2, visible: true }, { source: 'tenant', model_id: 2 })],
    ['first visible', state({ mode: 'last' }, {}, {})],
    ['awaiting the setting', undefined]
  ])('does not copy the last account’s effort onto the %s model with the same id', async (_source, setting) => {
    const h = await harness()
    const previous = { ...route(2), reasoningEffort: 'high' }
    await h.ingest(account('alice', TENANT))
    await h.defaults.saveSelection(previous)
    const next = { id: 'bisheng:2', capabilities: { vision: false }, reasoning: { efforts: [{ id: 'low' }], defaultEffort: 'low' } }
    await h.ingest(account('bob', setting, { base: 'https://other.example', models: [next], defaultModelSupported: true }))
    const blank = h.newAgent()
    await h.open(blank)
    expect(blank.agent.model.current()).toEqual(route(2))
    const request = { ...blank.agent.model.current(), messages: [] }
    expect(serializeEnterpriseRequest(request, next).reasoning_effort).toBe('low')
    expect(serializeResponsesRequest(request, next).reasoning.effort).toBe('low')
    expect(h.defaults.currentSelection()).toEqual(previous)
  })

  it.each(['personal', 'last', 'awaiting'])('keeps the previous login’s effort out of later sessions after a successful %s turn', async mode => {
    const h = await harness()
    const high = { ...route(2), reasoningEffort: 'high' }
    await h.ingest(account('alice', TENANT))
    await h.defaults.saveSelection(high)
    const model = { id: 'bisheng:2', capabilities: {}, reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' } }
    const personal = state({ mode: 'model', model_id: 2 }, {}, { source: 'personal', model_id: 2 })
    const setting = mode === 'awaiting' ? undefined : mode === 'last' ? state({ mode: 'last' }, {}, {}) : personal
    const bob = account('bob', setting, { base: 'https://other.example', models: [model], defaultModelSupported: true })
    await h.ingest(bob)
    const first = h.newAgent()
    await h.open(first)
    expect(first.agent.model.current()).toEqual(route(2))
    first.send()

    const next = h.newAgent()
    await h.open(next)
    const request = { ...next.agent.model.current(), messages: [] }
    expect(next.agent.model.current()).toEqual(route(2))
    expect(serializeEnterpriseRequest(request, model).reasoning_effort).toBe('low')
    expect(serializeResponsesRequest(request, model).reasoning.effort).toBe('low')
    expect(h.defaults.currentSelection()).toEqual(high)

    const restarted = await harness({ directory: h.directory })
    await restarted.defaults.saveSelection(high)
    await restarted.ingest({ ...bob, defaultModel: personal })
    expect(restarted.runtime.resolve(high).selection).toEqual(route(2))
    const manual = restarted.newAgent()
    await restarted.open(manual)
    manual.pick(high)
    expect(restarted.runtime.resolve(high).selection).toEqual(high)
  })

  it('drops a withdrawn effort on a reused blank and a new session following last', async () => {
    const h = await harness()
    const high = { ...route(2), reasoningEffort: 'high' }
    await h.defaults.saveSelection(high)
    const choice = state({ mode: 'model', model_id: 2 }, {}, { source: 'personal', model_id: 2 })
    await h.ingest(account('alice', choice))
    const live = h.newAgent()
    await h.open(live)
    expect(live.agent.model.current()).toEqual(high)
    const withoutEffort = models.map(({ id }) => ({ id }))
    await h.ingest(account('alice', choice, { models: withoutEffort }))
    expect(live.agent.model.current()).toEqual(route(2))
    await h.ingest(account('alice', state({ mode: 'last' }, {}, {}), { models: withoutEffort }))
    const fresh = h.newAgent()
    await h.open(fresh)
    expect(fresh.agent.model.current()).toEqual(route(2))
    expect(h.defaults.currentSelection()).toEqual(high)
  })

  it('applies to a blank session opened before sign-in and to live sessions adopted at start', async () => {
    const h = await harness()
    const early = h.newAgent()
    await h.open(early)
    expect(early.selections()).toEqual([])
    await h.ingest(account('alice', TENANT))
    expect(early.selections()).toEqual([route(1)])
    const live = h.newAgent()
    await h.runtime.adoptSessions([live.agent])
    await h.runtime.settled()
    expect(live.selections()).toEqual([route(1)])
  })

  it('tells its own recorded picks apart from the employee\'s after a restart (P1-5)', async () => {
    const first = await harness()
    await first.ingest(account('alice', TENANT))
    const ours = first.newAgent({ id: 'ours' })
    const theirs = first.newAgent({ id: 'theirs' })
    await first.open(ours)
    await first.open(theirs)
    theirs.pick(route(2))
    // Restart: same store, same persisted session logs, a new plugin instance.
    const second = await harness({ directory: first.directory })
    second.seqAfter(100)
    const reopenedOurs = second.newAgent({ id: 'ours' }, { log: [...ours.log] })
    const reopenedTheirs = second.newAgent({ id: 'theirs' }, { log: [...theirs.log] })
    await second.ingest(account('alice', PERSONAL))
    await second.open(reopenedOurs, 'resume')
    await second.open(reopenedTheirs, 'resume')
    expect(reopenedOurs.selections()).toEqual([route(1), route(3)])
    expect(reopenedTheirs.selections()).toEqual([route(1), route(2)])
  })

  it('moves a managed blank session back to "last" after sign-out (P1-5)', async () => {
    const h = await harness()
    await h.ingest(account('alice', TENANT))
    const created = h.newAgent()
    await h.open(created)
    await h.ingest({ connected: false, phase: 'idle', models: [], modelsAvailable: false, revision: 9 })
    expect(created.selections()).toEqual([route(1), route(2)])
  })

  it.each([
    ['a failed read (degraded)', { phase: 'degraded', modelsAvailable: false, models: [] }],
    ['a reply without default_model', { defaultModelSupported: true }]
  ])('leaves the same account\'s blank sessions alone after %s', async (_name, extra) => {
    const h = await harness()
    await h.ingest(account('alice', TENANT))
    const created = h.newAgent()
    await h.open(created)
    await h.ingest(account('alice', undefined, extra))
    expect(created.selections()).toEqual([route(1)])
  })

  it('records the fallback when "last" is unusable (T35, T36, T37)', async () => {
    const h = await harness()
    await h.defaults.saveSelection(route(9))
    await h.ingest(account('alice', state({ mode: 'last' }, { model_id: 3, visible: true }, {})))
    const created = h.newAgent()
    await h.open(created)
    expect(created.selections()).toEqual([route(3)])
  })

  it('judges a device "last" model by the real catalog (E7, T35)', async () => {
    // Upstream registers deepseek-official without a key, with an empty catalog.
    const unkeyed = await harness({ isModelInCatalog: async () => false })
    await unkeyed.defaults.saveSelection({ provider: 'deepseek-official', model: 'deepseek-flash' })
    await unkeyed.ingest(account('alice', state({}, {}, {})))
    const fresh = unkeyed.newAgent()
    await unkeyed.open(fresh)
    expect(fresh.selections()).toEqual([route(1)])
    const keyed = await harness({ isModelInCatalog: async (provider, model) => provider === 'local' && model === 'mine' })
    await keyed.defaults.saveSelection({ provider: 'local', model: 'mine' })
    await keyed.ingest(account('alice', state({}, {}, {})))
    const own = keyed.newAgent()
    await keyed.open(own)
    expect(own.selections()).toEqual([])
  })

  it('keeps the fallback ready for the first turn while an unavailable device model is rechecked', async () => {
    let resolveCheck
    const check = vi.fn().mockResolvedValueOnce(false).mockImplementation(() => new Promise(resolve => { resolveCheck = resolve }))
    const h = await harness({ isModelInCatalog: check, checkTimeoutMs: 20 })
    const local = { provider: 'local', model: 'removed' }
    await h.defaults.saveSelection(local)
    await h.ingest(account('alice', state({}, {}, {})))
    const live = h.newAgent()
    await h.open(live)
    expect(live.selections()).toEqual([route(1)])
    h.runtime.catalogChanged()
    h.runtime.catalogChanged()
    expect(live.selections()).toEqual([route(1)])
    live.send()
    const next = h.newAgent()
    await h.open(next)
    expect(next.selections()).toEqual([route(1)])
    expect(h.runtime.view().selection).toEqual(route(1))
    resolveCheck(true)
    await delayFor(0)
    expect(next.selections().at(-1)).toEqual(local)
    expect(live.selections()).toEqual([route(1)])
    expect(h.runtime.view().selection).toEqual(local)
  })

  it('retries a stuck device lookup on the next new session and keeps started sessions intact', async () => {
    const check = vi.fn().mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue(false)
    const h = await harness({ isModelInCatalog: check, checkTimeoutMs: 20 })
    await h.defaults.saveSelection({ provider: 'local', model: 'mine' })
    await h.ingest(account('alice', state({}, {}, {})))
    const first = h.newAgent()
    await h.open(first)
    expect(first.selections()).toEqual([])
    first.startTurn()
    const next = h.newAgent()
    await h.open(next)
    expect(check).toHaveBeenCalledTimes(2)
    expect(next.selections()).toEqual([route(1)])
    expect(first.selections()).toEqual([])
  })

  it('shares a live device lookup but can retry again after consecutive timeouts', async () => {
    const stuck = () => new Promise(() => {})
    const check = vi.fn().mockImplementationOnce(stuck).mockImplementationOnce(stuck).mockResolvedValue(false)
    const h = await harness({ isModelInCatalog: check, checkTimeoutMs: 20 })
    await h.defaults.saveSelection({ provider: 'local', model: 'mine' })
    await h.ingest(account('alice', state({}, {}, {})))
    await Promise.all([h.open(h.newAgent()), h.open(h.newAgent())])
    expect(check).toHaveBeenCalledTimes(1)
    await h.open(h.newAgent())
    const next = h.newAgent()
    await h.open(next)
    expect(check).toHaveBeenCalledTimes(3)
    expect(next.selections()).toEqual([route(1)])
  })

  it('throttles state reads and caps outstanding lookups even across catalog invalidation', async () => {
    const answers = []
    const check = vi.fn(() => new Promise(resolve => answers.push(resolve)))
    const h = await harness({ isModelInCatalog: check, checkTimeoutMs: 20 })
    await h.defaults.saveSelection({ provider: 'local', model: 'mine' })
    await h.ingest(account('alice', state({}, {}, {})))
    vi.useFakeTimers()
    cleanups.push(() => vi.useRealTimers())
    const first = h.runtime.prepareView()
    await vi.advanceTimersByTimeAsync(20)
    await first
    for (let i = 0; i < 10; i++) await h.runtime.prepareView()
    expect(check).toHaveBeenCalledTimes(1)
    const blank = h.newAgent()
    const opening = h.open(blank)
    await vi.advanceTimersByTimeAsync(20)
    await opening
    expect(check).toHaveBeenCalledTimes(2)
    for (let i = 0; i < 10; i++) {
      h.runtime.catalogChanged()
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(check).toHaveBeenCalledTimes(3)
    answers[0](true)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.runtime.view().pending).toBe(true)
    const retry = h.runtime.prepareView()
    await vi.advanceTimersByTimeAsync(0)
    expect(check).toHaveBeenCalledTimes(4)
    answers[3](false)
    await retry
    expect(blank.selections()).toEqual([route(1)])
  })

  it('backs off a rejected recheck without persisting the missing fallback and recovers on demand', async () => {
    const check = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(true)
    const h = await harness({ isModelInCatalog: check, checkTimeoutMs: 20 })
    const local = { provider: 'local', model: 'mine' }
    await h.defaults.saveSelection(local)
    await h.ingest(account('alice', state({}, {}, {})))
    const blank = h.newAgent()
    await h.open(blank)
    expect(blank.selections()).toEqual([route(1)])
    vi.useFakeTimers()
    cleanups.push(() => vi.useRealTimers())
    h.runtime.catalogChanged()
    await vi.advanceTimersByTimeAsync(0)
    expect(blank.selections().at(-1)).toEqual(local)
    expect(h.runtime.view().pending).toBe(true)
    await h.open(h.newAgent())
    await h.runtime.prepareView()
    expect(check).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(20)
    await h.runtime.prepareView()
    expect(check).toHaveBeenCalledTimes(3)
    expect(h.runtime.view().selection).toEqual(local)
  })

  it('ignores a late device reply once a newer check owns the route', async () => {
    const answers = []
    const check = vi.fn(() => new Promise(resolve => answers.push(resolve)))
    const h = await harness({ isModelInCatalog: check, checkTimeoutMs: 20 })
    await h.defaults.saveSelection({ provider: 'local', model: 'mine' })
    await h.ingest(account('alice', state({}, {}, {})))
    vi.useFakeTimers()
    cleanups.push(() => vi.useRealTimers())
    const first = h.newAgent()
    const initial = h.open(first)
    await vi.advanceTimersByTimeAsync(20)
    await initial
    const second = h.newAgent()
    const opening = h.open(second)
    await vi.advanceTimersByTimeAsync(0)
    expect(check).toHaveBeenCalledTimes(2)
    answers[0](false)
    await vi.advanceTimersByTimeAsync(0)
    const third = h.newAgent()
    const concurrent = h.open(third)
    answers[1](true)
    await Promise.all([opening, concurrent])
    expect(check).toHaveBeenCalledTimes(2)
    expect([first, second, third].map(session => session.selections())).toEqual([[], [], []])
    expect(h.runtime.view().selection).toEqual({ provider: 'local', model: 'mine' })
  })

  it('keeps the retry result and a manual pick when the original lookup returns last', async () => {
    let release
    const check = vi.fn().mockImplementationOnce(() => new Promise(resolve => { release = resolve })).mockResolvedValue(false)
    const h = await harness({ isModelInCatalog: check, checkTimeoutMs: 20 })
    await h.defaults.saveSelection({ provider: 'local', model: 'mine' })
    await h.ingest(account('alice', state({}, {}, {})))
    const first = h.newAgent()
    await h.open(first)
    first.pick(route(3))
    const second = h.newAgent()
    await h.open(second)
    expect(second.selections()).toEqual([route(1)])
    release(true)
    await delayFor(0)
    const third = h.newAgent()
    await h.open(third)
    expect(check).toHaveBeenCalledTimes(2)
    expect(first.selections()).toEqual([route(3)])
    expect(second.selections()).toEqual([route(1)])
    expect(third.selections()).toEqual([route(1)])
  })

  it('leaves the session to upstream when the catalog does not answer in time, even if sent at once (P1-4)', async () => {
    let answer
    const h = await harness({ isModelInCatalog: () => new Promise(resolve => { answer = resolve }), checkTimeoutMs: 30 })
    await h.defaults.saveSelection({ provider: 'local', model: 'mine' })
    await h.ingest(account('alice', state({}, {}, {})))
    const created = h.newAgent()
    const started = Date.now()
    await h.runtime.observeSession({ agent: created.agent, source: 'startup' })
    expect(Date.now() - started).toBeLessThan(500)
    expect(created.selections()).toEqual([])
    // The employee sends right away; a late "unavailable" must not touch the started session.
    created.startTurn()
    answer(false)
    await delayFor(10)
    await h.runtime.settled()
    expect(created.selections()).toEqual([])
  })

  it('does not carry an enterprise model to the next account after sign-out (T64, E12)', async () => {
    const h = await harness()
    await h.ingest(account('alice', state({}, {}, {})))
    await h.ingest({ connected: false, phase: 'idle', models: [], modelsAvailable: false })
    expect(JSON.parse(await readFile(h.storePath, 'utf8'))).toMatchObject({ clearedSelection: route(2) })
    await h.ingest(account('bob', state({}, {}, {})))
    const after = h.newAgent()
    await h.open(after)
    expect(after.selections()).toEqual([route(1)])
    // The marker survives a restart.
    const restarted = createEnterpriseDefaultModel({ storePath: h.storePath, warn: vi.fn() })
    restarted.ingest(account('bob', state({}, {}, {})))
    expect(restarted.resolve(route(2))).toEqual({ source: 'first', selection: route(1) })
  })

  it('moves its own blank-session picks back to "last" once the capability is withdrawn (P2-3)', async () => {
    const h = await harness()
    await h.ingest(account('alice', TENANT))
    const created = h.newAgent()
    await h.open(created)
    const picked = h.newAgent()
    await h.open(picked)
    picked.pick(route(3))
    // Same account, valid catalog, the server no longer declares default_model.
    await h.ingest(account('alice', undefined))
    expect(created.selections()).toEqual([route(1), route(2)])
    // The employee's own pick stays.
    expect(picked.selections()).toEqual([route(1), route(3)])
  })

  it('moves a restored blank session back to "last" when the capability went away meanwhile (round 7 P2-2)', async () => {
    const first = await harness()
    await first.ingest(account('alice', TENANT))
    const ours = first.newAgent({ id: 'ours' })
    const theirs = first.newAgent({ id: 'theirs' })
    await first.open(ours)
    await first.open(theirs)
    theirs.pick(route(3))
    // Restart; the server no longer declares default_model, the account state arrives first.
    const second = await harness({ directory: first.directory })
    second.seqAfter(100)
    await second.ingest(account('alice', undefined))
    const reopenedOurs = second.newAgent({ id: 'ours' }, { log: [...ours.log] })
    const reopenedTheirs = second.newAgent({ id: 'theirs' }, { log: [...theirs.log] })
    await second.open(reopenedOurs, 'resume')
    await second.open(reopenedTheirs, 'resume')
    expect(reopenedOurs.selections()).toEqual([route(1), route(2)])
    expect(reopenedTheirs.selections()).toEqual([route(1), route(3)])
  })

  it('does not keep an earlier enterprise default when the device catalog times out on a restored session (round 7 P2-3)', async () => {
    const mine = { provider: 'local', model: 'mine' }
    const first = await harness({ isModelInCatalog: async () => true })
    await first.defaults.saveSelection(mine)
    await first.ingest(account('alice', TENANT))
    const ours = first.newAgent({ id: 'ours' })
    await first.open(ours)
    expect(ours.selections()).toEqual([route(1)])
    // Restart after the company default was removed; the device catalog does not answer in time.
    const second = await harness({ directory: first.directory, isModelInCatalog: () => new Promise(() => {}), checkTimeoutMs: 20 })
    second.seqAfter(100)
    await second.defaults.saveSelection(mine)
    await second.ingest(account('alice', state({}, { model_id: 1, visible: false }, {})))
    const reopened = second.newAgent({ id: 'ours' }, { log: [...ours.log] })
    await second.open(reopened, 'resume')
    expect(reopened.selections()).toEqual([route(1), mine])
  })

  it('moves its own blank-session picks back to "last" when every enterprise model is withdrawn (round 7 P2-4)', async () => {
    const mine = { provider: 'local', model: 'mine' }
    const h = await harness({ isModelInCatalog: async () => true })
    await h.defaults.saveSelection(mine)
    await h.ingest(account('alice', TENANT))
    const created = h.newAgent()
    await h.open(created)
    expect(created.selections()).toEqual([route(1)])
    // The catalog read succeeds with no enterprise model left (permission or credit policy).
    await h.ingest(account('alice', TENANT, { models: [], modelsAvailable: false }))
    expect(created.selections()).toEqual([route(1), mine])
    // A failed read is not the same thing: sessions are left alone.
    const other = await harness({ isModelInCatalog: async () => true })
    await other.defaults.saveSelection(mine)
    await other.ingest(account('alice', TENANT))
    const kept = other.newAgent()
    await other.open(kept)
    await other.ingest(account('alice', TENANT, { phase: 'degraded', models: [], modelsAvailable: false }))
    expect(kept.selections()).toEqual([route(1)])
  })

  it('asks the device catalog again after the employee picked that model in Work (round 8 P2-4)', async () => {
    const mine = { provider: 'local', model: 'mine' }
    let available = false
    const h = await harness({ isModelInCatalog: async () => available })
    await h.defaults.saveSelection(mine)
    await h.ingest(account('alice', state({ mode: 'last' }, {}, {})))
    const before = h.newAgent()
    await h.open(before)
    expect(before.selections()).toEqual([route(1)])
    // The credentials are back; the employee picks the model in Work (upstream saves "last").
    available = true
    before.pick(mine)
    await h.defaults.saveSelection(mine)
    const after = h.newAgent()
    await h.open(after)
    expect(after.selections()).toEqual([])
  })

  it('never rewrites an employee pick against an older server, across sign-out and back (round 8 P2-5)', async () => {
    const mine = { provider: 'local', model: 'mine' }
    const h = await harness()
    await h.ingest(account('alice', undefined))
    const a = h.newAgent()
    await h.open(a)
    a.pick(mine)
    const b = h.newAgent()
    await h.open(b)
    b.pick(route(3))
    await h.defaults.saveSelection(route(3))
    await h.ingest({ connected: false, phase: 'idle', models: [], modelsAvailable: false, revision: 5 })
    await h.ingest({ ...account('alice', undefined), revision: 6 })
    expect(a.selections()).toEqual([mine])
    expect(b.selections()).toEqual([route(3)])
  })

  it('does not carry the previous account\'s model while the next account\'s state has not arrived (P2-4)', async () => {
    const h = await harness()
    await h.ingest(account('alice', state({}, {}, {})))
    await h.ingest({ connected: false, phase: 'idle', models: [], modelsAvailable: false })
    // Bob's first catalog reply lacks default_model although the server declares it.
    await h.ingest(account('bob', undefined, { defaultModelSupported: true }))
    const created = h.newAgent()
    await h.open(created)
    expect(created.selections()).toEqual([route(1)])
    expect(JSON.parse(await readFile(h.storePath, 'utf8'))).not.toHaveProperty('notice')
    // Bob's state arrives: the session follows it.
    await h.ingest(account('bob', PERSONAL))
    expect(created.selections()).toEqual([route(1), route(3)])
    // An older server keeps today's behavior.
    const legacy = await harness()
    await legacy.ingest(account('alice', undefined))
    await legacy.ingest({ connected: false, phase: 'idle', models: [], modelsAvailable: false })
    await legacy.ingest(account('bob', undefined))
    const untouched = legacy.newAgent()
    await legacy.open(untouched)
    expect(untouched.selections()).toEqual([])
  })

  it('lifts the sign-out marker when the new account picks that model in a branched conversation (round 9 P1-1)', async () => {
    const h = await harness()
    await h.ingest(account('alice', state({}, {}, {})))
    await h.ingest({ connected: false, phase: 'idle', models: [], modelsAvailable: false })
    await h.ingest(account('bob', state({ mode: 'last' }, {}, {})))
    // Bob forks a finished conversation (plain agentOptions, isSeeded) and picks 3, then 2 there.
    const fork = h.newAgent({ isSeeded: true }, { entry: 'fork' })
    await h.open(fork)
    fork.pick(route(3))
    fork.pick(route(2))
    await h.defaults.saveSelection(route(2))
    // The plugin never writes the branch itself.
    expect(fork.selections()).toEqual([route(3), route(2)])
    const next = h.newAgent()
    await h.open(next)
    expect(next.selections()).toEqual([])
    expect(h.runtime.resolve(h.defaults.currentSelection())).toEqual({ source: 'last', selection: route(2) })
  })

  describe('a model the next account really uses in Work lifts the sign-out marker (round 10 P1-1)', () => {
    /** Alice used 2 and signed out; Bob is signed in with "不设置". */
    async function bob() {
      const h = await harness()
      await h.ingest(account('alice', state({}, {}, {})))
      await h.ingest({ connected: false, phase: 'idle', models: [], modelsAvailable: false })
      await h.ingest(account('bob', state({ mode: 'last' }, {}, {})))
      return h
    }
    // A finished conversation that ran on 2 (its log carries the turn and request header).
    const finishedOn2 = () => [{ seq: 1, type: 'turn/start', data: { turn: 1 } }, { seq: 2, type: 'request/header', data: { header: { config: route(2) }, reason: 'initial' } }]
    /** `/model` as SessionCommandController.selectModel runs it: AgentModel.select, then saveSelection. */
    const slashModel = async (h, created, selection) => {
      created.agent.model.select(selection)
      await h.defaults.saveSelection(selection)
    }
    const nextSessionIsLeftToLast = async h => {
      const next = h.newAgent()
      await h.open(next)
      expect(next.selections()).toEqual([])
      expect(h.runtime.resolve(h.defaults.currentSelection())).toEqual({ source: 'last', selection: route(2) })
    }

    it('updates a reusable blank when a successful turn makes the previous model usable again', async () => {
      const h = await bob()
      h.seqAfter(10)
      const blank = h.newAgent()
      await h.open(blank)
      expect(blank.agent.model.current()).toEqual(route(1))
      const existing = h.newAgent({}, { log: finishedOn2() })
      await h.open(existing, 'resume')
      await slashModel(h, existing, route(2))
      existing.send({ fails: true })
      expect(blank.agent.model.current()).toEqual(route(1))
      existing.send()
      expect(h.runtime.view().selection).toEqual(route(2))
      blank.send()
      expect(blank.agent.session.requestHeader().config).toEqual(route(2))
    })

    it.each([
      ['a reopened finished conversation', {}, 'work', 'resume'],
      ['a fork', { isSeeded: true }, 'fork', 'startup'],
      ['a side conversation', { isSeeded: true, origin: 'side' }, 'fork', 'startup']
    ])('re-selecting the current model with /model in %s, then sending', async (_name, header, entry, source) => {
      const h = await bob()
      h.seqAfter(10)
      const created = h.newAgent(header, { entry, log: finishedOn2() })
      await h.open(created, source)
      await slashModel(h, created, route(2))
      // The real AgentModel records nothing for an unchanged selection.
      expect(created.selections()).toEqual([])
      created.send()
      await nextSessionIsLeftToLast(h)
    })

    // Round 11: one rule whatever the model's origin; only the entry decides.
    const marker = async h => JSON.parse(await readFile(h.storePath, 'utf8')).clearedSelection
    async function bobWithDefault2() {
      const h = await harness()
      await h.ingest(account('alice', state({}, {}, {})))
      await h.ingest({ connected: false, phase: 'idle', models: [], modelsAvailable: false })
      await h.ingest(account('bob', state({ mode: 'model', model_id: 2 }, {}, { source: 'personal', model_id: 2 })))
      return h
    }

    it('a turn on the model the plugin recorded, re-selected with /model or not', async () => {
      for (const reselect of [true, false]) {
        const h = await bobWithDefault2()
        const created = h.newAgent()
        await h.open(created)
        expect(created.selections()).toEqual([route(2)])
        if (reselect) await slashModel(h, created, route(2))
        expect(created.selections()).toEqual([route(2)])
        expect(await marker(h)).toEqual(route(2))
        created.send()
        expect(await marker(h)).toBeUndefined()
      }
    })

    it('a turn that only follows "last" (a fresh fork with plain options)', async () => {
      const h = await bob()
      const fork = h.newAgent({ isSeeded: true }, { entry: 'fork', plain: route(2) })
      await h.open(fork)
      fork.send()
      expect(await marker(h)).toBeUndefined()
    })

    it.each([
      ['a repair session', { agentPreset: 'desktop-repair' }, 'work', 'startup'],
      ['a subagent', { isSeeded: true, origin: 'subagent' }, 'fork', 'startup'],
      ['a Headless resume of a branch (--session-id)', { isSeeded: true }, 'fork', 'resume'],
      ['a Webhook / Headless session', {}, 'plain', 'startup']
    ])('but not a turn in %s', async (_name, header, entry, source) => {
      const h = await bob()
      h.seqAfter(10)
      // Each one runs on 2, recorded in its history as well.
      const created = h.newAgent(header, { entry, plain: route(2), log: finishedOn2() })
      await h.open(created, source)
      created.send()
      expect(await marker(h)).toEqual(route(2))
    })

    it.each([
      ['re-authorization is required', { connected: false, phase: 'reauthRequired', modelsAvailable: false }],
      ['a sign-in is authorizing', { connected: false, phase: 'authorizing', modelsAvailable: false }]
    ])('nor by a turn sent while %s (round 12 P1-1)', async (_name, unusable) => {
      const h = await bob()
      // Bob's login stops being usable; a turn is still attempted on 2 in a fork.
      await h.ingest({ ...account('bob', state({ mode: 'last' }, {}, {})), ...unusable, revision: 10 })
      const fork = h.newAgent({ isSeeded: true }, { entry: 'fork', plain: route(2) })
      await h.open(fork)
      fork.send()
      expect(await marker(h)).toEqual(route(2))
      // Signed in again: a new session still does not start on the previous account's 2.
      await h.ingest({ ...account('bob', state({ mode: 'last' }, {}, {})), revision: 11 })
      const next = h.newAgent()
      await h.open(next)
      expect(next.agent.model.current()).toEqual(route(1))
      next.send()
      expect(next.log.findLast(event => event.type === 'request/header').data.header.config).toEqual(route(1))
    })

    it('does not count a late answer to the previous account as use by the new account', async () => {
      const h = await harness()
      await h.ingest(account('alice', state({ mode: 'last' }, {}, {})))
      const previous = h.newAgent()
      await h.open(previous)
      previous.startTurn()
      previous.agent.session.append('request/header', { header: { config: route(2) }, reason: 'initial' })
      await h.ingest({ connected: false, phase: 'idle', models: [], modelsAvailable: false })
      await h.ingest(account('bob', state({ mode: 'last' }, {}, {})))
      previous.agent.session.append('assistant/message', { turn: 1, message: { source: route(2) } })
      expect(await marker(h)).toEqual(route(2))
      const next = h.newAgent()
      await h.open(next)
      next.send()
      expect(next.log.findLast(event => event.type === 'request/header').data.header.config).toEqual(route(1))
    })

    it.each(['logout', 'switch back', 'new connection', 'new epoch'])('ignores a previous login’s late answer after %s, even for the same user', async change => {
      const h = await bob()
      const before = account('bob', state({ mode: 'last' }, {}, {}), { connectionKey: 'one', defaultModelEpoch: 1 })
      await h.ingest(before)
      const previous = h.newAgent({}, { log: finishedOn2() })
      await h.open(previous, 'resume')
      previous.startTurn()
      if (change === 'logout') await h.ingest({ connected: false, phase: 'idle', models: [] })
      if (change === 'switch back') await h.ingest(account('alice', TENANT))
      await h.ingest({
        ...before,
        connectionKey: change === 'new connection' ? 'two' : 'one',
        defaultModelEpoch: change === 'new epoch' ? 2 : 1
      })
      previous.agent.session.append('assistant/message', { turn: 1, message: { source: route(2) } })
      expect(await marker(h)).toEqual(route(2))
      const next = h.newAgent()
      await h.open(next)
      expect(next.agent.model.current()).toEqual(route(1))
      previous.send()
      expect(await marker(h)).toBeUndefined()
    })

    it('not by a turn whose login had expired, only once the model answered (round 13 P1-1)', async () => {
      const h = await bobWithDefault2()
      const created = h.newAgent()
      await h.open(created)
      expect(created.selections()).toEqual([route(2)])
      // The login expired unnoticed (still "connected" here): the request fails at the adapter.
      created.send({ fails: true })
      expect(await marker(h)).toEqual(route(2))
      // Signed in again with "不设置": a new session runs on 1, not on the previous account's 2.
      await h.ingest({ ...account('bob', state({ mode: 'last' }, {}, {})), revision: 20 })
      const next = h.newAgent()
      await h.open(next)
      next.send()
      expect(next.log.findLast(event => event.type === 'request/header').data.header.config).toEqual(route(1))
      expect(await marker(h)).toEqual(route(2))
      // After a refresh the same turn goes through on 2: now it is Bob's own.
      await h.ingest({ ...account('bob', state({ mode: 'model', model_id: 2 }, {}, { source: 'personal', model_id: 2 })), revision: 21 })
      created.send()
      expect(await marker(h)).toBeUndefined()
    })

    it('and a pick of another model leaves the left-behind model\'s marker (round 12 P2-2)', async () => {
      const h = await bob()
      const created = h.newAgent()
      await h.open(created)
      created.pick(route(3))
      expect(await marker(h)).toEqual(route(2))
      created.pick(route(2))
      expect(await marker(h)).toBeUndefined()
    })

    it('nor while signed out', async () => {
      const h = await harness()
      await h.ingest(account('alice', state({}, {}, {})))
      await h.ingest({ connected: false, phase: 'idle', models: [], modelsAvailable: false })
      const fork = h.newAgent({ isSeeded: true }, { entry: 'fork', plain: route(2) })
      await h.open(fork)
      fork.send()
      expect(await marker(h)).toEqual(route(2))
    })
  })

  it('lifts the sign-out marker when the new account really picks the same model (P2-9)', async () => {
    const h = await harness()
    await h.ingest(account('alice', state({}, {}, {})))
    await h.ingest({ connected: false, phase: 'idle', models: [], modelsAvailable: false })
    await h.ingest(account('bob', state({}, {}, {})))
    // Bob picks B in a Work session (selectModel records the selection, then saves "last" = B).
    const session = h.newAgent()
    await h.open(session)
    session.startTurn()
    session.pick(route(2))
    await h.defaults.saveSelection(route(2))
    expect(h.runtime.resolve(h.defaults.currentSelection())).toEqual({ source: 'last', selection: route(2) })
    expect(JSON.parse(await readFile(h.storePath, 'utf8'))).not.toHaveProperty('clearedSelection')
  })

  it('treats a direct account switch like a sign-out but keeps "last" across re-authentication', async () => {
    const h = await harness()
    await h.ingest(account('alice', state({}, {}, {})))
    await h.ingest({ ...account('alice', state({}, {}, {})), connected: false, phase: 'reauthRequired' })
    await h.ingest(account('alice', state({}, {}, {})))
    expect(h.runtime.resolve(h.defaults.currentSelection()).source).toBe('last')
    await h.ingest(account('carol', state({}, {}, {})))
    expect(h.runtime.resolve(h.defaults.currentSelection()).source).toBe('first')
  })

  it('keeps "last used" clean through the repair agent and default-model sessions', async () => {
    const h = await harness()
    await h.ingest(account('alice', TENANT))
    // Repair (src/main/repair-agent.ts): session/create with the repair preset, then
    // session/selectModel with the catalog default, which is the unchanged "last used".
    const repair = h.newAgent({ agentPreset: 'desktop-repair' })
    await h.open(repair)
    expect(repair.selections()).toEqual([])
    repair.pick(h.defaults.currentSelection())
    await h.defaults.saveSelection(h.defaults.currentSelection())
    expect(h.defaults.currentSelection()).toEqual(route(2))
    const ordinary = h.newAgent()
    await h.open(ordinary)
    expect(ordinary.selections()).toEqual([route(1)])
    expect(h.defaults.saves).toEqual([route(2)])
  })

  it('ignores an older snapshot, from this login or an earlier one (P2-4)', async () => {
    const h = await harness()
    await h.ingest(account('alice', PERSONAL, { connectionKey: 'k2', revision: 5 }))
    await h.ingest(account('alice', TENANT, { connectionKey: 'k2', revision: 4 }))
    await h.ingest(account('bob', TENANT, { connectionKey: 'k1', revision: 3 }))
    const created = h.newAgent()
    await h.open(created)
    expect(created.selections()).toEqual([route(3)])
  })

  it('binds the upgrade notice to the first new Work session (P3-14, T60, T61)', async () => {
    const h = await harness()
    await h.ingest(account('alice', TENANT))
    expect(h.runtime.view().notice).toBeUndefined()
    // Reopening an existing session does not decide.
    await h.open(h.newAgent(), 'resume')
    expect(h.runtime.view().notice).toBeUndefined()
    const created = h.newAgent()
    await h.open(created)
    expect(h.runtime.view().notice).toEqual({ session: created.id, model: 'bisheng:1' })
    // Once that session starts, the notice is over, whatever happens later.
    created.startTurn()
    expect(h.runtime.view().notice).toBeUndefined()
    await h.ingest(account('alice', PERSONAL))
    await h.open(h.newAgent())
    expect(h.runtime.view().notice).toBeUndefined()
  })

  it('shows no upgrade notice when the first new session keeps the last model (T61)', async () => {
    const h = await harness()
    await h.ingest(account('alice', state({}, {}, {})))
    await h.open(h.newAgent())
    await h.ingest(account('alice', TENANT))
    await h.open(h.newAgent())
    expect(h.runtime.view().notice).toBeUndefined()
  })

  it('recomputes a blank session the employee picked under another account (P1-2)', async () => {
    const h = await harness()
    await h.ingest(account('alice', TENANT))
    const blank = h.newAgent()
    await h.open(blank)
    blank.pick(route(3))
    // Same account: the pick stands through default changes.
    await h.ingest(account('alice', PERSONAL))
    expect(blank.selections()).toEqual([route(1), route(3)])
    // Bob signs in; "New session" would reuse this blank session.
    await h.ingest({ connected: false, phase: 'idle', models: [], modelsAvailable: false })
    await h.ingest(account('bob', state({}, { model_id: 2, visible: true }, { source: 'tenant', model_id: 2 })))
    expect(blank.selections().at(-1)).toEqual(route(2))
    // A session that already started keeps its model.
    const started = h.newAgent()
    await h.ingest(account('alice', TENANT))
    await h.open(started)
    started.pick(route(3))
    started.startTurn()
    await h.ingest(account('bob', PERSONAL))
    expect(started.selections()).toEqual([route(1), route(3)])
  })

  it('records an available default before the first message without waiting for the device catalog (P1-3)', async () => {
    const h = await harness({ providers: [{ id: 'local' }], isModelInCatalog: () => new Promise(() => {}) })
    await h.defaults.saveSelection({ provider: 'local', model: 'mine' })
    await h.ingest(account('alice', TENANT))
    const created = h.newAgent()
    const started = Date.now()
    await h.runtime.observeSession({ agent: created.agent, source: 'startup' })
    expect(Date.now() - started).toBeLessThan(500)
    expect(created.selections()).toEqual([route(1)])
  })

  it('re-resolves when a late catalog answer says the device model is gone (P2-1)', async () => {
    let answer
    const h = await harness({ providers: [{ id: 'local' }], isModelInCatalog: () => new Promise(resolve => { answer = resolve }), checkTimeoutMs: 20 })
    await h.defaults.saveSelection({ provider: 'local', model: 'mine' })
    await h.ingest(account('alice', state({}, {}, {})))
    const created = h.newAgent()
    await h.open(created)
    expect(created.selections()).toEqual([])
    answer(false)
    await delayFor(10)
    await h.runtime.settled()
    expect(created.selections()).toEqual([route(1)])
  })

  it('lifts the sign-out marker when the same account signs in again and picks the model (P2-4)', async () => {
    const h = await harness()
    await h.ingest(account('alice', state({}, {}, {})))
    await h.ingest({ connected: false, phase: 'idle', models: [], modelsAvailable: false })
    await h.ingest(account('alice', state({}, {}, {})))
    expect(h.runtime.resolve(h.defaults.currentSelection()).source).toBe('first')
    const session = h.newAgent()
    await h.open(session)
    session.pick(route(2))
    expect(h.runtime.resolve(h.defaults.currentSelection())).toEqual({ source: 'last', selection: route(2) })
    // A programmatic pick outside the Work entry does not count.
    await h.ingest({ connected: false, phase: 'idle', models: [], modelsAvailable: false })
    await h.ingest(account('alice', state({}, {}, {})))
    const webhook = h.newAgent({}, { entry: 'explicit' })
    await h.open(webhook)
    webhook.pick(route(2))
    expect(h.runtime.resolve(h.defaults.currentSelection()).source).toBe('first')
  })

  it('decides the upgrade notice for a session opened before sign-in (P3-1)', async () => {
    const h = await harness()
    const early = h.newAgent()
    await h.open(early)
    await h.ingest(account('alice', TENANT))
    expect(h.runtime.view().notice).toEqual({ session: early.id, model: 'bisheng:1' })
  })

  it('recomputes a pick made before this version for another account only (P2-1)', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'enterprise-default-model-'))
    cleanups.push(() => rm(directory, { recursive: true, force: true }))
    // The last account seen on this device was alice.
    const before = await harness({ directory })
    await before.ingest(account('alice', TENANT))
    // A blank session with alice's own pick, recorded before owners were tracked.
    const log = [{ seq: 1, type: 'model/selection', data: route(3) }]
    const upgraded = await harness({ directory })
    upgraded.seqAfter(10)
    const kept = upgraded.newAgent({ id: 'kept' }, { log: [...log] })
    await upgraded.open(kept, 'resume')
    await upgraded.ingest(account('alice', PERSONAL))
    expect(kept.selections()).toEqual([route(3)])
    await upgraded.ingest({ connected: false, phase: 'idle', models: [], modelsAvailable: false })
    await upgraded.ingest(account('bob', TENANT))
    expect(kept.selections().at(-1)).toEqual(route(1))
  })

  it('does not touch sessions after the plugin is unloaded (P2-6)', async () => {
    let answer
    const h = await harness({ isModelInCatalog: () => new Promise(resolve => { answer = resolve }), checkTimeoutMs: 20 })
    await h.defaults.saveSelection({ provider: 'local', model: 'mine' })
    await h.ingest(account('alice', state({}, {}, {})))
    const created = h.newAgent()
    await h.open(created)
    h.runtime.dispose()
    answer(false)
    await delayFor(10)
    await h.runtime.settled()
    h.runtime.ingest(account('alice', TENANT))
    await h.runtime.settled()
    expect(created.selections()).toEqual([])
  })

  it('costs nothing against an older server (no default_model)', async () => {
    const isModelInCatalog = vi.fn(async () => false)
    const h = await harness({ isModelInCatalog })
    await h.defaults.saveSelection({ provider: 'local', model: 'mine' })
    await h.ingest(account('alice', undefined))
    const created = h.newAgent()
    expect(h.runtime.observeSession({ agent: created.agent, source: 'startup' })).toBeUndefined()
    expect(isModelInCatalog).not.toHaveBeenCalled()
    expect(created.selections()).toEqual([])
  })

  it('keeps the notice model in step with what its session will use (P3-1)', async () => {
    const h = await harness()
    await h.ingest(account('alice', TENANT))
    const created = h.newAgent()
    await h.open(created)
    expect(h.runtime.view().notice).toEqual({ session: created.id, model: 'bisheng:1' })
    await h.ingest(account('alice', PERSONAL))
    expect(h.runtime.view().notice).toEqual({ session: created.id, model: 'bisheng:3' })
  })

  it('writes a newly decided default at once, without waiting for a pending catalog question (P1-3)', async () => {
    const h = await harness({ isModelInCatalog: () => new Promise(() => {}), checkTimeoutMs: 5_000 })
    await h.defaults.saveSelection({ provider: 'local', model: 'mine' })
    await h.ingest(account('alice', state({}, {}, {})))
    const created = h.newAgent()
    // Undecided: the session waits on the catalog (the Harness awaits this listener).
    const waiting = h.runtime.observeSession({ agent: created.agent, source: 'startup' })
    expect(created.selections()).toEqual([])
    // A company default arrives: decided without the catalog, written before anything else runs.
    h.runtime.ingest(account('alice', TENANT))
    expect(created.selections()).toEqual([route(1)])
    created.startTurn()
    expect(created.selections()).toEqual([route(1)])
    void waiting
  })

  it('defers clearing a previous login across a second restart until last used becomes readable', async () => {
    const h = await harness()
    await h.ingest(account('alice', TENANT))
    const bob = account('bob', state({ mode: 'last' }, TENANT.tenant, {}))
    const restoring = createEnterpriseDefaultModel({ storePath: h.storePath })
    restoring.ingest(bob)
    restoring.dispose()
    const restarted = createEnterpriseDefaultModel({ storePath: h.storePath })
    restarted.ingest(bob)
    let previous
    restarted.useLastModel({ currentSelection: () => previous })
    previous = { ...route(2), reasoningEffort: 'high' }
    restarted.lastModelChanged()
    expect(restarted.view().selection).toEqual(route(1))
    restarted.ingest(account('bob', state({ mode: 'model', model_id: 2 }, {}, { source: 'personal', model_id: 2 })))
    expect(restarted.resolve(previous).selection).toEqual(route(2))
    expect(JSON.parse(await readFile(h.storePath, 'utf8'))).not.toHaveProperty('clearOnAttach')
  })

  it('attributes untracked picks to the account from before a restart, and forgets its model on a switch (P2-1)', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'enterprise-default-model-'))
    cleanups.push(() => rm(directory, { recursive: true, force: true }))
    const before = await harness({ directory })
    await before.ingest(account('alice', state({}, {}, {})))
    // Restart; bob signs in before the old blank session is reopened.
    const after = await harness({ directory })
    after.seqAfter(10)
    await after.ingest(account('bob', TENANT))
    // alice's leftover "last" (bisheng:2) is not bob's.
    expect(after.runtime.resolve(after.defaults.currentSelection())).toEqual({ source: 'tenant', selection: route(1) })
    expect(JSON.parse(await readFile(after.storePath, 'utf8'))).toMatchObject({ clearedSelection: route(2) })
    const old = after.newAgent({ id: 'old' }, { log: [{ seq: 1, type: 'model/selection', data: route(3) }] })
    await after.open(old, 'resume')
    expect(old.selections().at(-1)).toEqual(route(1))
  })

  it('decides with the "last" model as it is after the catalog answer, not as it was (P2-7)', async () => {
    let answer
    const h = await harness({ isModelInCatalog: () => new Promise(resolve => { answer = resolve }), checkTimeoutMs: 200 })
    await h.defaults.saveSelection({ provider: 'local', model: 'mine' })
    await h.ingest(account('alice', state({}, {}, {})))
    const created = h.newAgent()
    const waiting = h.runtime.observeSession({ agent: created.agent, source: 'startup' })
    // Meanwhile the employee picks an enterprise model in another session: that is "last" now.
    await h.defaults.saveSelection(route(3))
    answer(false)
    await waiting
    // "Last" (bisheng:3) is usable, so nothing is recorded; never the stale fallback bisheng:1.
    expect(created.selections()).toEqual([])
  })

  it('never fails session creation', async () => {
    const h = await harness()
    await h.ingest(account('alice', TENANT))
    const created = h.newAgent()
    created.agent.model.select = () => { throw new Error('append failed') }
    expect(() => h.runtime.observeSession({ agent: created.agent, source: 'startup' })).not.toThrow()
    await h.runtime.settled()
    expect(() => h.runtime.observeSession(undefined)).not.toThrow()
  })

  it('stops reading the last model after the plugin scope is disposed', async () => {
    const h = await harness()
    await h.ingest(account('alice', state({}, {}, {})))
    expect(h.runtime.view()).toEqual({ source: 'last', selection: route(2) })
    h.detach()
    expect(h.runtime.view()).toEqual({ source: 'first', selection: route(1) })
  })
})

it.each([['repeat',3],['different',4]])('a %s pick in a started session whose save lands after switching accounts is not inherited by B (round 10 P2-1)', async (mode,n)=>{
  const h=await harness()
  const pending=Promise.withResolvers()
  const editor = {edit: vi.fn(async (_e, edit) => { await pending.promise; await h.defaults.saveSelection(edit()); h.runtime.lastModelChanged()}) }
  const profile = {ownerContext:{fiber:{entry:{}}}, ctx:{get:()=>editor},saves:Promise.resolve(), saveSelection:AgentDefaultModelConfig.prototype.saveSelection}
  const catalog=[...models,{id:'bisheng:4'}]
  await h.ingest(account('alice',PERSONAL,{models:catalog,connectionKey:'A',defaultModelEpoch:1}))
  const a=h.newAgent()
  await h.open(a)
  a.send()
  expect(a.agent.session.requestHeader().config).toEqual(route(3))
  expect(h.defaults.currentSelection()).toEqual(route(2))
  const cmds=new SessionCommandController({agentDefaultModel:profile,llm:{isModelInCatalog:async()=>true,resolveCallConfig:async s=>s}},
    {resolveAgent:async()=>({agent:a.agent}),serializeImageAdmission:async (agent,cmd)=>cmd()},'.')
  const chosen=route(n)
  expect(await cmds.selectModel({sessionId:a.id,...chosen})).toEqual({selected:chosen})
  expect(a.selections()).toEqual(mode==='repeat'?[route(3)]:[route(3),chosen])
  expect(editor.edit).toHaveBeenCalledTimes(1)
  // The Work client reports a repeat pick (no session event) with the login it was made in.
  if (mode === 'repeat') expect(h.runtime.reselected({ sessionId: a.id, selection: chosen, connectionKey: 'A', epoch: 1 })).toBe(false)
  expect(h.defaults.currentSelection()).toEqual(route(2))
  await h.ingest({connected:false,phase:'idle',models:[],modelsAvailable:false})
  await h.ingest(account('bob',state({mode:'last'}, TENANT.tenant,{}), {models:catalog,connectionKey:'B',defaultModelEpoch:2}))
  const b=h.newAgent()
  await h.open(b)
  expect(b.agent.model.current()).toEqual(route(1))
  pending.resolve()
  await profile.saves
  expect(h.defaults.currentSelection()).toEqual(chosen)
  b.send()
  expect(b.agent.session.requestHeader().config).toEqual(route(1))
})

describe('enterprise desktop retires personal routes', () => {
  const local = { provider: 'private', model: 'old', reasoningEffort: 'private-effort' }
  it('resumes existing work and scheduled targets exactly once on company default, keeping prior turns', async () => {
    const h = await harness({ enterpriseOnly: true })
    await h.ingest(account('alice', PERSONAL))
    const old = h.newAgent()
    old.pick(local)
    old.send()
    const history = structuredClone(old.log)
    await h.open(old, 'resume')
    expect(old.agent.model.current()).toEqual(route(1))
    expect(old.log.slice(0, -1)).toEqual(history)
    const reopened = h.newAgent({ id: old.id }, { log: old.log })
    await h.open(reopened, 'resume')
    expect(reopened.log).toHaveLength(history.length + 1)
    expect(h.defaults.saves).toEqual([])
    const fresh = h.newAgent()
    await h.open(fresh)
    expect(fresh.agent.model.current()).toEqual(route(3))
  })

  it('covers explicit automation and branch routes without replacing authorized enterprise picks', async () => {
    const h = await harness({ enterpriseOnly: true })
    await h.ingest(account('alice', PERSONAL))
    for (const header of [{}, { isSeeded: true, origin: 'side' }, { agentPreset: 'desktop-repair' }]) {
      const task = h.newAgent(header, { entry: 'plain', plain: local })
      await h.open(task)
      expect(task.agent.model.current()).toEqual(route(1))
      task.pick(route(2))
      task.send()
      await h.open(task, 'resume')
      expect(task.agent.model.current()).toEqual(route(2))
    }
  })

  it('waits for a catalog, falls back only within it, and releases disposed sessions', async () => {
    const h = await harness({ enterpriseOnly: true })
    const task = h.newAgent({}, { entry: 'plain', plain: local })
    const closed = h.newAgent({}, { entry: 'plain', plain: local })
    await h.ingest(account('alice', TENANT, { models: [], modelsAvailable: false }))
    await h.open(task)
    await h.open(closed)
    h.runtime.forgetSession({ agent: closed.agent })
    expect(task.selections()).toEqual([])
    await h.ingest(account('alice', TENANT, { models: [models[1]] }))
    expect(task.selections()).toEqual([route(2)])
    expect(closed.selections()).toEqual([])
    await h.ingest(account('alice', undefined))
    const older = h.newAgent()
    await h.open(older)
    expect(older.agent.model.current()).toEqual(route(1))
  })
})

describe('EM05 desktop ownership of retired routes', () => {
  it.each([
    ['another user', account('bob', PERSONAL)],
    ['another tenant', account('alice', PERSONAL, { tenant: { id: 'other' } })],
    ['another server', account('alice', PERSONAL, { base: 'https://other.example' })]
  ])('does not migrate to %s even after a restart', async (_, other) => {
    const h = await harness({ enterpriseOnly: true })
    await h.ingest(account('alice', TENANT, { models: [], modelsAvailable: false }))
    const old = h.newAgent()
    const local = { provider: 'private', model: 'old' }
    old.pick(local)
    old.send()
    await h.open(old, 'resume')
    await h.ingest({ phase: 'idle', connected: false, models: [], modelsAvailable: false })
    await h.ingest(other)
    expect(old.agent.model.current()).toEqual(local)
    expect(h.runtime.canUseSession(old.id)).toBe(false)
    h.runtime.dispose()
    const next = await harness({ enterpriseOnly: true, directory: h.directory })
    await next.ingest(other)
    const reopened = next.newAgent({ id: old.id }, { log: old.log })
    await next.open(reopened, 'resume')
    expect(reopened.agent.model.current()).toEqual(local)
    expect(next.runtime.canUseSession(old.id)).toBe(false)
    const fresh = next.newAgent({ id: 'fresh' })
    await next.open(fresh)
    expect(fresh.agent.model.current()).toEqual(route(3))
    await next.ingest(account('alice', TENANT, { connectionKey: 'renewed' }))
    expect(reopened.agent.model.current()).toEqual(route(1))
    expect(next.runtime.canUseSession(old.id)).toBe(true)
    await next.ingest(other)
    expect(next.runtime.canUseSession(old.id)).toBe(false)
  })
})

it('EM05 protects a never-opened scheduled session even on its first delivery after switching', async () => {
  const h = await harness({ enterpriseOnly: true })
  await h.ingest(account('alice', TENANT))
  await h.ingest(account('bob', PERSONAL))
  expect(h.runtime.admitSchedule('old')).toBe(false)
  const old = h.newAgent({ id: 'old' }, { entry: 'plain', plain: { provider: 'legacy', model: 'old' } })
  await h.open(old, 'resume')
  expect(old.selections()).toHaveLength(0)
  await h.ingest(account('alice', TENANT))
  expect(h.runtime.admitSchedule('old')).toBe(true)
  expect(old.selections()).toEqual([route(1)])
})

it('EM05 refuses corrupt bindings and never overwrites them', async () => {
  const h = await harness({ enterpriseOnly: true })
  const original = JSON.stringify({ owners: {}, sessionAccounts: { old: 1 } })
  await writeFile(h.storePath, original)
  const again = await harness({ directory: h.directory, enterpriseOnly: true })
  await again.ingest(account('alice', TENANT))
  expect(again.runtime.admitSchedule('old')).toBe(false)
  expect(await readFile(h.storePath, 'utf8')).toBe(original)
})

it('EM03 selects the employee default on a blank created while the catalog was empty', async () => {
  const h = await harness({ enterpriseOnly: true })
  await h.ingest(account('alice', undefined, { models: [], modelsAvailable: false, defaultModelSupported: true }))
  const fresh = h.newAgent()
  await h.open(fresh)
  expect(fresh.selections()).toEqual([])
  await h.ingest(account('alice', PERSONAL))
  expect(fresh.agent.model.current()).toEqual(route(3))
})

it('EM05 a retargeted task cannot cross account boundaries or block a manual conversation', async () => {
  const h = await harness({ enterpriseOnly: true })
  const job = (id, sessionId) => ({ record: { id }, target: { kind: 'session', sessionId }, status: 'active' })
  const a = job('a', 'first')
  const b = job('b', 'second')
  await h.ingest(account('alice', TENANT))
  h.runtime.trackSchedules([a])
  await h.ingest(account('bob', PERSONAL))
  h.runtime.trackSchedules([a, b], true)
  expect(h.runtime.admitSchedule('first')).toBe(false)
  expect(h.runtime.admitSchedule('second')).toBe(true)
  h.runtime.trackSchedules([job('a', 'second'), b], true)
  expect(h.runtime.admitSchedule('second')).toBe(false)
  expect(h.runtime.canUseSession('second')).toBe(true)
  h.runtime.trackSchedules([a, b], true)
  expect(h.runtime.admitSchedule('second')).toBe(true)
})
