/**
 * Local trial of a cloud workbench (F009 E1, plan v1.4 §4.8 item 9, §4.10).
 *
 * The Desktop plays the hosted runtime on this machine: it starts the project's cloud
 * service with the platform's environment variable names, keeps its data and logs in
 * `.local/`, and lets the locally installed development workbench reach it through the
 * same `workbenchCloud` channel — with the employee's identity headers injected the way
 * the platform entrance does. Nothing here touches the project's `.bisheng/` records.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { mkdir, open, readFile, readdir, rm } from 'node:fs/promises'
import { platform, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { c as createTar } from 'tar'
import { CloudPublishError, PRIVATE_ENTRY, type CloudProjectSummary } from './cloud-publish'

export const DEV_HEALTH_TIMEOUT_MS = 60_000
export const DEV_TICKET_TTL_MS = 10 * 60_000
const PYTHON_ENTRIES = ['main.py', 'app.py']
const NODE_ENTRIES = ['server.js', 'index.js', 'app.js', 'main.js']
/**
 * What the trial service may inherit from the Desktop process: enough to find tools and a
 * home directory, nothing that could carry a secret the Desktop was started with.
 */
const INHERITED_ENV = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LANGUAGE', 'TZ', 'TERM',
  'SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)'])
/** The platform's development credential is a model credential: only these names may come from the server. */
const CREDENTIAL_ENV = /^(?:OPENAI|BISHENG)_[A-Z0-9_]+$/u
/** Names the trial sets itself; a server-supplied value never replaces them. */
const PLATFORM_ENV = new Set(['PORT', 'BISHENG_APP_PORT', 'BISHENG_APP_BASE_PATH', 'BASE_PATH', 'UVICORN_ROOT_PATH', 'BISHENG_APP_DB_PATH', 'BISHENG_APP_DB_URL', 'BISHENG_APP_HEALTH_PATH', 'BISHENG_APP_SLUG', 'BISHENG_APP_VERSION', 'BISHENG_APP_LOCAL_TRIAL', 'BISHENG_APP_START'])

/** Keep the credential's model keys and drop anything that could change what gets executed (PATH, NODE_OPTIONS, LD_PRELOAD, …). */
export function credentialEnvironment(credentialEnv: Record<string, unknown>): Record<string, string> {
  const kept: Record<string, string> = {}
  for (const [key, value] of Object.entries(credentialEnv ?? {})) {
    if (typeof value !== 'string' || !CREDENTIAL_ENV.test(key) || PLATFORM_ENV.has(key) || /[\0\r\n]/u.test(value)) continue
    kept[key] = value
  }
  return kept
}

export interface StartupCommand { command: string[]; source: 'manifest' | 'env' | 'procfile' | 'package.json' | 'entry' }

function words(line: string): string[] {
  return line.trim().split(/\s+/u).filter(Boolean)
}

/**
 * The same resolution order the hosted runtime and `bisheng dev` use: an explicit manifest
 * command, then `BISHENG_APP_START` (local only), the Procfile's `web:` line, then the
 * runtime's conventional entries.
 */
