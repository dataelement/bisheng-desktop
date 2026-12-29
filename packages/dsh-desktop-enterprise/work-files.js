import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/)
const record = z.object({
  sessionId: key, seq: z.number().int().nonnegative(), index: z.number().int().nonnegative(),
  end: z.number().int().positive(), time: z.number().int().nonnegative(), sourceId: key,
  identity: key, pathKey: key.optional(), filename: z.string().min(1).max(255)
}).strict()
const source = { sourceId: key }
const chatFile = { entryId: z.string().regex(/^c_[0-9a-f]{32}$/), revision: z.string().regex(/^[0-9a-f]{32}$/),
  requestId: key, confirmed: z.literal(true) }
const cloud = { fileId: key, versionId: key, requestId: key }
const command = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('mobileList'), account: key, sessionId: key.optional(), cursor: key.optional() }),
  z.strictObject({ operation: z.literal('mobileUpload'), account: key, sourceId: key, sessionId: key,
    sourceVersion: key, requestId: key, grant: key, expectedVersion: key.nullable(), confirmed: z.literal(true) }),
  z.strictObject({ operation: z.literal('list') }),
  z.strictObject({ operation: z.literal('chatList'), cursor: z.string().min(1).max(512).optional(),
    q: z.string().max(1024).optional(), order: z.enum(['asc', 'desc']).optional() }),
  z.strictObject({ operation: z.literal('chatDownload'), entryId: chatFile.entryId, revision: chatFile.revision }),
  z.strictObject({ operation: z.literal('workDownload'), fileId: cloud.fileId, versionId: cloud.versionId }),
  z.strictObject({ operation: z.literal('chatHide'), ...chatFile }),
  z.strictObject({ operation: z.literal('chatCopy'), ...chatFile, spaceId: z.number().int().positive(),
    parentId: z.number().int().positive().nullable() }),
  z.strictObject({ operation: z.literal('open'), ...source }),
  z.strictObject({ operation: z.literal('reveal'), ...source }),
  z.strictObject({ operation: z.literal('prepare'), ...source }),
  z.strictObject({ operation: z.literal('upload'), ...source, ticket: key, confirmed: z.literal(true) }),
  z.strictObject({ operation: z.literal('remove'), ...cloud, confirmed: z.literal(true) }),
  z.strictObject({ operation: z.literal('destinations'), spaceId: z.number().int().positive().optional(), parentId: z.number().int().positive().optional() }),
  z.strictObject({ operation: z.literal('copy'), ...cloud, spaceId: z.number().int().positive(),
    parentId: z.number().int().positive().nullable(), confirmed: z.literal(true) })
])
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const fail = status => { throw Object.assign(new Error('Work file unavailable.'), { status }) }

// Only live events can establish account ownership. Restored log prefixes and
// imported sessions must never be attributed to whoever opens them next.
export function observeWorkTurns(onComplete) {
  const turns = new WeakMap()
  return (session, event, account) => {
    // A rewind replaces the archived main session. Keep its own ID and skip
    // both the inherited prefix and any later turns restored from disk.
    const { origin, delegationDepth } = session.header
    if ((origin !== undefined && origin !== 'rewind') || delegationDepth > 0 || !account) {
      turns.delete(session)
      return
    }
    if (event.seq < Math.max(session.firstLiveSeq ?? 0, session.inheritedEventCount ?? 0)) return
    if (event.type === 'turn/start') {
      turns.set(session, { account, turn: event.data.turn, files: new Map() })
      return
    }
    const current = turns.get(session)
    if (!current || current.account !== account) { turns.delete(session); return }
    if (current.turn !== event.data?.turn) return
    if (event.type === 'deliverables/presented' && event.data.callId && Array.isArray(event.data.files)) {
      event.data.files.forEach((file, index) => {
        if (typeof file?.path !== 'string' || !/\.(docx|pptx|xlsx)$/i.test(file.path)) return
        current.files.set(file.path, { sessionId: session.id, seq: event.seq, index })
      })
    }
    if (event.type !== 'turn/end') return
    turns.delete(session)
    if (event.data.reason?.kind === 'completed' && current.files.size) {
      onComplete(account, [...current.files.values()].map(file => ({ ...file, end: event.seq, time: event.time })))
    }
  }
}

