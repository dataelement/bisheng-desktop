import { createHash, randomUUID } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { basename, isAbsolute, relative, sep } from 'node:path'
import { z } from 'zod'

const id = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/)
const positive = z.number().int().positive()
const local = { sourceId: id, sessionId: id, root: z.string().min(1), path: z.string().min(1) }
const chatFile = { entryId: z.string().regex(/^c_[0-9a-f]{32}$/), revision: z.string().regex(/^[0-9a-f]{32}$/),
  requestId: id, confirmed: z.literal(true), sessionVersion: z.string().min(1) }
const cloud = { fileId: id, versionId: id, requestId: id, confirmed: z.literal(true) }
export const workFileRequest = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('compare'), ...local, sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.strictObject({ operation: z.literal('describe'), ...local }),
  z.strictObject({ operation: z.literal('mobileUpload'), ...local, sourceVersion: id, requestId: id,
    grant: id, expectedVersion: id.nullable(), confirmed: z.literal(true) }),
  z.strictObject({ operation: z.literal('list') }),
  z.strictObject({ operation: z.literal('chatList'), cursor: z.string().min(1).max(512).optional(),
    q: z.string().max(1024).optional(), order: z.enum(['asc', 'desc']).optional() }),
  z.strictObject({ operation: z.literal('chatDownload'), entryId: chatFile.entryId, revision: chatFile.revision }),
  z.strictObject({ operation: z.literal('workDownload'), fileId: cloud.fileId, versionId: cloud.versionId }),
  z.strictObject({ operation: z.literal('chatHide'), ...chatFile }),
  z.strictObject({ operation: z.literal('chatCopy'), ...chatFile, spaceId: z.number().int().positive(),
    parentId: z.number().int().positive().nullable() }),
  z.strictObject({ operation: z.literal('prepare'), ...local }),
  z.strictObject({ operation: z.literal('upload'), ...local, confirmed: z.literal(true), ticket: id }),
  z.strictObject({ operation: z.literal('remove'), ...cloud }),
  z.strictObject({ operation: z.literal('destinations'), spaceId: positive.optional(), parentId: positive.optional() }),
  z.strictObject({ operation: z.literal('copy'), ...cloud, spaceId: positive, parentId: positive.nullable() })
])
const file = z.object({
  source_id: id, file_id: id, version_id: id, session_id: id.optional(), filename: z.string(), size: positive,
  sha256: z.string().regex(/^[0-9a-f]{64}$/), expires_at: z.string(), modified_at_ms: z.number().int().nonnegative().optional(),
  supports_knowledge_copy: z.boolean().optional()
})
const cursor = z.string().min(1).max(2048).nullish()
const library = '/api/v1/workstation/library/items'
const chatPage = z.object({
  items: z.array(z.object({
    entry_id: chatFile.entryId, revision: chatFile.revision, name: z.string().min(1),
    source: z.literal('chat'), size_bytes: z.number().int().nonnegative().nullish(), modified_at: z.string().datetime(), actions: z.array(z.string()),
    conversation_id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/u),
    conversation_kind: z.enum(['chat', 'linsight'])
  })).max(20),
  history_state: z.enum(['complete', 'partial', 'syncing']),
  next_cursor: z.string().min(1).max(512).nullable()
})
const prefix = '/api/v1/dsh/work-files'
type Call = (path: string, method?: string, body?: object, headers?: Record<string, string>) => Promise<unknown>
type Context = {
  account: string
  desktopId: string
  enterprise: string
  check: () => void
  call: Call
  save?: (download: { work?: true, url: string, filename: string, size?: number | null, sha256?: string }) => Promise<{ ok: boolean, cancelled?: boolean }>
  track?: (transfer: Promise<unknown>) => void
}
function fail(status: number): never {
  throw Object.assign(new Error('Work file request failed.'), { status })
}

// Only reconcile an ambiguous transport failure. A server rejection is already definitive.
function uncertain(error: { status?: number }) {
  return error instanceof TypeError || error.status === 408 || (error.status ?? 0) >= 500
}

async function directory(call: Call) {
  const items: z.infer<typeof file>[] = []
  const seen = new Set<string>()
  let path = prefix
  for (;;) {
    const page = z.object({ items: file.array(), next_cursor: cursor }).parse(await call(path))
    items.push(...page.items)
    if (!page.next_cursor) return items
    if (seen.has(page.next_cursor) || seen.size >= 200) fail(502)
    seen.add(page.next_cursor)
    path = prefix + '?cursor=' + encodeURIComponent(page.next_cursor)
  }
}

