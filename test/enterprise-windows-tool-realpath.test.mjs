import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'
import { windowsWorkspaceFiles } from '../packages/dsh-desktop-enterprise/windows-workspace-files.js'
import { expect, test, vi } from 'vitest'
import { installWindowsRealpath, windowsFinalPath } from '../build/bisheng-windows-realpath.mjs'

test('host tools and ACL callers retry only with a confirmed final path', async () => {
  const denied = Object.assign(new Error('realpath'), { code: 'EPERM' })
  const sync = () => { throw denied }
  const cb = (_input, _opts, done) => queueMicrotask(() => done(denied))
  const api = { realpathSync: Object.assign(sync, { native: sync }), realpath: Object.assign(cb, { native: cb }), promises: { realpath: async () => { throw denied } } }
  const resolve = vi.fn(() => 'D:\\workspace')
  installWindowsRealpath(api, resolve)
  for (const fn of [api.realpathSync, api.realpathSync.native, promisify(api.realpath), promisify(api.realpath.native), api.promises.realpath]) {
    expect(await fn('R:\\workspace', 'buffer')).toEqual(Buffer.from('D:\\workspace'))
  }
  expect(() => api.realpathSync.native('R:\\alias\\..\\workspace')).toThrow(denied)
  expect(resolve).toHaveBeenCalledTimes(5)
  resolve.mockReturnValue(undefined)
  await expect(api.promises.realpath('R:\\workspace')).rejects.toBe(denied)
})

test.skipIf(process.platform !== 'win32')('Windows final-name resolution follows directory junctions and rejects missing paths', () => {
  const resolve = windowsFinalPath(createRequire(import.meta.url)('koffi'))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bisheng-finalpath-'))
  try {
    const target = path.join(dir, 'target')
    const alias = path.join(dir, 'alias')
    fs.mkdirSync(target)
    fs.symlinkSync(target, alias, 'junction')
    expect(resolve(alias)).toBe(fs.realpathSync.native(target))
    expect(resolve(path.join(dir, 'missing'))).toBeUndefined()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test.skipIf(process.platform !== 'win32')('PPT uses the Host fallback and still rejects an outside junction', () => {
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict'
    import fs from 'node:fs'
    import os from 'node:os'
    import path from 'node:path'
    import { installDesktopMappedRealpath } from './build/bisheng-windows-realpath.mjs'
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bisheng-ppt-workspace-'))
    try {
      const root = path.join(dir, 'workspace')
      const outside = path.join(dir, 'outside')
      fs.mkdirSync(root)
      fs.mkdirSync(outside)
      const alias = path.join(root, 'link')
      fs.symlinkSync(outside, alias, 'junction')
      const original = fs.promises.realpath.bind(fs.promises)
      fs.promises.realpath = async (input, options) => {
        if (input === root || input === alias) throw Object.assign(new Error('realpath denied'), { code: 'EPERM' })
        return original(input, options)
      }
      installDesktopMappedRealpath(process.cwd())
      const { workspaceDirectory } = await import('./packages/ppt-runtime/core/lib/workspace-directory.js')
      const exec = { agent: { session: { header: { cwd: root } } }, signal: new AbortController().signal }
      let cwd = root
      const ctx = { sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: root }) },
        workingDirectory: { ensure: async () => cwd } }
      assert.equal(await workspaceDirectory(ctx, exec), fs.realpathSync.native(root))
      cwd = alias
      await assert.rejects(workspaceDirectory(ctx, exec), /covered by the session workspace policy/)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  `])
})

test('new ESM and CommonJS plugins inherit realpath without a plugin adapter', () => {
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs'
    import os from 'node:os'
    import path from 'node:path'
    import assert from 'node:assert/strict'
    import { pathToFileURL } from 'node:url'
    import { createRequire, syncBuiltinESMExports } from 'node:module'
    import { installWindowsRealpath } from './build/bisheng-windows-realpath.mjs'
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'new-plugin-realpath-'))
    const input = 'X:/fixture'
    const denied = Object.assign(new Error('realpath'), { code: 'EPERM' })
    const sync = fs.realpathSync
    const cb = fs.realpath
    const denySync = fn => (p, ...args) => { if (p === input) throw denied; return fn(p, ...args) }
    const denyCb = fn => (p, ...args) => p === input ? queueMicrotask(() => args.at(-1)(denied)) : fn(p, ...args)
    fs.realpathSync = Object.assign(denySync(sync), { native: denySync(sync.native) })
    fs.realpath = Object.assign(denyCb(cb), { native: denyCb(cb.native) })
    const promise = fs.promises.realpath
    fs.promises.realpath = async (p, ...args) => { if (p === input) throw denied; return promise(p, ...args) }
    try {
      let retries = 0
      installWindowsRealpath(fs, p => { assert.equal(p, input); retries++; return dir })
      syncBuiltinESMExports()
      const read = 'async p => [realpathSync(p), realpathSync.native(p), await promisify(realpath)(p), await promisify(realpath.native)(p), await resolve(p)]'
      const esm = path.join(dir, 'plugin.mjs')
      const cjs = path.join(dir, 'plugin.cjs')
      fs.writeFileSync(esm, "import { realpathSync, realpath } from 'node:fs'; import { realpath as resolve } from 'fs/promises'; import { promisify } from 'node:util'; export default " + read)
      fs.writeFileSync(cjs, "const { realpathSync, realpath, promises: { realpath: resolve } } = require('fs'); const { promisify } = require('util'); module.exports = " + read)
      for (const plugin of [(await import(pathToFileURL(esm))).default, createRequire(import.meta.url)(cjs)]) {
        assert.deepEqual(await plugin(input), Array(5).fill(dir))
      }
      assert.equal(retries, 10)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  `])
})

