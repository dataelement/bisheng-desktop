import { createHash, randomUUID } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { basename, isAbsolute, relative, sep } from 'node:path'
import { z } from 'zod'

const id = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/)
const positive = z.number().int().positive()
const local = { sourceId: id, sessionId: id, root: z.string().min(1), path: z.string().min(1) }
const cloud = { fileId: id, versionId: id, requestId: id, confirmed: z.literal(true) }
export const workFileRequest = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('compare'), ...local, sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.strictObject({ operation: z.literal('describe'), ...local }),
  z.strictObject({ operation: z.literal('mobileUpload'), ...local, sourceVersion: id, requestId: id,
    grant: id, expectedVersion: id.nullable(), confirmed: z.literal(true) }),
  z.strictObject({ operation: z.literal('list') }),
  z.strictObject({ operation: z.literal('prepare'), ...local }),
  z.strictObject({ operation: z.literal('upload'), ...local, confirmed: z.literal(true), ticket: id }),
  z.strictObject({ operation: z.literal('remove'), ...cloud }),
  z.strictObject({ operation: z.literal('destinations'), spaceId: positive.optional(), parentId: positive.optional() }),
  z.strictObject({ operation: z.literal('copy'), ...cloud, spaceId: positive, parentId: positive.nullable() })
])
const file = z.object({
  source_id: id, file_id: id, version_id: id, session_id: id.optional(), filename: z.string(), size: positive,
  sha256: z.string().regex(/^[0-9a-f]{64}$/), expires_at: z.string()
})
const cursor = z.string().min(1).max(2048).nullish()
const prefix = '/api/v1/dsh/work-files'
type Call = (path: string, method?: string, body?: object, headers?: Record<string, string>) => Promise<unknown>
type Context = {
  account: string
  desktopId: string
  enterprise: string
  check: () => void
  call: Call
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
  if (!isAbsolute(root) || !isAbsolute(path) || !/\.(docx|xlsx|pptx)$/i.test(path)) fail(deniedPathStatus)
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
  private readonly tickets = new Map<string, Ticket>()

  // Advisory comparison only. Confirmation and transfer always take a fresh,
  // validated snapshot, regardless of the cached list result.
  private readonly comparisons = new Map<string, { stamp: string, sha256: string }>()

  async compare(input: Local & { sha256: string }, check: () => void) {
    check()
    const info = await lstat(input.path, { bigint: true })
    const stamp = [info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs].join(':')
    const previous = this.comparisons.get(input.sourceId)
    if (previous?.stamp === stamp) return { changed: previous.sha256 !== input.sha256 }
    const { sha256 } = await snapshot(input, check)
    check()
    if (this.comparisons.size >= 1024) this.comparisons.clear()
    this.comparisons.set(input.sourceId, { stamp, sha256 })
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
    if (input.operation === 'list') return { items: await directory(call) }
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