// Persist coordinates, never paths or file contents. The original declaration,
// successful terminal event and current workspace are rechecked before every read.
async function resolveDelivery(ctx, row, signal) {
  const read = async seq => (await ctx.sessionQuery.readEvent({
    sessionId: row.sessionId, seq, before: 0, after: 0
  }, signal)).target
  const event = await read(row.seq)
  const end = await read(row.end)
  const path = event.data.files?.[row.index]?.path
  if (event.type !== 'deliverables/presented' || !event.data.callId ||
      end.type !== 'turn/end' || end.data.reason?.kind !== 'completed' ||
      end.data.turn !== event.data.turn || row.end <= row.seq ||
      typeof path !== 'string' || !/\.(docx|pptx|xlsx)$/i.test(path)) fail(404)
  const scope = await ctx.workspaceFiles.scopeOf(row.sessionId, signal)
  if (!scope) fail(404)
  const { absolutePath, bytes } = await ctx.workspaceFiles.stat(scope, path, signal)
  if (absolutePath !== path) fail(409)
  const identity = hash([row.sessionId, absolutePath])
  if (row.identity && identity !== row.identity) fail(409)
  const canonical = await realpath(absolutePath)
  const pathKey = hash(process.platform === 'win32' || process.platform === 'darwin'
    ? canonical.normalize().toLowerCase() : canonical)
  if (row.pathKey && pathKey !== row.pathKey) fail(404)
  return { identity, pathKey, filename: basename(path), path, root: scope.workspaceRoot, bytes }
}

// The workspace reports RemoteError.code. The desktop broker serializes filesystem errors as errorCode.
const fileErrors = new Set([
  'SESSION_QUERY_SESSION_NOT_FOUND', 'SESSION_QUERY_EVENT_NOT_FOUND', 'session/not-found',
  'workspace-file/not-found', 'workspace-file/not-regular-file', 'workspace-file/not-directory',
  'ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP', 'ESTALE'
])

function unavailableFile(error) {
  if ([404, 409, 413, 422].includes(error.status)) return true
  return (error.status == null || error.status === 400) && fileErrors.has(error.code ?? error.errorCode)
}

