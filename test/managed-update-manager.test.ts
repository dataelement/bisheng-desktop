import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { ClientRequest, WebContents } from 'electron'
import type { RequestOptions } from 'node:http'
import type { UpdateHttpExecutor } from '../src/main/update/http-executor'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { UpdateSession } from '../src/main/update/managed-update'

const mocks = vi.hoisted(() => ({
  request: vi.fn(), translated: false, ready: true, directory: '', handle: vi.fn(), prepare: vi.fn(async () => {}), installFailed: vi.fn(),
  updater: { setFeedURL: vi.fn(), checkForUpdates: vi.fn(), downloadUpdate: vi.fn(), quitAndInstall: vi.fn(), on: vi.fn(), once: vi.fn(), removeListener: vi.fn() }
}))
vi.mock('electron', () => ({
  app: { get runningUnderARM64Translation() { return mocks.translated }, isPackaged: true, getVersion: () => '1.7.0', getPath: () => mocks.directory, isReady: () => true },
  BrowserWindow: { getAllWindows: () => [] }, powerMonitor: { on: vi.fn(), removeListener: vi.fn() },
  ipcMain: { handle: mocks.handle }, net: { request: mocks.request, fetch: async () => Response.json({ versions: [
    { version: '1.6.0', tag: 'v1.6.0', archiveUrl: 'archive/1.6.0/' }
  ] }) }
}))
vi.mock('electron-updater', () => ({ default: { autoUpdater: mocks.updater } }))
vi.mock('../src/main/desktop-service', () => ({ checkDesktopUpdate: vi.fn() }))
let sender: WebContents
let manager: typeof import('../src/main/update/update-manager')
let session: UpdateSession | undefined
let changed: () => void
const policy = { root: 'https://example.invalid/site/', auto: false, edition: 'custom' }
const resolve = vi.fn(async () => policy)
const release = (digest = 0) => ({
  isUpdateAvailable: true,
  updateInfo: { version: '1.7.1', edition: 'custom', releaseNotes: 'current', files: [
    { url: '../archive/1.7.1/setup.exe', sha512: createHash('sha512').update(String(digest)).digest('base64') }
  ] }
})

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  sender = Object.assign(new EventEmitter(), { isDestroyed: () => false }) as WebContents
  session = undefined
  mocks.translated = false
  mocks.ready = true
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' }, arch: { value: 'x64' } }))
  mocks.directory = await mkdtemp(join(tmpdir(), 'managed-update-'))
  mocks.updater.checkForUpdates.mockResolvedValue(release())
  mocks.updater.downloadUpdate.mockImplementation(async () => {
    const downloadedFile = join(mocks.directory, 'fixture')
    await writeFile(downloadedFile, '0')
    mocks.updater.once.mock.calls.at(-1)?.[1]({ downloadedFile })
  })
  const { registerUpdateProvider } = await import('../src/main/update/managed-update')
  registerUpdateProvider({ current: () => session, subscribe(listener) { changed = listener; return () => {} } })
  manager = await import('../src/main/update/update-manager')
  manager.registerUpdateHandlers()
  manager.trustUpdateContents(sender)
  manager.startUpdateManager({ canCheckAutomatically: () => mocks.ready, prepareToInstall: mocks.prepare, installFailed: mocks.installFailed })
  manager.startAutomaticUpdateChecks()
})
afterEach(async () => {
  manager.stopUpdateManager()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  await rm(mocks.directory, { recursive: true, force: true })
})
async function login() {
  session = { scope: 'tenant', resolve }
  changed()
  await vi.waitFor(() => expect(resolve).toHaveBeenCalled())
}
it('waits for the provider to bind and respects disabled reminders', async () => {
  await manager.checkForUpdates(true)
  expect(resolve).not.toHaveBeenCalled()
  await login()
  expect(mocks.updater.checkForUpdates).not.toHaveBeenCalled()
  expect(await manager.checkForUpdates(true)).toMatchObject({ phase: 'available', releaseNotes: 'current' })
  expect(mocks.updater.downloadUpdate).not.toHaveBeenCalled()
  expect(await manager.downloadAvailableUpdate()).toMatchObject({ phase: 'downloaded' })
  expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()
  await manager.installDownloadedUpdate()
  expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce()
})
it('invalidates consent if the checksum changes before download', async () => {
  await login()
  await manager.checkForUpdates(true)
  mocks.updater.checkForUpdates.mockResolvedValueOnce(release(1))
  expect(await manager.downloadAvailableUpdate()).toMatchObject({ phase: 'error' })
  expect(mocks.updater.downloadUpdate).not.toHaveBeenCalled()
})
it('invalidates a staged installation when policy changes', async () => {
  await login()
  await manager.checkForUpdates(true)
  await manager.downloadAvailableUpdate()
  resolve.mockResolvedValueOnce({ ...policy, root: 'https://other.invalid/' })
  await manager.installDownloadedUpdate()
  expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()
})
it('ignores a delayed response after logout', async () => {
  await login()
  let finish: () => void = () => { throw new Error('Missing check') }
  const late = new Promise(resolve => { finish = () => resolve(release()) })
  mocks.updater.checkForUpdates.mockReturnValueOnce(late)
  const checking = manager.checkForUpdates(true)
  await vi.waitFor(() => expect(mocks.updater.checkForUpdates).toHaveBeenCalled())
  session = undefined
  changed()
  finish()
  await checking
  expect(manager.getUpdateStatus().phase).toBe('idle')
})

