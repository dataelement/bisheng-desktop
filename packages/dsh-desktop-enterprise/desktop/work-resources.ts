/** Fixed platform operations for locally executed Work tasks. */
type WorkItem = { citationId: string, itemIds: string[] }
export type WorkResourceRequest = { connectionKey: string } & (
  { operation: 'list', scope?: never } |
  { operation: 'retrieve', spaceIds: number[], query: string, scope?: string } |
  { operation: 'resolve', scope: string, workItems: WorkItem[] } |
  { operation: 'preview', scope: string, citationId: string, itemId: string }
)

export function isWorkScope(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
}

export function workCitationHeaders(scope?: string): Record<string, string> {
  return scope ? { 'X-Bisheng-Work-Citations': '1', 'X-Bisheng-Work-Scope': scope } : {}
}

const isCitationId = (value: unknown): value is string => typeof value === 'string' && /^work_[a-f0-9]{32}$/.test(value)
const isItemId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256

export function parseWorkResourceRequest(input: unknown): WorkResourceRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid resource request.')
  const value = input as Record<string, unknown>
  const { connectionKey, operation, scope, workItems, citationId, itemId } = value
  const only = (...fields: string[]) => Object.keys(value).every(key => ['connectionKey', 'operation', ...fields].includes(key))
  if (typeof connectionKey !== 'string' || !connectionKey || connectionKey.length > 256) throw new Error('Invalid enterprise identity.')
  if (operation === 'list' && only()) return { connectionKey, operation }
  if (operation === 'preview' && only('scope', 'citationId', 'itemId') && isWorkScope(scope) && isCitationId(citationId) && isItemId(itemId)) {
    return { connectionKey, operation, scope, citationId, itemId }
  }
  if (operation === 'resolve' && only('scope', 'workItems') && isWorkScope(scope) &&
      Array.isArray(workItems) && workItems.length > 0 && workItems.length <= 32 &&
      workItems.every(row => row && Object.keys(row).length === 2 && isCitationId(row.citationId) &&
        Array.isArray(row.itemIds) && row.itemIds.length > 0 && row.itemIds.every(isItemId)) &&
      workItems.reduce((count, row) => count + row.itemIds.length, 0) <= 128) {
    return { connectionKey, operation, scope, workItems }
  }
  if (operation !== 'retrieve' || !only('query', 'spaceIds', 'scope') || (scope !== undefined && !isWorkScope(scope)) ||
      typeof value.query !== 'string' || !value.query.trim() || value.query.length > 4000 ||
      !Array.isArray(value.spaceIds) || value.spaceIds.length < 1 || value.spaceIds.length > 50 ||
      value.spaceIds.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error('Choose knowledge spaces and enter a search query.')
  return { connectionKey, operation, spaceIds: [...new Set(value.spaceIds as number[])], query: value.query.trim(), ...(scope ? { scope } : {}) }
}

export async function readResourceJson(response: Response, workFile = false): Promise<unknown> {
  // Work upload limits carry a safe discriminator in the body even on HTTP 413.
  if (!response.ok && !(workFile && response.status === 413)) { await response.body?.cancel(); throw Object.assign(new Error(`Knowledge request failed (${response.status}).`), { status: response.status }) }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Knowledge response is empty.')
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      length += next.value.byteLength
      if (length > 2 * 1024 * 1024) throw Object.assign(new Error('Knowledge response exceeds the allowed size.'), { status: 413 })
      chunks.push(next.value)
    }
  } finally { await reader.cancel(); reader.releaseLock() }
  const raw = Buffer.concat(chunks).toString('utf8')
  let result
  try { result = JSON.parse(raw) }
  catch (error) {
    if (response.ok) throw error
    throw Object.assign(new Error('Work file request failed.'), { status: response.status })
  }
  if (workFile && (!response.ok || result?.status_code !== 200)) {
    const status = response.ok ? result?.status_code : response.status
    const reason = response.ok ? result?.data?.code : result?.detail?.code
    const code = status === 413 && ['file_too_large', 'personal_quota', 'tenant_quota'].includes(reason) ? reason : undefined
    throw Object.assign(new Error('Work file request failed.'), {
      status: Number.isInteger(status) && status >= 400 && status < 600 ? status : 502, code
    })
  }
  if (result?.status_code !== 200 || result.data === undefined) throw new Error('Knowledge service could not complete the request.')
  return result.data
}