export function applyWorkFiles(ctx, { root, state, refreshState, readSession, request }) {
  const lifecycle = new AbortController()
  const owner = () => state().connected ? state().connectionKey : undefined
  const location = account => join(root, hash(account) + '.json')
  const claims = join(root, 'owners')
  const blocked = pathKey => join(root, 'pending-' + pathKey)
  const failedClaims = new Set()
  async function read(path) {
    try { return record.array().parse(JSON.parse(await readFile(path, 'utf8'))) }
    catch (error) { if (error.code === 'ENOENT') return []; throw error }
  }
  async function replace(path, data) {
    const temp = join(dirname(path), randomUUID() + '.tmp')
    try {
      await writeFile(temp, data, { mode: 0o600, flag: 'wx' })
      lifecycle.signal.throwIfAborted()
      await rename(temp, path)
    } finally { await rm(temp, { force: true }) }
  }

  // A failed rename can leave the former owner's valid claim on disk.
  // Write the barrier outside owners/ first. A read or a reload never clears
  // it. Only another verified live delivery can complete the handoff.
  async function claimPath(pathKey, account) {
    const marker = blocked(pathKey)
    const target = join(claims, pathKey)
    try {
      await writeFile(marker, '', { mode: 0o600, flag: 'wx' })
    } catch (error) {
      if (error.code !== 'EEXIST') {
        // If the index root refuses a new marker, revoke in owners/ instead.
        await replace(target, '')
        throw error
      }
    }
    await mkdir(claims, { recursive: true, mode: 0o700 })
    await replace(target, hash(account))
    await rm(marker)
  }

  async function checkBarrier(pathKey) {
    if (failedClaims.has(pathKey)) fail(404)
    try { await lstat(blocked(pathKey)) }
    catch (error) { if (error.code === 'ENOENT') return; throw error }
    fail(404)
  }

  // Old indexes contain only hash([sessionId, absolutePath]). Never let the
  // first reader win a disputed legacy path. No other account's log is opened.
  async function legacyPeers(account) {
    const peers = new Map()
    for (const name of await readdir(root)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name) || join(root, name) === location(account)) continue
      for (const row of await read(join(root, name))) {
        const nameKey = row.filename.normalize().toLowerCase()
        if (!peers.has(nameKey)) peers.set(nameKey, [])
        peers.get(nameKey).push(row)
      }
    }
    return peers
  }
  let pending = Promise.resolve()
  const observe = observeWorkTurns((account, files) => {
    // The completed live turn owns this write, even if logout happens before
    // the queue drains. Publish revocation before exposing new coordinates.
    pending = pending.then(async () => {
      await mkdir(root, { recursive: true, mode: 0o700 })
      const additions = []
      for (const file of files) {
        let delivery
        try { delivery = await resolveDelivery(ctx, file, lifecycle.signal) }
        catch { console.warn('[work-files] Skipped unavailable delivery'); continue }
        const { identity, filename, pathKey } = delivery
        try {
          await claimPath(pathKey, account)
          failedClaims.delete(pathKey)
          additions.push({ ...file, identity, filename, pathKey })
        } catch {
          failedClaims.add(pathKey)
          console.warn('[work-files] Ownership update failed')
        }
      }
      // A damaged account index must not leave the previous account authorized.
      if (!additions.length) return
      const rows = new Map((await read(location(account))).map(row => [row.identity, row]))
      for (const file of additions) {
        const sourceId = rows.get(file.identity)?.sourceId ?? randomUUID()
        rows.set(file.identity, record.parse({ ...file, sourceId }))
      }
      await replace(location(account), JSON.stringify([...rows.values()]))
    }).catch(() => { if (!lifecycle.signal.aborted) console.warn('[work-files] Index update failed') })
  })
  ctx.on('session/event', (session, event) => observe(session, event, owner()))
  ctx.effect(() => () => lifecycle.abort())
  ctx.connection.fetch.register({
    path: '/api/enterprise.work-files', methods: ['POST'], requestBody: 'buffered',
    async fetch(req) {
      const signal = AbortSignal.any([req.signal, lifecycle.signal])
      try {
        const text = await req.text()
        if (text.length > 8192) fail(400)
        const body = command.parse(JSON.parse(text))
        await refreshState()
        const connectionKey = owner()
        const { sessionVersion } = state()
        if (!connectionKey) fail(401)
        if ('account' in body && body.account !== connectionKey) fail(403)
        await pending
        const rows = body.operation.startsWith('chat') || body.operation === 'workDownload' ? [] : await read(location(connectionKey))
        let peers
        const resolveOwned = async row => {
          const file = await resolveDelivery(ctx, row, signal)
          let claim
          try { claim = await readFile(join(claims, file.pathKey), 'utf8') }
          catch (error) {
            if (error.code !== 'ENOENT') throw error
            if (row.pathKey) fail(404)
            peers ??= legacyPeers(connectionKey)
            const candidates = (await peers).get(file.filename.normalize().toLowerCase()) ?? []
            if (candidates.some(other => other.pathKey === file.pathKey ||
                other.identity === hash([other.sessionId, join(dirname(file.path), other.filename)]))) fail(404)
          }
          if (claim !== undefined && claim !== hash(connectionKey)) fail(404)
          await checkBarrier(file.pathKey)
          if (owner() !== connectionKey || state().sessionVersion !== sessionVersion) fail(409)
          return file
        }
        const verifyLogin = async () => {
          const current = await readSession(signal)
          signal.throwIfAborted()
          if (!current.connected || current.connectionKey !== connectionKey ||
              current.sessionVersion !== sessionVersion || owner() !== connectionKey) fail(409)
        }
        const call = async args => {
          if (owner() !== connectionKey || state().sessionVersion !== sessionVersion) fail(409)
          const result = await request({ ...args, connectionKey }, signal)
          if (owner() !== connectionKey) fail(409)
          return result
        }
        let result
        const download = body.operation === 'chatDownload' || body.operation === 'workDownload'
        const mutation = body.operation === 'chatHide' || body.operation === 'chatCopy'
        if (download || mutation) {
          if (download && !ctx.desktopFiles?.hostDesktop().available) fail(409)
          await verifyLogin()
          result = await call(mutation ? { ...body, sessionVersion } : body)
          await verifyLogin()
        } else if (body.operation === 'mobileList') {
          const eligible = rows.filter(row => !body.sessionId || row.sessionId === body.sessionId)
            .sort((a, b) => b.time - a.time)
          const offset = body.cursor ? eligible.findIndex(row => row.sourceId === body.cursor) + 1 : 0
          if (body.cursor && !offset) fail(409)
          const page = eligible.slice(offset, offset + 8)
          const describe = async row => {
            const { sourceId, sessionId, filename } = row
            try {
              const { root, path } = await resolveOwned(row)
              return await call({ operation: 'describe', sourceId, sessionId, root, path })
            } catch (error) {
              signal.throwIfAborted()
              if (owner() !== connectionKey || !unavailableFile(error)) throw error
              return { sourceId, filename, sessionId, unavailable: true }
            }
          }
          // Hash at most two snapshots at once. Keep the original order and cursor.
          const items = []
          for (let i = 0; i < page.length; i += 2) {
            signal.throwIfAborted()
            items.push(...await Promise.all(page.slice(i, i + 2).map(describe)))
          }
          result = { items, nextCursor: eligible.length > offset + page.length ? page.at(-1).sourceId : null }
        } else if (body.operation === 'list') {
          const local = rows.sort((a,b) => b.time - a.time).map(({ identity, pathKey, end, ...row }) => row)
          let cloud
          try { cloud = await call(body) }
          catch (error) {
            signal.throwIfAborted()
            if ([401, 403, 409].includes(error.status) || owner() !== connectionKey) throw error
            cloud = { unavailable: true, items: [] }
          }
          const remote = new Map(cloud.items.map(file => [file.source_id, file]))
          const names = new Set(), duplicates = new Set()
          for (const row of local) {
            const name = row.filename.normalize().toLowerCase()
            if (names.has(name)) duplicates.add(name)
            names.add(name)
          }
          const inspect = async (row, index) => {
            const stored = remote.get(row.sourceId)
            const duplicate = duplicates.has(row.filename.normalize().toLowerCase())
            try {
              // A single local file can disappear too. Stat through the workspace scope,
              // but only compute a content hash for files with a cloud copy.
              const { root, path, bytes } = await resolveOwned(rows[index])
              const stat = await lstat(path)
              if (!stat.isFile() || stat.nlink !== 1) fail(404)
              row.modified = stat.mtimeMs
              row.size = Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : stat.size
              // A short label only for desktop duplicates. Never persist or send directories.
              if (duplicate) row.folder = basename(dirname(path))
              if (stored) {
                const result = await call({ operation: 'compare', root, path, sessionId: row.sessionId,
                  sourceId: row.sourceId, sha256: stored.sha256 })
                row.changed = result.changed
              }
            } catch (error) {
              signal.throwIfAborted()
              if (owner() !== connectionKey || error.status === 401) throw error
              if (error.status === 413) row.changed = true
              else row.unavailable = true
            }
          }
          for (let i = 0; i < local.length; i += 4) {
            await Promise.all(local.slice(i, i + 4).map((row, j) => inspect(row, i + j)))
          }
          result = { local, cloud }
        } else if ('sourceId' in body) {
          const row = rows.find(item => item.sourceId === body.sourceId)
          if (!row || (body.operation === 'mobileUpload' && row.sessionId !== body.sessionId)) fail(404)
          const { root, path } = await resolveOwned(row)
          if (body.operation === 'open' || body.operation === 'reveal') {
            // A cached UI row must not open a reassigned file by session coordinates.
            if (!ctx.desktopFiles.hostDesktop().available) fail(409)
            const mapped = ctx.fs.processPathFromHostPath(path)
            if (mapped === undefined || ctx.fs.processPath(await ctx.fs.resolve(mapped, { signal })) !== path) fail(422)
            await verifyLogin()
            await ctx.desktopFiles.open({ path, ...(body.operation === 'reveal' ? { action: 'reveal' } : {}) }, signal)
            result = { ok: true }
          } else {
            const { account, ...operation } = body
            result = await call({ ...operation, root, path, sessionId: row.sessionId })
          }
        } else result = await call(body)
        if (body.operation === 'chatList' || body.operation === 'list' || body.operation === 'mobileList') {
          // Local inspection can outlive logout. The cached account key survives a same-user login.
          await verifyLogin()
        }
        if (owner() !== connectionKey) fail(409)
        return Response.json(result, { headers: { 'cache-control': 'no-store' } })
      } catch (error) {
        const status = (error.status == null || error.status === 400) && unavailableFile(error) ? 404 : Number(error.status)
        const knownQuota = status === 413 && ['personal_quota', 'tenant_quota', 'file_too_large'].includes(error.errorCode)
        const knownConflict = status === 409 && error.errorCode === 'version_conflict'
        const code = knownQuota || knownConflict ? error.errorCode : undefined
        return Response.json({ error: 'Work file request failed.', code }, { status: status >= 400 && status < 600 ? status : 400 })
      }
    }
  })
}
