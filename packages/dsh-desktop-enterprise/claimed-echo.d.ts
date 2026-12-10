export function materializePending(pending: unknown): unknown[]

export type ClaimedImage = { attachmentId: string; name?: string; width?: number; height?: number }
export type ClaimedMessage = { id?: string; rpcId?: string; text: string; images?: ClaimedImage[] }

export function claimedUserMessages(
  priorPending: unknown,
  splice: unknown
): ClaimedMessage[]

export function claimedEchoContent(message: ClaimedMessage | undefined, previewUrl?: (attachmentId: string) => string | undefined): {
  text: string
  extraBlocks: unknown[]
  attachments: unknown[]
}

export function loggedUserIds(entries: unknown): Set<string>

export function visibleClaimedMessages(
  messages: unknown,
  entries: unknown,
  options?: {
    localRequestIds?: Iterable<unknown>
    matches?: Array<{ id?: unknown; rpcId?: unknown; imageIds?: unknown }>
    imageIds?: unknown
  }
): ClaimedMessage[]
