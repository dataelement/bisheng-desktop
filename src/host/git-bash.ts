import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const REQUIRED = ['usr/bin/bash.exe', 'usr/bin/msys-2.0.dll', 'usr/bin/ls.exe', 'ucrt64/bin/git.exe']
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

function exists(file: string): boolean {
  try { const stat = lstatSync(file); return stat.isFile() || stat.isSymbolicLink() } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return false
    throw error
  }
}

export interface GitBashOptions {
  platform?: NodeJS.Platform
  arch?: string
  environment?: NodeJS.ProcessEnv
  powerShellCandidates: readonly string[]
  probe?: (executable: string, environment: NodeJS.ProcessEnv) => void
}

/** Choose before Profile evaluation; metadata belongs to this installation, never a Profile or env toggle. */
export function configureGitBash(runtimeDir: string, options: GitBashOptions): string | undefined {
  const platform = options.platform ?? process.platform
  const environment = options.environment ?? process.env
  // Seal the internal decision against later dotenv defaulting. Only installation metadata may enable it.
  environment.DSH_DESKTOP_GIT_BASH_ACTIVE = '0'
  delete environment.DSH_DESKTOP_GIT_BASH_EXE
  if (platform !== 'win32') return undefined
  const manifest: unknown = JSON.parse(readFileSync(join(runtimeDir, 'package.json'), 'utf8'))
  if (!record(manifest) || manifest.dshDesktopGitBash === undefined) return undefined
  const feature = manifest.dshDesktopGitBash
  if (!record(feature) || feature.schema !== 1 || feature.mode !== 'fallback' || typeof feature.version !== 'string') throw new Error('Invalid installation Git Bash configuration')
  if (options.powerShellCandidates.some(exists)) return undefined
  if ((options.arch ?? process.arch) !== 'x64') throw new Error('Bundled Git Bash requires Windows x64')
  const resources = join(runtimeDir, '..')
  const root = join(resources, 'git-bash')
  const metadata: unknown = JSON.parse(readFileSync(join(root, 'runtime.json'), 'utf8'))
  if (!record(metadata) || metadata.schema !== 1 || metadata.version !== feature.version || metadata.platform !== 'win32' || metadata.arch !== 'x64') throw new Error('Bundled Git Bash metadata does not match this installation')
  for (const name of REQUIRED) if (!exists(join(root, name))) throw new Error('Bundled Git Bash is incomplete: ' + name)
  const patch = join(resources, 'dsh-desktop-git-bash.patch.yml')
  if (!exists(patch)) throw new Error('Bundled Git Bash overlay is missing')
  const executable = join(root, 'usr/bin/bash.exe')
  const next = { ...environment }
  const pathKey = Object.keys(next).find(key => key.toLowerCase() === 'path')
  const previousPath = pathKey === undefined ? '' : next[pathKey] ?? ''
  for (const key of Object.keys(next)) if (key.toLowerCase() === 'path') delete next[key]
  next.PATH = [join(root, 'ucrt64/bin'), join(root, 'usr/bin'), join(root, 'cmd'), previousPath].filter(Boolean).join(';')
  const probe = options.probe ?? ((file, env) => {
    const result = spawnSync(file, ['--noprofile', '--norc', '-c', 'test -n "$BASH_VERSION" && command -v git >/dev/null && command -v ls >/dev/null'], {
      env, windowsHide: true, encoding: 'utf8', timeout: 5_000
    })
    if (result.error) throw new Error('Bundled Git Bash startup probe failed', { cause: result.error })
    if (result.status !== 0) throw new Error('Bundled Git Bash startup probe failed: ' + result.stderr.slice(0, 1024))
  })
  probe(executable, next)
  for (const key of Object.keys(environment)) if (key.toLowerCase() === 'path') delete environment[key]
  environment.PATH = next.PATH
  environment.DSH_DESKTOP_GIT_BASH_ACTIVE = '1'
  environment.DSH_DESKTOP_GIT_BASH_EXE = executable
  console.info('[desktop] PowerShell is absent; using bundled Git Bash for commands and terminals')
  return patch
}
