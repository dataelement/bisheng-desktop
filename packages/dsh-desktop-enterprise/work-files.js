import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { tmpdir } from 'node:os'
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

// Every delivered format can be stored. Only offer native launch for common documents and media.
function revealOnly(path) {
  return !/\.(docx?|xlsx?|pptx?|pdf|md|markdown|txt|csv|png|jpe?g|gif|webp|bmp|mp[34]|m4[av]|wav|mov|webm)$/i.test(path)
}

function isMainWorkSession({ origin, delegationDepth = 0 }) {
  return (origin === undefined || origin === 'rewind') && delegationDepth === 0
}

// A turn owns a fresh output namespace. Never walk a shared workspace, or
// attribute an old file to a new owner just because its mtime changed.
function batchId(account, sessionId, start) {
  return hash([account, sessionId, start.seq, start.time]).slice(0, 24)
}

// Exclude known filesystem bookkeeping, not all hidden or extensionless files.
function incidental(name) {
  return /^(?:\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(name) || /^~\$.*\.(?:docx?|xlsx?|pptx?)$/i.test(name)
}

function pathIdentity(path) {
  return hash(process.platform === 'win32' || process.platform === 'darwin'
    ? path.normalize().toLowerCase() : path)
}

// The filesystem tool emits canonical paths. Edits carry diffs but no operation.
// Edits may revoke stale access; they never create a new delivery by themselves.
function successfulWrite(event) {
  if (event.type !== 'tool/result') return
  const { message, meta } = event.data
  if (message?.role !== 'tool' || !message.toolCallId || message.isError !== false ||
      typeof meta?.path !== 'string' || !isAbsolute(meta.path)) return
  if (['create', 'update'].includes(meta.operation) ||
      (meta.operation === undefined && Array.isArray(meta.diffs))) return meta.path
}

function outputWrite(event) {
  const path = successfulWrite(event)
  if (path && event.data.meta.operation && basename(dirname(path)) === 'output' && !incidental(basename(path))) return path
}

async function batchFiles(ctx, batch, signal) {
  const { sessionId, seq, end, time, folder } = batch
  const scope = await ctx.workspaceFiles.scopeOf(sessionId, signal)
  if (!scope) return []
  const directory = join(scope.workspaceRoot, 'output', folder)
  const expected = join(await realpath(scope.workspaceRoot), 'output', folder)
  if (await realpath(directory) !== expected) return []
  const entries = await readdir(directory, { withFileTypes: true })
  return entries.filter(entry => entry.isFile() && !incidental(entry.name)).map(entry => ({
    sessionId, seq, index: 0, end, time, filename: entry.name
  }))
}

function isLiveEvent(session, event) {
  return event.seq >= Math.max(session.firstLiveSeq ?? 0, session.inheritedEventCount ?? 0)
}

// Only live events can establish account ownership. Restored log prefixes and
// imported sessions must never be attributed to whoever opens them next.
export function observeWorkTurns(onComplete, turns = new WeakMap()) {
  return (session, event, account, sessionVersion) => {
    // A rewind replaces the archived main session. Keep its own ID and skip
    // both the inherited prefix and any later turns restored from disk.
    if (!isLiveEvent(session, event)) return
    if (!account) {
      turns.delete(session)
      return
    }
    if (event.type === 'turn/start') {
      turns.set(session, { account, sessionVersion, turn: event.data.turn, files: new Map(), invalidated: new Set(),
        seq: event.seq, folder: batchId(account, session.id, event) })
      return
    }
    const current = turns.get(session)
    if (!current || current.account !== account || current.sessionVersion !== sessionVersion) {
      turns.delete(session)
      return
    }
    if (current.turn !== event.data?.turn) return
    // A child can identify a writer, but never publish its own deliveries.
    if (!isMainWorkSession(session.header)) {
      if (event.type === 'turn/end') turns.delete(session)
      return
    }
    const written = outputWrite(event)
    if (written && !current.files.has(written)) {
      current.files.set(written, { sessionId: session.id, seq: event.seq, index: 0 })
    }
    if (event.type === 'deliverables/presented' && event.data.callId && Array.isArray(event.data.files)) {
      event.data.files.forEach((file, index) => {
        if (typeof file?.path !== 'string' || !file.path) return
        current.files.set(file.path, { sessionId: session.id, seq: event.seq, index })
      })
    }
    if (event.type !== 'turn/end') return
    turns.delete(session)
    if (event.data.reason?.kind === 'completed' && (current.files.size || current.guided)) {
      const terminal = { end: event.seq, time: event.time }
      const files = [...current.files.values()].map(file => ({ ...file, ...terminal }))
      if (!current.guided && !current.invalidated.size) return onComplete(account, files)
      const batch = current.guided ? { sessionId: session.id, seq: current.seq, folder: current.folder, ...terminal } : undefined
      onComplete(account, files, batch, current.invalidated)
    }
  }
}

// Persist coordinates, never paths or file contents. The original declaration,
// successful terminal event and current workspace are rechecked before every read.
async function resolveDelivery(ctx, row, signal, account) {
  const read = async seq => (await ctx.sessionQuery.readEvent({
    sessionId: row.sessionId, seq, before: 0, after: 0
  }, signal)).target
  const event = await read(row.seq)
  const end = await read(row.end)
  if (end.type !== 'turn/end' || end.data.reason?.kind !== 'completed' ||
      end.data.turn !== event.data.turn || row.end <= row.seq) fail(404)
  const scope = await ctx.workspaceFiles.scopeOf(row.sessionId, signal)
  if (!scope) fail(404)
  const output = event.type !== 'deliverables/presented'
  let path
  if (event.type === 'turn/start') {
    if (!row.filename || basename(row.filename) !== row.filename || ['.', '..'].includes(row.filename)) fail(404)
    path = join(scope.workspaceRoot, 'output', batchId(account, row.sessionId, event), row.filename)
  } else if (output) {
    path = outputWrite(event)
  } else if (event.data.callId) {
    path = event.data.files?.[row.index]?.path
  }
  if (typeof path !== 'string' || !path) fail(404)
  const local = relative(scope.workspaceRoot, path)
  if (output && !local.startsWith('output' + sep)) fail(404)
  if (event.type === 'tool/result' && dirname(local) !== 'output') fail(404)
  const { absolutePath, bytes } = await ctx.workspaceFiles.stat(scope, path, signal)
  if (absolutePath !== path) fail(409)
  const identity = hash([row.sessionId, absolutePath])
  if (row.identity && identity !== row.identity) fail(409)
  // The Harness stat API also resolves external links. Work only admits workspace files.
  const [canonical, root] = await Promise.all([realpath(absolutePath), realpath(scope.workspaceRoot)])
  const within = relative(root, canonical)
  if (output && within !== local) fail(404)
  if (!within || within === '..' || within.startsWith('..' + sep) || isAbsolute(within)) fail(404)
  const stat = await lstat(absolutePath)
  if (!stat.isFile() || stat.nlink !== 1) fail(404)
  const pathKey = pathIdentity(canonical)
  if (row.pathKey && pathKey !== row.pathKey) fail(404)
  return { output, identity, pathKey, filename: basename(path), path, root: scope.workspaceRoot, bytes, stat }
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

// A replacement plugin must wait for the previous instance's revocations.
const indexQueues = new Map()

export function applyWorkFiles(ctx, { root, state, refreshState, readSession, request }) {
  const lifecycle = new AbortController()
  const owner = () => state().connected ? state().connectionKey : undefined
  const turns = new Map()
  // Without prompt injection, explicit deliveries and witnessed output/ writes still work.
  ctx.inject?.(['systemPrompt'], ({ systemPrompt }) => {
    systemPrompt.section({
      name: 'enterprise:work-delivery',
      order: systemPrompt.getSectionOrder('DELIVERABLE_FILE_REFERENCES') + 1,
      text: ({ session }) => {
        if (!owner() || !session || !isMainWorkSession(session.header)) return ''
        const turn = turns.get(session)
        const active = turn && turn.account === owner() && turn.sessionVersion === state().sessionVersion
        if (active) turn.guided = true
        const targets = active
          ? 'Save finished deliverables directly in workspace-relative output/' + turn.folder + '/. ' +
            'Create directories only as needed. Use this private temporary directory ' +
            JSON.stringify(join(tmpdir(), 'bisheng-work-' + turn.folder)) + ' for drafts, previews and intermediate files. Create it with private permissions. '
          : ''
        return targets + 'Use present for final files saved at a user-specified workspace location, preserving that path. ' +
          'For default outputs present is optional for file cards. All formats including extensionless files qualify. ' +
          'Never deliver input files, reference materials, previews or drafts or put them in output/. ' +
          'Do not upload files to the cloud as part of delivery.'
      },
      retirement: 'The previous turn’s output and temporary paths no longer apply.'
    })
  })
  const location = account => join(root, hash(account) + '.json')
  const claims = join(root, 'owners')
  const blocked = pathKey => join(root, 'pending-' + pathKey)
  const queue = indexQueues.get(root) ?? { pending: Promise.resolve(), failedClaims: new Set(), users: 0 }
  indexQueues.set(root, queue)
  queue.users++
  const { failedClaims } = queue
  async function read(path) {
    try { return record.array().parse(JSON.parse(await readFile(path, 'utf8'))) }
    catch (error) { if (error.code === 'ENOENT') return []; throw error }
  }
  async function replace(path, data, revoking = false) {
    const temp = join(dirname(path), randomUUID() + '.tmp')
    try {
      await writeFile(temp, data, { mode: 0o600, flag: 'wx' })
      if (!revoking) lifecycle.signal.throwIfAborted()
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
        await replace(target, '', true)
        throw error
      }
    }
    await mkdir(claims, { recursive: true, mode: 0o700 })
    await replace(target, account === undefined ? '' : hash(account), account === undefined)
    await rm(marker)
  }

  // Pre-ownership indexes have no claim file. Cache only those legacy
  // coordinates, once per installation, rather than scanning on every write.
  let legacy
  async function revokeOtherOwner(pathKey, account, path) {
    const ownerHash = account && hash(account)
    let previous
    try { previous = await readFile(join(claims, pathKey), 'utf8') }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      legacy ??= await legacyPeers(undefined, true)
      const candidates = legacy.get(basename(path).normalize().toLowerCase()) ?? []
      if (candidates.some(row => row.ownerHash !== ownerHash && matchesPath(row, path, pathKey))) {
        await claimPath(pathKey, undefined)
      }
      return
    }
    if (previous && previous !== ownerHash) await claimPath(pathKey, undefined)
  }

  async function checkBarrier(pathKey) {
    if (failedClaims.has(pathKey)) fail(404)
    try { await lstat(blocked(pathKey)) }
    catch (error) { if (error.code === 'ENOENT') return; throw error }
    fail(404)
  }

  // Old indexes contain only hash([sessionId, absolutePath]). Never let the
  // first reader win a disputed legacy path. No other account's log is opened.
  function matchesPath(row, path, pathKey) {
    return row.pathKey === pathKey || row.identity === hash([row.sessionId, join(dirname(path), row.filename)])
  }
  async function legacyPeers(account, legacyOnly = false) {
    const peers = new Map()
    let entries
    try { entries = await readdir(root) }
    catch (error) { if (error.code === 'ENOENT') return peers; throw error }
    for (const name of entries) {
      if (!/^[a-f0-9]{64}\.json$/.test(name) || (account && join(root, name) === location(account))) continue
      for (const row of await read(join(root, name))) {
        if (legacyOnly && row.pathKey) continue
        const nameKey = row.filename.normalize().toLowerCase()
        if (!peers.has(nameKey)) peers.set(nameKey, [])
        peers.get(nameKey).push({ ...row, ownerHash: name.slice(0, -5) })
      }
    }
    return peers
  }
  const observe = observeWorkTurns((account, files, batch, invalidated) => {
    // The completed live turn owns this write, even if logout happens before
    // the queue drains. Publish revocation before exposing new coordinates.
    queue.pending = queue.pending.then(async () => {
      if (batch) {
        try { files.unshift(...await batchFiles(ctx, batch, lifecycle.signal)) }
        catch (error) {
          if (error.code !== 'ENOENT') console.warn('[work-files] Cannot read turn output')
        }
      }
      if (!files.length) return
      await mkdir(root, { recursive: true, mode: 0o700 })
      const additions = new Map()
      for (const file of files) {
        let delivery
        try { delivery = await resolveDelivery(ctx, file, lifecycle.signal, account) }
        catch { console.warn('[work-files] Skipped unavailable delivery'); continue }
        const { identity, filename, pathKey, output } = delivery
        if (invalidated?.has(pathKey)) continue
        try {
          if (!additions.has(identity)) await claimPath(pathKey, account)
          failedClaims.delete(pathKey)
          additions.set(identity, { row: { ...file, identity, filename, pathKey }, output })
        } catch {
          failedClaims.add(pathKey)
          console.warn('[work-files] Ownership update failed')
        }
      }
      // A damaged account index must not leave the previous account authorized.
      if (!additions.size) return
      const rows = new Map((await read(location(account))).map(row => [row.identity, row]))
      // The platform keys a source by session as well as sourceId. Within
      // that session keep a verified explicit card across automatic updates.
      for (const { row, output } of additions.values()) {
        const previous = rows.get(row.identity)
        if (output && previous) {
          try {
            const prior = await resolveDelivery(ctx, previous, lifecycle.signal, account)
            if (!prior.output && prior.pathKey === row.pathKey) {
              rows.set(row.identity, { ...previous, time: row.time, pathKey: row.pathKey })
              continue
            }
          } catch { lifecycle.signal.throwIfAborted() }
        }
        rows.set(row.identity, record.parse({ ...row, sourceId: previous?.sourceId ?? randomUUID() }))
      }
      await replace(location(account), JSON.stringify([...rows.values()]))
    }).catch(() => { if (!lifecycle.signal.aborted) console.warn('[work-files] Index update failed') })
  }, turns)
  // Withdraw access at the write, never at turn completion: the writer can
  // cancel, fail or log out. Only the completed-turn queue above grants access.
  function observeMutation(session, path, turnId) {
    if (typeof path !== 'string' || !isAbsolute(path)) return
    const turn = turns.get(session)
    const version = state().sessionVersion
    const account = turn && (turnId === undefined || turn.turn === turnId) &&
      turn.account === owner() && turn.sessionVersion === version ? turn.account : undefined
    const pathKey = pathIdentity(path)
    // A live write without its start (e.g. after reload) can revoke, never
    // establish ownership. Also block claims queued by older active turns.
    for (const candidate of turns.values()) {
      if (candidate.account !== account || candidate.sessionVersion !== version) candidate.invalidated.add(pathKey)
    }
    queue.pending = queue.pending.then(() => revokeOtherOwner(pathKey, account, path)).catch(() => {
      failedClaims.add(pathKey)
      console.warn('[work-files] Ownership revocation failed')
    })
  }
  ctx.on('fs/observed', (target, observation, actor) => {
    // Reads also emit present observations. Patch results can omit paths,
    // including partially committed edits, so inspect the actual mutations.
    if (observation.kind !== 'present' || !['write', 'edit', 'apply_patch'].includes(actor?.name)) return
    const session = actor.agent?.session
    observeMutation(session, ctx.fs.processPath(target))
  })
  ctx.on('session/event', (session, event) => {
    if (!isLiveEvent(session, event)) return
    const written = successfulWrite(event)
    if (written) observeMutation(session, written, event.data.turn)
    observe(session, event, owner(), state().sessionVersion)
  })
  ctx.effect(() => async () => {
    turns.clear()
    lifecycle.abort()
    await queue.pending
    if (--queue.users === 0 && !failedClaims.size) indexQueues.delete(root)
  })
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
        await queue.pending
        const rows = body.operation.startsWith('chat') || body.operation === 'workDownload' ? [] : await read(location(connectionKey))
        let peers
        const resolveOwned = async row => {
          const file = await resolveDelivery(ctx, row, signal, connectionKey)
          let claim
          try { claim = await readFile(join(claims, file.pathKey), 'utf8') }
          catch (error) {
            if (error.code !== 'ENOENT') throw error
            if (row.pathKey) fail(404)
            peers ??= legacyPeers(connectionKey)
            const candidates = (await peers).get(file.filename.normalize().toLowerCase()) ?? []
            if (candidates.some(other => matchesPath(other, file.path, file.pathKey))) fail(404)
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
              const { root, path, bytes, stat, output } = await resolveOwned(rows[index])
              if (output) {
                row.output = true
                // Only a verified automatic delivery needs a turn-tail card.
                // The assistant message seq may precede the final file write.
                row.outputEnd = rows[index].end
              }
              if (revealOnly(path)) row.revealOnly = true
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
            if (body.operation === 'open' && revealOnly(path)) fail(403)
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