it('stops installation when the cached payload was replaced', async () => {
  await login()
  await manager.checkForUpdates(true)
  await manager.downloadAvailableUpdate()
  await writeFile(join(mocks.directory, 'fixture'), 'altered')
  await manager.installDownloadedUpdate()
  expect(manager.getUpdateStatus().phase).toBe('error')
  expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()
})

it('checks automatically on login and keeps the reminder metadata-only', async () => {
  resolve.mockResolvedValueOnce({ ...policy, auto: true })
  await login()
  await vi.waitFor(() => expect(manager.getUpdateStatus().phase).toBe('available'))
  expect(mocks.updater.downloadUpdate).not.toHaveBeenCalled()
  await manager.checkForUpdates()
  expect(manager.getUpdateStatus().phase).toBe('idle')
  expect(mocks.updater.checkForUpdates).toHaveBeenCalledTimes(1)
})

it('cancels an outstanding transfer and cannot install after logout', async () => {
  await login()
  await manager.checkForUpdates(true)
  let finish = () => {}
  mocks.updater.downloadUpdate.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  const pending = manager.downloadAvailableUpdate()
  await vi.waitFor(() => expect(mocks.updater.downloadUpdate).toHaveBeenCalled())
  session = undefined
  changed()
  finish()
  await pending
  await manager.installDownloadedUpdate()
  expect(manager.getUpdateStatus().phase).toBe('idle')
  expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()
})

function ipc(name: string) {
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === 'updates:' + name)?.[1]
  if (!handler) throw new Error('Missing update handler')
  return (...args: unknown[]) => handler({ sender }, ...args)
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

it('requires both an owned dialog and the current enterprise offer for update actions', async () => {
  await login()
  const offer = await ipc('check')()
  const other = { isDestroyed: () => false }
  for (const action of ['download', 'install']) {
    const handler = mocks.handle.mock.calls.find(([channel]) => channel === 'updates:' + action)?.[1]
    expect(() => handler({ sender: other }, offer.presentationId, offer.availableVersion)).toThrow('unowned renderer')
    expect(() => ipc(action)(offer.presentationId - 1, offer.availableVersion)).toThrow('changed')
    expect(() => ipc(action)(offer.presentationId, '1.6.0')).toThrow('changed')
  }
  expect(mocks.updater.downloadUpdate).not.toHaveBeenCalled()
  expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()
})

async function initializeBeforeHost() {
  manager.stopUpdateManager()
  vi.resetModules()
  const { registerUpdateProvider } = await import('../src/main/update/managed-update')
  registerUpdateProvider({ current: () => session, subscribe(listener) { changed = listener; return () => {} } })
  manager = await import('../src/main/update/update-manager')
  manager.initializeUpdateManager()
}

it.each(['signed out', 'previous account'])('checks the new account once after a pre-Host manual check for %s', async prior => {
  await initializeBeforeHost()
  const late = deferred<typeof policy>()
  if (prior === 'previous account') {
    session = { scope: 'old', resolve: () => late.promise }
    changed()
  }
  const pending = manager.checkForUpdates(true)
  if (!session) await pending
  session = { scope: 'new', resolve }
  changed()
  manager.startAutomaticUpdateChecks()
  await new Promise(done => setImmediate(done))
  if (prior === 'previous account') expect(resolve).not.toHaveBeenCalled()
  late.resolve(policy)
  await pending
  await vi.waitFor(() => expect(resolve).toHaveBeenCalledOnce())
  expect(mocks.updater.checkForUpdates).not.toHaveBeenCalled()
})

it('invalidates pre-Host manual downloads on logout without starting automatic checks', async () => {
  await initializeBeforeHost()
  session = { scope: 'early', resolve }
  changed()
  await new Promise(done => setImmediate(done))
  expect(resolve).not.toHaveBeenCalled()
  await manager.checkForUpdates(true)
  expect(await manager.downloadAvailableUpdate()).toMatchObject({ phase: 'downloaded', installReady: false })
  await manager.installDownloadedUpdate()
  expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()
  session = undefined
  changed()
  expect(manager.getUpdateStatus().phase).toBe('idle')
  manager.registerUpdateInstallLifecycle({ prepareToInstall: mocks.prepare })
  await manager.installDownloadedUpdate()
  expect(mocks.prepare).not.toHaveBeenCalled()
})

