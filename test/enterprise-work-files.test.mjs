import { describe, expect, it, vi, onTestFinished } from 'vitest'
import { createHash } from 'node:crypto'
import { readResourceJson } from '../packages/dsh-desktop-enterprise/desktop/work-resources.ts'
import { writeFileSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { applyWorkFiles, observeWorkTurns } from '../packages/dsh-desktop-enterprise/work-files.js'
import { WorkFiles, workFileRequest } from '../packages/dsh-desktop-enterprise/desktop/work-files.ts'

const session = { id: 'session1', header: {} }
const event = (type, seq, data = {}) => ({ type, seq, time: 1000 + seq, data: { turn: 1, ...data } })
const start = event('turn/start', 1)
const presented = paths => event('deliverables/presented', 2, { callId: 'call', files: paths.map(path => ({ path })) })
const end = event('turn/end', 3, { reason: { kind: 'completed' } })

describe('Work library registration', () => {
  it('only records explicit completed Office deliveries from one owner and one main turn', () => {
    const receive = vi.fn()
    const emit = observeWorkTurns(receive)
    const child = { ...session, header: { origin: 'subagent' } }
    const delivery = presented(['/a/a.docx','/a/a.docx','/b/a.docx','/b/notes.md'])
    for (const item of [start, delivery, end]) emit(child, item, 'a')
    for (const item of [start, delivery, event('turn/end', 3, { reason: { kind: 'cancelled' } })]) emit(session, item, 'a')
    for (const item of [start, event('workspace/changes', 2), event('user/message', 3), end]) emit(session, item, 'a')
    emit(session, start, 'a')
    emit(session, delivery, 'a')
    emit(session, end, 'b')
    expect(receive).not.toHaveBeenCalled()
    for (const item of [start, delivery, end]) emit(session, item, 'a')
    expect(receive.mock.calls[0][1].map(row => row.index)).toEqual([1, 2])
  })

  it('keeps offline rows only while the same login still owns the completed list', async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), 'work-logout-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const path = join(root, 'private.pptx')
    await writeFile(path, 'slides')
    const events = [null, start, presented([path]), end]
    const cached = { connected: true, connectionKey: 'alice', sessionVersion: 's1' }
    let current = cached, emit, route, onStat
    const request = vi.fn(async () => ({ items: [] }))
    applyWorkFiles({
      on: (_, fn) => { emit = fn }, effect: fn => fn(),
      connection: { fetch: { register: spec => { route = spec.fetch } } },
      sessionQuery: { readEvent: async ({ seq }) => ({ target: events[seq] }) },
      workspaceFiles: {
        scopeOf: async () => ({ workspaceRoot: root }),
        stat: async (_, absolutePath) => { onStat?.(); return { absolutePath } }
      }
    }, {
      root, state: () => cached, refreshState: async () => cached,
      readSession: async () => current, request
    })
    const list = () => route(new Request('http://localhost', { method: 'POST', body: JSON.stringify({ operation: 'list' }) }))
    for (const item of events.slice(1)) emit(session, item)
    request.mockRejectedValueOnce(Object.assign(new Error('offline'), { status: 503 }))
    expect(await (await list()).json()).toMatchObject({
      local: [{ filename: 'private.pptx' }], cloud: { unavailable: true, items: [] }
    })
    for (const status of [401, 403, 409]) {
      request.mockRejectedValueOnce(Object.assign(new Error('session'), { status }))
      const response = await list()
      expect(response.status).toBe(status)
      expect(await response.json()).not.toHaveProperty('local')
    }
    for (const next of [
      { connected: false },
      { ...cached, connectionKey: 'bob' },
      { ...cached, sessionVersion: 's2' }
    ]) {
      current = cached
      onStat = () => { current = next }
      const response = await list()
      expect(response.status).toBe(409)
      expect(await response.text()).not.toContain('private.pptx')
    }
  })

  it('keeps mobile pagination and order across missing sessions and bounds concurrent snapshots', async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), 'mobile-page-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const account = { connected: true, connectionKey: 'alice', sessionVersion: 'v1' }
    const paths = Array.from({ length: 9 }, (_, i) => join(root, i + '.xlsx'))
    for (const path of paths) await writeFile(path, 'book')
    const events = id => [null, start, presented([paths[id]]), { ...end, time: Number(id) }]
    let emit, route, missing, active = 0, peak = 0
    const request = async ({ sourceId, sessionId }) => {
      peak = Math.max(peak, ++active)
      await new Promise(resolve => setTimeout(resolve, Number(sessionId) % 2 ? 1 : 5))
      active--
      return { sourceId, sessionId, filename: sessionId + '.xlsx' }
    }
    applyWorkFiles({
      on: (_, fn) => { emit = fn }, effect: fn => fn(),
      connection: { fetch: { register: spec => { route = spec.fetch } } },
      sessionQuery: { readEvent: async ({ sessionId, seq }) => {
        if (missing && sessionId === '7') throw Object.assign(new Error('missing'), { code: missing })
        return { target: events(sessionId)[seq] }
      } },
      workspaceFiles: { scopeOf: async () => ({ workspaceRoot: root }), stat: async (_, absolutePath) => ({ absolutePath }) }
    }, { root, state: () => account, refreshState: async () => account, readSession: async () => account, request })
    const list = cursor => route(new Request('http://localhost', { method: 'POST',
      body: JSON.stringify({ operation: 'mobileList', account: 'alice', cursor }) }))
    for (let i = 0; i < 9; i++) {
      const source = { id: String(i), header: {} }
      for (const item of events(source.id).slice(1)) emit(source, item)
    }
    const page = await (await list()).json()
    expect(page.items.map(item => item.sessionId)).toEqual(['8', '7', '6', '5', '4', '3', '2', '1'])
    for (const code of ['SESSION_QUERY_SESSION_NOT_FOUND', 'SESSION_QUERY_EVENT_NOT_FOUND', 'session/not-found']) {
      missing = code
      const response = await list()
      expect(response.status).toBe(200)
      const current = await response.json()
      expect(current).toEqual({ items: page.items.map((item, i) => i === 1 ? { ...item, unavailable: true } : item),
        nextCursor: page.items[7].sourceId })
      expect(await (await list(current.nextCursor)).json()).toMatchObject({ items: [{ sessionId: '0' }], nextCursor: null })
    }
    expect(peak).toBe(2)
    missing = 'SESSION_QUERY_TRANSPORT_FAILED'
    expect((await list()).ok).toBe(false)
  })

  it('isolates a workbook saved mid-read without losing its position or the next mobile page', async ({ onTestFinished }) => {
    const root = await workRoot(onTestFinished)
    const paths = Array.from({ length: 9 }, (_, i) => join(root, i + '.xlsx'))
    for (const path of paths) await writeFile(path, 'workbook')
    const events = [null, start, presented(paths), end]
    const account = { connected: true, connectionKey: 'alice', sessionVersion: 's1' }
    const files = new WorkFiles()
    let emit, route, saved = false
    applyWorkFiles({
      on: (_, fn) => { emit = fn }, effect: fn => fn(),
      connection: { fetch: { register: spec => { route = spec.fetch } } },
      sessionQuery: { readEvent: async ({ seq }) => ({ target: events[seq] }) },
      workspaceFiles: { scopeOf: async () => ({ workspaceRoot: root }), stat: async (_, absolutePath) => ({ absolutePath }) }
    }, {
      root, state: () => account, refreshState: async () => account, readSession: async () => account,
      request: input => {
        let checks = 0
        return files.describe(input, 'device', () => {
          // The first check authorizes the request. The next runs after openAsBlob, before read().
          if (input.path === paths[7] && !saved && ++checks === 2) {
            writeFileSync(input.path, 'edited workbook')
            saved = true
          }
        })
      }
    })
    for (const item of events.slice(1)) emit(session, item)
    const list = async cursor => {
      const response = await route(new Request('http://localhost', { method: 'POST',
        body: JSON.stringify({ operation: 'mobileList', account: 'alice', cursor }) }))
      expect(response.status).toBe(200)
      return response.json()
    }
    const page = await list()
    expect(saved).toBe(true)
    expect(page.items.slice(0, 7).map(item => item.size)).toEqual(Array(7).fill(8))
    expect(page.items[7]).toMatchObject({ filename: '7.xlsx', unavailable: true })
    expect(page.nextCursor).toBe(page.items[7].sourceId)
    expect(await list(page.nextCursor)).toMatchObject({ items: [{ filename: '8.xlsx', size: 8 }], nextCursor: null })
    expect((await list()).items[7]).toMatchObject({ filename: '7.xlsx', size: 15 })
  })

  it('keeps valid mobile deliveries when a file disappears, but never masks session or service errors', async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), 'work-mobile-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const paths = ['a.xlsx', 'b.xlsx'].map(file => join(root, file))
    for (const path of paths) await writeFile(path, 'book')
    const events = [null, start, presented(paths), end]
    const account = { connected: true, connectionKey: 'alice', sessionVersion: 's1' }
    const readSession = vi.fn(async () => account)
    let statError, brokerError
    const stat = vi.fn(async (_, absolutePath) => {
      if (absolutePath === paths[0] && statError) throw statError
      return { absolutePath }
    })
    const request = vi.fn(async ({ sourceId, sessionId, path }) => {
      if (path === paths[0] && brokerError) throw brokerError
      return { sourceId, sessionId, filename: basename(path) }
    })
    let emit, route
    applyWorkFiles({
      on: (_, fn) => { emit = fn }, effect: fn => fn(),
      connection: { fetch: { register: spec => { route = spec.fetch } } },
      sessionQuery: { readEvent: async ({ seq }) => ({ target: events[seq] }) },
      workspaceFiles: { scopeOf: async () => ({ workspaceRoot: root }), stat }
    }, { root, state: () => account, refreshState: async () => account, readSession, request })
    const list = () => route(new Request('http://localhost', { method: 'POST',
      body: JSON.stringify({ operation: 'mobileList', account: 'alice' }) }))
    for (const item of events.slice(1)) emit(session, item)
    const initial = (await (await list()).json()).items
    expect(initial).toHaveLength(2)
    for (const [boundary, error] of [
      [stat, { code: 'workspace-file/not-found' }], [stat, { code: 'ENOENT' }],
      [request, { status: 400, errorCode: 'ENOENT' }], [request, { status: 422 }]
    ]) {
      // Parallel realpath and owner reads can complete in either order.
      const failure = Object.assign(new Error('/team/a.xlsx'), error)
      if (boundary === stat) statError = failure
      else brokerError = failure
      const response = await list()
      statError = brokerError = undefined
      expect(response.status).toBe(200)
      const result = await response.json()
      expect(result.items).toEqual([{ ...initial[0], unavailable: true }, initial[1]])
      expect(JSON.stringify(result)).not.toContain('/team/')
    }
    for (const [status, errorCode] of [[409, 'version_conflict'], [413, 'personal_quota'], [413, 'tenant_quota']]) {
      request.mockRejectedValueOnce(Object.assign(new Error('/team/a.xlsx'), { status, errorCode }))
      const response = await route(new Request('http://localhost', { method: 'POST', body: JSON.stringify({
        operation: 'mobileUpload', account: 'alice', sourceId: initial[0].sourceId, sessionId: session.id,
        sourceVersion: 'v1', requestId: 'request', grant: 'secret', expectedVersion: null, confirmed: true
      }) }))
      expect(response.status).toBe(status)
      expect(await response.json()).toEqual({ error: 'Work file request failed.', code: errorCode })
    }
    for (const status of [401, 403, 503]) {
      brokerError = Object.assign(new Error('broker'), { status })
      const response = await list()
      brokerError = undefined
      expect(response.status).toBe(status)
      expect(await response.text()).not.toContain('xlsx')
    }
    readSession.mockResolvedValueOnce({ ...account, sessionVersion: 's2' })
    const stale = await list()
    expect(stale.status).toBe(409)
    expect(await stale.text()).not.toContain('xlsx')
  })

  it('uses persisted coordinates, scopes by owner and never accepts renderer paths', async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), 'work-files-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const paths = ['a', 'b'].map(folder => join(root, folder, 'a.pptx'))
    for (const folder of ['a', 'b']) await mkdir(join(root, folder))
    for (const path of paths) await writeFile(path, 'slides')
    const events = [null, start, presented(paths), end]
    let emit, route, owner = 'alice'
    const broker = vi.fn(async () => ({ items: [] }))
    const install = () => applyWorkFiles({
      on: (_, fn) => { emit = fn }, effect: fn => fn(),
      connection: { fetch: { register: spec => { route = spec.fetch } } },
      sessionQuery: { readEvent: async ({ seq }) => ({ target: events[seq] }) },
      workspaceFiles: { scopeOf: async () => ({ workspaceRoot: root }), stat: async (_, absolutePath) => ({ absolutePath }) }
    }, { root, state: () => ({ connected: true, connectionKey: owner }), refreshState: async () => {}, readSession: async () => ({ connected: true, connectionKey: owner }), request: broker })
    install()
    const post = body => route(new Request('http://localhost', { method: 'POST', body: JSON.stringify(body) }))
    const list = async () => (await (await post({ operation: 'list' })).json()).local
    for (const item of events.slice(1)) emit(session, item)
    const rows = await list()
    expect(rows).toHaveLength(2)
    expect(rows.map(row => row.folder)).toEqual(['a', 'b'])
    expect(JSON.stringify(rows)).not.toContain(root)
    expect(rows[0].sourceId).not.toEqual(rows[1].sourceId)
    install()
    for (const item of events.slice(1)) emit(session, item)
    expect(await list()).toEqual(rows)
    const prepare = { operation: 'prepare', sourceId: rows[0].sourceId }
    expect((await post({ ...prepare, path: '/secret' })).status).toBe(400)
    expect((await post(prepare)).status).toBe(200)
    expect(broker.mock.calls.at(-1)[0].path).toBe(paths[0])
    owner = 'bob'
    expect(await list()).toEqual([])
    expect((await post(prepare)).status).toBe(404)
    owner = 'alice'
    events[2] = presented(['/a/different.pptx'])
    expect((await post(prepare)).status).toBe(409)
    expect((await list())[0].unavailable).toBe(true)
  })
})

