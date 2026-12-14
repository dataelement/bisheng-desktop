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
  'SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'OS', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)'])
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

/** A Python version the service asked for by name (`python3.11` → 3.11); absent means any Python 3. */
export interface PythonRequirement { minor?: [number, number] }

/** Whether `command` starts a Python that satisfies `requirement` (exit 0 from the probe snippet run by that interpreter). */
export type InterpreterProbe = (command: string[], env: NodeJS.ProcessEnv, requirement: PythonRequirement, signal?: AbortSignal, cwd?: string) => Promise<boolean>

export function pythonProbeSnippet(requirement: PythonRequirement): string {
  const ok = requirement.minor ? `sys.version_info[:2] == (${requirement.minor[0]}, ${requirement.minor[1]})` : 'sys.version_info >= (3, 8)'
  return `import sys; raise SystemExit(0 if ${ok} else 1)`
}

/** The Desktop's environment reduced to what a child may see: the allowlist the service itself gets, nothing else. */
export function inheritedEnvironment(base: NodeJS.ProcessEnv = process.env, os: string = platform()): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  // Windows variable names are case-insensitive (`Path`, `PATH`, `SystemRoot`, `SYSTEMROOT` are one variable).
  const allowed = os === 'win32' ? new Set([...INHERITED_ENV].map(name => name.toLowerCase())) : INHERITED_ENV
  const key = (name: string) => os === 'win32' ? name.toLowerCase() : name
  for (const [name, value] of Object.entries(base)) if (typeof value === 'string' && (allowed.has(key(name)) || key(name).startsWith(os === 'win32' ? 'lc_' : 'LC_'))) env[name] = value
  return env
}

/**
 * Runs the candidate for real: a Microsoft Store placeholder, a broken shim, Python 2 or the wrong version
 * all fail here. The probe is a child process like the service, so it gets the same reduced environment:
 * a shim on PATH or Python's own startup code must not read the Desktop's secrets.
 */
export const systemInterpreterProbe: InterpreterProbe = (command, env, requirement, signal, cwd) => new Promise(resolvePromise => {
  try {
    execFile(command[0] as string, [...command.slice(1), '-c', pythonProbeSnippet(requirement)], { env: inheritedEnvironment(env), timeout: PROBE_TIMEOUT_MS, windowsHide: true, ...(signal ? { signal } : {}), ...(cwd ? { cwd } : {}) }, error => resolvePromise(!error))
  } catch { resolvePromise(false) }
})

/** A real interpreter answers in well under a second; a placeholder or a hung shim must not hold the confirmation box. */
export const PROBE_TIMEOUT_MS = 5_000
/** The same answer serves the confirmation box and the start that follows it; PATH changes invalidate it. */
const PROBE_CACHE_TTL_MS = 5 * 60_000
const probeCache = new Map<string, { command: string[]; at: number }>()
export function resetInterpreterCache(): void { probeCache.clear() }

/** Fallbacks in the order Windows and Unix users actually have them; `py` is the Windows launcher, which can pick a version. */
export function pythonCandidates(os: string = platform(), requirement: PythonRequirement = {}): string[][] {
  const version = requirement.minor ? `${requirement.minor[0]}.${requirement.minor[1]}` : ''
  if (os === 'win32') return [['py', version ? `-${version}` : '-3'], ...(version ? [[`python${version}`]] : []), ['python'], ['python3']]
  return [...(version ? [[`python${version}`]] : []), ['python3'], ['python']]
}

const PYTHON_NAME = /^python(?:3(?:\.(\d+))?)?(?:\.exe)?$/iu

/** `python3.11` asks for exactly 3.11; `python` and `python3` ask for any Python 3. */
export function pythonRequirementOf(name: string): PythonRequirement {
  const match = PYTHON_NAME.exec(name)
  return match?.[1] ? { minor: [3, Number(match[1])] } : {}
}

