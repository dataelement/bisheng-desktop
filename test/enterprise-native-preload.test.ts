import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { contextBridge, ipcRenderer } from 'electron'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    contextBridge: { exposeInMainWorld: vi.fn(), executeInMainWorld: vi.fn() },
    ipcRenderer: Object.assign(new EventEmitter(), { send: vi.fn() })
  }
})

afterEach(() => {
  ipcRenderer.removeAllListeners()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  vi.resetModules()
})

async function load(url: string, main = true) {
  const events = new EventEmitter()
  vi.stubGlobal('window', { location: new URL(url), addEventListener: events.on.bind(events) })
  vi.stubGlobal('process', { ...process, isMainFrame: main, argv: ['--dsh-enterprise-base-path=%2Fteam'] })
  await import('../packages/dsh-desktop-enterprise/desktop/preload/enterprise-chat')
  return vi.mocked(contextBridge.exposeInMainWorld).mock.calls.find(([name]) => name === 'BishengNativeAuth')?.[1]
}

it('exposes a bounded per-document channel with no authority over host data', async () => {
  const bridge = await load('https://example.test/team/workspace/c/new?bsNativeCookie=1')
  expect(Object.keys(bridge)).toEqual(['workspacePath', 'postMessage'])
  expect(bridge.workspacePath).toBe('/team/workspace')
  bridge.postMessage({})
  bridge.postMessage('x'.repeat(1025))
  bridge.postMessage('{"type":"ready"}')
  expect(ipcRenderer.send).toHaveBeenCalledExactlyOnceWith('enterprise-chat:native-auth', '{"type":"ready"}')
  ipcRenderer.emit('enterprise-chat:native-auth', {}, { type: 'sessionUpdated', seq: 1, unexpected: 'removed' })
  expect(contextBridge.executeInMainWorld).toHaveBeenCalledExactlyOnceWith({
    func: expect.any(Function), args: [{ type: 'sessionUpdated', seq: 1 }]
  })
})

it.each([
  ['https://example.test/team/workspace/', true],
  ['https://example.test/team/workspace/?bsNativeCookie=1', false],
  ['https://example.test/team/apps/foo?bsNativeCookie=1', true],
  ['http://example.test/team/workspace/?bsNativeCookie=1', true],
  ['https://example.test/workspace/?bsNativeCookie=1', true]
] as const)('omits the channel outside the controlled document (%s, main %s)', async (url, main) => {
  expect(await load(url, main)).toBeUndefined()
})