it('locks the target before the asynchronous pre-download policy check', async () => {
  await login()
  const [history] = await ipc('list-versions')()
  const offer = await manager.checkForUpdates(true)
  const gate = deferred<typeof policy>()
  resolve.mockReturnValueOnce(gate.promise)
  const pending = manager.downloadAvailableUpdate()
  const during = manager.getUpdateStatus()
  const competing = manager.installSpecificVersion(history.version)
  expect(mocks.updater.downloadUpdate).not.toHaveBeenCalled()
  gate.resolve(policy)
  expect(during).toMatchObject({ phase: 'downloading', percent: 0, presentationId: offer.presentationId })
  expect(await competing).toEqual(during)
  expect(await pending).toMatchObject({ phase: 'downloaded', availableVersion: offer.availableVersion })
})

it.each(['success', 'failure'])('protects the accepted offer before the first download progress event (%s)', async outcome => {
  await login()
  const [history] = await ipc('list-versions')()
  const offer = await manager.checkForUpdates(true)
  const archive = release(1)
  archive.updateInfo.version = history.version
  archive.updateInfo.files[0]!.url = 'setup.exe'
  const gate = deferred<void>()
  const stage = mocks.updater.downloadUpdate.getMockImplementation()!
  mocks.updater.downloadUpdate.mockImplementationOnce(async () => {
    await gate.promise
    if (outcome === 'failure') throw new Error('transfer failed')
    await stage()
  })
  const pending = ipc('download')(offer.presentationId, offer.availableVersion)
  await vi.waitFor(() => expect(mocks.updater.downloadUpdate).toHaveBeenCalledOnce())
  // B is a genuine historical offer with a different digest. No progress has been emitted for A.
  mocks.updater.checkForUpdates.mockResolvedValue(archive)
  const before = resolve.mock.calls.length
  const competing = await ipc('install-version')(history.version, history.selectionId)
  gate.resolve()
  const result = await pending
  if (outcome === 'success') {
    expect(result).toMatchObject({ phase: 'downloaded', availableVersion: '1.7.1' })
    expect(await readFile(join(mocks.directory, 'fixture'), 'utf8')).toBe('0')
  } else {
    expect(result.phase).toBe('error')
  }
  expect(competing).toMatchObject({ phase: 'downloading', availableVersion: '1.7.1', presentationId: offer.presentationId })
  expect(resolve).toHaveBeenCalledTimes(before)
  expect(mocks.updater.downloadUpdate).toHaveBeenCalledOnce()
  if (outcome === 'success') {
    mocks.updater.checkForUpdates.mockResolvedValue(release())
    await manager.installDownloadedUpdate()
    expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce()
  } else {
    const [fresh] = await ipc('list-versions')()
    mocks.updater.downloadUpdate.mockImplementationOnce(async () => {
      const downloadedFile = join(mocks.directory, 'retry')
      await writeFile(downloadedFile, '1')
      mocks.updater.once.mock.calls.at(-1)?.[1]({ downloadedFile })
    })
    expect(await ipc('install-version')(fresh.version, fresh.selectionId))
      .toMatchObject({ phase: 'downloaded', availableVersion: history.version })
    expect(mocks.updater.downloadUpdate).toHaveBeenCalledTimes(2)
  }
})

it('rejects an old history selection on a different source with the same version', async () => {
  await login()
  const [row] = await ipc('list-versions')()
  resolve.mockResolvedValueOnce({ ...policy, root: 'https://other.invalid/' })
  await ipc('install-version')(row.version, row.selectionId)
  expect(mocks.updater.checkForUpdates).not.toHaveBeenCalled()
  expect(mocks.updater.downloadUpdate).not.toHaveBeenCalled()
  expect(() => ipc('install-version')(row.version, row.selectionId)).toThrow('changed')
})

it('requires a fresh, single-use listing even when returning to the same tenant', async () => {
  await login()
  const [row] = await ipc('list-versions')()
  session = undefined
  changed()
  await login()
  expect(() => ipc('install-version')(row.version, row.selectionId)).toThrow('changed')
  const [fresh] = await ipc('list-versions')()
  expect(fresh.selectionId).not.toEqual(row.selectionId)
  const archive = release()
  archive.updateInfo.version = '1.6.0'
  archive.updateInfo.files = archive.updateInfo.files.map(file => ({ ...file, url: 'setup.exe' }))
  mocks.updater.checkForUpdates.mockResolvedValue(archive)
  await ipc('install-version')(fresh.version, fresh.selectionId)
  expect(mocks.updater.downloadUpdate).toHaveBeenCalledOnce()
})