/**
 * The interpreter the service declared, kept whenever it really runs here (a project's PATH may point
 * at its virtual environment, and `python3.11` means that version); only when it does not run — on
 * Windows `python3` is usually the Microsoft Store placeholder (exits at once, prints nothing) and
 * `python3.exe` does not come with python.org builds — the platform's fallbacks are tried in order.
 */
export async function resolvePythonInterpreter(options: { declared?: string; env?: NodeJS.ProcessEnv; probe?: InterpreterProbe; os?: string; signal?: AbortSignal; now?: () => number; cwd?: string } = {}): Promise<string[]> {
  const env = options.env ?? process.env
  const probe = options.probe ?? systemInterpreterProbe
  const now = options.now ?? Date.now
  const requirement = options.declared ? pythonRequirementOf(options.declared) : {}
  const os = options.os ?? platform()
  // The service directory belongs in the key: pyenv / asdf / mise pin a version per directory.
  const cacheKey = JSON.stringify([options.declared ?? '', os, env.PATH ?? env.Path ?? '', options.cwd ?? ''])
  const cached = probeCache.get(cacheKey)
  if (cached && now() - cached.at < PROBE_CACHE_TTL_MS) return [...cached.command]
  const fallbacks = pythonCandidates(os, requirement)
  const candidates = options.declared ? [[options.declared], ...fallbacks.filter(candidate => candidate.join(' ') !== options.declared)] : fallbacks
  for (const candidate of candidates) {
    options.signal?.throwIfAborted()
    if (await probe(candidate, env, requirement, options.signal, options.cwd)) { probeCache.set(cacheKey, { command: [...candidate], at: now() }); return [...candidate] }
  }
  options.signal?.throwIfAborted()
  const tried = candidates.map(candidate => candidate.join(' ')).join(', ')
  const wanted = requirement.minor ? `Python ${requirement.minor[0]}.${requirement.minor[1]}` : 'Python 3'
  throw new CloudPublishError(
    `No working ${wanted} was found on this computer (tried: ${tried}). Install it and make sure it is on PATH${(options.os ?? platform()) === 'win32' ? '; on Windows the "python3" entry from the Microsoft Store is only a placeholder' : ''}.`,
    'no_python'
  )
}

const SECRET_FLAG = /^--?(?:[a-z0-9_-]*(?:key|token|secret|password|passwd|credential|auth)[a-z0-9_-]*)$/iu
const SECRET_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)/iu
const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=(.+)$/u
/** `NAME=value` where the name is or contains a secret word: `TOKEN=…`, `password=…`, `API_KEY=…`. */
function secretAssignment(word: string): RegExpExecArray | null {
  const match = ASSIGNMENT.exec(word)
  return match && SECRET_NAME.test(match[1] as string) ? match : null
}

/**
 * The declared command made safe for diagnostics and records: the argument after `--api-key`-style flags,
 * the value side of `--api-key=…` and `API_KEY=…`, and any argument that equals a credential value are
 * replaced by `***`. Variables stay as written (`$OPENAI_API_KEY`); the process itself gets the real line.
 */