// A file-backed Blob streams without staging another plaintext copy. Node
// refuses further reads if the underlying file changes after openAsBlob.
async function snapshot(input: Local, check: () => void, deniedPathStatus: 403 | 404 = 403) {
  const { root, path } = input
  if (!isAbsolute(root) || !isAbsolute(path)) fail(deniedPathStatus)
  const canonical = await realpath(path)
  const within = relative(await realpath(root), canonical)
  if (canonical !== path || !within || within === '..' || within.startsWith('..' + sep) || isAbsolute(within)) fail(deniedPathStatus)
  const info = await lstat(path)
  if (!info.isFile() || info.nlink !== 1 || !info.size) fail(422)
  if (info.size > 100 * 1024 * 1024) throw Object.assign(new Error('File too large.'), { status: 413, code: 'file_too_large' })
  const blob = await openAsBlob(path, { type: 'application/octet-stream' })
  const hash = createHash('sha256')
  const reader = blob.stream().getReader()
  try {
    for (;;) {
      check()
      const next = await reader.read().catch(error => {
        // An Office save can invalidate the file-backed Blob before the final stat.
        if (error instanceof DOMException && error.name === 'NotReadableError') {
          check()
          fail(409)
        }
        throw error
      })
      if (next.done) break
      hash.update(next.value)
    }
  } finally {
    // An errored stream rejects cancel() with the same cause. Preserve the original failure.
    await reader.cancel().catch(() => undefined)
  }
  const after = await lstat(path)
  if (after.ino !== info.ino || after.dev !== info.dev || after.ctimeMs !== info.ctimeMs ||
      blob.size !== info.size || await realpath(path) !== canonical) fail(409)
  const sha256 = hash.digest('hex')
  const version = createHash('sha256').update(JSON.stringify([input.sourceId, sha256, info.mtimeMs])).digest('hex')
  return { blob, sha256, version, modified: info.mtimeMs, filename: basename(path) }
}

type Local = { sourceId: string, sessionId: string, root: string, path: string }
type Ticket = Local & { account: string, desktopId: string, version: string, expires: number, expected: string | null }

async function destinations(call: Call, spaceId?: number, parentId?: number) {
  const options = new Map<number, { name: string, group?: string }>()
  const space = z.object({ id: positive, name: z.string() })
  if (!spaceId) {
    for (const group of ['department', 'mine', 'joined']) {
      for (const item of space.array().parse(await call('/api/v1/knowledge/space/' + group))) if (!options.has(item.id)) options.set(item.id, { name: item.name, group })
    }
  } else {
    const query = new URLSearchParams({ file_type: '0' })
    if (parentId) query.set('parent_id', String(parentId))
    const folder = z.object({ id: positive, file_name: z.string() })
    for (let i = 0; i < 100; i++) {
      const page = z.object({ data: folder.array(), has_more: z.boolean(), next_cursor: cursor })
        .parse(await call('/api/v1/knowledge/space/' + spaceId + '/children?' + query.toString()))
      for (const item of page.data) options.set(item.id, { name: item.file_name })
      if (!page.has_more) break
      if (!page.next_cursor || i === 99) fail(502)
      query.set('cursor', page.next_cursor)
    }
  }
  const allowed = []
  const items = [...options]
  for (let i = 0; i < items.length; i += 8) {
    const batch = await Promise.all(items.slice(i, i + 8).map(async ([id, option]) => {
      const result = await call('/api/v1/permissions/check', 'POST', {
        resource_type: spaceId ? 'folder' : 'knowledge_space', resource_id: String(id), action: 'upload_file'
      })
      return z.object({ allowed: z.boolean() }).parse(result).allowed ? { id, ...option } : null
    }))
    allowed.push(...batch.filter(item => item !== null))
  }
  return { items: allowed }
}

export class WorkFiles {
  // Only the host's latest list may grant actions. Keep paged results together,
  // and discard in-flight pages when the login, query or list membership changes.
  private readonly libraryRows = new Map<string, z.infer<typeof chatPage>['items'][number]>()
  private libraryOwner?: string
  private libraryGeneration = 0

  clearLibrary() {
    this.libraryGeneration++
    this.libraryOwner = undefined
    this.libraryRows.clear()
  }

