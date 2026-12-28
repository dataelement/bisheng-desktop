import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { applyWorkFiles } from '../packages/dsh-desktop-enterprise/work-files.js'
import { WorkFiles, workFileRequest } from '../packages/dsh-desktop-enterprise/desktop/work-files.ts'

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const phone = { operation: 'mobileList', account: 'alice' }
const list = { operation: 'list' }

async function setup() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'delivery-ownership-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'budget.xlsx')
  const index = join(root, 'index')
  const history = new Map()
  let emit, route, dispose, account, version = 0
  function login(connectionKey) {
    account = { connected: true, connectionKey, sessionVersion: String(++version) }
  }
  login('alice')
  const files = new WorkFiles()
  const uploads = []
  const open = vi.fn()
  const request = vi.fn(async ({ connectionKey, ...body }) => files.run(workFileRequest.parse(body), {
    account: connectionKey, desktopId: 'device', enterprise: 'test', check() {},
    async call(_, method, data) {
      if (!method) return { items: [] }
      if (method === 'POST') return { task_id: 'task', grant_verified: true }
      uploads.push([connectionKey, await data.text()])
      return { status: 'committed', version_id: 'v1', file_id: 'f' }
    }
  }))
  function install() {
    dispose?.()
    applyWorkFiles({
      on: (_, fn) => { emit = fn }, effect: fn => { dispose = fn() },
      connection: { fetch: { register: spec => { route = spec.fetch } } },
      sessionQuery: { readEvent: async ({ sessionId, seq }) => ({ target: history.get(sessionId)[seq] }) },
      workspaceFiles: { scopeOf: async () => ({ workspaceRoot: root }),
        stat: async (_, absolutePath) => ({ absolutePath, bytes: (await stat(absolutePath)).size }) },
      fs: { processPathFromHostPath: x => x, resolve: realpath, processPath: x => x },
      desktopFiles: { hostDesktop: () => ({ available: true }), open }
    }, { root: index, state: () => account, refreshState: async () => {}, readSession: async () => account, request })
  }
  install()
  onTestFinished(() => dispose())
  const post = body => route(new Request('http://localhost', { method: 'POST', body: JSON.stringify(body) }))
  async function rows(query = list) {
    const response = await post(query)
    expect(response.status).toBe(200)
    const result = await response.json()
    return result.local ?? result.items
  }
  function deliver(id, target = path, time = 100) {
    const session = { id, header: {} }
    const events = ['turn/start', 'deliverables/presented', 'turn/end'].map((type, seq) => ({
      type, seq, time, data: { turn: 1, callId: 'call', files: [{ path: target }], reason: { kind: 'completed' } }
    }))
    history.set(id, events)
    for (const event of events) emit(session, event)
  }
  return { path, index, login, deliver, install, post, rows, uploads, open, request }
}