/** The credential values worth masking: those whose name says secret (`OPENAI_API_KEY`), not base URLs or model names. */
export function credentialSecrets(credentialEnv: Record<string, unknown> | undefined): string[] {
  return Object.entries(credentialEnvironment(credentialEnv ?? {})).filter(([name, value]) => SECRET_NAME.test(name) && !/^https?:\/\//iu.test(value)).map(([, value]) => value)
}

export function redactCommand(command: string[], secrets: Iterable<string> = []): string[] {
  return redactCommandWithSecrets(command, secrets).command
}

/** `redactCommand` plus every literal value it masked, so the same values can be scrubbed from a log tail. */
export function redactCommandWithSecrets(command: string[], secrets: Iterable<string> = []): { command: string[]; secrets: Set<string> } {
  const values = new Set([...secrets].filter(value => typeof value === 'string' && value.length >= 4))
  const found = new Set<string>(values)
  const out: string[] = []
  let hide = false
  for (const word of command) {
    if (hide) { out.push('***'); hide = false; if (!word.startsWith('$') && !word.startsWith('%')) found.add(word); continue }
    const assignment = secretAssignment(word)
    const flagged = /^--?[^=]+=(.+)$/u.exec(word)
    if (values.has(word)) out.push('***')
    else if (assignment) { out.push(`${assignment[1]}=***`); found.add(assignment[2] as string) }
    else if (flagged && SECRET_FLAG.test(word.slice(0, word.indexOf('=')))) { out.push(`${word.slice(0, word.indexOf('='))}=***`); found.add(flagged[1] as string) }
    else if (SECRET_FLAG.test(word)) { out.push(word); hide = true }
    else out.push([...values].some(value => word.includes(value)) ? '***' : word)
  }
  return { command: out, secrets: new Set([...found].filter(value => value.length >= 4 && !value.startsWith('$') && !value.startsWith('%'))) }
}

/**
 * The name of one service start's log: `service-<UTC time>-<6 hex>.log`. Pruning matches exactly this shape,
 * so a `service-*.log` the project or the employee keeps in `.local/logs/` is never touched.
 */
export function serviceLogName(now: number, random = randomBytes(3).toString('hex')): string {
  return `service-${new Date(now).toISOString().replace(/[:.]/gu, '-')}-${random}.log`
}
export const SERVICE_LOG_NAME = /^service-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{6}\.log$/u

/** Keep the most recent trial logs only (one file per start would otherwise pile up in `.local/logs`). */
export async function pruneServiceLogs(directory: string, keep = 10): Promise<void> {
  const names = (await readdir(directory).catch(() => [] as string[])).filter(name => SERVICE_LOG_NAME.test(name)).sort()
  // Best effort: on Windows a log still held open by a leftover child process cannot be removed (EBUSY / EPERM);
  // that must never stop the next trial from starting.
  await Promise.all(names.slice(0, Math.max(0, names.length - (keep - 1))).map(name => rm(join(directory, name), { force: true }).catch(() => undefined)))
}

/** The last lines of a log, read from its last 16 KiB only (a chatty service must not be loaded whole). */
export async function logTail(path: string, lines = 40, maxBytes = 16 * 1024): Promise<string> {
  const file = await open(path, 'r')
  try {
    const { size } = await file.stat()
    const length = Math.min(size, maxBytes)
    const buffer = Buffer.alloc(length)
    if (length) await file.read(buffer, 0, length, size - length)
    const text = buffer.toString('utf8')
    return (length < size ? text.slice(text.indexOf('\n') + 1) : text).split('\n').slice(-lines).join('\n').trim()
  } finally { await file.close() }
}

/** Text with every known secret value replaced by `***` (the service may echo its own arguments). */
export function scrubSecrets(text: string, secrets: Iterable<string>): string {
  let out = text
  for (const value of secrets) if (value.length >= 4) out = out.split(value).join('***')
  return out
}

/** `$PORT`, `${PORT}` and `%PORT%` in a Procfile line, which the hosted runtime's shell would expand and a direct spawn would not. */
export function expandCommand(command: string[], env: NodeJS.ProcessEnv): string[] {
  // `${NAME:-default}` as sh reads it on the platform: the default when NAME is unset or empty.
  return command.map(word => word.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)|%([A-Za-z_][A-Za-z0-9_]*)%/gu, (match, a: string | undefined, fallback: string | undefined, b: string | undefined, c: string | undefined) => {
    const value = env[(a ?? b ?? c) as string]
    if (fallback !== undefined) return typeof value === 'string' && value !== '' ? value : fallback
    return typeof value === 'string' ? value : match
  }))
}

/**
 * The same resolution order the hosted runtime and `bisheng dev` use: an explicit manifest
 * command, then `BISHENG_APP_START` (local only), the Procfile's `web:` line, then the
 * runtime's conventional entries.
 */