export async function resolveStartupCommand(runtime: string, serviceDir: string, options: { manifestCommand?: string[]; env?: NodeJS.ProcessEnv } = {}): Promise<StartupCommand> {
  if (options.manifestCommand?.length) return { command: [...options.manifestCommand], source: 'manifest' }
  const start = options.env?.BISHENG_APP_START
  if (typeof start === 'string' && start.trim()) return { command: words(start), source: 'env' }
  try {
    const procfile = await readFile(join(serviceDir, 'Procfile'), 'utf8')
    const web = procfile.split(/\r?\n/u).map(line => line.trim()).find(line => /^web\s*:/u.test(line))
    if (web) {
      const command = words(web.replace(/^web\s*:/u, ''))
      if (command.length) return { command, source: 'procfile' }
    }
  } catch (error) { if ((error as { code?: string }).code !== 'ENOENT') throw error }
  const entries = new Set(await readdir(serviceDir))
  if (runtime.startsWith('python')) {
    const entry = PYTHON_ENTRIES.find(name => entries.has(name))
    if (entry) return { command: ['python3', entry], source: 'entry' }
    throw new CloudPublishError('The cloud service has no Procfile web: line, main.py or app.py to start.', 'no_startup')
  }
  if (runtime.startsWith('node')) {
    if (entries.has('package.json')) {
      try {
        const pkg = JSON.parse(await readFile(join(serviceDir, 'package.json'), 'utf8')) as { scripts?: { start?: unknown }; main?: unknown }
        if (typeof pkg.scripts?.start === 'string' && pkg.scripts.start.trim()) return { command: words(pkg.scripts.start), source: 'package.json' }
        if (typeof pkg.main === 'string' && pkg.main.trim()) return { command: ['node', pkg.main.trim()], source: 'package.json' }
      } catch { /* an unreadable package.json falls through to the conventional entries */ }
    }
    const entry = NODE_ENTRIES.find(name => entries.has(name))
    if (entry) return { command: ['node', entry], source: 'entry' }
    throw new CloudPublishError('The cloud service has no Procfile web: line, package.json start script or server.js / index.js to start.', 'no_startup')
  }
  throw new CloudPublishError(`The runtime "${runtime}" cannot run as a cloud workbench service.`, 'unsupported_runtime')
}

/** The platform's own variable names, pointed at this project's `.local/` (plan §4.10, deploy-hosting §env). */
export function serviceEnvironment(project: CloudProjectSummary, port: number, credentialEnv: Record<string, string> = {}, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const slug = project.manifest.slug ?? 'dev'
  const dbPath = join(project.path, '.local', 'app.db')
  // Start from an allowlist of the Desktop's variables, not from the whole process environment:
  // the project's code must not read secrets the Desktop was launched with.
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(base)) if (typeof value === 'string' && (INHERITED_ENV.has(key) || key.startsWith('LC_'))) env[key] = value
  Object.assign(env, credentialEnvironment(credentialEnv), {
    PORT: String(port), BISHENG_APP_PORT: String(port),
    BISHENG_APP_BASE_PATH: `/apps/${slug}`, BASE_PATH: `/apps/${slug}`, UVICORN_ROOT_PATH: `/apps/${slug}`,
    BISHENG_APP_DB_PATH: dbPath, BISHENG_APP_DB_URL: `sqlite:///${dbPath}`, BISHENG_APP_HEALTH_PATH: '/',
    BISHENG_APP_SLUG: slug, ...(project.packageVersion ? { BISHENG_APP_VERSION: project.packageVersion } : {}),
    BISHENG_APP_LOCAL_TRIAL: '1'
  })
  return env
}

/** A manifest may pin the port; refuse to start when something else already listens there. */
export async function assertPortFree(port: number): Promise<void> {
  await new Promise<void>((resolveFree, reject) => {
    const server = createServer()
    server.once('error', () => reject(new CloudPublishError(`Port ${port} is already in use on this machine; the cloud service was not started.`, 'port_in_use')))
    server.listen(port, '127.0.0.1', () => server.close(() => resolveFree()))
  })
}

export interface ListenerProbe {
  /** Process ids listening on the loopback port, or null when this platform cannot tell. */
  listeners(port: number): Promise<number[] | null>
  /** The process and everything it spawned (an `npm start` wrapper, say). */
  family(pid: number): Promise<Set<number>>
}

function run(file: string, args: string[]): Promise<string> {
  return new Promise(resolveOutput => {
    execFile(file, args, { timeout: 5_000, windowsHide: true }, (error, stdout) => resolveOutput(error && !stdout ? '' : String(stdout)))
  })
}

/** lsof + ps on macOS / Linux; elsewhere the pre-start port check is the guard. */
export const systemListenerProbe: ListenerProbe = {
  async listeners(port) {
    if (platform() === 'win32') return null
    const output = await run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'])
    if (!output.trim()) return null
    return output.split(/\s+/u).map(Number).filter(Number.isInteger)
  },
  async family(pid) {
    const family = new Set([pid])
    if (platform() === 'win32') return family
    const rows = (await run('ps', ['-axo', 'pid=,ppid='])).trim().split('\n').map(line => line.trim().split(/\s+/u).map(Number))
    let grew = true
    while (grew) {
      grew = false
      for (const [child, parent] of rows) if (parent !== undefined && family.has(parent) && !family.has(child as number)) { family.add(child as number); grew = true }
    }
    return family
  }
}

