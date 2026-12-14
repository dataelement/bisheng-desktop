import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { t as listTar } from 'tar'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LocalCloudServices, assertPortFree, credentialEnvironment, credentialSecrets, expandCommand, inheritedEnvironment, logTail, packWorkbenchPackage, pruneServiceLogs, serviceLogName, SERVICE_LOG_NAME, pythonCandidates, pythonProbeSnippet, pythonRequirementOf, redactCommand, resetInterpreterCache, resolvePythonInterpreter, resolveStartupCommand, scrubSecrets, serviceEnvironment, systemInterpreterProbe } from '../packages/dsh-desktop-enterprise/desktop/cloud-dev'
import { inspectCloudProject } from '../packages/dsh-desktop-enterprise/desktop/cloud-publish'

const roots: string[] = []
const services: LocalCloudServices[] = []
afterEach(async () => {
  for (const service of services.splice(0)) await service.stopAll()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

/** A node20 "cloud service" that echoes the identity headers it receives; the trial contract in miniature. */
const SERVICE_JS = `
const http = require('node:http')
const port = Number(process.env.PORT)
const server = http.createServer((request, response) => {
  if (request.url === '/') { response.writeHead(200, { 'content-type': 'text/plain' }); response.end('local trial service'); return }
  let body = ''
  request.on('data', chunk => { body += chunk })
  request.on('end', () => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ url: request.url, method: request.method, body, headers: request.headers, env: { PORT: process.env.PORT, BASE: process.env.BISHENG_APP_BASE_PATH, DB: process.env.BISHENG_APP_DB_PATH, KEY: process.env.OPENAI_API_KEY || null, TRIAL: process.env.BISHENG_APP_LOCAL_TRIAL } }))
  })
})
server.listen(port, '127.0.0.1')
`

export async function trialProject(options: { runtime?: string; procfile?: string; packageJsonStart?: boolean; broken?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'cloud-dev-'))
  roots.push(root)
  await writeFile(join(root, 'bisheng-app.yaml'), `kind: workbench\nname: 回访台账\nslug: visits\nruntime: ${options.runtime ?? 'node20'}\nworkbench:\n  package: workbench\n  service: service\ncapabilities:\n  models:\n    - name: Qwen\n`)
  await mkdir(join(root, 'workbench'))
  await writeFile(join(root, 'workbench', 'package.json'), JSON.stringify({ name: '@acme/visits', version: '0.2.0', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  await writeFile(join(root, 'workbench', 'server.js'), 'export function apply() {}\n')
  await mkdir(join(root, 'workbench', 'node_modules')); await writeFile(join(root, 'workbench', 'node_modules', 'x.js'), '')
  await mkdir(join(root, 'service'))
  await writeFile(join(root, 'service', options.broken ? 'crash.js' : 'server.js'), options.broken ? 'process.exit(3)\n' : SERVICE_JS)
  if (options.broken) await writeFile(join(root, 'service', 'Procfile'), 'web: node crash.js\n')
  if (options.procfile) await writeFile(join(root, 'service', 'Procfile'), options.procfile)
  if (options.packageJsonStart) await writeFile(join(root, 'service', 'package.json'), JSON.stringify({ name: 'svc', scripts: { start: 'node server.js --flag' } }))
  return root
}

beforeEach(() => { resetInterpreterCache() })

describe('local trial of a cloud workbench', () => {
  it('resolves the startup command in the hosted runtime order', async () => {
    const root = await trialProject({ procfile: 'release: x\nweb:  node server.js --procfile\n' })
    const service = join(root, 'service')
    expect(await resolveStartupCommand('node20', service, { manifestCommand: ['node', 'custom.js'] })).toEqual({ command: ['node', 'custom.js'], source: 'manifest' })
    expect(await resolveStartupCommand('node20', service, { env: { BISHENG_APP_START: 'node env.js' } })).toEqual({ command: ['node', 'env.js'], source: 'env' })
    expect(await resolveStartupCommand('node20', service, { env: {} })).toEqual({ command: ['node', 'server.js', '--procfile'], source: 'procfile' })
    await rm(join(service, 'Procfile'))
    expect(await resolveStartupCommand('node20', service, { env: {} })).toEqual({ command: ['node', 'server.js'], source: 'entry' })
    await writeFile(join(service, 'package.json'), JSON.stringify({ scripts: { start: 'node server.js --start' } }))
    expect(await resolveStartupCommand('node20', service, { env: {} })).toEqual({ command: ['node', 'server.js', '--start'], source: 'package.json' })
    await writeFile(join(service, 'main.py'), 'print(1)')
    const python3 = async (command: string[]) => command[0] === 'python3'
    expect(await resolveStartupCommand('python3.11', service, { env: {}, interpreterProbe: python3, os: 'darwin' })).toEqual({ command: ['python3', 'main.py'], source: 'entry' })
    await expect(resolveStartupCommand('static', service, { env: {} })).rejects.toMatchObject({ code: 'unsupported_runtime' })
    await rm(join(service, 'main.py'))
    await expect(resolveStartupCommand('python3.11', service, { env: {}, interpreterProbe: python3 })).rejects.toMatchObject({ code: 'no_startup' })
  })

  it('finds the Python that really runs on this computer and never trusts a bare "python3" on Windows', async () => {
    // Windows: `python3` is the Microsoft Store placeholder (the probe fails), `py -3` is the launcher.
    expect(pythonCandidates('win32')).toEqual([['py', '-3'], ['python'], ['python3']])
    expect(pythonCandidates('darwin')).toEqual([['python3'], ['python']])
    expect(pythonCandidates('win32', { minor: [3, 11] })).toEqual([['py', '-3.11'], ['python3.11'], ['python'], ['python3']])
    expect(pythonRequirementOf('python3.11')).toEqual({ minor: [3, 11] })
    expect(pythonRequirementOf('python3')).toEqual({}); expect(pythonRequirementOf('python.exe')).toEqual({})
    expect(pythonProbeSnippet({})).toContain('>= (3, 8)'); expect(pythonProbeSnippet({ minor: [3, 11] })).toContain('== (3, 11)')
    const tried: string[] = []
    const onlyPython = async (command: string[]) => { tried.push(command.join(' ')); return command[0] === 'python' }
    expect(await resolvePythonInterpreter({ env: {}, probe: onlyPython, os: 'win32' })).toEqual(['python'])
    expect(tried).toEqual(['py -3', 'python'])
    resetInterpreterCache()
    await expect(resolvePythonInterpreter({ env: {}, probe: async () => false, os: 'win32' })).rejects.toMatchObject({ code: 'no_python', message: expect.stringContaining('Microsoft Store') })
    // The declared interpreter wins whenever it runs (a PATH that points at the project's venv, say): probed first, kept as written.
    const probed: string[] = []
    const venvPython = async (command: string[]) => { probed.push(command.join(' ')); return command[0] === 'python' }
    expect(await resolvePythonInterpreter({ declared: 'python', env: {}, probe: venvPython, os: 'win32' })).toEqual(['python'])
    expect(probed).toEqual(['python'])
    // A declared version is a requirement: the probe is asked for exactly 3.11, and fallbacks are version-specific first.
    const asked: Array<[string, unknown]> = []
    const only311 = async (command: string[], _env: unknown, requirement: unknown) => { asked.push([command.join(' '), requirement]); return command.join(' ') === 'py -3.11' }
    expect(await resolvePythonInterpreter({ declared: 'python3.11', env: {}, probe: only311, os: 'win32' })).toEqual(['py', '-3.11'])
    expect(asked).toEqual([['python3.11', { minor: [3, 11] }], ['py -3.11', { minor: [3, 11] }]])
    await expect(resolvePythonInterpreter({ declared: 'python3.11', env: {}, probe: async () => false, os: 'linux' })).rejects.toMatchObject({ code: 'no_python', message: expect.stringContaining('Python 3.11') })
    // In a startup command: a declared "python3 …" is only replaced when it does not run here; other programs are left alone;
    // our own default for main.py (source "entry") takes whatever Python 3 works.
    const root = await trialProject({ procfile: 'web: python3 -m uvicorn main:app --port $PORT\n' })
    const service = join(root, 'service')
    resetInterpreterCache()
    const launcher = async (command: string[]) => command[0] === 'py'
    expect(await resolveStartupCommand('python3.11', service, { env: {}, interpreterProbe: launcher, os: 'win32' })).toEqual({ command: ['py', '-3', '-m', 'uvicorn', 'main:app', '--port', '$PORT'], source: 'procfile' })
    resetInterpreterCache()
    const python3Works = async (command: string[]) => command[0] === 'python3'
    expect(await resolveStartupCommand('python3.11', service, { env: {}, interpreterProbe: python3Works, os: 'win32' })).toEqual({ command: ['python3', '-m', 'uvicorn', 'main:app', '--port', '$PORT'], source: 'procfile' })
    expect(await resolveStartupCommand('python3.11', service, { manifestCommand: ['uvicorn', 'main:app'], interpreterProbe: launcher, os: 'win32' })).toEqual({ command: ['uvicorn', 'main:app'], source: 'manifest' })
    expect(await resolveStartupCommand('node20', service, { env: { BISHENG_APP_START: 'python3 x.py' }, interpreterProbe: async () => false })).toEqual({ command: ['python3', 'x.py'], source: 'env' })
    await rm(join(service, 'Procfile')); await writeFile(join(service, 'main.py'), 'print(1)')
    // The default entry too: `python3` as the project's PATH resolves it (a venv, say) is tried first, the launcher only after.
    resetInterpreterCache()
    const entryProbes: string[] = []
    const onlyPy = async (command: string[]) => { entryProbes.push(command.join(' ')); return command[0] === 'py' }
    expect(await resolveStartupCommand('python3.11', service, { env: {}, interpreterProbe: onlyPy, os: 'win32' })).toEqual({ command: ['py', '-3', 'main.py'], source: 'entry' })
    expect(entryProbes).toEqual(['python3', 'py -3'])
    resetInterpreterCache()
    const venvProbes: string[] = []
    const venvPython3 = async (command: string[]) => { venvProbes.push(command.join(' ')); return command[0] === 'python3' }
    expect(await resolveStartupCommand('python3.11', service, { env: {}, interpreterProbe: venvPython3, os: 'win32' })).toEqual({ command: ['python3', 'main.py'], source: 'entry' })
    expect(venvProbes).toEqual(['python3'])
    // The answer is cached briefly, so the confirmation box and the start that follows probe once between them; a different PATH probes again.
    resetInterpreterCache()
    const counted: string[] = []
    const countingProbe = async (command: string[]) => { counted.push(command.join(' ')); return command[0] === 'python3' }
    let clock = 1_000_000
    const tick = () => clock
    expect(await resolvePythonInterpreter({ declared: 'python3', env: { PATH: '/a' }, probe: countingProbe, os: 'darwin', now: tick })).toEqual(['python3'])
    expect(await resolvePythonInterpreter({ declared: 'python3', env: { PATH: '/a' }, probe: countingProbe, os: 'darwin', now: tick })).toEqual(['python3'])
    expect(counted).toEqual(['python3'])
    expect(await resolvePythonInterpreter({ declared: 'python3', env: { PATH: '/b' }, probe: countingProbe, os: 'darwin', now: tick })).toEqual(['python3'])
    clock += 6 * 60_000
    expect(await resolvePythonInterpreter({ declared: 'python3', env: { PATH: '/a' }, probe: countingProbe, os: 'darwin', now: tick })).toEqual(['python3'])
    expect(counted).toEqual(['python3', 'python3', 'python3'])
    // Cancelling while candidates are being probed stops the search.
    resetInterpreterCache()
    const stopper = new AbortController()
    const stopped: string[] = []
    const slowProbe = async (command: string[]) => { stopped.push(command.join(' ')); stopper.abort(); return false }
    await expect(resolvePythonInterpreter({ declared: 'python3', env: { PATH: '/c' }, probe: slowProbe, os: 'win32', signal: stopper.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(stopped).toEqual(['python3'])
    // The probe runs where the service will run (pyenv / asdf / mise pin a version per directory), and the
    // answer is remembered per directory.
    resetInterpreterCache()
    const seen: Array<string | undefined> = []
    const whereProbe = async (_command: string[], _env: NodeJS.ProcessEnv, _requirement: unknown, _signal?: AbortSignal, cwd?: string) => { seen.push(cwd); return true }
    await resolvePythonInterpreter({ declared: 'python3.11', env: { PATH: '/d' }, probe: whereProbe, os: 'darwin', cwd: '/p/one' })
    await resolvePythonInterpreter({ declared: 'python3.11', env: { PATH: '/d' }, probe: whereProbe, os: 'darwin', cwd: '/p/two' })
    await resolvePythonInterpreter({ declared: 'python3.11', env: { PATH: '/d' }, probe: whereProbe, os: 'darwin', cwd: '/p/one' })
    expect(seen).toEqual(['/p/one', '/p/two'])
    // The hosted runtime runs the Procfile line through a shell; the trial expands the platform variables itself.
    expect(expandCommand(['uvicorn', 'main:app', '--port', '$PORT', '--root-path', '${BASE_PATH}', '%PORT%', '$NOPE'], { PORT: '8123', BASE_PATH: '/apps/x' })).toEqual(['uvicorn', 'main:app', '--port', '8123', '--root-path', '/apps/x', '8123', '$NOPE'])
    // `${NAME:-default}` reads as sh reads it: the value when set and non-empty, else the default.
    expect(expandCommand(['--port', '${PORT:-8000}', '--host', '${HOST:-0.0.0.0}', '${EMPTY:-x}', '--log=${LEVEL:-info}'], { PORT: '8123', EMPTY: '' })).toEqual(['--port', '8123', '--host', '0.0.0.0', 'x', '--log=info'])
    // The real probe runs the candidate: the Python of this machine answers, a made-up name does not.
    const real = await resolvePythonInterpreter({ env: process.env }).catch(() => null)
    if (real !== null) expect(real[0]).toMatch(/^(?:py|python(?:3(?:\.\d+)?)?)$/u)
    // Whatever this platform is: a name that is no program at all never passes the real probe (no cross-platform
    // comparison — on Windows only `py -3` may exist, which the Linux candidate list never tries).
    await expect(systemInterpreterProbe(['bisheng-no-such-python-3f9a'], process.env, {})).resolves.toBe(false)
  })

  it('probes with the reduced environment only, and masks literal secrets in diagnostics', async () => {
    expect(Object.keys(inheritedEnvironment({ PATH: '/bin', HOME: '/h', OPENAI_API_KEY: 'leak', BISHENG_PLATFORM_API_BASE: 'x', LC_ALL: 'C', NODE_OPTIONS: '--inspect' }, 'darwin')).sort()).toEqual(['HOME', 'LC_ALL', 'PATH'])
    // Windows: `Path` / `SYSTEMROOT` are the same variables as `PATH` / `SystemRoot`; secrets stay out whatever their case.
    expect(inheritedEnvironment({ Path: 'C:\\Python312;C:\\Windows', SYSTEMROOT: 'C:\\Windows', Openai_Api_Key: 'leak', USERPROFILE: 'C:\\Users\\x' }, 'win32')).toEqual({ Path: 'C:\\Python312;C:\\Windows', SYSTEMROOT: 'C:\\Windows', USERPROFILE: 'C:\\Users\\x' })
    // What Python itself reads on Windows (getpass.getuser, platform.machine) comes along; none of it is a secret.
    expect(Object.keys(inheritedEnvironment({ USERNAME: 'x', PROCESSOR_ARCHITECTURE: 'AMD64', NUMBER_OF_PROCESSORS: '8', COMPUTERNAME: 'PC', USERDOMAIN: 'D', OS: 'Windows_NT', GITHUB_TOKEN: 'leak' }, 'win32')).sort()).toEqual(['COMPUTERNAME', 'NUMBER_OF_PROCESSORS', 'OS', 'PROCESSOR_ARCHITECTURE', 'USERDOMAIN', 'USERNAME'])
    expect(Object.keys(inheritedEnvironment({ path: '/bin', PATH: '/usr/bin' }, 'linux'))).toEqual(['PATH'])
    if (process.platform !== 'win32') {
      // A real child: a fake python3 on PATH dumps the environment it was started with.
      const bin = await mkdtemp(join(tmpdir(), 'probe-bin-')); roots.push(bin)
      const dump = join(bin, 'env.txt')
      await writeFile(join(bin, 'python3'), `#!/bin/sh\nenv > "${dump}"\nexit 0\n`, { mode: 0o755 })
      const env = { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, OPENAI_API_KEY: 'desktop-secret-value', BISHENG_TOKEN: 'another-secret' }
      expect(await systemInterpreterProbe(['python3'], env, {})).toBe(true)
      const seen = await readFile(dump, 'utf8')
      expect(seen).toContain(`PATH=${bin}:`)
      expect(seen).not.toContain('desktop-secret-value')
      expect(seen).not.toContain('another-secret')
      expect(seen).not.toMatch(/^OPENAI_API_KEY=/mu)
    }
    expect(redactCommand(['uvicorn', 'main:app', '--api-key', 'sk-123456', '--port', '$PORT'])).toEqual(['uvicorn', 'main:app', '--api-key', '***', '--port', '$PORT'])
    expect(redactCommand(['node', 'server.js', '--token=abcdef', 'API_KEY=zzzz', '--name=svc'])).toEqual(['node', 'server.js', '--token=***', 'API_KEY=***', '--name=svc'])
    expect(redactCommand(['python3', 'main.py', 'bs-dev-secret', 'prefix-bs-dev-secret-suffix'], ['bs-dev-secret'])).toEqual(['python3', 'main.py', '***', '***'])
    expect(redactCommand(['python3', 'main.py', '--key'], [])).toEqual(['python3', 'main.py', '--key'])
    // Bare secret names, any case: TOKEN=, password=, Secret=, auth=; ordinary names stay.
    expect(redactCommand(['env', 'TOKEN=t0ken', 'password=hunter2', 'Secret=sss', 'auth=basic:xy', 'PORT=8000', 'MODE=fast'])).toEqual(['env', 'TOKEN=***', 'password=***', 'Secret=***', 'auth=***', 'PORT=8000', 'MODE=fast'])
    expect(redactCommand(['--Api-Key', 'ABC', '--PASSWORD=p'])).toEqual(['--Api-Key', '***', '--PASSWORD=***'])
    // Only secret-named credential values are masked: the platform base URL in a log line stays readable.
    expect(credentialSecrets({ OPENAI_API_KEY: 'bs-dev-secret', OPENAI_BASE_URL: 'http://e/v1', BISHENG_PLATFORM_API_BASE: 'http://e', BISHENG_MODEL: 'Qwen' })).toEqual(['bs-dev-secret'])
    expect(scrubSecrets('connect to http://e/v1 refused, key bs-dev-secret', credentialSecrets({ OPENAI_API_KEY: 'bs-dev-secret', OPENAI_BASE_URL: 'http://e/v1' }))).toBe('connect to http://e/v1 refused, key ***')
  })

  it('builds the platform environment around .local and drops stale model keys', async () => {
    const root = await trialProject()
    const project = await inspectCloudProject(root)
    const env = serviceEnvironment(project, 8123, { OPENAI_API_KEY: 'bs-dev-x', BISHENG_PLATFORM_API_BASE: 'https://e' }, { PATH: '/bin', OPENAI_BASE_URL: 'stale', OPENAI_API_KEY: 'stale' })
    expect(env).toMatchObject({ PATH: '/bin', PORT: '8123', BISHENG_APP_PORT: '8123', BISHENG_APP_BASE_PATH: '/apps/visits', UVICORN_ROOT_PATH: '/apps/visits', BISHENG_APP_DB_PATH: join(project.path, '.local', 'app.db'), BISHENG_APP_SLUG: 'visits', BISHENG_APP_VERSION: '0.2.0', OPENAI_API_KEY: 'bs-dev-x', BISHENG_PLATFORM_API_BASE: 'https://e', BISHENG_APP_LOCAL_TRIAL: '1' })
    expect(env.OPENAI_BASE_URL).toBeUndefined()
    const bare = serviceEnvironment(project, 1, {}, { OPENAI_API_KEY: 'stale' })
    expect(bare.OPENAI_API_KEY).toBeUndefined()
    // Only an allowlist of the Desktop's variables reaches the project; a launch-time secret never does.
    const inherited = serviceEnvironment(project, 1, {}, { PATH: '/bin', HOME: '/home/me', LC_ALL: 'C', GITHUB_TOKEN: 'ghp_secret', NODE_OPTIONS: '--require evil', LD_PRELOAD: '/x.so' })
    expect(inherited).toMatchObject({ PATH: '/bin', HOME: '/home/me', LC_ALL: 'C' })
    expect(inherited.GITHUB_TOKEN).toBeUndefined(); expect(inherited.NODE_OPTIONS).toBeUndefined(); expect(inherited.LD_PRELOAD).toBeUndefined()
    // The server's credential is model keys only; it cannot change what runs or where the trial listens.
    expect(credentialEnvironment({ OPENAI_API_KEY: 'bs-dev-k', BISHENG_PLATFORM_API_BASE: 'https://e', PATH: '/evil', NODE_OPTIONS: '--require evil', LD_PRELOAD: '/x.so', PORT: '1', BISHENG_APP_BASE_PATH: '/apps/other', openai_api_key: 'lower', BISHENG_X: 'a\nb' }))
      .toEqual({ OPENAI_API_KEY: 'bs-dev-k', BISHENG_PLATFORM_API_BASE: 'https://e' })
    expect(serviceEnvironment(project, 7, { PATH: '/evil', PORT: '1' }, { PATH: '/bin' })).toMatchObject({ PATH: '/bin', PORT: '7' })
    expect(project.capabilities).toEqual({ models: [{ name: 'Qwen' }] })
  })

  it('packs the workbench directory under package/ without dependencies', async () => {
    const root = await trialProject()
    const packed = await packWorkbenchPackage(await inspectCloudProject(root))
    try {
      expect(packed).toMatchObject({ name: '@acme/visits', version: '0.2.0' })
      const names: string[] = []
      const bytes = gunzipSync(await readFile(packed.spec))
      await new Promise<void>((resolve, reject) => {
        const parser = listTar({ onReadEntry: entry => { names.push(entry.path) } })
        parser.once('error', reject); parser.once('end', resolve)
        parser.end(bytes)
      })
      expect(names).toEqual(expect.arrayContaining(['package/package.json', 'package/server.js']))
      expect(names.some(name => name.includes('node_modules'))).toBe(false)
    } finally { await packed.cleanup() }
  })

  it('starts the service with the platform variables, serves identity-free health and stops it again', async () => {
    const root = await trialProject()
    const project = await inspectCloudProject(root)
    const local = new LocalCloudServices()
    services.push(local)
    const record = await local.start(project, { packageName: '@acme/visits', credentialEnv: { OPENAI_API_KEY: 'bs-dev-k' }, accessToken: 'obo', env: { PATH: process.env.PATH ?? '' } })
    expect(record).toMatchObject({ packageName: '@acme/visits', slug: 'visits', projectPath: project.path, logPath: expect.stringMatching(/[\\/]\.local[\\/]logs[\\/]service-.+\.log$/u), accessToken: 'obo', command: { source: 'entry' } })
    expect(local.lookup('@acme/visits')).toBe(record)
    expect(local.forProject(project.path)).toBe(record)
    const echo = await (await fetch(`${record.url}/api/visits?x=1`, { method: 'POST', body: 'hello' })).json() as Record<string, unknown>
    expect(echo).toMatchObject({ url: '/api/visits?x=1', method: 'POST', body: 'hello', env: { PORT: String(record.port), BASE: '/apps/visits', DB: join(project.path, '.local', 'app.db'), KEY: 'bs-dev-k', TRIAL: '1' } })
    // Starting again replaces the previous process for the same project.
    const second = await local.start(project, { packageName: '@acme/visits', env: { PATH: process.env.PATH ?? '' } })
    expect(second.pid).not.toBe(record.pid)
    expect(local.list()).toHaveLength(1)
    expect(await local.stop('@acme/visits')).toBe(true)
    expect(local.lookup('@acme/visits')).toBeUndefined()
    await expect(fetch(`${record.url}/`, { signal: AbortSignal.timeout(1000) })).rejects.toThrow()
    const ticket = local.mint({ packageName: '@acme/visits', version: '0.2.0', spec: '/tmp/x.tgz', projectPath: project.path, localUrl: record.url, logs: record.logPath })
    expect(local.claim(ticket)).toMatchObject({ packageName: '@acme/visits' })
    expect(local.claim(ticket)).toBeUndefined()
    expect(local.claim('nope')).toBeUndefined()
  })

  it('refuses a manifest port that is already taken and a port served by a stranger after the health check', async () => {
    const { createServer } = await import('node:http')
    const occupied = createServer((_request, response) => { response.writeHead(200); response.end('stranger') })
    await new Promise<void>(ready => occupied.listen(0, '127.0.0.1', ready))
    const port = (occupied.address() as { port: number }).port
    try {
      await expect(assertPortFree(port)).rejects.toMatchObject({ code: 'port_in_use' })
      const root = await trialProject()
      await writeFile(join(root, 'bisheng-app.yaml'), `kind: workbench\nname: 回访台账\nslug: visits\nruntime: node20\nport: ${port}\nworkbench:\n  package: workbench\n  service: service\n`)
      const pinned = await inspectCloudProject(root)
      const local = new LocalCloudServices()
      services.push(local)
      await expect(local.start(pinned, { packageName: '@acme/visits', env: { PATH: process.env.PATH ?? '' } })).rejects.toMatchObject({ code: 'port_in_use' })
      expect(local.list()).toHaveLength(0)
    } finally { await new Promise(done => occupied.close(done)) }
    // A listener that is neither the child nor one of its descendants is a hijacked port.
    const root = await trialProject()
    const project = await inspectCloudProject(root)
    // A pinned port another process already serves is refused before anything is spawned, with the pid named.
    await expect(assertPortFree(8000, { listeners: async () => [4242], family: async pid => new Set([pid]) })).rejects.toMatchObject({ code: 'port_in_use', message: expect.stringContaining('pid 4242') })
    await expect(assertPortFree(0, { listeners: async () => null, family: async pid => new Set([pid]) })).resolves.toBeUndefined()
    const stranger = new LocalCloudServices(fetch, Date.now, { listeners: async () => [999_999], family: async pid => new Set([pid]) })
    services.push(stranger)
    await expect(stranger.start(project, { packageName: '@acme/visits', env: { PATH: process.env.PATH ?? '' } })).rejects.toMatchObject({ code: 'port_hijacked' })
    expect(stranger.list()).toHaveLength(0)
    const wrapper = new LocalCloudServices(fetch, Date.now, { listeners: async () => [4242], family: async pid => new Set([pid, 4242]) })
    services.push(wrapper)
    await expect(wrapper.start(project, { packageName: '@acme/visits', env: { PATH: process.env.PATH ?? '' } })).resolves.toMatchObject({ packageName: '@acme/visits' })
    await wrapper.stop('@acme/visits')
  })

  it('reports a service that exits before answering, with the log tail, and leaves nothing running', async () => {
    const root = await trialProject({ broken: true })
    const project = await inspectCloudProject(root)
    const local = new LocalCloudServices()
    services.push(local)
    await expect(local.start(project, { packageName: '@acme/visits', env: { PATH: process.env.PATH ?? '' }, healthTimeoutMs: 5_000 })).rejects.toMatchObject({ code: 'service_exited', message: expect.stringMatching(/exited with code 3 before[\s\S]*Command: node crash\.js[\s\S]*The process wrote nothing/u) })
    // A failing command that expands a credential variable: the value reaches the process, never the diagnostics or the record.
    await writeFile(join(root, 'service', 'Procfile'), 'web: node crash.js --key $OPENAI_API_KEY\n')
    const leaky = await inspectCloudProject(root)
    const failure = await local.start(leaky, { packageName: '@acme/visits', credentialEnv: { OPENAI_API_KEY: 'bs-dev-secret-value' }, env: { PATH: process.env.PATH ?? '' }, healthTimeoutMs: 5_000 }).catch((error: Error) => error.message)
    expect(failure).toContain('Command: node crash.js --key ***')
    expect(failure).not.toContain('bs-dev-secret-value')
    // A secret written literally into the command (BISHENG_APP_START, Procfile, manifest) is masked in diagnostics too.
    await writeFile(join(root, 'service', 'Procfile'), 'web: node crash.js --api-key sk-literal-secret --token=tok-literal\n')
    const literal = await inspectCloudProject(root)
    const masked = await local.start(literal, { packageName: '@acme/visits', env: { PATH: process.env.PATH ?? '' }, healthTimeoutMs: 5_000 }).catch((error: Error) => error.message)
    expect(masked).toContain('Command: node crash.js --api-key *** --token=***')
    expect(masked).not.toContain('sk-literal-secret'); expect(masked).not.toContain('tok-literal')
    // The service echoing its own arguments into the log does not bring them back: the tail is scrubbed too.
    await writeFile(join(root, 'service', 'crash.js'), 'console.log("args", process.argv.slice(2).join(" ")); process.exit(3)\n')
    const echoed = await local.start(await inspectCloudProject(root), { packageName: '@acme/visits', credentialEnv: { OPENAI_API_KEY: 'bs-dev-secret-value' }, env: { PATH: process.env.PATH ?? '' }, healthTimeoutMs: 5_000 }).catch((error: Error) => error.message)
    expect(echoed).toContain('args --api-key *** --token=***')
    expect(echoed).not.toContain('sk-literal-secret'); expect(echoed).not.toContain('tok-literal'); expect(echoed).not.toContain('bs-dev-secret-value')
    // A bare TOKEN=… on the line and in the echo is masked as well.
    await writeFile(join(root, 'service', 'Procfile'), 'web: node crash.js TOKEN=tok-bare PASSWORD=pw-bare\n')
    const bare = await local.start(await inspectCloudProject(root), { packageName: '@acme/visits', env: { PATH: process.env.PATH ?? '' }, healthTimeoutMs: 5_000 }).catch((error: Error) => error.message)
    expect(bare).toContain('Command: node crash.js TOKEN=*** PASSWORD=***'); expect(bare).toContain('args TOKEN=*** PASSWORD=***')
    expect(bare).not.toContain('tok-bare'); expect(bare).not.toContain('pw-bare')
    // Each start writes a fresh log: a previous attempt's output (with its own credentials) never reaches this attempt's diagnostics.
    await writeFile(join(root, 'service', 'Procfile'), 'web: node crash.js --token $OPENAI_API_KEY\n')
    await writeFile(join(root, 'service', 'crash.js'), 'console.log("args", process.argv.slice(2).join(" ")); process.exit(3)\n')
    await local.start(await inspectCloudProject(root), { packageName: '@acme/visits', credentialEnv: { OPENAI_API_KEY: 'first-run-credential' }, env: { PATH: process.env.PATH ?? '' }, healthTimeoutMs: 5_000 }).catch(() => undefined)
    const second = await local.start(await inspectCloudProject(root), { packageName: '@acme/visits', credentialEnv: { OPENAI_API_KEY: 'second-run-credential' }, env: { PATH: process.env.PATH ?? '' }, healthTimeoutMs: 5_000 }).catch((error: Error) => error.message)
    expect(second).not.toContain('first-run-credential'); expect(second).not.toContain('second-run-credential')
    // A program that is not on PATH: spawn reports ENOENT without an 'exit'; the failure is reported, nothing stays open or running.
    await writeFile(join(root, 'service', 'Procfile'), 'web: no-such-program-xyz serve\n')
    const missing = await local.start(await inspectCloudProject(root), { packageName: '@acme/visits', env: { PATH: process.env.PATH ?? '' }, healthTimeoutMs: 5_000 }).catch((error: Error & { code?: string }) => error.code)
    expect(missing).toBe('spawn_failed'); expect(local.list()).toEqual([])
    // Two starts racing for the same package: the older one's failure never stops the newer one's service.
    await writeFile(join(root, 'service', 'slow.js'), 'setTimeout(() => process.exit(3), 1500)\n')
    await writeFile(join(root, 'service', 'Procfile'), 'web: node slow.js\n')
    const older = local.start(await inspectCloudProject(root), { packageName: '@acme/visits', env: { PATH: process.env.PATH ?? '' }, healthTimeoutMs: 5_000 }).catch((error: Error & { code?: string }) => error.code)
    await new Promise(resolveWait => setTimeout(resolveWait, 300))
    await writeFile(join(root, 'service', 'server.js'), SERVICE_JS)
    await writeFile(join(root, 'service', 'Procfile'), 'web: node server.js\n')
    const newer = await local.start(await inspectCloudProject(root), { packageName: '@acme/visits', env: { PATH: process.env.PATH ?? '' }, healthTimeoutMs: 5_000 })
    expect(await older).toBe('service_exited')
    expect(local.lookup('@acme/visits')?.pid).toBe(newer.pid)
    expect((await fetch(`${newer.url}/`)).status).toBe(200)
    await local.stopAll()
    // Two overlapping starts write two log files: the older one's diagnostics carry only its own output, scrubbed with its own credentials.
    await writeFile(join(root, 'service', 'slow.js'), 'console.log("older says", process.env.OPENAI_API_KEY); setTimeout(() => process.exit(3), 1500)\n')
    await writeFile(join(root, 'service', 'Procfile'), 'web: node slow.js\n')
    const olderRun = local.start(await inspectCloudProject(root), { packageName: '@acme/visits', credentialEnv: { OPENAI_API_KEY: 'older-credential' }, env: { PATH: process.env.PATH ?? '' }, healthTimeoutMs: 5_000 }).catch((error: Error) => error.message)
    await new Promise(resolveWait => setTimeout(resolveWait, 300))
    await writeFile(join(root, 'service', 'chatty.js'), 'console.log("newer says", process.env.OPENAI_API_KEY); process.exit(4)\n')
    await writeFile(join(root, 'service', 'Procfile'), 'web: node chatty.js\n')
    const newerRun = await local.start(await inspectCloudProject(root), { packageName: '@acme/visits', credentialEnv: { OPENAI_API_KEY: 'newer-credential' }, env: { PATH: process.env.PATH ?? '' }, healthTimeoutMs: 5_000 }).catch((error: Error) => error.message)
    const olderMessage = await olderRun
    expect(olderMessage).toContain('older says ***'); expect(olderMessage).not.toContain('newer says'); expect(olderMessage).not.toContain('credential')
    expect(newerRun).toContain('newer says ***'); expect(newerRun).not.toContain('older says'); expect(newerRun).not.toContain('credential')
    // spawn's own message quotes argv[0] as expanded: a credential used as the program name never reaches the first line.
    await writeFile(join(root, 'service', 'Procfile'), 'web: $OPENAI_API_KEY serve\n')
    const named = await local.start(await inspectCloudProject(root), { packageName: '@acme/visits', credentialEnv: { OPENAI_API_KEY: 'bs-dev-program-secret' }, env: { PATH: process.env.PATH ?? '' }, healthTimeoutMs: 5_000 }).catch((error: Error) => error.message)
    expect(named).not.toContain('bs-dev-program-secret'); expect(named).toContain('$OPENAI_API_KEY')
    // The failure carries the log this start wrote.
    const carried = await local.start(await inspectCloudProject(root), { packageName: '@acme/visits', env: { PATH: process.env.PATH ?? '' }, healthTimeoutMs: 5_000 }).catch((error: Error & { logPath?: string }) => error)
    expect((carried as { logPath?: string }).logPath).toMatch(/[\\/]\.local[\\/]logs[\\/]service-.+\.log$/u)
    expect((carried as Error).message).toContain(`Log: ${(carried as { logPath?: string }).logPath}`)
    // The names the client generates are exactly the ones pruning recognises (any time, any random part).
    for (const at of [0, Date.UTC(2026, 11, 11, 9, 5, 7, 8), Date.UTC(2099, 0, 1, 23, 59, 59, 999)]) {
      expect(serviceLogName(at)).toMatch(SERVICE_LOG_NAME)
      expect(serviceLogName(at, 'a0b1c2')).toMatch(SERVICE_LOG_NAME)
    }
    // Only the most recent logs are kept.
    const pile = join(root, 'pile'); await mkdir(pile)
    for (let i = 0; i < 14; i++) await writeFile(join(pile, `service-2026-12-11T10-00-${String(i).padStart(2, '0')}-000Z-aaaaaa.log`), 'x')
    await writeFile(join(pile, 'other.txt'), 'keep')
    // service-*.log files the project or the employee keeps there are not the client's: never pruned.
    const own = ['service-api.log', 'service-2026.log', 'service-2026-12-11T10-00-00-000Z.log', 'service-2026-12-11T10-00-00-000Z-ABCDEF.log', 'service-2026-12-11T10-00-00-000Z-aaaaaa.log.bak']
    for (const name of own) await writeFile(join(pile, name), 'mine')
    await pruneServiceLogs(pile, 10)
    const left = (await readdir(pile)).sort()
    expect(left.filter(name => /^service-.+-[0-9a-f]{6}\.log$/u.test(name))).toHaveLength(9)
    for (const name of own) expect(left).toContain(name)
    // A log that cannot be removed (held open on Windows; a directory here) never stops the cleanup or the next start.
    const stuck = join(root, 'stuck'); await mkdir(stuck)
    await mkdir(join(stuck, 'service-2026-12-11T09-00-00-000Z-bbbbbb.log'))
    for (let i = 0; i < 12; i++) await writeFile(join(stuck, `service-2026-12-11T10-00-${String(i).padStart(2, '0')}-000Z-aaaaaa.log`), 'x')
    await expect(pruneServiceLogs(stuck, 10)).resolves.toBeUndefined()
    // The held one is the oldest: it stays, the rest are pruned down as usual.
    expect((await readdir(stuck)).filter(name => name.startsWith('service-2026'))).toHaveLength(10)
    expect(await readdir(stuck)).toContain('service-2026-12-11T09-00-00-000Z-bbbbbb.log')
    expect(left).toContain('other.txt'); expect(left).toContain('service-2026-12-11T10-00-13-000Z-aaaaaa.log'); expect(left).not.toContain('service-2026-12-11T10-00-00-000Z-aaaaaa.log')
    // Each start has its own log file; the second attempt's diagnostics never read the first attempt's file.
    expect((await readdir(join(root, '.local', 'logs'))).filter(name => name.startsWith('service-')).length).toBeGreaterThanOrEqual(2)
    // The tail is read from the end of the file only, never the whole log.
    const big = join(root, 'big.log'); await writeFile(big, Array.from({ length: 5000 }, (_, i) => `line ${i} ${'x'.repeat(50)}`).join('\n'))
    const tail = await logTail(big)
    expect(tail.split('\n')).toHaveLength(40); expect(tail.startsWith('line 4960 ')).toBe(true); expect(tail.endsWith('line 4999 ' + 'x'.repeat(50))).toBe(true)
    expect(local.list()).toHaveLength(0)
  })
})
