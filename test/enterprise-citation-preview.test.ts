import { EventEmitter } from 'node:events'
import type { BrowserWindow, Session } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { CitationPreviewWindow } from '../packages/dsh-desktop-enterprise/desktop/citation-preview'

class FakeWindow extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() })
  destroy = vi.fn(() => { this.emit('closed') })
  isDestroyed = () => this.destroy.mock.calls.length > 0
  loadURL = vi.fn(async (_url: string) => {})
  removeMenu = vi.fn()
  show = vi.fn()
}
const windows: FakeWindow[] = []
const construct = vi.fn()
vi.mock('electron', () => ({
  BrowserWindow: class {
    constructor(options: unknown) {
      construct(options)
      const win = new FakeWindow()
      windows.push(win)
      return win
    }
  }
}))
const owner = { isDestroyed: () => false } as BrowserWindow
const base = 'https://example.test/tenant/'
const ticket = 'aB_'.repeat(14) + '-'

describe('controlled work citation preview', () => {
  it('rejects renderer URLs and malformed tickets before creating a window', async () => {
    const preview = new CitationPreviewWindow()
    for (const input of ['https://example.test/', ticket + '?bad', {}, null, '']) {
      await expect(preview.open(input, owner, {} as Session, base)).rejects.toThrow()
    }
    expect(construct).not.toHaveBeenCalled()
  })

  it('uses only the enterprise session, denies redirects, popups and downloads, and tears down on Escape', async () => {
    const preview = new CitationPreviewWindow()
    const session = new EventEmitter() as Session
    await preview.open(ticket, owner, session, base)
    const win = windows.at(-1)!
    const opts = construct.mock.calls.at(-1)![0]
    expect(opts.parent).toBe(owner)
    expect(opts.webPreferences).toMatchObject({ session, sandbox: true, contextIsolation: true, webSecurity: true, nodeIntegration: false })
    expect(opts.webPreferences.preload).toBeUndefined()
    expect(win.loadURL).toHaveBeenCalledWith(base + 'workspace/knowledge/work-citation#ticket=' + ticket)
    expect(win.webContents.setWindowOpenHandler.mock.calls[0]![0]()).toEqual({ action: 'deny' })
    const preventDefault = vi.fn()
    for (const event of ['will-navigate', 'will-redirect']) win.webContents.emit(event, { preventDefault }, 'https://evil.test/')
    session.emit('will-download', { preventDefault }, {}, {})
    expect(preventDefault).toHaveBeenCalledTimes(2)
    session.emit('will-download', { preventDefault }, {}, win.webContents)
    expect(preventDefault).toHaveBeenCalledTimes(3)
    win.webContents.emit('before-input-event', { preventDefault }, { type: 'keyDown', key: 'Escape' })
    expect(win.destroy).toHaveBeenCalledOnce()
    expect(session.listenerCount('will-download')).toBe(0)
  })

  it('destroys the old view on replacement and invalidates a pending open after closing', async () => {
    const preview = new CitationPreviewWindow()
    const session = new EventEmitter() as Session
    await preview.open(ticket, owner, session, base)
    const first = windows.at(-1)!
    const next = preview.open(ticket, owner, session, base)
    expect(first.destroy).toHaveBeenCalledOnce()
    preview.close()
    await next
    expect(windows.at(-1)!.destroy).toHaveBeenCalledOnce()
    expect(windows.at(-1)!.show).not.toHaveBeenCalled()
    expect(session.listenerCount('will-download')).toBe(0)
  })
})
