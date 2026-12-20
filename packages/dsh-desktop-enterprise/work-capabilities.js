import { createMcpToolDefinition } from '@deepseek-ai/dsh-mcp-client'
import { SdkErrorCode } from '@modelcontextprotocol/client'
import { withWorkMcp, readMcpPages } from './work-mcp.js'

const PREFIX = 'mcp__bisheng__'
const POLL_MS = 300_000
const COLD_CATALOG_WAIT_MS = 1_500
// A saved toggle needs a full MCP handshake and paginated list (normally 8–13s).
const SAVE_CATALOG_WAIT_MS = 15_000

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

function transientCatalogError(error) {
  // 500 can report a persistent server fault, and retaining the last catalog would
  // keep tools callable after an administrator disabled them. Only report a timeout,
  // throttling or a gateway-level failure as transient.
  if (error?.status != null) return [408, 429, 502, 503, 504].includes(error.status)
  const code = error?.code ?? error?.cause?.code
  // MCP Client times out at 60s, before the Desktop broker's 65s HTTP limit.
  return error?.name === 'TimeoutError' || error?.message === 'fetch failed' ||
    code === SdkErrorCode.RequestTimeout ||
    ['NETWORK_ERROR', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN'].includes(code)
}

/** Account-bound enterprise tools; no credential reaches Agent context. */
export function applyWorkCapabilities(ctx, { request, state, refreshState }) {
  let generation = 0, connectionKey, stopped = false, syncing, ready = false
  let signature = '', disposeTools = [], pickerTools = []
  const toolNames = new Map()
  let lifetime = new AbortController()
  let failedSync, pendingSave
  let retryTimer, retryDelay = 30_000
  const resetPollRetry = () => {
    clearTimeout(retryTimer)
    retryTimer = undefined
    retryDelay = 30_000
  }
  const assertAccount = key => {
    const account = state()
    if (stopped || !account.connected || account.connectionKey !== key) throw new Error('Enterprise account changed.')
  }
  const mainSession = exec => {
    const session = exec.agent?.session
    return session && (session.header?.delegationDepth ?? 0) === 0 && ctx.sessions.get(session.id) === session
  }
  const unpublish = () => {
    for (const dispose of disposeTools) dispose()
    disposeTools = []; pickerTools = []; signature = ''; connectionKey = undefined; ready = false
    toolNames.clear()
  }
  const clearCatalog = () => {
    resetPollRetry()
    failedSync = undefined
    generation++
    lifetime.abort()
    lifetime = new AbortController()
    unpublish()
  }
  const clear = () => {
    // A new login can reuse the same account key. Only a login reset detaches
    // the save queue; a failed catalog read must preserve queued changes.
    pendingSave = undefined
    clearCatalog()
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
    // A later toggle superseded this snapshot. Only the trailing read may publish.
    if (pendingSave?.key === key && pendingSave.dirty) return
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
          // A model step may still hold a definition removed by a save or poll.
          if (generation !== epoch || !pickerTools.some(entry => entry.name === PREFIX + tool.name)) {
            throw new Error('Enterprise capability authorization expired.')
          }
          return rpc(key, exec.signal, client => client.callTool({ name: tool.name, arguments: args }, { signal: exec.signal, timeout: 65_000 }))
        }
      })
    })
    for (const dispose of disposeTools) dispose()
    disposeTools = []
    try { for (const definition of definitions) disposeTools.push(ctx.tools.register(definition)) }
    catch (error) { clearCatalog(); throw error }
    toolNames.clear()
    for (const tool of catalog.tools) {
      const id = tool._meta?.['bisheng.tool_id']
      if (Number.isSafeInteger(id) && id > 0) toolNames.set(id, PREFIX + tool.name)
    }
    pickerTools = catalog.tools.map(tool => ({ name: PREFIX + tool.name, label: tool.title || tool.name, description: tool.description || '' }))
    connectionKey = key; signature = nextSignature; ready = true
  }
  const currentSync = key => syncing?.key === key && syncing?.generation === generation ? syncing : undefined
  const sync = ({ force = false, background = false } = {}) => {
    // State reads and the Work screen can ask repeatedly. Only an explicit refresh
    // downloads the catalog again after the current account is ready.
    if (!force && ready && connectionKey === state().connectionKey) return Promise.resolve()
    const key = state().connectionKey
    const current = currentSync(key)
    if (current) return current.promise
    // Ordinary account reads can be frequent. Retain a failed attempt briefly
    // so unsupported servers cannot trigger a request loop; explicit refresh retries.
    if (!force && failedSync && failedSync.key === key && Date.now() < failedSync.until) return Promise.reject(failedSync.error)
    const attempt = { generation }
    const task = { key, generation, deadline: Date.now() + COLD_CATALOG_WAIT_MS }
    // Web refreshState can call sync() before its first await. Publish the task
    // first so that nested call joins this read instead of recursing.
    task.promise = Promise.resolve().then(() => synchronize(attempt)).then(() => {
      resetPollRetry()
      failedSync = undefined
    }).catch(error => {
      // An expired attempt must not clear a later account's state.
      if (generation === attempt.generation && state().connectionKey === key) {
        // Only a transient poll failure can retain the last verified catalog.
        // Explicit saves and authorization failures must still invalidate it.
        if (background && ready && key === connectionKey && state().connected &&
            state().connectionKey === key && transientCatalogError(error)) {
          retryTimer = setTimeout(() => {
            retryTimer = undefined
            if (state().connectionKey === key) pollCatalog()
          }, retryDelay)
          retryTimer.unref?.()
          retryDelay = Math.min(retryDelay * 2, POLL_MS)
          throw error
        }
        clearCatalog()
        failedSync = { key, error, until: Date.now() + 30_000 }
      }
      throw error
    }).finally(() => { if (syncing === task) syncing = undefined })
    syncing = task
    return task.promise
  }
  // A save may race an older tools/list. Drain all saves through one barrier,
  // coalescing changes during each read into a single trailing request.
  const startRefresh = () => {
    const key = state().connectionKey
    // Revoke before waiting for an older poll or the new MCP handshake. Keep
    // the read queue alive so rapid saves still coalesce into one trailing read.
    unpublish()
    if (pendingSave && pendingSave.key === key) {
      pendingSave.dirty = true
      // Only an actual new toggle gets a fresh budget, never a model step.
      pendingSave.foreground = foregroundWait(pendingSave.done, Date.now() + SAVE_CATALOG_WAIT_MS)
      return pendingSave
    }
    // A different login must not inherit the previous save's failure or dirty flag.
    const save = { key, dirty: true }
    const assertCurrentSave = () => {
      if (pendingSave !== save) throw new Error('Enterprise capability synchronization expired.')
      assertAccount(key)
    }
    const drain = async () => {
      try {
        assertCurrentSave()
        const current = currentSync(key)
        if (current) await current.promise.catch(() => undefined) // retry even after failed warmup
        while (save.dirty) {
          assertCurrentSave()
          save.dirty = false
          try { await sync({ force: true }) } catch (error) {
            if (!save.dirty) throw error
          }
        }
      } finally { if (pendingSave === save) pendingSave = undefined }
    }
    save.done = Promise.resolve().then(drain)
    save.foreground = foregroundWait(save.done, Date.now() + SAVE_CATALOG_WAIT_MS)
    // The caller may already have received a 202 when the read fails.
    save.done.catch(error => {
      ctx.logger.warn('Enterprise Work catalog refresh: %s', error.message)
    })
    pendingSave = save
    return save
  }
  const refresh = () => startRefresh().done
  const ensureCatalog = async () => {
    if (pendingSave && pendingSave.key !== state().connectionKey) return refresh()
    if (!pendingSave) await sync()
    while (pendingSave) await pendingSave.done
  }
  const prepare = async ({ agent, signal }) => {
    if (!mainSession({ agent }) || !state().connected) return
    signal?.throwIfAborted()
    const key = state().connectionKey
    const save = pendingSave?.key === key ? pendingSave : undefined
    if (!save && ready && connectionKey === key) return
    if (!save && failedSync?.key === key && Date.now() < failedSync.until) return
    try {
      if (save) await save.foreground
      else {
        const read = sync()
        const task = currentSync(key)
        if (task) {
          task.foreground ??= foregroundWait(read, task.deadline)
          const result = await task.foreground
          if (result.error) throw result.error
        } else await read
      }
    } catch (error) {
      signal?.throwIfAborted()
      ctx.logger.warn('Enterprise Work capabilities: %s', error.message)
    }
    signal?.throwIfAborted()
  }
  ctx.on('agent/created', prepare)
  ctx.on('system-prompt/prepare', prepare)

  // Remote changes have no local save event. Never put polling on the step path.
  function pollCatalog() {
    if (stopped || currentSync(state().connectionKey) || pendingSave || retryTimer || !state().connected) return
    void sync({ force: true, background: true }).catch(error => ctx.logger.warn('Enterprise Work catalog poll: %s', error.message))
  }
  const poll = setInterval(pollCatalog, POLL_MS)
  poll.unref?.()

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
        if (body.operation === 'refresh-status') {
          // Local snapshot only: checking whether a notice is needed must not queue another read.
          const account = state()
          return Response.json({
            pending: Boolean(account.connected && !ready && pendingSave && pendingSave.key === account.connectionKey),
            failed: Boolean(account.connected && !ready && failedSync && failedSync.key === account.connectionKey)
          })
        }
        if (!['catalog', 'validate', 'refresh'].includes(body.operation)) throw new Error('Unknown tool operation.')
        // Opening the picker repeats the full MCP handshake. Reuse the catalog warmed
        // at sign-in; validation and explicit refresh still read the server again.
        if (body.operation === 'refresh') {
          const save = startRefresh()
          const result = await save.foreground
          if (result.pending) {
            assertAccount(save.key)
            if (pendingSave !== save) throw new Error('Enterprise capability synchronization expired.')
            return Response.json({ catalogCleared: true }, { status: 202 })
          }
          if (result.error) {
            const { error } = result
            if (!failedSync || failedSync.error !== error || failedSync.key !== state().connectionKey || ready) throw error
            return Response.json({ error: error.message, catalogCleared: true }, { status: 400 })
          }
          return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } })
        }
        if (body.operation === 'catalog') await ensureCatalog()
        else {
          // Validation waits for a real toggle, but is not one itself. A plain read
          // keeps the current catalog ready, so other sessions' model steps never wait on it.
          const save = pendingSave?.key === state().connectionKey ? pendingSave : undefined
          const result = await (save ? save.foreground : foregroundWait(sync({ force: true }), Date.now() + SAVE_CATALOG_WAIT_MS))
          if (result.pending) return Response.json({ code: 'TOOL_CATALOG_REFRESHING', error: 'Tool catalog refresh in progress. Please retry.' }, { status: 400 })
          if (result.error) throw result.error
        }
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
    clearInterval(poll)
    stopped = true; clear()
  })
  // Resolve numeric bundle dependencies against a fresh catalog, never guess an invocation name.
  return { sync, refresh, clear, resolveToolName: async id => { await ensureCatalog(); return toolNames.get(id) } }
}