it.each([true, false])('clears the stale download before Host recovery and falls back only if the native notice fails (%s)', async delivered => {
  await login()
  await manager.checkForUpdates(true)
  await manager.downloadAvailableUpdate()
  mocks.prepare.mockRejectedValueOnce(new Error('host stopped'))
  let snapshot
  mocks.installFailed.mockImplementationOnce(async () => {
    snapshot = manager.getUpdateStatus()
    if (!delivered) throw new Error('dialog unavailable')
  })
  await manager.installDownloadedUpdate()
  expect(snapshot).toMatchObject({ phase: 'idle', manual: false })
  expect(mocks.installFailed).toHaveBeenCalledOnce()
  expect(manager.getUpdateStatus()).toMatchObject({
    phase: 'error', manual: !delivered, message: expect.stringContaining('1.7.0')
  })
  if (!delivered) expect(manager.getUpdateStatus().presentationId).toBeDefined()
})

it('recovers exactly once on a late native installation error and allows retry', async () => {
  await login()
  await manager.checkForUpdates(true)
  await manager.downloadAvailableUpdate()
  await manager.installDownloadedUpdate()
  const failure = mocks.updater.on.mock.calls.find(([event]) => event === 'error')?.[1]
  failure(new Error('Squirrel failed'))
  failure(new Error('duplicate'))
  await vi.waitFor(() => expect(manager.getUpdateStatus()).toMatchObject({
    phase: 'error', message: expect.stringContaining('1.7.0')
  }))
  expect(mocks.installFailed).toHaveBeenCalledOnce()
  expect(await manager.checkForUpdates(true)).toMatchObject({ phase: 'available' })
})

it.each(['merged', 'local', 'intel'] as const)('binds the macOS digest to the %s feed under Rosetta', async kind => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' }, arch: { value: 'x64' } }))
  mocks.translated = true
  const feed = kind === 'local' ? policy : { root: policy.root, auto: false }
  session = { scope: 'mac', resolve: async () => feed }
  changed()
  const mac = release()
  const zip = (arch: string, digest: string) => ({
    url: '../archive/1.7.1/bisheng-mac-' + arch + '.zip',
    sha512: createHash('sha512').update(digest).digest('base64')
  })
  mac.updateInfo.files = kind === 'merged' ? [zip('x64', '1'), zip('arm64', '0')] : [zip('x64', '0')]
  mocks.updater.checkForUpdates.mockResolvedValue(mac)
  await manager.checkForUpdates(true)
  expect(await manager.downloadAvailableUpdate()).toMatchObject({ phase: 'downloaded' })
  await manager.installDownloadedUpdate()
  expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce()
})

it('catches up once when restored login and startup timer both precede host readiness', async () => {
  manager.stopUpdateManager()
  vi.resetModules()
  vi.useFakeTimers()
  mocks.ready = false
  session = { scope: 'restored', resolve }
  const { registerUpdateProvider } = await import('../src/main/update/managed-update')
  registerUpdateProvider({ current: () => session, subscribe: () => () => {} })
  manager = await import('../src/main/update/update-manager')
  manager.startUpdateManager({ prepareToInstall: async () => {}, canCheckAutomatically: () => mocks.ready })
  // Fake timers do not advance the real rollback history read shared with startup.
  await manager.getApplicationRollbackStatus()
  manager.startAutomaticUpdateChecks()
  await vi.advanceTimersByTimeAsync(31_000)
  expect(resolve).not.toHaveBeenCalled()
  mocks.ready = true
  manager.updateHostReady()
  manager.updateHostReady()
  await vi.advanceTimersByTimeAsync(1000)
  expect(resolve).toHaveBeenCalledOnce()
})

const packagedRoot = 'https://packaged.invalid/work/updates/'
async function connectUpdateService(request: () => Promise<Response>, edition?: string, base = 'https://tenant.invalid/demo') {
  const { createUpdateResolver } = await import('../packages/dsh-desktop-enterprise/desktop/enterprise-updates')
  await writeFile(join(mocks.directory, 'package.json'), JSON.stringify({
    dshDesktopUpdates: { updatesBaseUrl: packagedRoot, strategy: 'feed', edition }
  }))
  const resolve = createUpdateResolver(base, mocks.directory, mocks.directory)
  session = { scope: base, resolve: signal => resolve(request, 'local-token', signal, '1.7.0') }
  changed()
  await manager.checkForUpdates(false, 'startup')
}

function routeMissing(status = 404) {
  return Response.json({ detail: status === 404 ? 'Not Found' : 'Method Not Allowed' }, { status })
}

function settings(source: string | null, edition = 'standard') {
  return Response.json({ status_code: 200, data: {
    source, edition, revision: '1', auto_check: false, feed_path: 'api/v1/dsh/updates/feed/windows/x64/'
  } })
}

