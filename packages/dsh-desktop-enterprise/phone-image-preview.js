// A desktop composer send seeds its local preview into the conversation image
// cache before the transcript paints. A phone upload has no composer draft, so
// the same cache has to adopt the bytes already on this machine. Otherwise the
// user row waits on session.readAttachment while reasoning ("深度求索") paints
// from the model stream.

const previewUrls = new Map()

/** Local preview for one phone image, kept after the conversation cache adopts it. */
export function phoneImagePreviewUrl(attachmentId) {
  return typeof attachmentId === 'string' ? previewUrls.get(attachmentId) : undefined
}

function rememberPreviewUrl(item) {
  previewUrls.set(item.attachment.attachmentId, item.url)
  if (previewUrls.size <= 32) return
  const oldest = previewUrls.keys().next().value
  if (oldest !== undefined) previewUrls.delete(oldest)
}

const ATTACHMENT_ID = /^sha256:[a-f0-9]{64}$/
const IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MAX_PREVIEW_URL = 700 * 1024

/** Page call that adopts one already-validated preview. Undefined when the payload cannot be shown. */
export function phoneImagePreviewScript(value) {
  const item = readPhoneImagePreview(value)
  if (item === undefined) return undefined
  return `typeof window.__dshSeedPhoneImage==="function"&&window.__dshSeedPhoneImage(${JSON.stringify(item)})`
}

export function readPhoneImagePreview(value) {
  if (value == null || typeof value !== 'object') return undefined
  const sessionId = typeof value.sessionId === 'string' ? value.sessionId.trim() : ''
  const url = typeof value.url === 'string' ? value.url : ''
  const attachment = readAttachment(value.attachment)
  if (sessionId.length === 0 || sessionId.length > 512 || attachment === undefined) return undefined
  if (!url.startsWith('data:image/jpeg;base64,') || url.length > MAX_PREVIEW_URL) return undefined
  return { sessionId, url, attachment }
}

/** Seed now when the session is open; otherwise keep the preview for the user message. */
export function acceptPhoneImagePreview(pending, seed, value) {
  const item = readPhoneImagePreview(value)
  if (item === undefined) return false
  rememberPreviewUrl(item)
  if (seed(item) === true) {
    pending.delete(item.attachment.attachmentId)
    return true
  }
  pending.set(item.attachment.attachmentId, item)
  return false
}

/** Run while the user message is folded, before the transcript row renders. */
export function seedPendingPhoneImages(pending, seed, event) {
  if (pending.size === 0 || event == null || typeof event !== 'object') return
  for (const id of imageAttachmentIds(event)) {
    const item = pending.get(id)
    if (item === undefined) continue
    try {
      if (seed(item) === true) pending.delete(id)
    } catch {
      // A later user message retries. The row can still read the stored attachment.
    }
  }
}

export function installPhoneImagePreview(ctx, host) {
  const pending = new Map()
  const seed = (item) => {
    const ui = ctx?.uiConversation
    if (typeof ui?.seedImageUrl !== 'function') return false
    try {
      if (ui.seedImageUrl(item.sessionId, item.attachment, item.url) === true) return true
      return typeof ui.peekImageUrl === 'function' && typeof ui.peekImageUrl(item.sessionId, item.attachment) === 'string'
    } catch {
      return false
    }
  }
  const page = host ?? globalThis
  const seedPhoneImage = (value) => acceptPhoneImagePreview(pending, seed, value)
  page.__dshSeedPhoneImage = seedPhoneImage
  let stop
  try {
    stop = ctx?.uiConversation?.events?.register?.({
      kind: 'phone-image-preview',
      match: {
        'user/message': (event) => {
          seedPendingPhoneImages(pending, seed, event)
          return null
        }
      },
      start: () => ({}),
      update: (context) => context.state
    })
  } catch {
    stop = undefined
  }
  return () => {
    if (page.__dshSeedPhoneImage === seedPhoneImage) delete page.__dshSeedPhoneImage
    if (typeof stop === 'function') stop()
  }
}

function readAttachment(value) {
  if (value == null || typeof value !== 'object') return undefined
  const attachmentId = typeof value.attachmentId === 'string' && ATTACHMENT_ID.test(value.attachmentId)
    ? value.attachmentId
    : undefined
  const mediaType = typeof value.mediaType === 'string' && IMAGE_MEDIA_TYPES.has(value.mediaType)
    ? value.mediaType
    : undefined
  const bytes = positiveInt(value.bytes)
  const width = positiveInt(value.width)
  const height = positiveInt(value.height)
  if (attachmentId === undefined || mediaType === undefined || bytes === undefined || width === undefined || height === undefined) {
    return undefined
  }
  const attachment = { attachmentId, mediaType, bytes, width, height }
  if (typeof value.name === 'string' && value.name.trim().length > 0) attachment.name = value.name.trim()
  return attachment
}

function imageAttachmentIds(event) {
  const data = event.data
  const content = Array.isArray(data?.content)
    ? data.content
    : Array.isArray(data?.message?.content)
      ? data.message.content
      : []
  const ids = []
  for (const block of content) {
    if (block?.type !== 'image') continue
    const id = block.attachment?.attachmentId
    if (typeof id === 'string') ids.push(id)
  }
  return ids
}

function positiveInt(value) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}
