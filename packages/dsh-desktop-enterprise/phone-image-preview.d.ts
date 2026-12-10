export interface PhoneImagePreview {
  sessionId: string
  url: string
  attachment: {
    attachmentId: string
    mediaType: string
    bytes: number
    width: number
    height: number
    name?: string
  }
}

export function readPhoneImagePreview(value: unknown): PhoneImagePreview | undefined

export function acceptPhoneImagePreview(
  pending: Map<string, PhoneImagePreview>,
  seed: (item: PhoneImagePreview) => boolean,
  value: unknown
): boolean

export function seedPendingPhoneImages(
  pending: Map<string, PhoneImagePreview>,
  seed: (item: PhoneImagePreview) => boolean,
  event: unknown
): void

export function phoneImagePreviewUrl(attachmentId: string): string | undefined

export function phoneImagePreviewScript(value: unknown): string | undefined

export function installPhoneImagePreview(
  ctx: unknown,
  host?: { __dshSeedPhoneImage?: (value: unknown) => boolean }
): () => void