  libraryRoute(id: string, account: string) {
    if (this.libraryOwner !== account) return
    for (const row of this.libraryRows.values()) {
      if (row.conversation_id !== id || !row.actions.includes('open_conversation')) continue
      return '/workspace/' + (row.conversation_kind === 'linsight' ? 'linsight' : 'c') + '/' + id
    }
  }

  private verifyLibraryAction(account: string, entryId: string, revision: string, action: 'download' | 'hide' | 'copy') {
    const row = this.libraryRows.get(entryId)
    if (this.libraryOwner !== account || row?.revision !== revision || !row.actions.includes(action)) fail(409)
    return row
  }

  private readonly tickets = new Map<string, Ticket>()

  // Advisory comparison only. Confirmation and transfer always take a fresh,
  // validated snapshot. Timestamps cannot stand in for content: Windows ctime
  // is creation time, and a same-size overwrite can keep mtime unchanged.
  async compare(input: Local & { sha256: string }, check: () => void) {
    check()
    const { sha256 } = await snapshot(input, check)
    check()
    return { changed: sha256 !== input.sha256 }
  }

  async describe(input: Local, desktopId: string | undefined, check: () => void) {
    check()
    if (!desktopId) fail(503)
    // Hide only refused local paths from the phone. An authorization failure must reject the page.
    const data = await snapshot(input, check, 404)
    check()
    return { sourceId: input.sourceId, sessionId: input.sessionId, filename: data.filename,
      size: data.blob.size, modified: data.modified, sourceVersion: data.version }
  }

