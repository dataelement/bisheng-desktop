import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { configureGitBash } from '../../src/host/git-bash'

const temporary: string[] = []
afterEach(() => { for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true }) })

function fixture(enabled = true) {
  const root = mkdtempSync(join(tmpdir(), 'desktop-git-bash-'))
  temporary.push(root)
  const runtime = join(root, 'app.asar')
  mkdirSync(runtime)
  const feature = { schema: 1, mode: 'fallback', version: '2.56.1.2' }
  writeFileSync(join(runtime, 'package.json'), JSON.stringify(enabled ? { dshDesktopGitBash: feature } : {}))
  const payload = join(root, 'git-bash')
  for (const name of ['usr/bin/bash.exe', 'usr/bin/msys-2.0.dll', 'usr/bin/ls.exe', 'ucrt64/bin/git.exe', 'runtime.json']) {
    const file = join(payload, name)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, name === 'runtime.json' ? JSON.stringify({ schema: 1, version: feature.version, platform: 'win32', arch: 'x64' }) : 'fixture')
  }
  const patch = join(root, 'dsh-desktop-git-bash.patch.yml')
  writeFileSync(patch, '[]')
  const environment: NodeJS.ProcessEnv = { Path: 'C:\\Windows\\System32;C:\\node', DSH_DESKTOP_GIT_BASH_ACTIVE: '1', DSH_DESKTOP_GIT_BASH_EXE: 'untrusted' }
  const probe = vi.fn()
  return { root, runtime, payload, patch, environment, options: { platform: 'win32' as const, arch: 'x64', environment, powerShellCandidates: [] as string[], probe }, probe }
}

it('leaves standard Windows packages unchanged even when environment hints request Bash', () => {
  const f = fixture(false)
  expect(configureGitBash(f.runtime, f.options)).toBeUndefined()
  expect(f.environment.Path).toBe('C:\\Windows\\System32;C:\\node')
  expect(f.environment.PATH).toBeUndefined()
  expect(f.environment.DSH_DESKTOP_GIT_BASH_ACTIVE).toBe('0')
  expect(f.probe).not.toHaveBeenCalled()
})

it.each(['darwin', 'linux'] as const)('does not select Windows Git Bash on %s', platform => {
  const f = fixture()
  expect(configureGitBash(f.runtime, { ...f.options, platform })).toBeUndefined()
  expect(f.probe).not.toHaveBeenCalled()
})

it.each(['pwsh.exe', 'powershell.exe'])('retains %s instead of falling back', name => {
  const f = fixture()
  const powershell = join(f.root, name)
  writeFileSync(powershell, 'fixture')
  expect(configureGitBash(f.runtime, { ...f.options, powerShellCandidates: [powershell] })).toBeUndefined()
  expect(f.environment.Path).toBe('C:\\Windows\\System32;C:\\node')
  expect(f.probe).not.toHaveBeenCalled()
})

it('chooses this installation, probes before publishing state, and preserves the previous PATH', () => {
  const f = fixture()
  expect(configureGitBash(f.runtime, f.options)).toBe(f.patch)
  const executable = join(f.payload, 'usr/bin/bash.exe')
  expect(f.probe).toHaveBeenCalledExactlyOnceWith(executable, expect.objectContaining({
    PATH: [join(f.payload, 'ucrt64/bin'), join(f.payload, 'usr/bin'), join(f.payload, 'cmd'), 'C:\\Windows\\System32;C:\\node'].join(';')
  }))
  expect(f.environment.Path).toBeUndefined()
  expect(f.environment.DSH_DESKTOP_GIT_BASH_ACTIVE).toBe('1')
  expect(f.environment.DSH_DESKTOP_GIT_BASH_EXE).toBe(executable)
})

it.each(['usr/bin/msys-2.0.dll', 'usr/bin/bash.exe'])('refuses an incomplete %s without weakening execution policy', name => {
  const f = fixture()
  rmSync(join(f.payload, name))
  expect(() => configureGitBash(f.runtime, f.options)).toThrow('incomplete')
  expect(f.environment.PATH).toBeUndefined()
  expect(f.environment.DSH_DESKTOP_GIT_BASH_ACTIVE).toBe('0')
  expect(f.probe).not.toHaveBeenCalled()
})

it('preserves startup failures and does not publish a broken fallback', () => {
  const f = fixture()
  const error = new Error('restricted-token process creation failed')
  f.probe.mockImplementation(() => { throw error })
  expect(() => configureGitBash(f.runtime, f.options)).toThrow(error)
  expect(f.environment.Path).toBe('C:\\Windows\\System32;C:\\node')
  expect(f.environment.DSH_DESKTOP_GIT_BASH_ACTIVE).toBe('0')
})

it('rejects an unsupported architecture and a stale installation payload', () => {
  const f = fixture()
  expect(() => configureGitBash(f.runtime, { ...f.options, arch: 'arm64' })).toThrow('x64')
  writeFileSync(join(f.payload, 'runtime.json'), JSON.stringify({ schema: 1, version: 'old', platform: 'win32', arch: 'x64' }))
  expect(() => configureGitBash(f.runtime, f.options)).toThrow('does not match')
})
