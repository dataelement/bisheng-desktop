import { execFileSync } from 'node:child_process'
import { test } from 'vitest'

test('registered Windows drive paths survive realpath failure through session creation, reuse and prompt preparation', () => {
  execFileSync(process.execPath, ['--input-type=module', '-e', String.raw`
    import assert from 'node:assert/strict'
    import fs from 'node:fs/promises'
    import { createRequire, syncBuiltinESMExports } from 'node:module'
    import { Context } from '@deepseek-ai/cordis'
    import { dirname, join } from 'node:path'
    import { pathToFileURL } from 'node:url'

    const { ApiSessionAgentController } = await import('./node_modules/@deepseek-ai/dsh-api-session-controller/lib/types/agent.js')
    const { SessionCommandController } = await import('./node_modules/@deepseek-ai/dsh-api-session-controller/lib/types/commands.js')
    const { WorkingDirectoryService } = await import('@deepseek-ai/dsh-working-directory')
    const { fsErrorFromErrno } = await import('@deepseek-ai/dsh-fs')
    const require = createRequire(import.meta.url)
    const entry = require.resolve('@deepseek-ai/dsh-workspace')
    const realPlatform = process.platform
    const statPath = fs.stat.bind(fs)
    const nativeRealpath = fs.realpath.bind(fs)
    const directory = await statPath(process.cwd())
    const file = await statPath(entry)
    const canonical = await nativeRealpath(process.cwd())
    const eperm = Object.assign(new Error('realpath failed'), { code: 'EPERM' })
    const enoent = Object.assign(new Error('directory missing'), { code: 'ENOENT' })
    const ioError = Object.assign(new Error('I/O failure'), { code: 'EIO' })
    const driveRoot = 'P:\\'
    const unknown = Object.assign(new Error('realpath failed at drive root'), { code: 'UNKNOWN' })
    let statCalls = 0
    fs.realpath = async input => {
      if (input === driveRoot || input === 'P:/') throw unknown
      if (input === 'P:/good') return 'P:\\good'
      if (input === 'P:/io-error') throw ioError
      if (input.startsWith('P:/error-')) throw Object.assign(new Error('realpath failed'), { code: input.slice(9) })
      if (input === '/workspace' || /^[Pp]:/.test(input) || input.startsWith('//')) throw eperm
      return nativeRealpath(input)
    }
    fs.stat = async input => {
      statCalls += 1
      if (input === 'P:/file') return file
      if (input === 'P:/missing') throw enoent
      return directory
    }
    const denied = Object.assign(new Error('directory not readable'), { code: 'EACCES' })
    let deniedProbe
    let openHandles = 0
    fs.access = async path => {
      assert.match(path, /^P:/)
      if (deniedProbe === 'access') throw denied
    }
    fs.opendir = async path => {
      assert.match(path, /^P:/)
      openHandles++
      return {
        read: async () => { if (deniedProbe === 'read') throw denied; return null },
        close: async () => { openHandles-- }
      }
    }
    fs.mkdir = async path => { assert.notEqual(path, driveRoot) }
    syncBuiltinESMExports()
    const bundled = await import(pathToFileURL(entry))
    const modular = await import(pathToFileURL(join(dirname(entry), 'types/paths.js')))
    for (const { realpathNormalize: resolve } of [bundled, modular]) {
      Object.defineProperty(process, 'platform', { value: realPlatform })
      assert.equal(await resolve(process.cwd()), canonical)
      Object.defineProperty(process, 'platform', { value: 'win32' })
      const start = statCalls
      assert.equal(await resolve('P:/good'), 'P:\\good')
      await assert.rejects(resolve('P:relative'), /not fully qualified/)
      await assert.rejects(resolve('P:/alias/../workspace'), error => error === eperm)
      await assert.rejects(resolve('//server/share/workspace'), error => error === eperm)
      await assert.rejects(resolve('P:/io-error'), error => error === ioError)
      assert.equal(statCalls, start)
      assert.equal(await resolve(driveRoot), driveRoot)
      for (const code of ['EPERM', 'UNKNOWN', 'EACCES', 'ENOENT']) {
        assert.equal(await resolve('P:/error-' + code), 'P:\\error-' + code)
      }
      assert.equal(await resolve('P:/workspace/'), 'P:\\workspace')
      assert.equal(await resolve('P:\\workspace'), 'P:\\workspace')
      await assert.rejects(resolve('P:/file'), error => error === eperm)
      await assert.rejects(resolve('P:/missing'), error => error === enoent)
      Object.defineProperty(process, 'platform', { value: 'linux' })
      await assert.rejects(resolve('/workspace'), error => error === eperm)
    }
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const records = new Map()
    records.put = records.set.bind(records)
    records.update = (id, apply) => { const next = apply(records.get(id)); records.set(id, next); return next }
    let state = { initialized: true, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [] }
    const ctx = new Context()
    ctx.provide('sessionPersistence', { list: () => [] })
    ctx.provide('storageDomain', { open: () => ({
      global: { get: () => state, set: next => { state = next } },
      table: () => records,
      close() {}
    }) })
    await ctx.plugin(bundled.WorkspaceRegistry)
    const registry = ctx.workspaceRegistry
    const created = await registry.create('P:/javadev5')
    assert.equal(created.path, 'P:\\javadev5')
    assert.equal((await registry.resolveByPath('P:/javadev5/')).id, created.id)
    assert.equal((await registry.create('P:\\javadev5')).id, created.id)
    const root = await registry.create(driveRoot)
    assert.equal(root.path, driveRoot)
    assert.equal((await registry.create('P:/')).id, root.id)
    assert.equal(records.size, 2)
    const agents = new Map()
    const providerError = (path, code = 'EPERM', syscall = 'realpath') => fsErrorFromErrno('resolve', path,
      Object.assign(new Error('directory resolution failed'), { path, code, syscall }))
    const missingCheckout = 'P:/removed-checkout'
    ctx.provide('fs', {
      resolve: async path => { if (path === missingCheckout) return { displayPath: path }; throw providerError(path) },
      stat: async () => undefined
    })
    ctx.provide('sessions', { get: id => agents.get(id)?.session })
    ctx.provide('agents', {
      get: id => agents.get(id),
      turnBoundaryOf: () => ({ openTurnStartSeq: null, lastTurn: 0 }),
      create: async ({ sessionId, meta }) => {
        const agent = { id: sessionId, ctx, session: { header: { id: sessionId, ...meta } } }
        agents.set(sessionId, agent)
        return { agent }
      }
    })
    ctx.provide('agentDefaultModel', {})
    const controller = new ApiSessionAgentController(ctx)
    const commands = new SessionCommandController(ctx, controller, process.cwd())
    for (const workspace of [root, created]) {
      const { sessionId } = await commands.create({ workspaceId: workspace.id })
      const agent = agents.get(sessionId)
      assert.equal(agent.session.header.cwd, workspace.path)
      assert.ok(workspace.sessionIds.includes(sessionId))
      assert.equal((await commands.create({ workspaceId: workspace.id, sessionId })).sessionId, sessionId)
    }

    // Run the working-directory listener used to prepare the first prompt and a restored Session.
    ctx.provide('sessionProjections', { register: () => ({ stateOf: session => session.checkout ?? session.header.cwd }) })
    ctx.provide('systemPrompt', { context: () => {}, getContextOrder: () => 0 })
    await ctx.plugin(WorkingDirectoryService, { defaultDirectory: process.cwd() })
    const agent = agents.get(created.sessionIds[0])
    const assembly = { contexts: [] }
    await ctx.waterfall('system-prompt/assemble', assembly, { agent }, async () => assembly)
    assert.ok(assembly.contexts.some(item => item.text.includes(JSON.stringify(created.path))))
    assert.equal(await ctx.workingDirectory.ensure({ ...agent, session: { header: { ...agent.session.header } } }), created.path)
    const restored = { ...agent, inject() {}, session: {
      header: agent.session.header, checkout: missingCheckout,
      append(type, data) { assert.equal(type, 'workspace-root/change'); this.checkout = data.cwd }
    } }
    assert.equal(await ctx.workingDirectory.ensure(restored), created.path)
    assert.equal(restored.session.checkout, created.path)
    await assert.rejects(ctx.workingDirectory.set(agent, root.path), error => error.code === 'FS_PERMISSION_DENIED')
    for (const probe of ['access', 'read']) {
      deniedProbe = probe
      await assert.rejects(controller.canonical(created.path), error => error === denied)
      await assert.rejects(ctx.workingDirectory.ensure(agent), error => error === denied)
      assert.equal(openHandles, 0)
    }
    deniedProbe = undefined
    for (const error of [
      providerError(created.path, 'EIO'), providerError(created.path, 'EACCES', 'open'),
      providerError(root.path), Object.assign(providerError(created.path), { code: 'FS_SANDBOX_DENIED' })
    ]) {
      await assert.rejects(registry.readableSessionCwd(created.path, error), value => value === error)
    }
    await assert.rejects(controller.canonical('P:/unregistered'), error => error.code === 'FS_PERMISSION_DENIED')
    await ctx.fiber.dispose()
  `], { timeout: 10_000, stdio: 'pipe' })
})

