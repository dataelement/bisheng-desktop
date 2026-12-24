import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/)
const record = z.object({
  sessionId: key, seq: z.number().int().nonnegative(), index: z.number().int().nonnegative(),
  end: z.number().int().positive(), time: z.number().int().nonnegative(), sourceId: key,
  identity: key, filename: z.string().min(1).max(255)
}).strict()
const source = { sourceId: key }
const cloud = { fileId: key, versionId: key, requestId: key }
const command = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('mobileList'), account: key, sessionId: key.optional(), cursor: key.optional() }),
  z.strictObject({ operation: z.literal('mobileUpload'), account: key, sourceId: key, sessionId: key,
    sourceVersion: key, requestId: key, grant: key, expectedVersion: key.nullable(), confirmed: z.literal(true) }),
  z.strictObject({ operation: z.literal('list') }),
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
  return { identity, filename: basename(path), path, root: scope.workspaceRoot, bytes }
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
  async function read(account) {
    try { return record.array().parse(JSON.parse(await readFile(location(account), 'utf8'))) }
    catch (error) { if (error.code === 'ENOENT') return []; throw error }
  }
  let pending = Promise.resolve()
  const observe = observeWorkTurns((account, files) => {
    pending = pending.then(async () => {
      const rows = new Map((await read(account)).map(row => [row.identity, row]))
      for (const file of files) {
        if (owner() !== account) return
        try {
          const { identity, filename } = await resolveDelivery(ctx, file, lifecycle.signal)
          const sourceId = rows.get(identity)?.sourceId ?? randomUUID()
          rows.set(identity, record.parse({ ...file, identity, filename, sourceId }))
        } catch { console.warn('[work-files] Skipped unavailable delivery') }
      }
      lifecycle.signal.throwIfAborted()
      await mkdir(root, { recursive: true, mode: 0o700 })
      const temp = join(root, randomUUID() + '.tmp')
      try {
        await writeFile(temp, JSON.stringify([...rows.values()]), { mode: 0o600, flag: 'wx' })
        await rename(temp, location(account))
      } finally { await rm(temp, { force: true }) }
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
        if (text.length > 2048) fail(400)
        const body = command.parse(JSON.parse(text))
        await refreshState()
        const connectionKey = owner()
        const { sessionVersion } = state()
        if (!connectionKey) fail(401)
        if ('account' in body && body.account !== connectionKey) fail(403)
        await pending
        const rows = await read(connectionKey)
        const call = async args => {
          if (owner() !== connectionKey) fail(409)
          const result = await request({ ...args, connectionKey }, signal)
          if (owner() !== connectionKey) fail(409)
          return result
        }
        let result
        if (body.operation === 'mobileList') {
          const eligible = rows.filter(row => !body.sessionId || row.sessionId === body.sessionId)
            .sort((a, b) => b.time - a.time)
          const offset = body.cursor ? eligible.findIndex(row => row.sourceId === body.cursor) + 1 : 0
          if (body.cursor && !offset) fail(409)
          const page = eligible.slice(offset, offset + 8)
          const describe = async row => {
            const { sourceId, sessionId, filename } = row
            try {
              const { root, path } = await resolveDelivery(ctx, row, signal)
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
          const local = rows.sort((a,b) => b.time - a.time).map(({ identity, end, ...row }) => row)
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
              const { root, path, bytes } = await resolveDelivery(ctx, rows[index], signal)
              if (Number.isSafeInteger(bytes) && bytes >= 0) row.size = bytes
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
          const { root, path } = await resolveDelivery(ctx, row, signal)
          const { account, ...operation } = body
          result = await call({ ...operation, root, path, sessionId: row.sessionId })
        } else result = await call(body)
        if (body.operation === 'list' || body.operation === 'mobileList') {
          // Local inspection can outlive logout. The cached account key survives a same-user login.
          const current = await readSession(signal)
          signal.throwIfAborted()
          if (!current.connected || current.connectionKey !== connectionKey || current.sessionVersion !== sessionVersion) fail(409)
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
