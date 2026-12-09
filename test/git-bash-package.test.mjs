import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { payloadFiles, verifyPayload, REQUIRED_FILES } from '../scripts/git-bash/payload.cjs'
import { loadOverlayPatches, composeEntries } from '@deepseek-ai/dsh-app-boot'

const require = createRequire(import.meta.url)
const lock = require('../scripts/git-bash/lock.json')
const temporary = []
afterEach(() => { for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true }) })

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'git-bash-payload-'))
  temporary.push(root)
  for (const name of [...REQUIRED_FILES, 'usr/bin/extra-runtime.dll']) {
    const file = join(root, name)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, 'fixture ' + name)
  }
  const metadata = { schema: 1, version: lock.version, platform: lock.platform, arch: lock.arch, archiveSha256: lock.sha256, files: payloadFiles(root) }
  writeFileSync(join(root, 'runtime.json'), JSON.stringify(metadata))
  return root
}

it('only includes the complete payload in the explicit Windows custom configuration', () => {
  const { build } = require('../package.json')
  const custom = require('../electron-builder.git-bash.cjs')
  expect(build.extraMetadata?.dshDesktopGitBash).toBeUndefined()
  expect(JSON.stringify(build.extraResources)).not.toContain('git-bash')
  expect(custom.extraMetadata.dshDesktopGitBash).toEqual({ schema: 1, mode: 'always', version: lock.version })
  expect(custom.win.extraResources).toContainEqual({ from: '.build/git-bash', to: 'git-bash' })
  expect(custom.extraResources).toEqual(build.extraResources)
  expect(custom.nsis.artifactName).not.toBe(build.nsis.artifactName)
  expect(custom.nsis.artifactName).toContain('git-bash')
})

it('inventories supporting DLLs and license notices and rejects tampering or extra files', () => {
  const root = fixture()
  expect(verifyPayload(root, lock).files['usr/bin/extra-runtime.dll']).toBeDefined()
  expect(verifyPayload(root, lock).files['LICENSE.txt']).toBeDefined()
  writeFileSync(join(root, 'usr/bin/extra-runtime.dll'), 'tampered')
  expect(() => verifyPayload(root, lock)).toThrow('integrity')
  const second = fixture()
  writeFileSync(join(second, 'unexpected.exe'), 'extra')
  expect(() => verifyPayload(second, lock)).toThrow('integrity')
})

it('rejects missing files, links and mismatched release identities', () => {
  const root = fixture()
  rmSync(join(root, 'usr/bin/msys-2.0.dll'))
  expect(() => verifyPayload(root, lock)).toThrow('missing')
  const second = fixture()
  symlinkSync(join(second, 'usr'), join(second, 'link'), 'junction')
  expect(() => verifyPayload(second, lock)).toThrow('links')
  expect(() => verifyPayload(fixture(), { ...lock, sha256: '0'.repeat(64) })).toThrow('lock')
  const third = fixture()
  writeFileSync(join(third, 'runtime.json'), 'null')
  expect(() => verifyPayload(third, lock)).toThrow('lock')
})

it('selects the Bash executor and leaves model tools scoped to session presets', () => {
  const patches = loadOverlayPatches('fixture', fileURLToPath(new URL('../build/dsh-desktop-git-bash.patch.yml', import.meta.url)))
  const entries = composeEntries([[{ insert: [
    { id: 'bash-sandbox', name: '@deepseek-ai/dsh-bash-sandbox', disabled: true },
    { id: 'pwsh-sandbox', name: '@deepseek-ai/dsh-pwsh-sandbox' },
    { id: 'tool-bash', name: '@deepseek-ai/dsh-tool-bash', disabled: true },
    { id: 'tool-pwsh', name: '@deepseek-ai/dsh-tool-pwsh' },
    { id: 'sandbox', name: '@deepseek-ai/dsh-sandbox-local' },
    { id: 'terminal-controller', name: '@deepseek-ai/dsh-api-terminal-controller' }
  ] }], patches])
  expect(entries.filter(row => row.disabled !== true).map(row => row.id)).toEqual(['bash-sandbox', 'sandbox', 'terminal-controller'])
  expect(entries.find(row => row.id === 'terminal-controller').config.shell.name).toBe('Git Bash')
  expect(readFileSync(new URL('../build/dsh-desktop-git-bash.patch.yml', import.meta.url), 'utf8')).not.toContain('danger-full-access')
})