async function workRoot(onTestFinished) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'work-source-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

async function fixture(onTestFinished) {
  const root = await workRoot(onTestFinished)
  const path = join(root, 'source.xlsx')
  await writeFile(path, 'workbook')
  const files = new WorkFiles()
  const source = { sourceId: 'src', sessionId: 'session', root, path }
  const call = vi.fn(async (url, method) => {
    if (!method) return { items: [] }
    if (method === 'POST') return { task_id: 'task' }
    return { status: 'committed', version_id: 'v1', file_id: 'file' }
  })
  const ctx = { call, check() {}, enterprise: 'Test', desktopId: 'device', account: 'account1' }
  const run = body => files.run(workFileRequest.parse(body), ctx)
  const prepare = () => run({ operation: 'prepare', ...source })
  const upload = ticket => run({ operation: 'upload', ...source, ticket, confirmed: true })
  return { ctx, run, call, source, prepare, upload }
}

describe('Work file transfer', () => {
  it.each([401, 403, 503])('preserves a concurrent access check failure %i during an Office save', async status => {
    const { source } = await fixture(onTestFinished)
    const failure = Object.assign(new Error('access check failed'), { status })
    let checks = 0
    const check = () => {
      if (++checks === 2) writeFileSync(source.path, 'edited workbook')
      if (checks > 2) throw failure
    }
    await expect(new WorkFiles().describe(source, 'device', check)).rejects.toBe(failure)
  })

  it('changes the phone source version on a same-size replacement and refuses the stale upload', async ({ onTestFinished }) => {
    const { run, source, call } = await fixture(onTestFinished)
    const before = await run({ operation: 'describe', ...source })
    await writeFile(source.path, 'new data')
    const after = await run({ operation: 'describe', ...source })
    expect(after.size).toBe(before.size)
    expect(after.sourceVersion).not.toBe(before.sourceVersion)
    await expect(run({ operation: 'mobileUpload', ...source, sourceVersion: before.sourceVersion,
      confirmed: true, grant: 'secret', requestId: 'mobile', expectedVersion: null })).rejects.toMatchObject({ status: 409 })
    expect(call).not.toHaveBeenCalled()
  })
  it('requires platform grant verification before sending bytes for a phone request', async ({ onTestFinished }) => {
    const { run, source, call } = await fixture(onTestFinished)
    const summary = await run({ operation: 'describe', ...source })
    expect(summary).not.toHaveProperty('path')
    const body = { operation: 'mobileUpload', ...source, sourceVersion: summary.sourceVersion,
      confirmed: true, grant: 'secret', requestId: 'mobile', expectedVersion: null }
    await expect(run(body)).rejects.toMatchObject({ status: 403 })
    expect(call.mock.calls[0][2].source_version).toBe(summary.sourceVersion)
    call.mockRejectedValueOnce(Object.assign(new Error('cloud changed'), { status: 409 }))
    await expect(run(body)).rejects.toMatchObject({ status: 409, code: 'version_conflict' })
    expect(call.mock.calls.some(row => row[1] === 'PUT')).toBe(false)
    call.mockResolvedValueOnce({ task_id: 'task', grant_verified: true })
    expect(await run(body)).toMatchObject({ version_id: 'v1' })
    expect(call.mock.calls.at(-1)[1]).toBe('PUT')
  })
  it('requires explicit, single-use confirmation and sends only the selected bytes', async ({ onTestFinished }) => {
    const { call, prepare, upload, source } = await fixture(onTestFinished)
    const { ticket } = await prepare()
    expect(call.mock.calls).toEqual([['/api/v1/dsh/work-files']])
    expect(workFileRequest.safeParse({ operation: 'upload', ...source, ticket }).success).toBe(false)
    expect(await upload(ticket)).toMatchObject({ version_id: 'v1' })
    expect(call.mock.calls[1][2]).toMatchObject({ request_id: ticket, filename: 'source.xlsx', size: 8, expected_version: null })
    expect(JSON.stringify(call.mock.calls)).not.toContain(source.root)
    expect(await call.mock.calls[2][2].text()).toEqual('workbook')
    await expect(upload(ticket)).rejects.toMatchObject({ status: 409 })
    expect(call).toHaveBeenCalledTimes(3)
  })
  it.each(['changed','expired','other account','other device','symlink'])('rejects %s before creating a task', async condition => {
    const { source, call, ctx, prepare, upload, run } = await fixture(onTestFinished)
    const { ticket } = await prepare()
    if (condition === 'changed') await writeFile(source.path, 'new data')
    if (condition === 'expired') {
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61000)
      onTestFinished(() => vi.restoreAllMocks())
    }
    if (condition === 'other account') ctx.account = 'account2'
    if (condition === 'other device') ctx.desktopId = 'device2'
    if (condition === 'symlink') {
      await rm(source.path)
      await symlink(import.meta.filename, source.path)
      await expect(run({ operation: 'describe', ...source })).rejects.toMatchObject({ status: 404 })
    }
    await expect(upload(ticket)).rejects.toThrow()
    expect(call).toHaveBeenCalledTimes(1)
  })
  it.each([401, 403, 409, 413, 422])('preserves an explicit PUT failure %i without querying the task', async status => {
    const { prepare, upload, call } = await fixture(onTestFinished)
    const { ticket } = await prepare()
    const error = Object.assign(new Error('rejected'), { status, code: status === 413 ? 'personal_quota' : undefined })
    call.mockResolvedValueOnce({ task_id: 'task' }).mockRejectedValueOnce(error)
    await expect(upload(ticket)).rejects.toBe(error)
    expect(call.mock.calls.at(-1)[1]).toBe('PUT')
  })
  it('recovers a committed PUT after a gateway timeout without sending the file twice', async ({ onTestFinished }) => {
    const { prepare, upload, call } = await fixture(onTestFinished)
    const { ticket } = await prepare()
    call.mockResolvedValueOnce({ task_id: 'task' }).mockRejectedValueOnce({ status: 504 })
      .mockResolvedValueOnce({ status: 'committed', file_id: 'file', version_id: 'v2' })
    expect(await upload(ticket)).toMatchObject({ version_id: 'v2' })
    expect(call.mock.calls.filter(([, method]) => method === 'PUT')).toHaveLength(1)
  })
  it('checks the committed task after a lost PUT response without resending bytes', async ({ onTestFinished }) => {
    const { prepare, upload, call } = await fixture(onTestFinished)
    const { ticket } = await prepare()
    call.mockResolvedValueOnce({ task_id: 'task' }).mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce({ status: 'committed', file_id: 'file', version_id: 'v2' })
    expect(await upload(ticket)).toMatchObject({ version_id: 'v2' })
    expect(call.mock.calls.at(-1)[0]).toMatch(/tasks\/task$/)
  })
  it('limits destination actions to writable spaces and pins copy and removal to a version', async ({ onTestFinished }) => {
    const { run, call, source } = await fixture(onTestFinished)
    call.mockImplementation(async (path, method, body) => {
      if (!method) return [{ id: 1, name: 'read' },{ id: 2, name: 'write' }]
      if (path.endsWith('/check')) return { allowed: body.action === 'upload_file' && body.resource_id === '2' }
      if (method === 'DELETE') return { removed_at: 'today' }
      return { file_id: 45, pending_approval: false, processing_status: 5 }
    })
    expect((await run({ operation: 'destinations' })).items).toEqual([{ id: 2, name: 'write', group: 'department' }])
    const ref = { requestId: 'req', fileId: 'file', versionId: 'v1', confirmed: true }
    const copy = { ...ref, operation: 'copy', spaceId: 2, parentId: 9 }
    expect(await run(copy)).toEqual({ file_id: 45, pending_approval: false, processing_status: 5 })
    const pending = { file_id: -101, pending_approval: true, processing_status: 5 }
    call.mockResolvedValueOnce(pending)
    expect(await run(copy)).toEqual(pending)
    expect(call.mock.calls.at(-1)[2]).toMatchObject({ version_id: 'v1', space_id: 2, parent_id: 9 })
    await run({ ...ref, operation: 'remove' })
    expect(call.mock.calls.at(-1)[3]).toEqual({ 'If-Match': 'v1', 'Idempotency-Key': 'req' })
    expect(await readFile(source.path, 'utf8')).toBe('workbook')
  })
})


