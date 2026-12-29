import { attachCitations, citationMeta, citationPrompt } from './work-citations.js'
import { createMcpToolDefinition } from '@deepseek-ai/dsh-mcp-client'
import { withWorkMcp, readMcpPages } from './work-mcp.js'

const PREFIX = 'mcp__bisheng__'
const CATALOG_REFRESH_INTERVAL_MS = 5 * 60_000
// Opening the picker and validating a selection share the same foreground budget.
const FOREGROUND_CATALOG_WAIT_MS = 15_000

// One deadline per read, not per waiter or model step. Never cancel the shared
// read when the foreground budget expires: its result can serve later turns.
function foregroundWait(promise, deadline) {
  let timer
  const elapsed = new Promise(resolve => {
    timer = setTimeout(() => resolve({ pending: true }), Math.max(0, deadline - Date.now()))
  })
  return Promise.race([promise.then(() => ({ pending: false }), error => ({ error })), elapsed])
    .finally(() => clearTimeout(timer))
}

/** Account-bound enterprise tools; no credential reaches Agent context. */
export function applyWorkCapabilities(ctx, { request, state, refreshState, citations }) {
  let generation = 0, connectionKey, stopped = false, syncing, ready = false
  let signature = '', publishedTools = new Map(), pickerTools = []
  const toolNames = new Map()
  let lifetime = new AbortController()
  let lastRead
  const assertAccount = key => {
    const account = state()
    if (stopped || !account.connected || account.connectionKey !== key) throw new Error('Enterprise account changed.')
  }
  const mainSession = exec => {
    const session = exec.agent?.session
    return session && (session.header?.delegationDepth ?? 0) === 0 && ctx.sessions.get(session.id) === session
  }
  const unpublish = () => {
    for (const tool of publishedTools.values()) tool.dispose?.()
    publishedTools = new Map(); pickerTools = []; signature = ''; connectionKey = undefined; ready = false
    toolNames.clear()
  }
  const clearCatalog = () => {
    lastRead = undefined
    generation++
    lifetime.abort()
    lifetime = new AbortController()
    unpublish()
  }
  const clear = () => { clearCatalog() }
  const rpc = async (key, signal, use, context) => {
    assertAccount(key)
    const transport = context ? (body, signal) => request(body.message.method === 'tools/call' ? { ...body, scope: context.scope } : body, signal) : request
    const result = await withWorkMcp(transport, key, signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal, use)
    assertAccount(key)
    return result
  }
  const synchronize = async (attempt) => {
    if (stopped) throw new Error('Enterprise capability synchronization stopped.')
    const started = generation
    await refreshState()
    if (stopped || generation !== started) throw new Error('Enterprise capability synchronization expired.')
    const account = state()
    if (!account.connected || !account.connectionKey) { clear(); return }
    if (connectionKey && connectionKey !== account.connectionKey) { clear(); attempt.generation = generation }
    const key = account.connectionKey, epoch = generation
    const catalog = await rpc(key, undefined, async client => ({ tools: await readMcpPages(params => client.listTools(params), 'tools') }))
    if (generation !== epoch || stopped) throw new Error('Enterprise capability synchronization expired.')
    const nextSignature = JSON.stringify([key, catalog])
    if (signature === nextSignature) { ready = true; return }
    const names = new Set()
    const nextTools = new Map()
    for (const tool of catalog.tools) {
      if (typeof tool.name !== 'string' || !tool.name.trim() || tool.name.length > 128 || names.has(tool.name)) throw new Error('Invalid enterprise tool name.')
      names.add(tool.name)
      const description = [tool.title, tool.description].filter(value => typeof value === 'string' && value.trim()).filter((value, index, values) => values.indexOf(value) === index).join(' — ') || tool.name
      // ToolStep binds the definition object itself. Preserve it when only other
      // tools or irrelevant catalog metadata changed, including key ordering.
      const definitionSignature = JSON.stringify([description, tool.inputSchema], (_key, value) =>
        value && typeof value === 'object' && !Array.isArray(value)
          ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
          : value)
      const previous = publishedTools.get(tool.name)
      if (previous?.signature === definitionSignature) {
        nextTools.set(tool.name, previous)
        continue
      }
      const search = tool.name === 'web_search' || tool.name === 'bisheng_knowledge_search'
      const definition = createMcpToolDefinition(ctx, {
        name: PREFIX + tool.name, rawName: tool.name, description: search ? description + ' ' + citationPrompt : description,
        inputSchema: tool.inputSchema,
        call: async (args, exec) => {
          if (!mainSession(exec)) throw new Error('An active main Work task is required.')
          await refreshState()
          // Existing model steps keep their snapshot. The service authorizes each call.
          if (generation !== epoch) {
            throw new Error('Enterprise capability authorization expired.')
          }
          const context = search ? await citations?.begin(exec.agent.session) : undefined
          const result = await rpc(key, exec.signal, client => client.callTool({ name: tool.name, arguments: args }, { signal: exec.signal, timeout: 65_000 }), context)
          return search ? attachCitations(result, context, PREFIX + tool.name, exec) : result
        }
      })
      if (search) definition.output.presentationMeta = citationMeta
      nextTools.set(tool.name, { signature: definitionSignature, definition, dispose: undefined })
    }
    const removed = []
    for (const [name, tool] of publishedTools) {
      if (nextTools.get(name) === tool) continue
      tool.dispose?.()
      tool.dispose = undefined
      removed.push(tool)
    }
    const added = []
    try {
      for (const tool of nextTools.values()) {
        if (tool.dispose) continue
        tool.dispose = ctx.tools.register(tool.definition)
        added.push(tool)
      }
    }
    catch (error) {
      for (const tool of added) { tool.dispose?.(); tool.dispose = undefined }
      try { for (const tool of removed) tool.dispose = ctx.tools.register(tool.definition) }
      catch (rollbackError) {
        clearCatalog()
        throw new AggregateError([error, rollbackError], 'Enterprise capability registration and rollback failed.')
      }
      throw error
    }
    publishedTools = nextTools
    toolNames.clear()
    for (const tool of catalog.tools) {
      const id = tool._meta?.['bisheng.tool_id']
      if (Number.isSafeInteger(id) && id > 0) toolNames.set(id, PREFIX + tool.name)
    }
    pickerTools = catalog.tools.map(tool => ({ name: PREFIX + tool.name, label: tool.title || tool.name, description: tool.description || '' }))
    connectionKey = key; signature = nextSignature; ready = true
  }
  const currentSync = key => syncing?.key === key && syncing?.generation === generation ? syncing : undefined
  const recentRead = key => lastRead && lastRead.key === key && Date.now() < lastRead.until
  const sync = ({ force = false } = {}) => {
    // State reads and the Work screen can ask repeatedly. Only an explicit refresh
    // downloads the catalog again after the current account is ready.
    if (!force && ready && connectionKey === state().connectionKey) return Promise.resolve()
    const key = state().connectionKey
    const current = currentSync(key)
    if (current) return current.promise
    // Ordinary account reads can be frequent. Retain a failed attempt briefly
    // so unsupported servers cannot trigger a request loop; explicit refresh retries.
    if (!force && recentRead(key) && lastRead.error) return Promise.reject(lastRead.error)
    const attempt = { generation }
    // Count warmup and explicit reads too. Reserve the window before any async work.
    const read = { key, until: Date.now() + CATALOG_REFRESH_INTERVAL_MS }
    lastRead = read
    const task = { key, generation, started: false }
    // Web refreshState can call sync() before its first await. Publish the task
    // first so that nested call joins this read instead of recursing.
    task.promise = Promise.resolve().then(() => {
      task.started = true
      return synchronize(attempt)
    }).catch(error => {
      // Keep a verified snapshot for this account when a later read fails. Account
      // changes still clear the snapshot and abort its in-flight calls via clear().
      if (generation === attempt.generation && state().connectionKey === key) {
        if (ready && (!state().connected || connectionKey !== key)) clearCatalog()
        read.error = error
      }
      throw error
    }).finally(() => { if (syncing === task) syncing = undefined })
    syncing = task
    return task.promise
  }
  // An older read may have started before the user requested this catalog.
  // Let it finish before fetching the snapshot requested by this caller.
  const refresh = async () => {
    const key = state().connectionKey, epoch = generation
    assertAccount(key)
    const current = currentSync(key)
    if (current && !current.started) {
      // The read has not started yet, so it is fresh for this caller too.
      await current.promise
      assertAccount(key)
      if (generation !== epoch) throw new Error('Enterprise capability synchronization expired.')
      return
    }
    if (current) await current.promise.catch(() => undefined)
    assertAccount(key)
    if (generation !== epoch) throw new Error('Enterprise capability synchronization expired.')
    await sync({ force: true })
  }
  const ensureCatalog = () => sync()
  // A new or restored agent is a natural opportunity to update the account
  // catalog. Do not hold its startup or model steps on a network round trip.
  ctx.on('agent/created', ({ agent, source }) => {
    if (!['startup', 'resume'].includes(source) || !mainSession({ agent }) || !state().connected) return
    const key = state().connectionKey
    // Never queue a trailing request for a batch of restored sessions.
    if (!key || currentSync(key) || recentRead(key)) return
    void sync({ force: true }).catch(error => ctx.logger.warn('Enterprise Work capabilities: %s', error.message))
  })

  // The picker and submission validator use the same fresh permission-filtered
  // catalog as native registration. References contain an account fingerprint,
  // keeping a draft owned by the account that selected its tools.
  ctx.connection.fetch.register({
    path: '/api/enterprise.work-tools', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      try {
        // Even a buffered Request yields while decoding. Bind the whole request
        // to this login, including sign-out and sign-in with the same account.
        const key = state().connectionKey, epoch = generation
        const assertCurrent = () => {
          assertAccount(key)
          if (generation !== epoch) throw new Error('Enterprise account changed. Select tools again.')
        }
        const text = await request.text()
        assertCurrent()
        if (text.length > 16384) throw new Error('Tool selection is too large.')
        const body = JSON.parse(text)
        if (!body || typeof body !== 'object' || Object.keys(body).some(key => !['operation', 'names', 'connectionKey'].includes(key))) throw new Error('Invalid tool request.')
        if (!['catalog', 'validate', 'refresh'].includes(body.operation)) throw new Error('Unknown tool operation.')
        // Opening the picker must see settings saved since warmup. A failed read
        // keeps running steps intact but must not offer stale choices to the user.
        if (body.operation === 'catalog' || body.operation === 'validate') {
          const result = await foregroundWait(refresh(), Date.now() + FOREGROUND_CATALOG_WAIT_MS)
          if (result.pending) return Response.json({ code: 'TOOL_CATALOG_REFRESHING', error: 'Tool catalog refresh in progress. Please retry.' }, { status: 400 })
          if (result.error) throw result.error
        } else await refresh()
        assertCurrent()
        if (body.operation === 'refresh') return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } })
        assertAccount(connectionKey)
        if (!connectionKey) throw new Error('Connect your enterprise account in Settings.')
        if (body.operation === 'validate') {
          if (body.connectionKey !== connectionKey) throw new Error('Enterprise account changed. Select tools again.')
          if (!Array.isArray(body.names) || body.names.length > 50 || body.names.some(name => typeof name !== 'string' || !pickerTools.some(tool => tool.name === name))) throw new Error('A selected tool is unavailable. Enable it in Tools & Skills or update your selection.')
          return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } })
        }
        return Response.json({ tools: pickerTools, connectionKey }, { headers: { 'cache-control': 'no-store' } })
      } catch (error) { return Response.json({ error: error.message }, { status: 400 }) }
    }
  })

  ctx.tools.guard(exec => exec.name.startsWith(PREFIX) && !mainSession(exec) ? 'Enterprise tools require an active main Work task.' : undefined)
  // Approval follows the shared tool policy; do not turn an allowed call into a prompt.
  void sync().catch(error => ctx.logger.warn('Enterprise Work capabilities: %s', error.message))
  ctx.effect(() => async () => {
    stopped = true; clear()
  })
  // Resolve numeric bundle dependencies against a fresh catalog, never guess an invocation name.
  return { sync, refresh, clear, resolveToolName: async id => { await ensureCatalog(); return toolNames.get(id) } }
}