export async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => typeof address === 'object' && address ? resolvePort(address.port) : reject(new Error('No free port.')))
    })
  })
}

async function waitForHealth(url: string, child: ChildProcess, timeoutMs: number, fetchImpl: typeof fetch): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let exited = false
  child.once('exit', () => { exited = true })
  while (Date.now() < deadline) {
    if (exited) throw new CloudPublishError('The cloud service exited before it answered the health check.', 'service_exited')
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(2_000), redirect: 'manual' })
      await response.body?.cancel().catch(() => undefined)
      if (response.status < 500) return
    } catch { /* not listening yet */ }
    await new Promise(wait => setTimeout(wait, 500))
  }
  throw new CloudPublishError(`The cloud service did not answer GET / within ${Math.round(timeoutMs / 1000)} seconds.`, 'health_timeout')
}

export interface DevServiceRecord {
  packageName: string
  slug: string
  projectPath: string
  servicePath: string
  url: string
  port: number
  logPath: string
  pid: number | undefined
  startedAt: string
  command: StartupCommand
  /** The employee's visitor token from the development credential, injected per request like the entrance does. */
  accessToken?: string
}

export interface DevTryPayload {
  packageName: string
  version: string
  spec: string
  projectPath: string
  localUrl: string
  logs: string
}

/** The development services this Desktop runs, keyed by the workbench package they serve. */
export class LocalCloudServices {
  private readonly records = new Map<string, { record: DevServiceRecord; child: ChildProcess }>()
  private readonly tickets = new Map<string, { payload: DevTryPayload; expiresAt: number }>()
  constructor(private readonly fetchImpl: typeof fetch = fetch, private readonly now: () => number = Date.now, private readonly probe: ListenerProbe = systemListenerProbe) {}

  lookup(packageName: string): DevServiceRecord | undefined {
    return this.records.get(packageName)?.record
  }

  forProject(projectPath: string): DevServiceRecord | undefined {
    for (const { record } of this.records.values()) if (record.projectPath === projectPath) return record
    return undefined
  }

  list(): DevServiceRecord[] {
    return [...this.records.values()].map(entry => entry.record)
  }

  async start(project: CloudProjectSummary, options: { packageName: string; credentialEnv?: Record<string, string>; accessToken?: string; env?: NodeJS.ProcessEnv; healthTimeoutMs?: number }): Promise<DevServiceRecord> {
    await this.stop(options.packageName)
    const previous = this.forProject(project.path)
    if (previous) await this.stop(previous.packageName)
    const servicePath = resolve(project.path, project.manifest.service)
    const startup = await resolveStartupCommand(project.manifest.runtime, servicePath, { manifestCommand: project.startupCommand, env: options.env ?? process.env })
    const port = project.manifest.port ?? await freePort()
    if (project.manifest.port) await assertPortFree(port)
    const localRoot = join(project.path, '.local')
    await mkdir(join(localRoot, 'logs'), { recursive: true })
    const logPath = join(localRoot, 'logs', 'service.log')
    const log = await open(logPath, 'a')
    const env = serviceEnvironment(project, port, options.credentialEnv, options.env ?? process.env)
    let child: ChildProcess
    try {
      child = spawn(startup.command[0] as string, startup.command.slice(1), { cwd: servicePath, env, stdio: ['ignore', log.fd, log.fd], detached: false })
    } catch (error) {
      await log.close()
      throw new CloudPublishError(`Could not start the cloud service: ${error instanceof Error ? error.message : String(error)}`, 'spawn_failed')
    }
    const spawnFailure = new Promise<never>((_resolve, reject) => child.once('error', error => reject(new CloudPublishError(`Could not start the cloud service: ${error.message}`, 'spawn_failed'))))
    child.once('exit', () => { void log.close().catch(() => undefined) })
    const url = `http://127.0.0.1:${port}`
    const record: DevServiceRecord = {
      packageName: options.packageName, slug: project.manifest.slug ?? 'dev', projectPath: project.path, servicePath, url, port, logPath,
      pid: child.pid, startedAt: new Date(this.now()).toISOString(), command: startup, ...(options.accessToken ? { accessToken: options.accessToken } : {})
    }
    this.records.set(options.packageName, { record, child })
    try {
      await Promise.race([waitForHealth(`${url}/`, child, options.healthTimeoutMs ?? DEV_HEALTH_TIMEOUT_MS, this.fetchImpl), spawnFailure])
      // The answer must come from the process we started (or one it spawned), not from whatever else bound the port meanwhile:
      // the identity headers and the access token are about to be sent there.
      const listeners = await this.probe.listeners(port)
      if (listeners && child.pid !== undefined) {
        const family = await this.probe.family(child.pid)
        if (!listeners.some(pid => family.has(pid))) throw new CloudPublishError(`Port ${port} is served by another process (pid ${listeners.join(', ')}), not by the cloud service that was started.`, 'port_hijacked')
      }
    } catch (error) {
      await this.stop(options.packageName)
      const tail = await readFile(logPath, 'utf8').then(text => text.split('\n').slice(-40).join('\n')).catch(() => '')
      const failure = error instanceof CloudPublishError ? error : new CloudPublishError(String(error), 'service_failed')
      throw new CloudPublishError(`${failure.message}${tail ? `\n\n--- ${logPath} (tail) ---\n${tail}` : ''}`, failure.code, 502)
    }
    return record
  }

