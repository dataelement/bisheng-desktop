import { execFileSync } from 'node:child_process'
import { test } from 'vitest'

test('the shipped workspace resolver recovers from Windows drive-path realpath errors only for directories', () => {
  execFileSync(process.execPath, ['--input-type=module', '-e', String.raw`
    import assert from 'node:assert/strict'
    import fs from 'node:fs/promises'
    import { createRequire, syncBuiltinESMExports } from 'node:module'
    import { Context } from '@deepseek-ai/cordis'
    import { dirname, join } from 'node:path'
    import { pathToFileURL } from 'node:url'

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
    await ctx.fiber.dispose()
  `], { timeout: 10_000, stdio: 'pipe' })
})