export async function resolveStartupCommand(runtime: string, serviceDir: string, options: { manifestCommand?: string[]; env?: NodeJS.ProcessEnv; interpreterProbe?: InterpreterProbe; os?: string; signal?: AbortSignal } = {}): Promise<StartupCommand> {
  const declared = await declaredStartupCommand(runtime, serviceDir, options)
  if (!runtime.startsWith('python')) return declared
  // Whatever names the interpreter — the project's own "python …" / "python3.11 …", or our default `python3`
  // for main.py / app.py — is tried first as written, so a PATH that points at the project's virtual
  // environment wins; the platform's fallbacks only come in when that name does not run here.
  if (declared.command.length && PYTHON_NAME.test(declared.command[0] as string)) {
    const interpreter = await resolvePythonInterpreter({ declared: declared.command[0] as string, env: options.env, probe: options.interpreterProbe, os: options.os, signal: options.signal, cwd: serviceDir })
    return { ...declared, command: [...interpreter, ...declared.command.slice(1)] }
  }
  return declared
}

async function declaredStartupCommand(runtime: string, serviceDir: string, options: { manifestCommand?: string[]; env?: NodeJS.ProcessEnv }): Promise<StartupCommand> {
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
  const env = inheritedEnvironment(base)
  Object.assign(env, credentialEnvironment(credentialEnv), {
    PORT: String(port), BISHENG_APP_PORT: String(port),
    BISHENG_APP_BASE_PATH: `/apps/${slug}`, BASE_PATH: `/apps/${slug}`, UVICORN_ROOT_PATH: `/apps/${slug}`,
    BISHENG_APP_DB_PATH: dbPath, BISHENG_APP_DB_URL: `sqlite:///${dbPath}`, BISHENG_APP_HEALTH_PATH: '/',
    BISHENG_APP_SLUG: slug, ...(project.packageVersion ? { BISHENG_APP_VERSION: project.packageVersion } : {}),
    BISHENG_APP_LOCAL_TRIAL: '1'
  })
  return env
}

/**
 * A manifest may pin the port; refuse to start when something else already listens there.
 * The bind test alone is not enough on macOS: with SO_REUSEADDR a loopback bind succeeds while
 * another process holds the wildcard address, so the listener probe is asked too when available.
 */