  async run(input: z.infer<typeof workFileRequest>, ctx: Context) {
    const { account, desktopId, enterprise, check, call } = ctx
    check()
    for (const [key, ticket] of this.tickets) {
      if (ticket.account !== account || ticket.expires <= Date.now()) this.tickets.delete(key)
    }
    if (input.operation === 'compare') return this.compare(input, check)
    if (input.operation === 'list') {
      try { return { items: await directory(call) } }
      catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'work_storage_disabled' &&
            'status' in error && error.status === 503) return { items: [], disabled: true }
        throw error
      }
    }
    if (input.operation === 'chatList') {
      const query = new URLSearchParams({ source: 'chat', order: input.order ?? 'desc', limit: '20' })
      if (input.q) query.set('q', input.q)
      if (input.cursor) query.set('cursor', input.cursor)
      if (!input.cursor || this.libraryOwner !== account) this.clearLibrary()
      const generation = ++this.libraryGeneration
      const page = chatPage.parse(await call(library + '?' + query).catch(error => {
        if (generation === this.libraryGeneration && [400, 401, 403, 409].includes(error?.status)) this.clearLibrary()
        throw error
      }))
      check()
      if (generation !== this.libraryGeneration) fail(409)
      this.libraryOwner = account
      for (const item of page.items) {
        this.libraryRows.set(item.entry_id, { ...item, actions: [...item.actions] })
      }
      return page
    }
    if (input.operation === 'chatDownload') {
      if (!ctx.save) fail(409)
      const row = this.verifyLibraryAction(account, input.entryId, input.revision, 'download')
      const { url } = z.object({ url: z.string().min(1) }).parse(
        await call(library + '/' + input.entryId + '/download-url', 'POST', { revision: input.revision }))
      check()
      this.verifyLibraryAction(account, input.entryId, input.revision, 'download')
      return ctx.save({ url, filename: row.name, size: row.size_bytes })
    }
    if (input.operation === 'workDownload') {
      if (!ctx.save) fail(409)
      const result = file.extend({ url: z.string().min(1) }).parse(
        await call(prefix + '/' + input.fileId + '/download-url', 'POST', { version_id: input.versionId }))
      check()
      if (result.file_id !== input.fileId || result.version_id !== input.versionId) fail(409)
      return ctx.save({ work: true, url: result.url, filename: result.filename, size: result.size, sha256: result.sha256 })
    }
    if (input.operation === 'chatHide') {
      this.verifyLibraryAction(account, input.entryId, input.revision, 'hide')
      const result = z.object({ removed_at: z.string() }).parse(await call(library + '/' + input.entryId, 'DELETE', undefined,
        { 'If-Match': input.revision, 'Idempotency-Key': input.requestId }))
      check()
      this.libraryGeneration++
      if (this.libraryOwner === account && this.libraryRows.get(input.entryId)?.revision === input.revision) {
        this.libraryRows.delete(input.entryId)
      }
      return result
    }
    if (input.operation === 'chatCopy') {
      this.verifyLibraryAction(account, input.entryId, input.revision, 'copy')
      const result = z.object({
        status: z.enum(['copying', 'approving', 'committed', 'failed', 'rejected']),
        processing_status: z.number().int().nullish()
      }).parse(await call(library + '/' + input.entryId + '/copies', 'POST', {
        request_id: input.requestId, revision: input.revision, space_id: input.spaceId, parent_id: input.parentId
      }))
      check()
      return result
    }
    if (input.operation === 'destinations') return destinations(call, input.spaceId, input.parentId)
    if (input.operation === 'remove') {
      return z.object({ removed_at: z.string() }).parse(await call(prefix + '/' + input.fileId, 'DELETE', undefined,
        { 'If-Match': input.versionId, 'Idempotency-Key': input.requestId }))
    }
    if (input.operation === 'copy') {
      return z.object({
        file_id: z.union([id, z.number().int().refine(value => value !== 0)]),
        pending_approval: z.boolean(),
        processing_status: z.number().int().nullable()
      }).parse(await call(prefix + '/' + input.fileId + '/copies', 'POST', {
        request_id: input.requestId, version_id: input.versionId, space_id: input.spaceId, parent_id: input.parentId
      }))
    }
    if (!desktopId) fail(503)
    if (input.operation === 'describe') return this.describe(input, desktopId, check)
    if (input.operation === 'prepare') {
      const current = (await directory(call)).find(item => item.source_id === input.sourceId)
      const data = await snapshot(input, check)
      check()
      if (this.tickets.size >= 100) fail(429)
      const ticket = randomUUID()
      const identical = current?.sha256 === data.sha256
      if (!identical) this.tickets.set(ticket, {
        ...input, account, desktopId, version: data.version, expires: Date.now() + 60_000, expected: current?.version_id ?? null
      })
      return { enterprise, ticket, identical, filename: data.filename, size: data.blob.size, modified: data.modified,
        version: data.version, replacing: Boolean(current) }
    }
    const remote = input.operation === 'mobileUpload'
    const requestId = remote ? input.requestId : input.ticket
    // The platform must consume the phone grant for these exact coordinates
    // before any file bytes can leave this computer.
    const confirmed = remote ? {
      ...input, account, desktopId, version: input.sourceVersion, expected: input.expectedVersion, expires: Date.now() + 60_000
    } : this.tickets.get(requestId)
    if (!remote) this.tickets.delete(requestId)
    if (!confirmed || confirmed.account !== account || confirmed.desktopId !== desktopId ||
        confirmed.sourceId !== input.sourceId || confirmed.path !== input.path ||
        confirmed.root !== input.root || confirmed.sessionId !== input.sessionId) fail(409)
    const data = await snapshot(input, check)
    if (data.version !== confirmed.version || Date.now() >= confirmed.expires) fail(409)
    check()
    const metadata = {
      confirmed: true, kind: 'work', request_id: requestId, ...(remote ? { grant: input.grant } : {}), desktop_id: desktopId, session_id: input.sessionId,
      source_id: input.sourceId, source_version: data.version, expected_version: confirmed.expected,
      size: data.blob.size, sha256: data.sha256, filename: data.filename
    }
    const create = async () => {
      try { return await call(prefix + '/uploads', 'POST', metadata) }
      catch (error) {
        if (remote && error instanceof Error && 'status' in error && error.status === 409) {
          throw Object.assign(error, { code: 'version_conflict' })
        }
        throw error
      }
    }
    const created = await create().catch(error => {
      check()
      if (!uncertain(error)) throw error
      return create() // Same operation id for a lost acknowledgement.
    })
    const task = z.object({ task_id: id, status: z.string().optional(), grant_verified: z.boolean().optional() }).parse(created)
    if (remote && task.grant_verified !== true) fail(403)
    const inspect = () => call(prefix + '/tasks/' + task.task_id)
    check()
    const transfer = async () => {
      const response = task.status === 'committed' ? await inspect() :
        await call(prefix + '/uploads/' + task.task_id + '/content', 'PUT', data.blob)
          .catch(error => {
            check()
            if (!uncertain(error)) throw error
            return inspect()
          })
      check()
      const result = z.object({ file_id: id, version_id: id, status: z.literal('committed').optional() }).safeParse(response)
      if (!result.success) fail(502)
      return result.data
    }
    if (remote && ctx.track) {
      ctx.track(transfer())
      return { taskId: task.task_id, accepted: true }
    }
    return transfer()
  }
}