it.each(['standard', 'ptc', 'cordis', 'minimal'])('adapts the installed %s preset including its session shell guidance', async preset => {
  const { gitBashPresetRows } = await import('@deepseek-ai/dsh-agent-preset-registry')
  const filename = join(require.resolve('@deepseek-ai/dsh-web-app/package.json'), '..', 'presets', preset + '.patch.yml')
  const [entry] = composeEntries([loadOverlayPatches('fixture', filename)])
  const exe = 'C:/BISHENG Dev/resources/git-bash/usr/bin/bash.exe'
  const rows = gitBashPresetRows(entry.config.plugins, exe)
  const flat = rows.flatMap(row => row.group ? row.config : [row])
  const { interpolate } = await import('@deepseek-ai/cordis-plugin-loader')
  const shells = flat.filter(row => ['@deepseek-ai/dsh-tool-bash', '@deepseek-ai/dsh-tool-bash-persistent'].includes(row.name))
    .filter(row => !interpolate({ process: { platform: 'win32' } }, row.disabled))
  expect(shells).toHaveLength(1)
  const [windowsShell] = shells
  expect(windowsShell.name).toBe('@deepseek-ai/dsh-tool-' + (preset === 'minimal' ? 'bash-persistent' : 'bash'))
  expect(flat.some(row => row.name?.includes('tool-pwsh'))).toBe(false)
  expect(flat.find(row => row.id === 'persona').config.suffix).toContain('Write Bash syntax')
  if (preset === 'minimal') {
    expect(windowsShell.config.description).toBeUndefined()
    expect(flat.find(row => row.id === 'terminal-pwsh').config).toMatchObject({ shellPath: exe, shellDialect: 'bash' })
  }
})

it('mounts a standard session with a Bash-only model tool catalog', async () => {
  const { Context } = await import('@deepseek-ai/cordis')
  const { Loader } = await import('@deepseek-ai/cordis-plugin-loader')
  const { SystemPrompt } = await import('@deepseek-ai/dsh-system-prompt')
  const { ToolRuntime } = await import('@deepseek-ai/dsh-tools')
  const { SessionProjectionRegistry } = await import('@deepseek-ai/dsh-session-projection')
  const { default: AgentPresetRegistry } = await import('@deepseek-ai/dsh-agent-preset-registry')
  const ctx = new Context()
  vi.stubEnv('DSH_DESKTOP_GIT_BASH_ACTIVE', '1')
  vi.stubEnv('DSH_DESKTOP_GIT_BASH_EXE', 'C:/BISHENG Dev/resources/git-bash/usr/bin/bash.exe')
  try {
    ctx.provide('shell', {})
    ctx.provide('shellEnv', {})
    ctx.provide('workingDirectory', {})
    ctx.provide('agents', { list: () => [], get: () => undefined })
    for (const plugin of [SessionProjectionRegistry, Loader, SystemPrompt, ToolRuntime]) await ctx.plugin(plugin)
    await ctx.plugin(AgentPresetRegistry, { default: 'standard' })
    const file = join(require.resolve('@deepseek-ai/dsh-web-app/package.json'), '..', 'presets/standard.patch.yml')
    const [entry] = composeEntries([loadOverlayPatches('fixture', file)])
    const plugins = entry.config.plugins.filter(row => ['tool-bash', 'tool-pwsh', 'persona'].includes(row.id))
    await ctx.loader.create({ name: entry.name, config: { id: 'standard', plugins } })
    await ctx.loader.await()
    const lease = await ctx.agentPresets.acquireScope('standard')
    try {
      const { tree } = ctx.agentPresets.definitions.get('standard').generation.mount
      const tool = [...tree.entries()].find(row => !row.disabled && row.options.name === '@deepseek-ai/dsh-tool-bash')
      const catalog = tool.fiber.context.tools.names(lease.key).known
      expect(catalog.has('bash')).toBe(true)
      expect(catalog.has('pwsh')).toBe(false)
      if (process.platform === 'win32') {
        expect([...tree.entries()].find(row => row.options.id === 'persona').options.config.suffix).toContain('Git Bash')
      }
    } finally { await lease[Symbol.asyncDispose]() }
  } finally {
    await ctx.fiber.dispose()
    vi.unstubAllEnvs()
  }
})
