/** Whitelisted diagnostic metadata only; payloads and arbitrary error messages are excluded at runtime. */
export interface EnterpriseDiagnosticRecord {
  event: string
  timestamp?: string
  source?: number
  [field: string]: string | number | boolean | undefined
}
export interface EnterpriseDiagnosticTimeline {
  schemaVersion: 1
  queriedId: string
  relatedIds: string[]
  matched: number
  truncated: boolean
  events: EnterpriseDiagnosticRecord[]
}
export declare function parseEnterpriseDiagnostic(line: string): EnterpriseDiagnosticRecord | undefined
export declare function collectEnterpriseDiagnostics(options: {
  id: string
  files: string[]
  maxResults?: number
}): Promise<EnterpriseDiagnosticTimeline>