export async function assertPortFree(port: number, probe: ListenerProbe = systemListenerProbe): Promise<void> {
  const busy = (detail: string) => new CloudPublishError(`Port ${port} is already in use on this machine${detail}; the cloud service was not started. Stop that program or change "port" in bisheng-app.yaml.`, 'port_in_use')
  const listeners = await probe.listeners(port).catch(() => null)
  if (listeners?.length) throw busy(` (pid ${listeners.join(', ')})`)
  await new Promise<void>((resolveFree, reject) => {
    const server = createServer()
    server.once('error', () => reject(busy('')))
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
    return output.split(/\s+/u).filter(Boolean).map(Number).filter(Number.isInteger)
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
  let exited: { code: number | null; signal: NodeJS.Signals | null } | undefined
  child.once('exit', (code, signal) => { exited = { code, signal } })
  while (Date.now() < deadline) {
    if (exited) {
      const how = exited.signal ? `was killed by ${exited.signal}` : `exited with code ${exited.code ?? 'unknown'}`
      throw new CloudPublishError(`The cloud service ${how} before it answered the health check.`, 'service_exited')
    }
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
    if (project.manifest.port) await assertPortFree(port, this.probe)
    const localRoot = join(project.path, '.local')
    await mkdir(join(localRoot, 'logs'), { recursive: true })
    // One log file per start, named by time and a random tag: a previous attempt's output and a concurrent
    // attempt's output (each scrubbed with its own credentials) never end up in this attempt's diagnostics.
    const logPath = join(localRoot, 'logs', serviceLogName(this.now()))
    await pruneServiceLogs(join(localRoot, 'logs')).catch(() => undefined)
    const log = await open(logPath, 'w')
    const env = serviceEnvironment(project, port, options.credentialEnv, options.env ?? process.env)
    const command = expandCommand(startup.command, env)
    // Put the declared program name back into spawn's own messages (they quote argv[0] as expanded); nothing to do
    // when nothing was expanded, and never split on an empty string.
    const restoreProgram = command[0] && command[0] !== startup.command[0] ? command[0] as string : '\u0000'
    let child: ChildProcess
    try {
      child = spawn(command[0] as string, command.slice(1), { cwd: servicePath, env, stdio: ['ignore', log.fd, log.fd], detached: false, windowsHide: true })
    } catch (error) {
      await log.close()
      const redactedStart = redactCommandWithSecrets(startup.command, credentialSecrets(options.credentialEnv))
      const reason = scrubSecrets((error instanceof Error ? error.message : String(error)).split(restoreProgram).join(startup.command[0] as string), redactedStart.secrets)
      throw Object.assign(new CloudPublishError(`Could not start the cloud service: ${reason}\nCommand: ${redactedStart.command.join(' ')}\nWorking directory: ${servicePath}\nLog: ${logPath}`, 'spawn_failed'), { logPath })
    }
    const spawnFailure = new Promise<never>((_resolve, reject) => child.once('error', error => reject(new CloudPublishError(`Could not start the cloud service: ${error.message}`, 'spawn_failed'))))
    child.once('exit', () => { void log.close().catch(() => undefined) })
    const url = `http://127.0.0.1:${port}`
    const record: DevServiceRecord = {
      packageName: options.packageName, slug: project.manifest.slug ?? 'dev', projectPath: project.path, servicePath, url, port, logPath,
      pid: child.pid, startedAt: new Date(this.now()).toISOString(), command: { ...startup, command: redactCommand(startup.command, credentialSecrets(options.credentialEnv)) }, ...(options.accessToken ? { accessToken: options.accessToken } : {})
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
      // Only this start's own process: a newer start for the same package may already own the record.
      if (this.records.get(options.packageName)?.child === child) await this.stop(options.packageName)
      else await terminate(child)
      await log.close().catch(() => undefined) // spawn ENOENT emits no 'exit', so the handle would otherwise stay open
      const redacted = redactCommandWithSecrets(startup.command, credentialSecrets(options.credentialEnv))
      const tail = await logTail(logPath).then(text => scrubSecrets(text, redacted.secrets)).catch(() => '')
      // The failure's own first line is scrubbed as well: spawn's message quotes argv[0] as expanded.
      const raw = error instanceof CloudPublishError ? error : new CloudPublishError(String(error), 'service_failed')
      const failure = new CloudPublishError(scrubSecrets(raw.message.split(restoreProgram).join(startup.command[0] as string), redacted.secrets), raw.code, raw.status)
      // Everything the Agent needs to act on: what was run, where, and what it printed. An empty log with an
      // early exit is nearly always a main.py that defines the app without starting a server.
      // The command as declared (not expanded) and with literal secrets masked: nothing a record file may keep.
      const ran = `Command: ${redacted.command.join(' ')}\nWorking directory: ${servicePath}\nLog: ${logPath}`
      const hint = failure.code === 'service_exited' && !tail
        ? '\nThe process wrote nothing. A Python entry that only defines `app` and never calls uvicorn.run()/app.run() (or a Node entry that never calls listen()) exits exactly like this: the service must start its own HTTP server on PORT when run directly.'
        : ''
      // The log this start wrote travels with the error, so whoever reports the failure points at the right file.
      throw Object.assign(new CloudPublishError(`${failure.message}\n${ran}${hint}${tail ? `\n\n--- log tail ---\n${tail}` : ''}`, failure.code, 502), { logPath })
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