  async stop(packageName: string): Promise<boolean> {
    const entry = this.records.get(packageName)
    if (!entry) return false
    this.records.delete(packageName)
    await terminate(entry.child)
    return true
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.records.keys()].map(name => this.stop(name)))
  }

  /** A one-time, short-lived handle the renderer hands to the Harness so a link-started trial installs its package. */
  mint(payload: DevTryPayload): string {
    const ticket = randomBytes(24).toString('base64url')
    const now = this.now()
    for (const [key, value] of this.tickets) if (value.expiresAt <= now) this.tickets.delete(key)
    this.tickets.set(ticket, { payload, expiresAt: now + DEV_TICKET_TTL_MS })
    return ticket
  }

  claim(ticket: unknown): DevTryPayload | undefined {
    if (typeof ticket !== 'string') return undefined
    const entry = this.tickets.get(ticket)
    this.tickets.delete(ticket)
    return entry && entry.expiresAt > this.now() ? entry.payload : undefined
  }
}

async function terminate(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  await new Promise<void>(resolveExit => {
    const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* already gone */ } }, 5_000)
    timer.unref?.()
    child.once('exit', () => { clearTimeout(timer); resolveExit() })
    try { child.kill('SIGTERM') } catch { clearTimeout(timer); resolveExit() }
  })
}

/** The workbench package as the Plugin Manager wants it: a gzip tarball rooted at `package/`. */
export async function packWorkbenchPackage(project: CloudProjectSummary): Promise<{ spec: string; name: string; version: string; cleanup: () => Promise<void> }> {
  if (!project.packageName || !project.packageVersion) throw new CloudPublishError('The workbench package.json needs a name and a version.', 'invalid_project')
  const packagePath = resolve(project.path, project.manifest.package)
  const directory = join(tmpdir(), `bisheng-dev-workbench-${randomBytes(6).toString('hex')}`)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const spec = join(directory, 'workbench.tgz')
  const entries = (await readdir(packagePath)).filter(name => !PRIVATE_ENTRY.test(name)).sort()
  if (!entries.includes('package.json')) throw new CloudPublishError('The workbench package has no package.json.', 'invalid_project')
  await createTar({ file: spec, cwd: packagePath, gzip: true, portable: true, strict: true, prefix: 'package',
    filter: name => !name.split('/').some(part => PRIVATE_ENTRY.test(part)) }, entries)
  return { spec, name: project.packageName, version: project.packageVersion, cleanup: () => rm(directory, { recursive: true, force: true }) }
}
