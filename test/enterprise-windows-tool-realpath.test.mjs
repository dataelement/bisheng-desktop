import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'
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
