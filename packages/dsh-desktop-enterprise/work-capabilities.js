import { createMcpToolDefinition } from '@deepseek-ai/dsh-mcp-client'
import { withWorkMcp, readMcpPages } from './work-mcp.js'

const PREFIX = 'mcp__bisheng__'

/** Account-bound enterprise tools; no credential reaches Agent context. */
export function applyWorkCapabilities(ctx, { request, state, refreshState }) {
  let generation = 0, connectionKey, stopped = false, syncing, ready = false
  let signature = '', disposeTools = [], pickerTools = []
  const toolNames = new Map()
  let lifetime = new AbortController()
  let failedSync
  const assertAccount = key => {
    const account = state()
    if (stopped || !account.connected || account.connectionKey !== key) throw new Error('Enterprise account changed.')
  }
  const mainSession = exec => {
    const session = exec.agent?.session
    return session && (session.header?.delegationDepth ?? 0) === 0 && ctx.sessions.get(session.id) === session
  }
  const clear = () => {
    failedSync = undefined
    generation++
    lifetime.abort()
    lifetime = new AbortController()
    for (const dispose of disposeTools) dispose()
    disposeTools = []; pickerTools = []; signature = ''; connectionKey = undefined; ready = false
    toolNames.clear()
  }
  const rpc = async (key, signal, use) => {
    assertAccount(key)
    const result = await withWorkMcp(request, key, signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal, use)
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
    const definitions = catalog.tools.map(tool => {
      if (typeof tool.name !== 'string' || !tool.name.trim() || tool.name.length > 128 || names.has(tool.name)) throw new Error('Invalid enterprise tool name.')
      names.add(tool.name)
      return createMcpToolDefinition(ctx, {
        name: PREFIX + tool.name, rawName: tool.name, description: [tool.title, tool.description].filter(value => typeof value === 'string' && value.trim()).filter((value, index, values) => values.indexOf(value) === index).join(' — ') || tool.name,
        inputSchema: tool.inputSchema,
        call: async (args, exec) => {
          if (!mainSession(exec)) throw new Error('An active main Work task is required.')
          await refreshState()
          if (generation !== epoch) throw new Error('Enterprise capability authorization expired.')
          return rpc(key, exec.signal, client => client.callTool({ name: tool.name, arguments: args }, { signal: exec.signal, timeout: 65_000 }))
        }
      })
    })
    for (const dispose of disposeTools) dispose()
    disposeTools = []
    try { for (const definition of definitions) disposeTools.push(ctx.tools.register(definition)) }
    catch (error) { clear(); throw error }
    toolNames.clear()
    for (const tool of catalog.tools) {
      const id = tool._meta?.['bisheng.tool_id']
      if (Number.isSafeInteger(id) && id > 0) toolNames.set(id, PREFIX + tool.name)
    }
    pickerTools = catalog.tools.map(tool => ({ name: PREFIX + tool.name, label: tool.title || tool.name, description: tool.description || '' }))
    connectionKey = key; signature = nextSignature; ready = true
  }
  const sync = ({ force = false } = {}) => {
    // State reads and the Work screen can ask repeatedly. Only an explicit refresh
    // downloads the catalog again after the current account is ready.
    if (!force && ready && connectionKey === state().connectionKey) return Promise.resolve()
    if (syncing) return syncing
    // Ordinary account reads can be frequent. Retain a failed attempt briefly
    // so unsupported servers cannot trigger a request loop; explicit refresh retries.
    const key = state().connectionKey
    if (!force && failedSync && failedSync.key === key && Date.now() < failedSync.until) return Promise.reject(failedSync.error)
    const attempt = { generation }
    syncing = synchronize(attempt).catch(error => {
      // An expired attempt must not clear a later account's state.
      if (generation === attempt.generation) {
        clear()
        failedSync = { key, error, until: Date.now() + 30_000 }
      }
      throw error
    }).finally(() => { syncing = undefined })
    return syncing
  }
  // A request already in flight may have read the catalog before a saved toggle.
  // Join it, then start a fresh read shared by callers at this boundary.
  const refresh = async () => {
    if (syncing) await syncing.catch(() => undefined)
    await sync({ force: true })
  }
  // Refresh the shared enterprise tool catalog once when a main Agent starts, not on
  // every model-step preparation: awaiting it during agent creation lets the first
  // request observe saved availability without adding an MCP round trip to each step.
  // Saved availability changes still refresh it explicitly via the work-tools route.
  ctx.on('agent/created', async ({ agent, signal }) => {
    if (mainSession({ agent }) && state().connected) {
      signal?.throwIfAborted()
      try { await refresh() } catch (error) {
        signal?.throwIfAborted()
        // Catalog failures do not block unrelated conversations.
        ctx.logger.warn('Enterprise Work capabilities: %s', error.message)
      }
      signal?.throwIfAborted()
    }
  })
  // A successful start leaves every later step on the shared registry. If the
  // catalog never became ready (for example a transient start failure), allow a
  // retry under the same failure backoff; healthy steps still perform no I/O.
  ctx.on('system-prompt/prepare', async ({ agent, signal }) => {
    if (ready || !mainSession({ agent }) || !state().connected) return
    const key = state().connectionKey
    if (failedSync?.key === key && Date.now() < failedSync.until) return
    signal?.throwIfAborted()
    try { await sync() } catch (error) {
      signal?.throwIfAborted()
      ctx.logger.warn('Enterprise Work capabilities: %s', error.message)
    }
    signal?.throwIfAborted()
  })

  // The picker and submission validator use the same fresh permission-filtered
  // catalog as native registration. References contain an account fingerprint,
  // keeping a draft owned by the account that selected its tools.
  ctx.connection.fetch.register({
    path: '/api/enterprise.work-tools', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      try {
        const text = await request.text()
        if (text.length > 16384) throw new Error('Tool selection is too large.')
        const body = JSON.parse(text)
        if (!body || typeof body !== 'object' || Object.keys(body).some(key => !['operation', 'names', 'connectionKey'].includes(key))) throw new Error('Invalid tool request.')
        if (!['catalog', 'validate', 'refresh'].includes(body.operation)) throw new Error('Unknown tool operation.')
        // Opening the picker repeats the full MCP handshake. Reuse the catalog warmed
        // at sign-in; validation and explicit refresh still read the server again.
        if (body.operation === 'catalog') {
          const current = ready && connectionKey === state().connectionKey
          if (!current) {
            if (syncing) await syncing
            if (!(ready && connectionKey === state().connectionKey)) await sync()
          }
        } else await refresh()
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
  return { sync, refresh, clear, resolveToolName: async id => { await sync(); return toolNames.get(id) } }
}
