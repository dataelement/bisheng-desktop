interface UsageEventVersion {
  schema_version?: 1
  capture_version?: 1
}
export type UsagePartialReason = 'capture_gap' | 'missing_start' | 'missing_end' | 'root_unresolved' | 'clock_invalid' | 'wait_unresolved'
export interface UsageSubmissionEvent extends UsageEventVersion {
  event_type: 'dsh_user_submission'
  submission_id: string
  agent_session_id: string
  root_session_id?: string | null
  root_resolution_reason?: 'root_unresolved' | null
  accepted_at_ms: number
  /** Exact accepted text; null if complete text could not be collected. */
  query_text: string | null
  has_attachment: boolean
}
interface UsageSpanMetadata extends UsageEventVersion {
  event_type: 'dsh_agent_span'
  span_id: string
  agent_session_id: string
  root_session_id?: string | null
  parent_session_id?: string | null
  span_type: 'driver' | 'model' | 'tool' | 'wait_user' | 'retry_backoff'
  observed_at_ms: number
  turn?: number | null
  step?: number | null
  related_call_id?: string | null
  wait_scope?: 'call' | 'agent' | null
  source_start_seq?: number | null
  source_end_seq?: number | null
}
export type UsageSpanEvent = UsageSpanMetadata & ({
  boundary_kind: 'closed' | 'aborted' | 'day_split'
  started_at_ms: number
  ended_at_ms: number
  partial_reason?: UsagePartialReason | null
} | {
  boundary_kind: 'gap'
  started_at_ms?: number | null
  ended_at_ms?: null
  partial_reason: UsagePartialReason
})
export interface UsageCaptureEvent extends UsageEventVersion {
  event_type: 'dsh_client_capture'
  collector_instance_id: string
  observed_at_ms: number
  runtime: 'desktop' | 'web'
}
export type UsageEvent = UsageSubmissionEvent | UsageSpanEvent | UsageCaptureEvent
export interface UsageEventBatch { readonly version: 1; readonly events: readonly UsageEvent[] }
export interface UsageAccepted { accepted_count: number; ingest_status: 'queued' }
export interface UsageConnectionState {
  connected?: boolean
  connectionKey?: string
  usageTelemetryEpoch?: number
  usage_telemetry?: { version: 1 }
}
export interface UsageSendRequest { connectionKey: string; usageTelemetryEpoch: number; batch: UsageEventBatch }
export declare const USAGE_EVENTS_PATH: '/api/v1/dsh/telemetry/events'
export declare function parseUsageEventBatch(value: unknown): UsageEventBatch
export declare function parseUsageAccepted(value: unknown, expectedCount: number): UsageAccepted
export declare function createUsageTelemetry(options: {
  ctx: unknown
  send: (body: UsageSendRequest, signal: AbortSignal) => Promise<unknown>
  runtime?: 'desktop' | 'web'
  now?: () => number
  note?: (reason: string, details?: Record<string, unknown>) => void
}): { ingest(state: UsageConnectionState): void; enqueue(event: UsageEvent): boolean; flush(): Promise<void>; status(): { pending: number; bytes: number }; dispose(): void }
export declare function createUsageHttpSender(options: {
  getState: () => UsageConnectionState
  getSessionAuth: () => Promise<{ base: string; user?: { id?: string }; tenant?: { id?: string }; tokens: { access_token: string; session_id?: string } } | null>
  refreshAfter401: (failedToken: string, connectionKey: string) => Promise<unknown>
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>
}): (body: UsageSendRequest, signal?: AbortSignal) => Promise<UsageAccepted>
