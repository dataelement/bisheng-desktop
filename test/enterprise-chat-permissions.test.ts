import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session, WebContents } from 'electron'
import { installChatPermissions } from '../packages/dsh-desktop-enterprise/desktop/chat-permissions'

const os = vi.hoisted(() => ({ status: vi.fn(), request: vi.fn() }))
vi.mock('electron', () => ({ systemPreferences: { getMediaAccessStatus: os.status, askForMediaAccess: os.request } }))

const base = 'https://bisheng.example.test'
const page = base + '/workspace/c/new?embed=dsh'
type Check = NonNullable<Parameters<Session['setPermissionCheckHandler']>[0]>
type Request = NonNullable<Parameters<Session['setPermissionRequestHandler']>[0]>

const contentsAt = (url: string) => ({ getURL: vi.fn(() => url), isDestroyed: vi.fn(() => false) })
const asContents = (value: ReturnType<typeof contentsAt>) => value as unknown as WebContents

function setup(url = page) {
  const chat = contentsAt(url)
  let current: WebContents | undefined = asContents(chat)
  let check: Check | null = null
  let request: Request | null = null
  installChatPermissions({
    setPermissionCheckHandler: handler => { check = handler },
    setPermissionRequestHandler: handler => { request = handler }
  }, base, () => current)
  const results = (contents: WebContents, details: { isMainFrame?: boolean, types?: ('audio' | 'video')[], origin?: string, permission?: string } = {}) => {
    const { isMainFrame = true, types = ['audio'], origin = base, permission = 'media' } = details
    const callback = vi.fn()
    request!(contents, permission as never, callback, { requestingUrl: origin + '/', isMainFrame, mediaTypes: types } as never)
    return {
      check: check!(contents, permission as never, origin, { requestingUrl: origin + '/', isMainFrame, mediaType: types[0] } as never),
      request: vi.waitFor(() => { expect(callback).toHaveBeenCalledTimes(1); return callback.mock.calls[0]![0] as boolean })
    }
  }
  return { chat, results, close: () => { current = undefined } }
}

beforeEach(() => {
  vi.stubGlobal('process', { ...process, platform: 'darwin' })
  os.status.mockReset().mockReturnValue('granted')
  os.request.mockReset().mockResolvedValue(true)
})
afterEach(() => vi.unstubAllGlobals())

describe('microphone of the enterprise Chat view', () => {
  it('is granted to the chat page', async () => {
    const { chat, results } = setup()
    const result = results(asContents(chat))
    expect(result.check).toBe(true)
    expect(await result.request).toBe(true)
    expect(os.request).toHaveBeenCalledWith('microphone')
  })

  it('is refused to every other page of the same session', async () => {
    const { chat, results } = setup()
    const hosted = contentsAt(base + '/apps/notes')
    for (const [contents, details] of [
      [hosted, {}],
      [contentsAt(page), {}],
      [chat, { isMainFrame: false }],
      [chat, { origin: 'https://elsewhere.test' }],
      [chat, { types: ['video'] as 'video'[] }]
    ] as const) {
      const result = results(asContents(contents), details)
      expect(result.check).toBe(false)
      expect(await result.request).toBe(false)
    }
    expect(await results(asContents(chat), { types: ['audio', 'video'] }).request).toBe(false)
    expect(os.request).not.toHaveBeenCalled()
  })

  it('is refused when the chat view shows a page outside the workspace', async () => {
    for (const url of [base + '/apps/notes', base + '/workspace-other', 'https://elsewhere.test/workspace', 'about:blank']) {
      const { chat, results } = setup(url)
      expect(await results(asContents(chat)).request).toBe(false)
    }
  })

  it('follows the system: a refusal hides it, an open question does not', async () => {
    const { chat, results } = setup()
    os.status.mockReturnValue('denied')
    os.request.mockResolvedValue(false)
    const denied = results(asContents(chat))
    expect(denied.check).toBe(false)
    expect(await denied.request).toBe(false)
    os.status.mockReturnValue('not-determined')
    expect(results(asContents(chat)).check).toBe(true)
  })

  it('is refused when the view closed while the system asked, or the system failed', async () => {
    const { chat, results, close } = setup()
    const pending = results(asContents(chat))
    close()
    expect(await pending.request).toBe(false)
    const failing = setup()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    os.request.mockRejectedValue(new Error('unavailable'))
    expect(await failing.results(asContents(failing.chat)).request).toBe(false)
  })

  it('does not ask macOS on other systems', async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' })
    const { chat, results } = setup()
    const result = results(asContents(chat))
    expect(result.check).toBe(true)
    expect(await result.request).toBe(true)
    expect(os.request).not.toHaveBeenCalled()
  })

  it('keeps clipboard writing for the server and nothing else', async () => {
    const { chat, results } = setup()
    const write = results(asContents(chat), { permission: 'clipboard-sanitized-write' })
    expect(write.check).toBe(true)
    expect(await write.request).toBe(true)
    for (const permission of ['clipboard-read', 'notifications', 'geolocation', 'display-capture']) {
      const other = results(asContents(chat), { permission })
      expect(other.check).toBe(false)
      expect(await other.request).toBe(false)
    }
  })
})