it('rejects the old desktop and phone references after another account delivers the same path', async () => {
  const { path, index, login, deliver, install, post, rows, request, uploads, open } = await setup()
  await writeFile(path, 'alice')
  deliver('A')
  const [{ sourceId, sourceVersion }] = await rows(phone)
  const { ticket } = await (await post({ operation: 'prepare', sourceId })).json()
  login('bob')
  await writeFile(path, 'bob!!')
  deliver('B', path, 1) // A clock change must not restore the former owner.
  const [bob] = await rows({ ...phone, account: 'bob' })
  expect(bob.sourceVersion).toBeTruthy()
  login('alice')
  install() // Both historical sessions still resolve after a restart.
  request.mockClear()
  const [stale] = await rows(phone)
  expect(stale).toEqual({ sourceId, sessionId: 'A', filename: 'budget.xlsx', unavailable: true })
  expect((await rows())[0]).toMatchObject({ sourceId, unavailable: true })
  expect((await rows())[0]).not.toHaveProperty('size')
  for (const body of [
    { operation: 'prepare', sourceId },
    { operation: 'upload', sourceId, ticket, confirmed: true },
    { operation: 'mobileUpload', account: 'alice', sessionId: 'A', sourceId, sourceVersion,
      requestId: 'request', grant: 'grant', confirmed: true, expectedVersion: null },
    { operation: 'open', sourceId }, { operation: 'reveal', sourceId }
  ]) expect((await post(body)).status).toBe(404)
  expect(request.mock.calls.every(([body]) => body.operation === 'list')).toBe(true)
  expect(open).not.toHaveBeenCalled()
  expect(uploads).toEqual([])
  for (const entry of await readdir(index, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const data = await readFile(join(entry.parentPath, entry.name), 'utf8')
    expect(data).not.toContain(path)
    expect(data).not.toContain('bob!!')
  }
  login('bob')
  expect((await rows({ ...phone, account: 'bob' }))[0]).toEqual(bob)
})

it('keeps same-account Office save-as replacement and subsequent upload, open and reveal working', async () => {
  const { path, deliver, post, rows, uploads, open } = await setup()
  await writeFile(path, 'first')
  deliver('A')
  const [original] = await rows(phone)
  await writeFile(path + '.tmp', 'edited')
  await rename(path + '.tmp', path)
  const [{ sourceId, sourceVersion }] = await rows(phone)
  expect(sourceId).toBe(original.sourceId)
  expect(sourceVersion).not.toBe(original.sourceVersion)
  const { ticket } = await (await post({ operation: 'prepare', sourceId })).json()
  expect((await post({ operation: 'upload', sourceId, confirmed: true, ticket })).ok).toBe(true)
  const mobile = { operation: 'mobileUpload', account: 'alice', sessionId: 'A', sourceId,
    requestId: 'mobile', grant: 'grant', expectedVersion: null, confirmed: true }
  expect((await post({ ...mobile, sourceVersion: original.sourceVersion })).status).toBe(409)
  expect((await post({ ...mobile, sourceVersion })).ok).toBe(true)
  expect(uploads).toEqual([['alice', 'edited'], ['alice', 'edited']])
  for (const operation of ['open', 'reveal']) expect((await post({ operation, sourceId })).ok).toBe(true)
  expect(open.mock.calls.map(([args]) => args)).toEqual([{ path }, { path, action: 'reveal' }])
})

it('applies a completed delivery even if the user switches back before the index write', async () => {
  const { path, login, deliver, rows } = await setup()
  await writeFile(path, 'alice')
  deliver('session-a')
  const [before] = await rows(phone)
  login('bob')
  await writeFile(path, 'bob')
  deliver('session-b')
  login('alice')
  expect(await rows(phone)).toEqual([{ sessionId: 'session-a', sourceId: before.sourceId,
    filename: 'budget.xlsx', unavailable: true }])
})

it('preserves legacy coordinates but refuses a disputed legacy path until a fresh delivery', async () => {
  const { path, index, login, deliver, install, rows, post } = await setup()
  await writeFile(path, 'book')
  deliver('session-a')
  const [{ sourceId }] = await rows(phone)
  const downgrade = async name => {
    const file = join(index, hash(name) + '.json')
    const [{ pathKey, ...row }] = JSON.parse(await readFile(file, 'utf8'))
    await writeFile(file, JSON.stringify([row]))
    await rm(join(index, 'owners', pathKey))
  }
  await downgrade('alice')
  install()
  expect((await rows(phone))[0]).toMatchObject({ sourceId, size: 4 })
  login('bob')
  await writeFile(path, 'second')
  deliver('session-b')
  await rows()
  await downgrade('bob')
  install()
  expect((await rows())[0].unavailable).toBe(true)
  login('alice')
  expect((await post({ operation: 'prepare', sourceId })).status).toBe(404)
  login('bob')
  deliver('session-b')
  expect((await rows())[0]).toMatchObject({ size: 6 })
  login('alice')
  expect((await rows(phone))[0]).toMatchObject({ sourceId, unavailable: true })
})

it('isolates equal filenames in different directories and refuses a lost ownership record', async () => {
  const { path, index, login, deliver, rows, post } = await setup()
  await writeFile(path, 'first')
  deliver('A')
  const [first] = await rows(phone)
  login('bob')
  const folder = join(index, 'other')
  await mkdir(folder)
  const other = join(folder, 'budget.xlsx')
  await writeFile(other, 'second')
  deliver('B', other)
  await rows()
  login('alice')
  expect(await rows(phone)).toEqual([first])
  const [{ pathKey }] = JSON.parse(await readFile(join(index, hash('alice') + '.json'), 'utf8'))
  await rm(join(index, 'owners', pathKey))
  expect((await post({ operation: 'prepare', sourceId: first.sourceId })).status).toBe(404)
  expect((await rows(phone))[0].unavailable).toBe(true)
})

it('treats a path through a directory alias as the same delivery location', async () => {
  const { path, index, deliver, login, rows } = await setup()
  await writeFile(path, 'alice')
  deliver('A')
  await rows()
  const alias = join(index, 'alias')
  await symlink(join(path, '..'), alias, 'junction')
  login('bob')
  await writeFile(path, 'bob')
  deliver('B', join(alias, 'budget.xlsx'))
  await rows()
  login('alice')
  expect((await rows(phone))[0].unavailable).toBe(true)
})

const useMode = process.platform !== 'win32' && process.getuid() !== 0
it.each(['owner-write', 'owner-directory', ...(useMode ? ['marker-write'] : [])])('keeps failed ownership changes blocked across reloads (%s)', async failure => {
  const { path, index, login, deliver, install, post, rows, uploads, request, open } = await setup()
  await writeFile(path, 'alice')
  deliver('A')
  const [{ sourceId, sourceVersion }] = await rows(phone)
  const { ticket } = await (await post({ operation: 'prepare', sourceId })).json()
  const owners = join(index, 'owners')
  const backup = join(index, 'previous-owners')
  const [{ pathKey }] = JSON.parse(await readFile(join(index, hash('alice') + '.json'), 'utf8'))
  const claim = join(owners, pathKey)
  login('bob')
  await writeFile(path, 'bob!!')
  // POSIX denies rename in a read-only directory. On Windows and under
  // root, a directory at the claim path gives a deterministic rename error.
  const readOnly = failure === 'marker-write' ? index : owners
  if (failure === 'owner-directory') {
    await rename(owners, backup)
    await writeFile(owners, 'unavailable')
  } else if (useMode) await chmod(readOnly, 0o500)
  else {
    await rename(claim, backup)
    await mkdir(claim)
  }
  try {
    deliver('B')
    expect(await rows()).toEqual([])
  } finally {
    if (failure === 'owner-directory') {
      await rm(owners)
      await rename(backup, owners)
    } else if (useMode) await chmod(readOnly, 0o700)
    else {
      await rm(claim, { recursive: true })
      await rename(backup, claim)
    }
  }
  login('alice')
  install()
  request.mockClear()
  expect(await rows(phone)).toEqual([{ sourceId, filename: 'budget.xlsx', sessionId: 'A', unavailable: true }])
  expect((await rows())[0]).toMatchObject({ sourceId, unavailable: true })
  for (const body of [
    { operation: 'prepare', sourceId }, { operation: 'open', sourceId }, { operation: 'reveal', sourceId },
    { operation: 'upload', sourceId, ticket, confirmed: true },
    { operation: 'mobileUpload', account: 'alice', sessionId: 'A', sourceId, sourceVersion,
      requestId: 'request', grant: 'grant', confirmed: true, expectedVersion: null }
  ]) expect((await post(body)).status).toBe(404)
  expect(request.mock.calls.every(([body]) => body.operation === 'list')).toBe(true)
  expect(open).not.toHaveBeenCalled()
  expect(uploads).toEqual([])
  login('bob')
  deliver('B')
  const [fresh] = await rows({ ...phone, account: 'bob' })
  expect(fresh.sourceVersion).toBeTruthy()
  install()
  const prepared = await (await post({ operation: 'prepare', sourceId: fresh.sourceId })).json()
  expect((await post({ operation: 'upload', sourceId: fresh.sourceId, ticket: prepared.ticket, confirmed: true })).ok).toBe(true)
  expect(uploads).toEqual([['bob', 'bob!!']])
  login('alice')
  expect((await rows(phone))[0].unavailable).toBe(true)
})