test.skipIf(process.platform !== 'win32')('the local Windows filesystem keeps target resolution strict while session cwd can use a readable drive', async () => {
  // Only the native realpath operation is fault-injected. Windows performs the actual
  // drive mapping, directory access, enumeration and missing-directory checks.
  execFileSync(process.execPath, ['--input-type=module', '-e', String.raw`
    import assert from 'node:assert/strict'
    import { execFileSync } from 'node:child_process'
    import fs from 'node:fs'
    import { mkdtemp, mkdir, rm } from 'node:fs/promises'
    import { tmpdir } from 'node:os'
    import { join } from 'node:path'
    import { Context } from '@deepseek-ai/cordis'
    import { WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'

    const source = await mkdtemp(join(tmpdir(), 'bisheng-mapped-'))
    const subst = join(process.env.SystemRoot, 'System32', 'subst.exe')
    let mapped
    try {
      for (const letter of 'PQRSTUVWXYZ') {
        if (fs.existsSync(letter + ':\\')) continue
        try {
          execFileSync(subst, [letter + ':', source], { stdio: 'pipe' })
          mapped = letter + ':'
          break
        } catch { /* Another mapping can already own the drive letter. */ }
      }
      assert.ok(mapped, 'a free Windows drive letter is required')
      const root = mapped + '\\'
      const folder = join(root, 'javadev5')
      await mkdir(folder)
      const native = fs.realpath.native
      fs.realpath.native = (path, ...args) => {
        if (path === root || path === folder) {
          const cause = Object.assign(new Error('mapped drive'), { path, syscall: 'realpath', code: 'EPERM' })
          return args.at(-1)(cause)
        }
        return native(path, ...args)
      }
      const { LocalFileSystem } = await import('@deepseek-ai/dsh-fs-local')
      const ctx = new Context()
      try {
        await ctx.plugin(LocalFileSystem, { cwd: source })
        const registry = { list: () => [{ path: folder }, { path: root }] }
        const recover = async path => {
          try { return ctx.fs.processPath(await ctx.fs.resolve(path)) }
          catch (error) { return WorkspaceRegistry.prototype.readableSessionCwd.call(registry, path, error) }
        }
        assert.equal(await recover(root), root)
        assert.equal(await recover(folder), folder)
        await assert.rejects(ctx.fs.resolve(folder), error => error.code === 'FS_PERMISSION_DENIED')
        await rm(folder, { recursive: true })
        await assert.rejects(recover(folder), error => error.code === 'ENOENT')
      } finally {
        await ctx.fiber.dispose()
        fs.realpath.native = native
      }
    } finally {
      if (mapped) execFileSync(subst, [mapped, '/D'])
      await rm(source, { recursive: true, force: true })
    }
  `], { timeout: 30_000, stdio: 'pipe' })
})