test('legacy SMB opened names cannot stand in for a final path, and plugins see the failure stage', async () => {
  const closed = vi.fn()
  const dll = {
    CreateFileW: () => 1n,
    GetFinalPathNameByHandleW: (_handle, buffer, _capacity, flags) => {
      if (flags === 0) return 0
      const opened = '\\\\?\\UNC\\server\\share\\workspace'
      return buffer.write(opened, 'utf16le') / 2
    },
    NtQueryInformationFile: () => 0xc00000bb | 0,
    GetFileInformationByHandleEx: () => 0,
    CloseHandle: closed
  }
  const resolve = windowsFinalPath({ load: () => ({ func: name => dll[name] }) })
  const path = 'P:\\workspace'
  const denied = Object.assign(new Error('native realpath denied'), { code: 'EPERM', path, syscall: 'realpath' })
  const sync = () => { throw denied }
  const cb = (_p, _options, done) => done(denied)
  const api = { realpathSync: Object.assign(sync, { native: sync }), realpath: Object.assign(cb, { native: cb }),
    promises: { realpath: async () => { throw denied } } }
  installWindowsRealpath(api, resolve)
  for (const fn of [api.realpathSync, api.realpathSync.native, promisify(api.realpath), promisify(api.realpath.native), api.promises.realpath]) {
    await expect(Promise.resolve().then(() => fn(path))).rejects.toMatchObject({
      code: 'EPERM', path, syscall: 'realpath', cause: denied, message: expect.stringContaining('0xC00000BB')
    })
  }
  expect(closed).toHaveBeenCalledTimes(5)
})


test('workspace file operations validate session access, cancellation and relative components before opening anything', () => {
  const policy = { workspaceRoot: 'R:\\workspace', mode: 'workspace-write' }
  const accessAt = vi.fn()
  const files = windowsWorkspaceFiles({ resolve: () => policy }, () => ({ accessAt }))
  const controller = new AbortController()
  const exec = { agent: { session: {} }, signal: controller.signal }
  for (const name of ['../out', 'a/../out', '/root', 'C:/out', 'a\\b', 'a:stream', 'x/NUL.txt', 'a.']) {
    expect(() => files.writeNewFile(exec, name, Buffer.from('test'))).toThrow()
  }
  policy.mode = 'read-only'
  expect(() => files.createDirectory(exec, 'slides')).toThrow()
  expect(accessAt).not.toHaveBeenCalled()
  files.readFile(exec, 'slide.pptx', 100)
  expect(accessAt).toHaveBeenCalledWith(policy.workspaceRoot, ['slide.pptx'], 'read', undefined, 100)
  controller.abort()
  expect(() => files.readFile(exec, 'slide.pptx', 100)).toThrow()
})

test.skipIf(process.platform !== 'win32')('handle-relative writes, reads and publication reject an outward directory junction', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-handles-'))
  const root = path.join(tmp, 'root')
  const outside = path.join(tmp, 'outside')
  const exec = { agent: { session: {} }, signal: new AbortController().signal }
  const files = windowsWorkspaceFiles({ resolve: () => ({ mode: 'workspace-write', workspaceRoot: root }) })
  try {
    fs.mkdirSync(root)
    fs.mkdirSync(outside)
    fs.symlinkSync(outside, path.join(root, 'junction'), 'junction')
    expect(() => files.writeNewFile(exec, 'junction/escape', Buffer.from('outside'))).toThrow()
    expect(fs.readdirSync(outside)).toEqual([])
    files.ensureDirectory(exec, 'nested/child')
    files.ensureDirectory(exec, 'nested/child')
    expect(fs.statSync(path.join(root,'nested','child')).isDirectory()).toBe(true)
    files.createDirectory(exec, 'stage')
    files.writeNewFile(exec, 'stage/slide', Buffer.from('v1'))
    expect(() => files.writeNewFile(exec, 'stage/slide', Buffer.from('bad'))).toThrow()
    files.replaceFile(exec, 'stage/slide', Buffer.from('v2'))
    files.publishDirectory(exec, 'stage', 'deck')
    expect(files.readFile(exec, 'deck/slide', 8).toString()).toBe('v2')
    expect(() => files.readFile(exec, 'deck/slide', 1)).toThrow()
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
