import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { contextBridge, ipcRenderer } from 'electron'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    contextBridge: { exposeInMainWorld: vi.fn() },
    ipcRenderer: Object.assign(new EventEmitter(), { send: vi.fn() })
  }
})

afterEach(() => {
  ipcRenderer.removeAllListeners()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  vi.resetModules()
})

it('keeps the original presentation-only preload', async () => {
  const events = new EventEmitter()
  vi.stubGlobal('window', { location: new URL('https://example.test/workspace/'), addEventListener: events.on.bind(events) })
  await import('../packages/dsh-desktop-enterprise/desktop/preload/enterprise-chat')
  expect(vi.mocked(contextBridge.exposeInMainWorld).mock.calls.map(([name]) => name)).toEqual(['dshChatPresentation'])
  expect(ipcRenderer.send).not.toHaveBeenCalled()
})
