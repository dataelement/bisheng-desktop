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
  let emit, observed, route, dispose, account, guidance, version = 0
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
      inject: (_, install) => install({ systemPrompt: {
        getSectionOrder: () => 9000, section: section => { guidance = section.text }
      } }),
      on: (name, fn) => { if (name === 'fs/observed') observed = fn; else emit = fn }, effect: fn => { dispose = fn() },
      connection: { fetch: { register: spec => { route = spec.fetch } } },
      sessionQuery: { readEvent: async ({ sessionId, seq }) => ({ target: history.get(sessionId)[seq] }) },
      workspaceFiles: { scopeOf: async id => {
          if (id === 'queued') await new Promise(resolve => setTimeout(resolve, 75))
          return { workspaceRoot: root }
        },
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
  function start(id, { header = {}, turn = 1, firstLiveSeq = 0 } = {}) {
    const session = { id, header, firstLiveSeq }
    const events = history.get(id) ?? []
    history.set(id, events)
    const send = (type, data) => {
      const seq = events.length
      const event = { type, seq, time: 900 + seq, data: { turn, ...data } }
      events.push(event)
      emit(session, event)
    }
    send('turn/start')
    const text = guidance({ session })
    const folder = text.match(/output\/[0-9a-f]+\//)?.[0]
    if (!header.origin && !firstLiveSeq) {
      expect(folder).toBeTruthy()
      expect(guidance({ session })).toBe(text)
      expect(text).toContain('bisheng-work-')
    }
    return { dir: folder && join(root, folder.slice(0, -1)), send,
      mutation: (name, path) => observed?.(path, { kind: 'present' }, { name, agent: { session } }),
      finish: (kind = 'completed') => send('turn/end', { reason: { kind } }) }
  }
  return { path, index, login, deliver, install, post, rows, uploads, open, request, guidance, start, root, history }
}

it('guides only signed-in main sessions to present finished files and exclude references', async () => {
  const { guidance, login } = await setup()
  const main = { session: { header: {} } }
  expect(guidance(main)).toMatch(/present.*reference materials/)
  expect(guidance({ session: { header: { origin: 'rewind' } } })).toBe(guidance(main))
  for (const header of [{ origin: 'side' }, { origin: 'subagent' }, { delegationDepth: 1 }]) {
    expect(guidance({ session: { header } })).toBe('')
  }
  expect(guidance({})).toBe('')
  login(undefined)
  expect(guidance(main)).toBe('')
})

it.each(['测试文档.MD', '图表.png', 'report.pdf', 'video.mp4', 'archive.zip', 'data.自定义', 'README', 'index.html', 'job.command'])(
  'indexes %s locally and sends only the confirmed bytes', async filename => {
    const { index, deliver, rows, post, uploads, install, open } = await setup()
    const path = join(index, '..', filename)
    const content = '# 本轮交付\n'
    await writeFile(path, content)
    deliver('finished', path)
    const [row] = await rows()
    expect(row).toMatchObject({ filename, size: Buffer.byteLength(content) })
    if (['index.html', 'job.command', 'README'].includes(filename)) {
      expect(row.revealOnly).toBe(true)
      expect((await post({ operation: 'open', sourceId: row.sourceId })).status).toBe(403)
      expect((await post({ operation: 'reveal', sourceId: row.sourceId })).ok).toBe(true)
      expect(open.mock.calls.map(([args]) => args)).toEqual([{ path, action: 'reveal' }])
    }
    install()
    expect((await rows(phone))[0]).toMatchObject({ sourceId: row.sourceId, filename: row.filename })
    const { ticket } = await (await post({ operation: 'prepare', sourceId: row.sourceId })).json()
    const command = { operation: 'upload', sourceId: row.sourceId, ticket }
    expect((await post(command)).status).toBe(400)
    expect(uploads).toEqual([])
    expect((await post({ ...command, confirmed: true })).ok).toBe(true)
    expect(uploads).toEqual([['alice', content]])
  })

it('does not index a directory or a presented file beyond the session workspace', async () => {
  const { index, deliver, rows, uploads } = await setup()
  const outside = await mkdtemp(join(tmpdir(), 'work-outside-'))
  onTestFinished(() => rm(outside, { recursive: true, force: true }))
  const external = join(outside, 'reference.md')
  await writeFile(external, 'reference')
  await mkdir(index, { recursive: true })
  deliver('directory', index)
  deliver('outside', external)
  expect(await rows()).toEqual([])
  expect(uploads).toEqual([])
})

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

it('collects only this completed output batch, preserves explicit cards and rechecks provenance after restart', async () => {
  const { root, start, rows, install, history, post, uploads } = await setup()
  const a = start('main'), b = start('other')
  expect(a.dir).not.toBe(b.dir)
  for (const dir of [a.dir, b.dir]) await mkdir(dir, { recursive: true })
  const custom = join(root, '交付给用户.pdf')
  const card = join(a.dir, '同一份.zip')
  for (const file of [custom, card, join(a.dir, 'README'), join(b.dir, '未完成.docx'),
    join(root, 'output', '旧文件.md'), join(root, '参考资料.md')]) await writeFile(file, 'final')
  await symlink(custom, join(a.dir, '别名'))
  await mkdir(join(a.dir, 'nested'))
  a.send('deliverables/presented', { callId: 'p', files: [{ path: card }, { path: custom }] })
  expect(await rows()).toEqual([])
  a.finish()
  b.finish('cancelled')
  const result = await rows()
  expect(result.map(r => r.filename).sort()).toEqual(['README', '交付给用户.pdf', '同一份.zip'].sort())
  expect(result.find(r => r.filename === '同一份.zip')).toMatchObject({ seq: 1, index: 0 })
  expect(uploads).toEqual([])
  install()
  const [auto] = (await rows()).filter(r => r.filename === 'README')
  expect(auto.unavailable).toBeFalsy()
  expect(auto.output).toBe(true)
  expect(auto.outputEnd).toBe(2)
  expect(result.filter(row => row.outputEnd != null).map(row => row.filename)).toEqual(['README'])
  const { ticket } = await (await post({ operation: 'prepare', sourceId: auto.sourceId })).json()
  expect((await post({ operation: 'upload', sourceId: auto.sourceId, confirmed: true, ticket })).ok).toBe(true)
  expect(uploads).toEqual([['alice', 'final']])
  history.get('main').at(-1).data.reason.kind = 'failed'
  expect((await post({ operation: 'prepare', sourceId: auto.sourceId })).ok).toBe(false)
})

it('accepts successful output writes without present, not unrelated writes, read results or error results', async () => {
  const { root, start, rows } = await setup()
  const a = start('writes')
  await mkdir(join(root, 'output'))
  for (const [name, operation, isError] of [['output/成品.md', 'create', false], ['草稿.md', 'create', false],
    ['output/error', 'update', true], ['output/reference.pdf', 'read', false]]) {
    const path = join(root, name)
    await writeFile(path, 'item')
    a.send('tool/result', { message: { role: 'tool', toolCallId: 'w', isError }, meta: { operation, path } })
  }
  a.finish()
  expect(await rows()).toMatchObject([{ filename: '成品.md', output: true, outputEnd: 5 }])
})

it('does not adopt a redirected output directory or a turn completed under another account', async () => {
  const { root, start, rows, login } = await setup()
  const a = start('first')
  await mkdir(join(root, 'output'))
  const source = join(root, 'references')
  await mkdir(source)
  await writeFile(join(source, 'input.md'), 'private')
  await symlink(source, a.dir, 'dir')
  a.finish()
  expect(await rows()).toEqual([])
  const b = start('second')
  await mkdir(b.dir)
  await writeFile(join(b.dir, 'different'), 'retained')
  login('bob')
  b.finish()
  expect(await rows()).toEqual([])
  login('alice')
  expect(await rows()).toEqual([])
})

it('excludes OS metadata and office locks from automatic output, retaining real dotfiles', async () => {
  const { start, rows } = await setup()
  const a = start('hidden')
  await mkdir(a.dir, { recursive: true })
  for (const name of ['.DS_Store', 'Thumbs.db', 'desktop.ini', '~$report.docx', '.gitignore']) {
    const path = join(a.dir, name)
    await writeFile(path, 'bytes')
    a.send('tool/result', { message: { role: 'tool', toolCallId: 'w', isError: false }, meta: { operation: 'create', path } })
  }
  a.finish()
  expect((await rows()).map(r => r.filename)).toEqual(['.gitignore'])
})

it('does not collect writes into another batch or scratch folder, but revokes the prior account on overwrite', async () => {
  const { start, rows, login, post, root, install } = await setup()
  const a = start('first')
  await mkdir(a.dir, { recursive: true })
  const path = join(a.dir, 'shared.csv')
  await writeFile(path, 'alice')
  a.finish()
  const [prior] = await rows()
  login('bob')
  const b = start('second')
  await mkdir(join(root, 'output', 'tmp'))
  for (const target of [path, join(root, 'output', 'tmp', 'draft.md')]) {
    await writeFile(target, 'bob')
    b.send('tool/result', { message: { role: 'tool', toolCallId: 'w', isError: false }, meta: { operation: 'update', path: target } })
  }
  b.finish()
  expect(await rows()).toEqual([])
  login('alice')
  install()
  expect((await rows())[0].unavailable).toBe(true)
  expect((await post({ operation: 'prepare', sourceId: prior.sourceId })).status).toBe(404)
})

it.each(['cancelled', 'failed', 'switch', 'edit', 'apply_patch', 'write', 'edit-result'])(
  'revokes an overwritten path immediately, even if the writer never delivers (%s)', async mode => {
    const { start, login, rows, install, post, uploads } = await setup()
    const a = start('owner')
    await mkdir(a.dir, { recursive: true })
    const path = join(a.dir, 'shared.csv')
    await writeFile(path, 'alice')
    a.finish()
    const [prior] = await rows()
    const prepare = { operation: 'prepare', sourceId: prior.sourceId }
    const { ticket } = await (await post(prepare)).json()
    login('bob')
    const b = start('writer')
    await writeFile(path, 'bob')
    if (['write', 'edit', 'apply_patch'].includes(mode)) b.mutation(mode, path)
    else b.send('tool/result', { message: { role: 'tool', toolCallId: 'w', isError: false },
      meta: mode === 'edit-result' ? { path, diffs: [] } : { operation: 'update', path } })
    if (mode !== 'switch') b.finish(mode === 'failed' ? 'failed' : 'cancelled')
    expect(await rows()).toEqual([])
    login('alice')
    install()
    expect((await rows())[0].unavailable).toBe(true)
    expect((await post(prepare)).status).toBe(404)
    expect((await post({ operation: 'upload', sourceId: prior.sourceId, ticket, confirmed: true })).status).toBe(404)
    expect(uploads).toEqual([])
  })

it('does not revoke on a read, failed write, or same-owner edit', async () => {
  const { start, login, rows } = await setup()
  const a = start('a')
  await mkdir(a.dir, { recursive: true })
  const path = join(a.dir, 'file.md')
  await writeFile(path, 'original')
  a.finish()
  const [prior] = await rows()
  login('bob')
  const b = start('reader')
  b.mutation('read', path)
  b.send('tool/result', { message: { role: 'tool', toolCallId: 'w', isError: true }, meta: { operation: 'update', path } })
  b.finish()
  expect(await rows()).toEqual([])
  login('alice')
  const own = start('edit')
  await writeFile(path, 'updated')
  own.mutation('edit', path)
  own.finish()
  const [after] = await rows()
  expect(after.sourceId).toBe(prior.sourceId)
  expect(after.unavailable).toBeFalsy()
})

it.each(['legacy', 'restart'])('protects a %s index before a pending overwrite has drained', async mode => {
  const { start, login, deliver, rows, install, post, path, index } = await setup()
  await writeFile(path, 'alice')
  deliver('baseline')
  const [{ sourceId }] = await rows()
  if (mode === 'legacy') {
    const file = join(index, hash('alice') + '.json')
    const [{ pathKey, ...row }] = JSON.parse(await readFile(file, 'utf8'))
    await writeFile(file, JSON.stringify([row]))
    await rm(join(index, 'owners', pathKey))
    install()
  }
  login('bob')
  const b = start('later')
  await writeFile(path, 'bob')
  // No intervening list or fetch is required to flush a revocation.
  start('queued').finish()
  b.mutation('apply_patch', path)
  b.finish('cancelled')
  login('alice')
  install()
  expect((await post({ operation: 'prepare', sourceId })).status).toBe(404)
  expect((await rows())[0].unavailable).toBe(true)
  install()
  expect((await post({ operation: 'prepare', sourceId })).status).toBe(404)
})

function written(turn, path) {
  turn.send('tool/result', { message: { role: 'tool', toolCallId: 'write', isError: false },
    meta: { operation: 'update', path } })
}

it.each(['child-result', 'child-fs', 'reload-result', 'reload-fs'])(
  'revokes across %s without admitting a delivery from an ineligible turn', async mode => {
    const { start, path, deliver, login, rows, install, post, uploads } = await setup()
    await writeFile(path, 'alice')
    deliver('a')
    const [{ sourceId }] = await rows()
    const prepare = { operation: 'prepare', sourceId }
    const { ticket } = await (await post(prepare)).json()
    login('bob')
    const child = mode.startsWith('child')
    const b = start('b', child ? { header: { origin: 'subagent', delegationDepth: 1 } } : {})
    if (!child) install()
    await writeFile(path, 'bob')
    if (mode.endsWith('fs')) b.mutation('edit', path)
    else written(b, path)
    b.send('deliverables/presented', { callId: 'p', files: [{ path }] })
    b.finish(mode.endsWith('fs') ? 'completed' : 'cancelled')
    expect(await rows()).toEqual([])
    login('alice')
    install()
    expect((await rows())[0].unavailable).toBe(true)
    expect((await post(prepare)).status).toBe(404)
    expect((await post({ operation: 'upload', sourceId, ticket, confirmed: true })).status).toBe(404)
    expect(uploads).toEqual([])
  })

it.each(['write', 'card', 'batch', 'no-write'])('does not reclaim %s after A to B to A', async kind => {
  const { start, login, rows, root, uploads } = await setup()
  const a = start('first')
  await mkdir(a.dir, { recursive: true })
  const path = join(kind === 'batch' ? a.dir : join(root, 'output'), 'shared.md')
  await writeFile(path, 'alice')
  if (kind === 'card') a.send('deliverables/presented', { callId: 'p', files: [{ path }] })
  else if (kind !== 'batch') written(a, path)
  login('bob')
  if (kind !== 'no-write') {
    const b = start('second')
    await writeFile(path, 'bob')
    written(b, path)
    b.finish('cancelled')
    expect(await rows()).toEqual([])
  }
  login('alice')
  a.finish()
  expect(await rows()).toEqual([])
  expect(uploads).toEqual([])
})

it('does not treat historical write results as new mutations', async () => {
  const { start, login, deliver, path, rows } = await setup()
  await writeFile(path, 'alice')
  deliver('first')
  const [before] = await rows()
  login('bob')
  const replay = start('restored', { firstLiveSeq: 10 })
  written(replay, path)
  replay.finish()
  login('alice')
  expect(await rows()).toEqual([before])
})

it.each([true, false])('preserves an existing card only when still verifiable (%s)', async valid => {
  const { start, root, rows, install, history } = await setup()
  await mkdir(join(root, 'output'))
  const path = join(root, 'output', 'report.md')
  const a = start('work')
  await writeFile(path, 'version one')
  a.send('deliverables/presented', { callId: 'p', files: [{ path }] })
  a.finish()
  const [original] = await rows()
  if (!valid) history.get('work')[1].data.files = []
  const b = start('work', { turn: 2 })
  await writeFile(path, 'second version')
  written(b, path)
  b.finish()
  const result = await rows()
  expect(result).toHaveLength(1)
  expect(result[0]).toMatchObject({ sourceId: original.sourceId, seq: valid ? 1 : 4, size: 14 })
  install()
  expect(await rows()).toEqual(result)
  const c = start('other')
  written(c, path)
  c.finish()
  const both = await rows()
  expect(new Set(both.map(row => row.sessionId))).toEqual(new Set(['work', 'other']))
  expect(new Set(both.map(row => row.sourceId)).size).toBe(2)
})

it('invalidates only the pending path overwritten by an unattributed live mutation', async () => {
  const { start, rows } = await setup()
  const main = start('main')
  await mkdir(main.dir, { recursive: true })
  const shared = join(main.dir, 'shared.md')
  const safe = join(main.dir, 'safe.md')
  await writeFile(shared, 'first')
  await writeFile(safe, 'untouched')
  written(main, shared)
  const untracked = start('restored', { firstLiveSeq: 10 })
  await writeFile(shared, 'unknown')
  untracked.mutation('apply_patch', shared)
  main.finish()
  expect((await rows()).map(row => row.filename)).toEqual(['safe.md'])
})

it('preserves verified same-owner edits by a child and permits a fresh turn after re-login', async () => {
  const { start, login, path, rows, deliver, post } = await setup()
  await writeFile(path, 'first')
  deliver('original')
  const [{ sourceId }] = await rows()
  const child = start('child', { header: { origin: 'subagent', delegationDepth: 1 } })
  await writeFile(path, 'second')
  child.mutation('edit', path)
  written(child, path)
  child.finish()
  expect((await post({ operation: 'prepare', sourceId })).status).toBe(200)
  login('bob')
  login('alice')
  const fresh = start('new')
  await mkdir(fresh.dir, { recursive: true })
  await writeFile(join(fresh.dir, 'fresh.md'), 'new')
  fresh.finish()
  expect((await rows()).map(row => row.sessionId).sort()).toEqual(['new', 'original'])
})