it('uses the public feed for an explicit empty setting and rechecks before installing', async () => {
  let configured = false
  await connectUpdateService(async () => settings(configured ? 'local' : null))
  expect(mocks.updater.checkForUpdates).not.toHaveBeenCalled()
  expect(await manager.checkForUpdates(true)).toMatchObject({ phase: 'available' })
  expect(mocks.updater.setFeedURL).toHaveBeenLastCalledWith({ provider: 'generic', url: 'https://dshdesktop.com/work/updates/latest/' })
  expect(await manager.downloadAvailableUpdate()).toMatchObject({ phase: 'downloaded' })
  configured = true
  await manager.installDownloadedUpdate()
  expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()
})

it.each([404, 405])('keeps the original standard feed for automatic and manual checks on a legacy %i', async status => {
  const match = release()
  match.updateInfo.edition = 'standard'
  mocks.updater.checkForUpdates.mockResolvedValue(match)
  await connectUpdateService(async () => routeMissing(status), status === 404 ? undefined : 'standard')
  await vi.waitFor(() => expect(manager.getUpdateStatus().phase).toBe('available'))
  expect(mocks.updater.downloadUpdate).not.toHaveBeenCalled()
  expect(await manager.checkForUpdates(true)).toMatchObject({ phase: 'available', manual: true })
  expect(await manager.downloadAvailableUpdate()).toMatchObject({ phase: 'downloaded' })
  await manager.installDownloadedUpdate()
  expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce()
  expect(mocks.updater.setFeedURL.mock.calls.length).toBeGreaterThanOrEqual(4)
  for (const [config] of mocks.updater.setFeedURL.mock.calls) {
    expect(config).toEqual({ provider: 'generic', url: packagedRoot + 'latest/' })
  }
})

it.each([404, 405])('never checks the packaged feed or lists public releases for a custom edition on %i', async status => {
  await connectUpdateService(async () => routeMissing(status), 'tongfang')
  expect(await manager.checkForUpdates(true)).toMatchObject({ phase: 'error' })
  await expect(ipc('list-versions')()).rejects.toThrow('unmatched')
  expect(mocks.updater.setFeedURL).not.toHaveBeenCalled()
  expect(mocks.updater.checkForUpdates).not.toHaveBeenCalled()
  expect(mocks.updater.downloadUpdate).not.toHaveBeenCalled()
})

it('rejects a staged legacy update when the platform enables intranet updates', async () => {
  let upgraded = false
  await connectUpdateService(async () => upgraded ? settings('local') : new Response(null, { status: 404 }))
  await vi.waitFor(() => expect(manager.getUpdateStatus().phase).toBe('available'))
  await manager.downloadAvailableUpdate()
  expect(manager.getUpdateStatus().phase).toBe('downloaded')
  upgraded = true
  await manager.installDownloadedUpdate()
  expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()
  expect(mocks.updater.checkForUpdates).toHaveBeenCalledTimes(2)
})

it('does not revert after a known managed service loses its route, even after re-login', async () => {
  let available = true
  await connectUpdateService(async () => available ? settings('local') : routeMissing())
  await manager.checkForUpdates(true)
  expect(mocks.updater.setFeedURL).toHaveBeenCalledWith({
    provider: 'generic', url: 'https://tenant.invalid/demo/api/v1/dsh/updates/feed/windows/x64/latest/'
  })
  available = false
  mocks.updater.setFeedURL.mockClear()
  expect(await manager.checkForUpdates(true)).toMatchObject({ phase: 'error' })
  await connectUpdateService(async () => routeMissing(), 'standard', 'https://tenant.invalid/demo/')
  expect(await manager.checkForUpdates(true)).toMatchObject({ phase: 'error' })
  expect(mocks.updater.setFeedURL).not.toHaveBeenCalled()
  await connectUpdateService(async () => routeMissing(), 'standard', 'https://tenant.invalid/other/')
  await vi.waitFor(() => expect(mocks.updater.setFeedURL).toHaveBeenCalledWith({
    provider: 'generic', url: packagedRoot + 'latest/'
  }))
})

it.each([
  ['edition mismatch', () => Response.json({ error: { code: 'update_not_found' } }, { status: 404 })],
  ['ambiguous 404', () => new Response('<html>Gateway error</html>', { status: 404 })],
  ['missing source', () => Response.json({ status_code: 200, data: { edition: 'standard', revision: '1', auto_check: true } })],
  ['failed auth', () => new Response(null, { status: 401 })],
  ['forbidden', () => new Response(null, { status: 403 })],
  ['server error', () => new Response(null, { status: 502 })],
  ['network failure', () => { throw new Error('offline') }],
  ['malformed settings', () => Response.json({})]
] as const)('never treats %s as permission to use the packaged feed', async (_, response) => {
  await connectUpdateService(async () => response())
  expect(await manager.checkForUpdates(true)).toMatchObject({ phase: 'error' })
  expect(mocks.updater.setFeedURL).not.toHaveBeenCalled()
  expect(mocks.updater.checkForUpdates).not.toHaveBeenCalled()
})