it('compares content locally without issuing a ticket or sending bytes, even for same-size edits', async () => {
  const { run, source, call } = await fixture(onTestFinished)
  const compare = text => run({ operation: 'compare', ...source, sha256: createHash('sha256').update(text).digest('hex') })
  expect(await compare('workbook')).toEqual({ changed: false })
  expect(await compare('old')).toEqual({ changed: true })
  const before = await lstat(source.path)
  await writeFile(source.path, 'replaced')
  // Windows ctime stays at creation, and restoring mtime keeps a timestamp
  // stamp identical after a same-size overwrite.
  await utimes(source.path, before.atime, before.mtime)
  expect(await compare('workbook')).toEqual({ changed: true })
  expect(await compare('replaced')).toEqual({ changed: false })
  expect(call).not.toHaveBeenCalled()
})

it.each(['personal_quota', 'tenant_quota', 'file_too_large'])('propagates only safe Work limit causes through both API formats: %s', async code => {
  const direct = Response.json({ detail: { code } }, { status: 413 })
  const platform = Response.json({ status_code: 413, data: { code } })
  for (const response of [direct, platform]) {
    await expect(readResourceJson(response, true)).rejects.toMatchObject({ status: 413, code })
  }
})

it('does not forward arbitrary error details or accept a failure envelope as success', async () => {
  await expect(readResourceJson(Response.json({ status_code: 413, data: { code: 'private' } }), true))
    .rejects.toMatchObject({ status: 413, code: undefined })
  await expect(readResourceJson(Response.json({ status_code: 403, data: null }), true)).rejects.toMatchObject({ status: 403 })
})
