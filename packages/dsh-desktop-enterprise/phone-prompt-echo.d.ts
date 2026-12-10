export interface PhonePromptImage {
  sessionId: string
  url: string
  name?: string
  width?: number
  height?: number
}

export interface PhonePromptEcho {
  sessionId: string
  mode: 'queue' | 'steer'
  text: string
  attachments: Array<{
    type: 'image'
    value: {
      previewUrl: string
      name?: string
      width?: number
      height?: number
    }
  }>
}

export function phonePromptEchoScript(value: unknown): string | undefined

export function phonePromptAbandonScript(requestId: unknown): string | undefined

export function phonePromptEchoFromPayload(
  payload: unknown,
  lookup: (receiptId: string) => PhonePromptImage | undefined
): PhonePromptEcho | undefined

export function readPhonePromptEcho(value: unknown): PhonePromptEcho | undefined

export function beginPhonePromptEcho(
  sessions: { binding?: (sessionId: string) => { session?: { beginSubmission?: (input: PhonePromptEcho) => { requestId?: string; abandon?: () => void } } } } | undefined,
  value: unknown
): string | undefined

export function abandonPhonePromptEcho(requestId: unknown): boolean

export function installPhonePromptEcho(
  sessions: unknown,
  host?: {
    __dshBeginPhonePrompt?: (value: unknown) => string | undefined
    __dshAbandonPhonePrompt?: (requestId: unknown) => boolean
  }
): () => void