it('recovers without handing off a staged package if its source changes during host shutdown', async () => {
  await login()
  await manager.checkForUpdates(true)
  await manager.downloadAvailableUpdate()
  mocks.prepare.mockImplementationOnce(async () => {
    resolve.mockResolvedValueOnce({ ...policy, root: 'https://other.invalid/' })
  })
  await manager.installDownloadedUpdate()
  expect(mocks.prepare).toHaveBeenCalledOnce()
  expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()
  expect(mocks.installFailed).toHaveBeenCalledOnce()
})

it.each(['legacy', 'official', 'local', 'downgrade'])('handles the public gateway redirect only for public feeds (%s)', async source => {
  await connectUpdateService(async () => source === 'legacy' ? routeMissing() : settings(source === 'downgrade' ? 'official' : source))
  await manager.checkForUpdates(true)
  const { ElectronHttpExecutor } = await import('../src/main/update/upstream-api')
  const executor = (mocks.updater as unknown as { httpExecutor: UpdateHttpExecutor }).httpExecutor
  const original = source === 'local' ? 'https://tenant.invalid/demo/api/v1/dsh/updates/feed/windows/x64/'
    : source === 'legacy' ? packagedRoot : 'https://dshdesktop.com/work/updates/'
  const seen: RequestOptions[] = []
  const create = vi.spyOn(ElectronHttpExecutor.prototype, 'createRequest').mockImplementation(options => {
    seen.push(options)
    const request = new EventEmitter() as ClientRequest
    request.abort = vi.fn(() => { request.emit('abort') })
    request.end = () => {
      if (seen.length === 1) request.emit('redirect', 302, 'GET', source === 'downgrade' ? 'http://cdn.invalid/latest.yml' :
        'https://modelscope.cn/models/alexyaojin/bisheng-work/resolve/master/releases/latest/latest.yml')
      else request.emit('error', new Error('reached CDN'))
      return request
    }
    return request
  })
  try {
    const url = new URL('latest/latest.yml', original)
    const result = executor.request({ protocol: url.protocol, hostname: url.hostname, path: url.pathname })
    if (source === 'downgrade') {
      await expect(result).rejects.toThrow('Invalid public update redirect')
      expect(seen).toHaveLength(1)
    } else if (source === 'local') {
      await expect(result).rejects.toThrow('Redirect forbidden')
      expect(seen).toHaveLength(1)
      expect(seen[0]?.headers).toMatchObject({ Authorization: 'Bearer local-token' })
    } else {
      await expect(result).rejects.toThrow('reached CDN')
      expect(seen.map(item => item.hostname)).toEqual([url.hostname, 'modelscope.cn'])
      expect(JSON.stringify(seen)).not.toContain('local-token')
    }
  } finally {
    create.mockRestore()
  }
})

// Electron cancels manual redirects unless followRedirect() runs inside the event.
function catalogRequest() {
  const request = Object.assign(new EventEmitter(), { end: vi.fn(), abort: vi.fn(), followRedirect: vi.fn() })
  mocks.request.mockReturnValueOnce(request)
  return request
}

it('follows public catalog redirects synchronously and returns selectable history', async () => {
  await connectUpdateService(async () => routeMissing())
  const request = catalogRequest()
  const list = ipc('list-versions')()
  await vi.waitFor(() => expect(request.end).toHaveBeenCalledOnce())
  expect(mocks.request).toHaveBeenCalledWith({
    url: packagedRoot + 'versions.json', redirect: 'manual', credentials: 'omit', cache: 'no-store'
  })
  for (const status of [302, 307]) {
    request.emit('redirect', status, 'GET', 'https://cdn.invalid/' + status)
    expect(request.followRedirect).toHaveBeenCalledOnce()
    request.followRedirect.mockClear()
  }
  const response = Object.assign(new EventEmitter(), { statusCode: 200 })
  request.emit('response', response)
  response.emit('data', Buffer.from('{"versions":['))
  response.emit('data', Buffer.from('{"version":"1.6.0","tag":"v1.6.0","archiveUrl":"ignored"}]}'))
  response.emit('end')
  await expect(list).resolves.toEqual([{
    version: '1.6.0', tag: 'v1.6.0', archiveUrl: packagedRoot + 'archive/1.6.0/', selectionId: expect.any(String)
  }])
})

