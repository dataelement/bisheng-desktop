import { describe, expect, it, vi } from 'vitest'
import {
  abandonPhonePromptEcho,
  beginPhonePromptEcho,
  phonePromptAbandonScript,
  phonePromptEchoFromPayload,
  readPhonePromptEcho,
} from '../packages/dsh-desktop-enterprise/phone-prompt-echo.js'

const jpegUrl = 'data:image/jpeg;base64,YQ=='
const requestId = 'req-phone-1'

function promptPayload(extra: Record<string, unknown> = {}) {
  return {
    sessionId: 's1',
    mode: 'queue',
    content: [
      { type: 'text', text: '看这张' },
      { type: 'file', receiptId: 'r1' },
    ],
    ...extra,
  }
}

const lookup = (receiptId: string) => (receiptId === 'r1'
  ? { sessionId: 's1', url: jpegUrl, name: 'a.jpg', width: 8, height: 4 }
  : undefined)

describe('phone prompt echo', () => {
  it('builds an echo only for a phone prompt that carries an image stored on this machine', () => {
    expect(phonePromptEchoFromPayload(promptPayload(), lookup)).toEqual({
      sessionId: 's1',
      mode: 'queue',
      text: '看这张',
      attachments: [{ type: 'image', value: { previewUrl: jpegUrl, name: 'a.jpg', width: 8, height: 4 } }],
    })
    expect(phonePromptEchoFromPayload(promptPayload({ content: [{ type: 'text', text: 'hi' }] }), lookup)).toBeUndefined()
    expect(phonePromptEchoFromPayload(promptPayload({ content: [{ type: 'file', receiptId: 'other' }] }), lookup)).toBeUndefined()
  })

  it('refuses an image receipt that belongs to another session', () => {
    expect(phonePromptEchoFromPayload(promptPayload({ sessionId: 's2' }), lookup)).toBeUndefined()
  })

  it('rejects a preview that is not a jpeg data url', () => {
    expect(readPhonePromptEcho({
      sessionId: 's1',
      mode: 'queue',
      text: '',
      attachments: [{ type: 'image', value: { previewUrl: 'https://cdn.example/a.jpg' } }],
    })).toBeUndefined()
  })

  it('registers the echo on the open session and returns its request id', () => {
    const abandon = vi.fn()
    const beginSubmission = vi.fn(() => ({ requestId, abandon }))
    const sessions = { binding: vi.fn(() => ({ session: { beginSubmission } })) }
    const echo = phonePromptEchoFromPayload(promptPayload(), lookup)
    expect(beginPhonePromptEcho(sessions, echo)).toBe(requestId)
    expect(beginSubmission).toHaveBeenCalledWith(expect.objectContaining({ mode: 'queue', text: '看这张' }))
    expect(abandonPhonePromptEcho(requestId)).toBe(true)
    expect(abandon).toHaveBeenCalledTimes(1)
    expect(abandonPhonePromptEcho(requestId)).toBe(false)
  })

  it('returns no request id when the session is not open, so the host path stays unchanged', () => {
    const sessions = { binding: () => ({}) }
    expect(beginPhonePromptEcho(sessions, phonePromptEchoFromPayload(promptPayload(), lookup))).toBeUndefined()
  })

  it('only builds an abandon script for a well-formed request id', () => {
    expect(phonePromptAbandonScript(requestId)).toContain('__dshAbandonPhonePrompt')
    expect(phonePromptAbandonScript('x"); throw new Error("broken")//')).toBeUndefined()
  })
})
