import type { BrowserWindow } from 'electron'
import { EventEmitter } from 'node:events'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
function mockContents() { return Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn(), loadURL: vi.fn(async () => { if (loadFailure) throw new Error('Load failed') }),
  isDestroyed: vi.fn(() => false), close: vi.fn(), getURL: vi.fn(() => 'https://enterprise.test/apps/a/'),
  capturePage: vi.fn(async () => ({ isEmpty: () => false, toDataURL: () => 'data:image/png;base64,fixture' })) }) }
function mockPartition() { return { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), clearStorageData: vi.fn(async () => {}),
  fetch: vi.fn(async () => new Response(null, { status: 204 })) } }
const views: Array<{ webContents: ReturnType<typeof mockContents>; setBounds: ReturnType<typeof vi.fn>; getBounds: ReturnType<typeof vi.fn> }> = []
const partitions: Array<ReturnType<typeof mockPartition>> = []
let loadFailure = false
function view(index: number) { const value = views[index]; if (!value) throw new Error('Missing view'); return value }
function partition(index: number) { const value = partitions[index]; if (!value) throw new Error('Missing partition'); return value }
vi.mock('electron', () => ({
  WebContentsView: class {
    webContents = mockContents()
    getBounds = vi.fn(() => ({ ...bounds }))
    setBounds = vi.fn()
    constructor() { views.push(this) }
  },
  session: { fromPartition: vi.fn(() => {
    const item = mockPartition()
    partitions.push(item); return item
  }) }, shell: { openExternal: vi.fn() }
}))
import { CloudWorkbenchView, cloudBounds } from '../packages/dsh-desktop-enterprise/desktop/cloud-workbench-view'
import type { CloudLaunch } from '../packages/dsh-desktop-enterprise/desktop/cloud-workbench'
let controller: CloudWorkbenchView
beforeEach(() => { views.length = 0; partitions.length = 0; loadFailure = false; controller = new CloudWorkbenchView() })
afterEach(() => { controller.close(); vi.useRealTimers() })
function parent() {
  // The Electron adapter boundary is represented by the exact methods exercised here.
  return Object.assign(new EventEmitter(), { contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
  isDestroyed: () => false, getContentSize: () => [1200, 800], webContents: { send: vi.fn(), focus: vi.fn() } }) as unknown as BrowserWindow }
const bounds = { x: 300, y: 20, width: 900, height: 780 }
function launch(appId: string, connectionKey = 'one'): CloudLaunch {
  return { appId, connectionKey, slug: appId, ticket: 't'.repeat(43), entryUrl: `https://enterprise.test/apps/${appId}/`, launchUrl: `https://enterprise.test/apps/${appId}/_desktop` }
}