it.each(['http://cdn.invalid/', 'https://user:pass@cdn.invalid/', 'invalid'])(
  'stops an unsafe public catalog redirect to %s', async target => {
    await connectUpdateService(async () => settings('official'))
    const request = catalogRequest()
    const list = ipc('list-versions')()
    await vi.waitFor(() => expect(request.end).toHaveBeenCalledOnce())
    request.emit('redirect', 302, 'GET', target)
    await expect(list).rejects.toThrow('Invalid public update URL')
    expect(request.followRedirect).not.toHaveBeenCalled()
    expect(request.abort).toHaveBeenCalledOnce()
  }
)

it('bounds public catalog redirects', async () => {
  await connectUpdateService(async () => routeMissing())
  const request = catalogRequest()
  const list = ipc('list-versions')()
  await vi.waitFor(() => expect(request.end).toHaveBeenCalledOnce())
  for (let i = 0; i < 11; i++) request.emit('redirect', 302, 'GET', 'https://cdn.invalid/' + i)
  await expect(list).rejects.toThrow('Too many public update redirects')
  expect(request.followRedirect).toHaveBeenCalledTimes(10)
  expect(request.abort).toHaveBeenCalledOnce()
})

it.each(['sign-out', 'timeout', 'aborted', 'http-error'] as const)(
  'rejects incomplete public catalog responses on %s', async reason => {
    await connectUpdateService(async () => routeMissing())
    if (reason === 'timeout') vi.useFakeTimers()
    const request = catalogRequest()
    const list = ipc('list-versions')()
    await vi.waitFor(() => expect(request.end).toHaveBeenCalledOnce())
    const response = Object.assign(new EventEmitter(), { statusCode: reason === 'http-error' ? 503 : 200 })
    request.emit('response', response)
    if (reason === 'http-error') {
      await expect(list).rejects.toThrow('Version index request failed: 503')
    } else {
      response.emit('data', Buffer.from('{"versions":['))
      if (reason === 'aborted') {
        response.emit('aborted')
        await expect(list).rejects.toThrow('Version index response aborted')
        return
      }
      if (reason === 'timeout') vi.advanceTimersByTime(8_000)
      else {
        session = undefined
        changed()
      }
      await expect(list).rejects.toThrow()
    }
    expect(request.abort).toHaveBeenCalledOnce()
  }
)

it('keeps enterprise catalog credentials on the original feed and rejects redirects', async () => {
  await connectUpdateService(async () => settings('local'))
  const { net } = await import('electron')
  const fetch = vi.spyOn(net, 'fetch').mockRejectedValueOnce(new Error('Redirect was cancelled'))
  try {
    await expect(ipc('list-versions')()).rejects.toThrow('Redirect was cancelled')
    expect(fetch).toHaveBeenCalledWith('https://tenant.invalid/demo/api/v1/dsh/updates/feed/windows/x64/versions.json',
      expect.objectContaining({ redirect: 'error', headers: { authorization: 'Bearer local-token' } }))
    expect(mocks.request).not.toHaveBeenCalled()
  } finally {
    fetch.mockRestore()
  }
})

it.each(['replaced', 'withdrawn', 'deleted', 'account', 'removed-in-flight', 'modified-in-flight'] as const)(
  'revalidates the approved installation after Host stop (%s)', async change => {
    await login()
    await manager.checkForUpdates(true)
    expect(await manager.downloadAvailableUpdate()).toMatchObject({ phase: 'downloaded' })
    mocks.prepare.mockImplementationOnce(async () => {
      if (change === 'replaced') mocks.updater.checkForUpdates.mockResolvedValue(release(1))
      if (change === 'withdrawn') mocks.updater.checkForUpdates.mockRejectedValue(new Error('release missing'))
      if (change === 'deleted') await rm(join(mocks.directory, 'fixture'))
      if (change === 'removed-in-flight' || change === 'modified-in-flight') {
        mocks.updater.checkForUpdates.mockImplementationOnce(async () => {
          const file = join(mocks.directory, 'fixture')
          if (change === 'removed-in-flight') await rm(file)
          else await writeFile(file, '1')
          return release()
        })
      }
      if (change === 'account') {
        session = { scope: 'second', resolve }
        changed()
      }
    })
    await manager.installDownloadedUpdate()
    expect(mocks.prepare).toHaveBeenCalledOnce()
    expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled()
    expect(mocks.installFailed).toHaveBeenCalledOnce()
    expect(await journal()).toMatchObject({ phase: 'failed', upgradedVersion: '1.7.1' })
  })

async function journal() {
  return JSON.parse(await readFile(join(mocks.directory, 'application-rollback.json'), 'utf8'))
}

