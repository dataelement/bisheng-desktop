import vm from 'node:vm'
import { expect, it, vi } from 'vitest'
import {
  acceptPhoneImagePreview,
  phoneImagePreviewUrl,
  installPhoneImagePreview,
  phoneImagePreviewScript,
  seedPendingPhoneImages,
  type PhoneImagePreview
} from '../packages/dsh-desktop-enterprise/phone-image-preview.js'

const id = `sha256:${'ab'.repeat(32)}`

function preview(extra: Partial<PhoneImagePreview> = {}): PhoneImagePreview {
  return {
    sessionId: 's1',
    url: 'data:image/jpeg;base64,YQ==',
    attachment: {
      attachmentId: id,
      mediaType: 'image/jpeg',
      bytes: 1,
      width: 8,
      height: 4,
      name: 'a.jpg'
    },
    ...extra
  }
}

it('keeps the local preview url after the conversation cache adopts it', () => {
  const pending = new Map<string, PhoneImagePreview>()
  expect(acceptPhoneImagePreview(pending, () => true, preview())).toBe(true)
  expect(phoneImagePreviewUrl(id)).toBe(preview().url)
  expect(pending.size).toBe(0)
})

it('keeps a phone preview until the session can show it, then seeds before the user row renders', () => {
  const pending = new Map<string, PhoneImagePreview>()
  const seeded: string[] = []
  let open = false
  const seed = (item: PhoneImagePreview) => {
    if (!open) return false
    seeded.push(item.sessionId)
    return true
  }
  expect(acceptPhoneImagePreview(pending, seed, preview())).toBe(false)
  expect(pending.has(id)).toBe(true)
  expect(acceptPhoneImagePreview(pending, seed, { sessionId: 's1', url: 'https://cdn.example/a.jpg', attachment: preview().attachment })).toBe(false)
  expect(acceptPhoneImagePreview(pending, seed, { sessionId: 's1', url: preview().url, attachment: { attachmentId: 'file' } })).toBe(false)
  open = true
  seedPendingPhoneImages(pending, seed, {
    type: 'user/message',
    data: { content: [{ type: 'text', text: '看这张' }, { type: 'image', attachment: { attachmentId: id } }] }
  })
  expect(seeded).toEqual(['s1'])
  expect(pending.size).toBe(0)
  seedPendingPhoneImages(pending, seed, { data: { message: { content: [{ type: 'image', attachment: { attachmentId: id } }] } } })
  expect(seeded).toEqual(['s1'])
})

it('installs a page hook that seeds a closed session when its user message is folded', () => {
  const calls: string[] = []
  let open = false
  const host: { __dshSeedPhoneImage?: (value: unknown) => boolean } = {}
  let match: ((event: unknown) => unknown) | undefined
  const stop = installPhoneImagePreview({
    uiConversation: {
      seedImageUrl: (sessionId: string) => {
        calls.push(sessionId)
        return open
      },
      events: {
        register: (definition: { match: { 'user/message': (event: unknown) => unknown } }) => {
          match = definition.match['user/message']
          return () => { match = undefined }
        }
      }
    }
  }, host)
  expect(host.__dshSeedPhoneImage?.(preview())).toBe(false)
  expect(calls).toEqual(['s1'])
  open = true
  expect(match?.({ data: { content: [{ type: 'image', attachment: { attachmentId: id } }] } })).toBeNull()
  expect(calls).toEqual(['s1', 's1'])
  expect(host.__dshSeedPhoneImage?.(preview())).toBe(true)
  stop()
  expect(host.__dshSeedPhoneImage).toBeUndefined()
  expect(match).toBeUndefined()
})

it('embeds a preview as data so a session id cannot break out of the page call', () => {
  const hostile = 's1");throw new Error("broken")//'
  const script = phoneImagePreviewScript(preview({ sessionId: hostile }))
  expect(script).toBeTypeOf('string')
  const seen: unknown[] = []
  vm.runInNewContext(script ?? '', {
    window: { __dshSeedPhoneImage: (value: unknown) => { seen.push(value) } }
  })
  expect(seen).toEqual([expect.objectContaining({ sessionId: hostile, url: preview().url })])
  expect(phoneImagePreviewScript({ sessionId: 's1', url: 'data:image/png;base64,YQ==', attachment: preview().attachment })).toBeUndefined()
})

it('treats an already visible preview as seeded', () => {
  const host: { __dshSeedPhoneImage?: (value: unknown) => boolean } = {}
  const stop = installPhoneImagePreview({
    uiConversation: {
      seedImageUrl: () => false,
      peekImageUrl: () => 'blob:already'
    }
  }, host)
  expect(host.__dshSeedPhoneImage?.(preview())).toBe(true)
  stop()
})
