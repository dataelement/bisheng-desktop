import { realpathSync, existsSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { LocalSubprocessRuntime } from '@deepseek-ai/dsh-subprocess-local'
import { LocalBashExecutor } from '@deepseek-ai/dsh-bash-local'
import { expect, it } from 'vitest'
import { configureGitBash } from '../../src/host/git-bash'

const payload = resolve('.build/git-bash')
// Opt-in native lane: prepare the locked payload first. Never execute a Windows binary on another OS.
it.skipIf(process.platform !== 'win32' || !existsSync(join(payload, 'runtime.json')))(
  'runs the bundled Bash with Unicode paths, output, background completion, timeout and cancellation', async () => {
    const root = mkdtempSync(join(tmpdir(), '桌面 Git Bash '))
    const ctx = new Context()
    const disposers: Array<() => Promise<void>> = []
    try {
      const metadata = JSON.parse(readFileSync(join(payload, 'runtime.json'), 'utf8'))
      const runtime = join(root, 'app.asar')
      mkdirSync(runtime)
      writeFileSync(join(runtime, 'package.json'), JSON.stringify({ dshDesktopGitBash: { schema: 1, mode: 'fallback', version: metadata.version } }))
      cpSync(payload, join(root, 'git-bash'), { recursive: true })
      cpSync(resolve('build/dsh-desktop-git-bash.patch.yml'), join(root, 'dsh-desktop-git-bash.patch.yml'))
      const environment = { ...process.env }
      // Simulate absent PowerShell without altering this machine's installation.
      expect(configureGitBash(runtime, { environment, powerShellCandidates: [] })).toBeDefined()
      const subprocess = ctx.plugin(LocalSubprocessRuntime)
      disposers.push(() => subprocess.dispose())
      await subprocess
      const shell = ctx.plugin(LocalBashExecutor)
      disposers.push(() => shell.dispose())
      await shell
      const requestEnvironment = Object.fromEntries(Object.entries(environment).filter((entry): entry is [string, string] => entry[1] !== undefined))
      const run = async (command: string, options = {}) => {
        const execution = await ctx.shell.execute(ctx.shell.resolve({ command, workdir: root, env: requestEnvironment, ...options }))
        return execution.result()
      }
      const origin = await run('cygpath -aw /')
      expect(origin.exitCode).toBe(0)
      expect(realpathSync.native(origin.stdout.text.trim())).toBe(realpathSync.native(join(root, 'git-bash')))
      const result = await run('printf "中文输出\\n"; pwd; git --version; printf data > "带 空格.txt"; cat "带 空格.txt"')
      expect(result.exitCode).toBe(0)
      expect(result.stdout.text).toContain('中文输出')
      expect(result.stdout.text).toContain('git version')
      expect(result.stdout.text).toContain('data')
      const background = await run('printf early; sleep 1; printf late', { onExpiry: 'none', timeoutMs: 100 })
      expect(background.stdout.text).toBe('earlylate')
      expect(await run('sleep 30', { timeoutMs: 200 })).toMatchObject({ timedOut: true })
      const controller = new AbortController()
      const pending = run('sleep 30', { signal: controller.signal })
      const timer = setTimeout(() => controller.abort(), 200)
      try { expect(await pending).toMatchObject({ aborted: true }) } finally { clearTimeout(timer) }
    } finally {
      for (const dispose of disposers.reverse()) await dispose()
      rmSync(root, { recursive: true, force: true })
    }
  }, 180_000
)