async function restored(phase: 'ready' | 'upgrade-pending') {
  manager.stopUpdateManager()
  vi.resetModules()
  const [previousVersion, upgradedVersion] = phase === 'ready' ? ['1.6.5', '1.7.0'] : ['1.7.0', '1.7.1']
  await writeFile(join(mocks.directory, 'application-rollback.json'), JSON.stringify({
    schema: 1, platform: 'win32', arch: 'x64', previousVersion, upgradedVersion, phase
  }))
  mocks.ready = phase === 'ready'
  session = { scope: 'restored', resolve }
  const { registerUpdateProvider } = await import('../src/main/update/managed-update')
  registerUpdateProvider({ current: () => session, subscribe(listener) { changed = listener; return () => {} } })
  manager = await import('../src/main/update/update-manager')
  mocks.handle.mockClear()
  mocks.updater.on.mockClear()
  manager.registerUpdateHandlers()
  manager.trustUpdateContents(sender)
  manager.startUpdateManager({ canCheckAutomatically: () => mocks.ready, prepareToInstall: mocks.prepare,
    installFailed: mocks.installFailed, rollbackCompatibility: async () => ({ compatible: true }) })
  manager.startAutomaticUpdateChecks()
}

it.each(['prepare', 'native'] as const)('keeps the prior rollback after manual downgrade %s failure', async failure => {
  await restored('ready')
  await vi.waitFor(() => expect(resolve).toHaveBeenCalled())
  const old = release()
  old.updateInfo.version = '1.6.0'
  old.updateInfo.files[0]!.url = 'setup.exe'
  mocks.updater.checkForUpdates.mockResolvedValue(old)
  const [row] = await ipc('list-versions')()
  await ipc('install-version')(row.version, row.selectionId)
  expect(manager.getUpdateStatus().phase).toBe('downloaded')
  const previous = await journal()
  if (failure === 'prepare') mocks.prepare.mockRejectedValueOnce(new Error('stop failed'))
  await manager.installDownloadedUpdate()
  if (failure === 'native') {
    expect(mocks.updater.quitAndInstall).toHaveBeenCalledOnce()
    mocks.updater.on.mock.calls.find(([event]) => event === 'error')?.[1](new Error('native failed'))
  }
  await vi.waitFor(() => expect(mocks.installFailed).toHaveBeenCalledOnce())
  expect(await journal()).toEqual(previous)
  const { ApplicationRollback } = await import('../src/main/update/application-rollback')
  const ledger = new ApplicationRollback(join(mocks.directory, 'application-rollback.json'),
    { version: '1.7.0', platform: 'win32', arch: 'x64', packaged: true })
  expect(await ledger.status()).toEqual({ available: true, targetVersion: '1.6.5' })
})

it('waits for the app page and acknowledgement before consuming a failed upgrade on restored login', async () => {
  await restored('upgrade-pending')
  let acknowledge!: (shown: boolean) => void
  const show = vi.fn(() => new Promise<boolean>(done => { acknowledge = done }))
  mocks.ready = true
  manager.updateHostReady()
  await new Promise(done => setTimeout(done, 40))
  expect((await journal()).phase).toBe('upgrade-pending')
  expect(manager.getUpdateStatus().phase).not.toBe('error')
  const first = manager.updateApplicationReady(show)
  await vi.waitFor(() => expect(show).toHaveBeenCalledOnce())
  const reload = manager.updateApplicationReady(show)
  changed()
  expect((await journal()).phase).toBe('upgrade-pending')
  acknowledge(true)
  await Promise.all([first, reload])
  await manager.updateApplicationReady(show)
  expect(show).toHaveBeenCalledOnce()
  expect(await journal()).toMatchObject({ phase: 'failed', message: 'upgrade-not-verified' })
})

it('keeps an undelivered startup failure for the next ready application page', async () => {
  await restored('upgrade-pending')
  mocks.ready = true
  await manager.updateApplicationReady(async () => false)
  expect((await journal()).phase).toBe('upgrade-pending')
  await manager.updateApplicationReady(async () => true)
  expect((await journal()).phase).toBe('failed')
})

it('releases a truncated enterprise stream before the next account change', async () => {
  const { ScopedUpdateExecutor } = await import('../src/main/update/http-executor')
  const { ElectronHttpExecutor } = await import('../src/main/update/upstream-api')
  const scope = new AbortController()
  const executor = new ScopedUpdateExecutor(policy, scope.signal)
  const request = new EventEmitter() as ClientRequest
  request.abort = vi.fn()
  const create = vi.spyOn(ElectronHttpExecutor.prototype, 'createRequest').mockReturnValue(request)
  try {
    const reject = vi.fn()
    executor.createRequest({ protocol: 'https:', hostname: 'example.invalid', path: '/site/archive/1.7.1/setup.exe' }, vi.fn())
    executor.addErrorAndTimeoutHandlers(request, reject)
    const response = new EventEmitter()
    request.emit('response', response)
    response.emit('data', Buffer.from('partial'))
    response.emit('close')
    expect(reject).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'Update response closed before completion' }))
    expect(() => scope.abort()).not.toThrow()
    expect(request.abort).not.toHaveBeenCalled()
  } finally {
    create.mockRestore()
  }
})