it('retains the same page across workbench switching and renews only its scoped cookie', async () => {
  const host = parent()
  await controller.open(host, launch('a'), bounds, 'first', () => 'one')
  controller.closeFor('first')
  expect(view(0).webContents.close).not.toHaveBeenCalled()
  await controller.open(host, launch('b'), bounds, 'second', () => 'one')
  await controller.open(host, launch('a'), bounds, 'third', () => 'one')
  expect(views).toHaveLength(2)
  expect(view(0).webContents.loadURL).toHaveBeenCalledTimes(1)
  expect(partition(0).fetch).toHaveBeenCalledWith('https://enterprise.test/apps/a/_desktop', expect.objectContaining({ method: 'POST', redirect: 'error', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' } }))
  controller.closeFor('second')
  expect(host.contentView.removeChildView).not.toHaveBeenLastCalledWith(view(0))
  expect(view(0).webContents.close).not.toHaveBeenCalled()
})

it('closes after the host window has destroyed the cloud view', async () => {
  const host = parent()
  await controller.open(host, launch('a'), bounds, 'first', () => 'one')
  const opened = view(0)
  Object.defineProperty(opened, 'webContents', { configurable: true, get() { throw new TypeError('Object has been destroyed') } })
  Object.assign(host, { isDestroyed: () => true })
  expect(() => host.emit('closed')).not.toThrow()
  expect(partition(0).clearStorageData).toHaveBeenCalledOnce()
})

it('clears all remote sessions when enterprise identity changes', async () => {
  const host = parent()
  await controller.open(host, launch('a'), bounds, 'first', () => 'one')
  await controller.open(host, launch('b', 'two'), bounds, 'second', () => 'two')
  expect(view(0).webContents.close).toHaveBeenCalledOnce()
  expect(partition(0).clearStorageData).toHaveBeenCalledOnce()
  expect(host.contentView.addChildView).toHaveBeenLastCalledWith(view(1))
})

it('stale page callbacks cannot resize or hide a different active workbench', async () => {
  const host = parent()
  await controller.open(host, launch('a'), bounds, 'first', () => 'one')
  await controller.open(host, launch('b'), bounds, 'second', () => 'one')
  view(1).setBounds.mockClear()
  controller.resizeFor('first', { ...bounds, width: 1 })
  controller.closeFor('first')
  expect(view(1).setBounds).not.toHaveBeenCalled()
  controller.resizeFor('second', bounds)
  expect(view(1).setBounds).toHaveBeenCalledOnce()
})

it('detaches for host overlays without reloading or losing bounds and returns input to the host', async () => {
  const host = parent()
  await controller.open(host, launch('a'), bounds, 'first', () => 'one')
  controller.setHostOccluded(true)
  controller.setHostOccluded(true)
  expect(host.contentView.removeChildView).toHaveBeenCalledExactlyOnceWith(view(0))
  expect(host.webContents.focus).toHaveBeenCalledOnce()
  expect(view(0).setBounds).toHaveBeenCalledExactlyOnceWith(bounds)
  const resized = { ...bounds, width: 600 }
  controller.resizeFor('first', resized)
  controller.setHostOccluded(false)
  controller.setHostOccluded(false)
  expect(host.contentView.addChildView).toHaveBeenCalledTimes(2)
  expect(host.contentView.addChildView).toHaveBeenLastCalledWith(view(0))
  expect(view(0).setBounds).toHaveBeenCalledTimes(2)
  expect(view(0).setBounds).toHaveBeenLastCalledWith(resized)
  expect(view(0).webContents.loadURL).toHaveBeenCalledOnce()
  expect(view(0).webContents.close).not.toHaveBeenCalled()
  expect(partition(0).fetch).toHaveBeenCalledOnce()
  expect(partition(0).clearStorageData).not.toHaveBeenCalled()
})

it('respects host occlusion when an initial page finishes loading', async () => {
  const host = parent()
  const opening = controller.open(host, launch('a'), bounds, 'first', () => 'one')
  let finish: (() => void) | undefined
  view(0).webContents.loadURL.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  await vi.waitFor(() => expect(view(0).webContents.loadURL).toHaveBeenCalledOnce())
  controller.setHostOccluded(true)
  finish?.()
  await opening
  expect(host.contentView.addChildView).not.toHaveBeenCalled()
  expect(view(0).setBounds).toHaveBeenCalledExactlyOnceWith(bounds)
  controller.setHostOccluded(false)
  expect(host.contentView.addChildView).toHaveBeenCalledExactlyOnceWith(view(0))
})

it('restores only the selected workbench after switching behind an overlay', async () => {
  const host = parent()
  await controller.open(host, launch('a'), bounds, 'first', () => 'one')
  controller.setHostOccluded(true)
  await controller.open(host, launch('b'), bounds, 'second', () => 'one')
  controller.closeFor('first')
  expect(host.contentView.addChildView).toHaveBeenCalledTimes(1)
  controller.setHostOccluded(false)
  expect(host.contentView.addChildView).toHaveBeenCalledTimes(2)
  expect(host.contentView.addChildView).toHaveBeenLastCalledWith(view(1))
  expect(view(0).webContents.close).not.toHaveBeenCalled()
})

it.each(['owner', 'release', 'controller', 'access'] as const)('does not revive an occluded page after %s closes it', async reason => {
  const host = parent()
  await controller.open(host, launch('a'), bounds, 'first', () => 'one')
  controller.setHostOccluded(true)
  if (reason === 'owner') controller.closeFor('first')
  if (reason === 'release') await controller.release('a', 'one')
  if (reason === 'controller') controller.close()
  if (reason === 'access') view(0).webContents.emit('will-navigate', { preventDefault: vi.fn() }, 'https://enterprise.test/login')
  controller.setHostOccluded(false)
  expect(host.contentView.addChildView).toHaveBeenCalledTimes(1)
  expect(host.contentView.removeChildView).toHaveBeenCalledTimes(1)
})

it('preserves host occlusion across controller cleanup and account changes', async () => {
  const host = parent()
  await controller.open(host, launch('a'), bounds, 'first', () => 'one')
  controller.setHostOccluded(true)
  controller.close()
  await controller.open(host, launch('b', 'two'), bounds, 'second', () => 'two')
  expect(host.contentView.addChildView).toHaveBeenCalledTimes(1)
  controller.setHostOccluded(false)
  expect(host.contentView.addChildView).toHaveBeenLastCalledWith(view(1))
  expect(host.contentView.addChildView).toHaveBeenCalledTimes(2)
})

it('does not restore a stale opening when the selected workbench changes while occluded', async () => {
  const host = parent()
  controller.setHostOccluded(true)
  const opening = controller.open(host, launch('a'), bounds, 'first', () => 'one')
  let finish: (() => void) | undefined
  view(0).webContents.loadURL.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  const rejected = expect(opening).rejects.toThrow('cancelled')
  await vi.waitFor(() => expect(view(0).webContents.loadURL).toHaveBeenCalledOnce())
  await controller.open(host, launch('b'), bounds, 'second', () => 'one')
  controller.setHostOccluded(false)
  finish?.()
  await rejected
  expect(host.contentView.addChildView).toHaveBeenCalledExactlyOnceWith(view(1))
  expect(host.contentView.removeChildView).not.toHaveBeenCalled()
})

it('does not revive a pending page closed by its owner while occluded', async () => {
  const host = parent()
  controller.setHostOccluded(true)
  const opening = controller.open(host, launch('a'), bounds, 'first', () => 'one')
  const rejected = expect(opening).rejects.toThrow('cancelled')
  controller.closeFor('first')
  controller.setHostOccluded(false)
  await rejected
  expect(host.contentView.addChildView).not.toHaveBeenCalled()
})

it('clamps native view bounds to the trusted parent content area', () => {
  expect(cloudBounds({ x: -10, y: 760, width: 5000, height: 5000 }, 1200, 800)).toEqual({ x: 0, y: 760, width: 1200, height: 40 })
  expect(() => cloudBounds({ ...bounds, x: Infinity }, 1200, 800)).toThrow()
})


it('discards a failed initial load so the next open can load a fresh page', async () => {
  const host = parent()
  loadFailure = true
  await expect(controller.open(host, launch('a'), bounds, 'first', () => 'one')).rejects.toThrow('Load failed')
  expect(view(0).webContents.close).toHaveBeenCalledOnce()
  loadFailure = false
  await controller.open(host, launch('a'), bounds, 'retry', () => 'one')
  expect(views).toHaveLength(2)
  expect(view(1).webContents.loadURL).toHaveBeenCalledOnce()
})

it('blocks malformed navigation and sends expired access back to the host', async () => {
  const host = parent()
  await controller.open(host, launch('a'), bounds, 'first', () => 'one')
  const event = { preventDefault: vi.fn() }
  expect(() => view(0).webContents.emit('will-navigate', event, 'invalid')).not.toThrow()
  expect(event.preventDefault).toHaveBeenCalledOnce()
  view(0).webContents.emit('will-navigate', event, 'https://enterprise.test/login')
  expect(host.webContents.send).toHaveBeenCalledWith('enterprise-cloud:access-required', { owner: 'first', appId: 'a' })
})


it('renews app-scoped credentials during a long session without reloading the business page', async () => {
  vi.useFakeTimers()
  const host = parent()
  const renew = vi.fn(async () => launch('a'))
  await controller.open(host, launch('a'), bounds, 'first', () => 'one', renew)
  vi.setSystemTime(Date.now() + 20 * 60 * 1000)
  await vi.advanceTimersByTimeAsync(500)
  expect(renew).toHaveBeenCalledExactlyOnceWith('a')
  expect(partition(0).fetch).toHaveBeenCalledTimes(2)
  expect(view(0).webContents.loadURL).toHaveBeenCalledOnce()
})


it('exchanges a ticket without redirect before navigating to the business entry', async () => {
  const host = parent()
  await controller.open(host, launch('a'), bounds, 'first', () => 'one')
  expect(partition(0).fetch).toHaveBeenCalledWith(launch('a').launchUrl, expect.objectContaining({ redirect: 'error', credentials: 'include' }))
  expect(view(0).webContents.loadURL).toHaveBeenCalledExactlyOnceWith(launch('a').entryUrl)
  expect(partition(0).fetch.mock.invocationCallOrder[0]).toBeLessThan(view(0).webContents.loadURL.mock.invocationCallOrder[0] ?? 0)
  partition(0).fetch.mockResolvedValueOnce(new Response(null, { status: 401 }))
  await expect(controller.open(host, launch('a'), bounds, 'retry', () => 'one')).rejects.toThrow('access expired (HTTP 401)')
  expect(host.contentView.addChildView).toHaveBeenCalledOnce()
  expect(view(0).webContents.loadURL).toHaveBeenCalledOnce()
})


it('rejects an opening superseded by another workbench without hiding the newer view', async () => {
  const host = parent()
  await controller.open(host, launch('a'), bounds, 'first', () => 'one')
  let finishExchange: ((response: Response) => void) | undefined
  partition(0).fetch.mockImplementationOnce(() => new Promise<Response>(resolve => { finishExchange = resolve }))
  const pending = controller.open(host, launch('a'), bounds, 'stale', () => 'one')
  const rejected = expect(pending).rejects.toThrow('cancelled')
  await controller.open(host, launch('b'), bounds, 'current', () => 'one')
  if (!finishExchange) throw new Error('Missing pending exchange')
  finishExchange(new Response(null, { status: 204 }))
  await rejected
  expect(host.contentView.addChildView).toHaveBeenLastCalledWith(view(1))
  expect(host.contentView.removeChildView).not.toHaveBeenCalledWith(view(1))
  expect(view(1).webContents.close).not.toHaveBeenCalled()
})

it('rejects opening when the enterprise account changes during the exchange and clears scoped storage', async () => {
  const host = parent()
  let account = 'one'
  const pending = controller.open(host, launch('a'), bounds, 'first', () => account)
  account = 'two'
  await expect(pending).rejects.toThrow('Enterprise account changed')
  expect(host.contentView.addChildView).not.toHaveBeenCalled()
  expect(view(0).webContents.close).toHaveBeenCalledOnce()
  expect(partition(0).clearStorageData).toHaveBeenCalledOnce()
})

it('rejects opening cancelled by a closed controller', async () => {
  const host = parent()
  await controller.open(host, launch('a'), bounds, 'first', () => 'one')
  let finishExchange: ((response: Response) => void) | undefined
  partition(0).fetch.mockImplementationOnce(() => new Promise<Response>(resolve => { finishExchange = resolve }))
  const pending = controller.open(host, launch('a'), bounds, 'stale', () => 'one')
  const rejected = expect(pending).rejects.toThrow('cancelled')
  controller.close()
  finishExchange?.(new Response(null, { status: 204 }))
  await rejected
  expect(host.contentView.addChildView).toHaveBeenCalledOnce()
})


it('keeps a shared initial page when a newer opening supersedes its creator', async () => {
  const host = parent()
  const first = controller.open(host, launch('a'), bounds, 'first', () => 'one')
  const rejected = expect(first).rejects.toThrow('cancelled')
  await controller.open(host, launch('a'), bounds, 'second', () => 'one')
  await rejected
  expect(views).toHaveLength(1)
  expect(host.contentView.addChildView).toHaveBeenCalledExactlyOnceWith(view(0))
  expect(view(0).webContents.close).not.toHaveBeenCalled()
  expect(partition(0).clearStorageData).not.toHaveBeenCalled()
})


it('explicit uninstall releases only that app and reinstall navigates a fresh isolated page', async () => {
  const host = parent()
  await controller.open(host, launch('a'), bounds, 'first', () => 'one')
  controller.closeFor('first')
  await controller.open(host, launch('b'), bounds, 'second', () => 'one')
  await controller.release('a', 'other-account')
  expect(view(0).webContents.close).not.toHaveBeenCalled()
  await controller.release('a', 'one')
  expect(view(0).webContents.close).toHaveBeenCalledOnce()
  expect(partition(0).clearStorageData).toHaveBeenCalledOnce()
  expect(view(1).webContents.close).not.toHaveBeenCalled()
  await controller.release('a', 'one')
  await controller.open(host, launch('a'), bounds, 'reinstalled', () => 'one')
  expect(views).toHaveLength(3)
  expect(view(2).webContents.loadURL).toHaveBeenCalledOnce()
})

it('uninstall during ticket exchange cannot reattach the released page', async () => {
  const host = parent()
  await controller.open(host, launch('a'), bounds, 'first', () => 'one')
  let finish: (() => void) | undefined
  partition(0).fetch.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = () => resolve(new Response(null, { status: 204 })) }))
  const pending = controller.open(host, launch('a'), bounds, 'pending', () => 'one')
  await controller.release('a', 'one')
  finish?.()
  await expect(pending).rejects.toThrow('cancelled')
  expect(host.contentView.addChildView).toHaveBeenCalledTimes(1)
})

