// A desktop text send paints its bubble when the host accepts the prompt,
// before the model answers. A phone image is logged only after the host has
// uploaded that image to the model, so the desktop stayed blank until the
// answer. Registering the same local submission echo, with the bytes already
// on this machine, makes the image row follow the text row.

const handles = new Map()
const REQUEST_ID = /^[A-Za-z0-9-]{1,80}$/
const MAX_PREVIEW_URL = 700 * 1024
const MAX_TEXT = 100_000

/** Page call that registers one echo and returns its prompt request id. */
export function phonePromptEchoScript(value) {
  const echo = readPhonePromptEcho(value)
  if (echo === undefined) return undefined
  return `typeof window.__dshBeginPhonePrompt==="function"?window.__dshBeginPhonePrompt(${JSON.stringify(echo)}):undefined`
}

/** Page call that drops an echo whose prompt never reached the host. */
export function phonePromptAbandonScript(requestId) {
  if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId)) return undefined
  return `typeof window.__dshAbandonPhonePrompt==="function"&&window.__dshAbandonPhonePrompt(${JSON.stringify(requestId)})`
}

/**
 * Build the echo for a phone prompt that includes an image this machine
 * already stored. Text-only prompts return undefined so the host path is unchanged.
 * @param payload - session.prompt body from the phone.
 * @param lookup - receipt id to the preview stored at upload time.
 */
export function phonePromptEchoFromPayload(payload, lookup) {
  if (payload == null || typeof payload !== 'object' || typeof lookup !== 'function') return undefined
  const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : ''
  const mode = payload.mode === 'steer' ? 'steer' : payload.mode === 'queue' ? 'queue' : undefined
  const content = Array.isArray(payload.content) ? payload.content : undefined
  if (sessionId.length === 0 || sessionId.length > 512 || mode === undefined || content === undefined) return undefined
  let text = ''
  const attachments = []
  for (const part of content) {
    if (part != null && part.type === 'text' && typeof part.text === 'string') text += part.text
    if (part == null || part.type !== 'file' || typeof part.receiptId !== 'string') continue
    const image = lookup(part.receiptId)
    if (image == null || image.sessionId !== sessionId || typeof image.url !== 'string') continue
    const value = { previewUrl: image.url }
    if (typeof image.name === 'string' && image.name.trim() !== '') value.name = image.name.trim()
    if (Number.isInteger(image.width) && image.width > 0) value.width = image.width
    if (Number.isInteger(image.height) && image.height > 0) value.height = image.height
    attachments.push({ type: 'image', value })
  }
  if (attachments.length === 0) return undefined
  return readPhonePromptEcho({ sessionId, mode, text, attachments })
}

export function readPhonePromptEcho(value) {
  if (value == null || typeof value !== 'object') return undefined
  const sessionId = typeof value.sessionId === 'string' ? value.sessionId.trim() : ''
  const mode = value.mode === 'steer' ? 'steer' : value.mode === 'queue' ? 'queue' : undefined
  const text = typeof value.text === 'string' ? value.text : undefined
  const attachments = Array.isArray(value.attachments) ? value.attachments : undefined
  if (sessionId.length === 0 || sessionId.length > 512 || mode === undefined || text === undefined || text.length > MAX_TEXT || attachments === undefined || attachments.length === 0) {
    return undefined
  }
  const images = []
  for (const item of attachments) {
    const image = readPreview(item)
    if (image === undefined) return undefined
    images.push(image)
  }
  return { sessionId, mode, text, attachments: images }
}

/** Register the echo on the open desktop session. Undefined when that session is not on screen. */
export function beginPhonePromptEcho(sessions, value) {
  const echo = readPhonePromptEcho(value)
  if (echo === undefined) return undefined
  let session
  try {
    session = sessions?.binding?.(echo.sessionId)?.session
  } catch {
    return undefined
  }
  if (typeof session?.beginSubmission !== 'function') return undefined
  try {
    const handle = session.beginSubmission({ mode: echo.mode, text: echo.text, attachments: echo.attachments })
    const requestId = typeof handle?.requestId === 'string' && REQUEST_ID.test(handle.requestId) ? handle.requestId : ''
    if (requestId === '') return undefined
    handles.set(requestId, handle)
    if (handles.size > 32) {
      const oldest = handles.keys().next().value
      if (oldest !== undefined && oldest !== requestId) handles.delete(oldest)
    }
    return requestId
  } catch {
    return undefined
  }
}

/** Retire one echo that never became a host prompt. Unknown ids are ignored. */
export function abandonPhonePromptEcho(requestId) {
  if (typeof requestId !== 'string' || !handles.has(requestId)) return false
  const handle = handles.get(requestId)
  handles.delete(requestId)
  try {
    handle?.abandon?.()
  } catch {
    // The echo is already dropped from this page.
  }
  return true
}

export function installPhonePromptEcho(sessions, host) {
  const page = host ?? globalThis
  const begin = (value) => beginPhonePromptEcho(sessions, value)
  const abandon = (requestId) => abandonPhonePromptEcho(requestId)
  page.__dshBeginPhonePrompt = begin
  page.__dshAbandonPhonePrompt = abandon
  return () => {
    if (page.__dshBeginPhonePrompt === begin) delete page.__dshBeginPhonePrompt
    if (page.__dshAbandonPhonePrompt === abandon) delete page.__dshAbandonPhonePrompt
  }
}

function readPreview(item) {
  if (item == null || item.type !== 'image' || item.value == null || typeof item.value !== 'object') return undefined
  const url = typeof item.value.previewUrl === 'string' ? item.value.previewUrl : ''
  if (!url.startsWith('data:image/jpeg;base64,') || url.length > MAX_PREVIEW_URL) return undefined
  const value = { previewUrl: url }
  if (typeof item.value.name === 'string' && item.value.name.trim() !== '') value.name = item.value.name.trim()
  if (Number.isInteger(item.value.width) && item.value.width > 0) value.width = item.value.width
  if (Number.isInteger(item.value.height) && item.value.height > 0) value.height = item.value.height
  return { type: 'image', value }
}