it('waits for isolated session cleanup before uninstall completes', async () => {
  await controller.open(parent(), launch('a'), bounds, 'owner', () => 'one')
  let finish: (() => void) | undefined
  partition(0).clearStorageData.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  let complete = false
  const pending = controller.release('a', 'one').then(() => { complete = true })
  await Promise.resolve()
  expect(complete).toBe(false)
  expect(view(0).webContents.close).toHaveBeenCalledOnce()
  finish?.()
  await pending
  expect(complete).toBe(true)
})

it('captures only the attached active page for its owning host', async () => {
  const host = parent()
  expect(await controller.capture(host)).toBeUndefined()
  await controller.open(host, launch('a'), bounds, 'first', () => 'one')
  expect(await controller.capture(parent())).toBeUndefined()
  expect(await controller.capture(host)).toEqual({ dataURL: 'data:image/png;base64,fixture', bounds })
  controller.setHostOccluded(true)
  expect(await controller.capture(host)).toBeUndefined()
  expect(view(0).webContents.capturePage).toHaveBeenCalledOnce()
})

it.each(['close', 'switch', 'resize', 'navigation'])('discards a capture after %s', async change => {
  const host = parent()
  await controller.open(host, launch('a'), bounds, 'first', () => 'one')
  let finish: (() => void) | undefined
  view(0).webContents.capturePage.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ isEmpty: () => false, toDataURL: () => 'data:image/png;base64,fixture' }) }))
  const capture = controller.capture(host)
  if (change === 'close') controller.closeFor('first')
  if (change === 'switch') await controller.open(host, launch('b'), bounds, 'second', () => 'one')
  if (change === 'resize') view(0).getBounds.mockReturnValue({ ...bounds, width: 600 })
  if (change === 'navigation') view(0).webContents.getURL.mockReturnValue('https://enterprise.test/apps/a/next')
  if (!finish) throw new Error('Missing capture completion')
  finish()
  expect(await capture).toBeUndefined()
})

it('bounds capture failure so host overlays remain usable', async () => {
  vi.useFakeTimers()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const host = parent()
  await controller.open(host, launch('a'), bounds, 'first', () => 'one')
  view(0).webContents.capturePage.mockImplementationOnce(() => new Promise(() => {}))
  const capture = controller.capture(host)
  await vi.advanceTimersByTimeAsync(1500)
  expect(await capture).toBeUndefined()
  expect(warn).toHaveBeenCalledOnce()
  warn.mockRestore()
})
