import type { Context } from '@deepseek-ai/cordis'

export interface EnterpriseAuthState {
  connected: boolean
  enterpriseId?: string
  userId?: string
  sessionVersion: string
}
export interface EnterpriseAuthRequestInit {
  method?: string
  headers?: HeadersInit
  body?: string | ArrayBuffer | ArrayBufferView
  signal?: AbortSignal
}
export interface EnterpriseAuth {
  /** Synchronous cached public state; refreshed in the background while the instance lives. */
  getState(): EnterpriseAuthState
  /** Business HTTP failures remain Responses; infrastructure failures throw EnterpriseAuthError. */
  request(path: string, init?: EnterpriseAuthRequestInit): Promise<Response>
}
export type EnterpriseAuthErrorCode = 'authorization_denied' | 'invalid_request' | 'session_changed' | 'not_connected' | 'too_many_requests' | 'request_aborted' | 'request_timeout' | 'request_failed' | 'response_too_large' | 'request_too_large' | 'redirect_rejected' | 'workbench_unbound'
export declare class EnterpriseAuthError extends Error {
  readonly errorCode: EnterpriseAuthErrorCode
  readonly status: number
  constructor(errorCode: EnterpriseAuthErrorCode, message: string, status?: number)
}
export interface EnterpriseAuthTransport {
  state(signal?: AbortSignal): Promise<EnterpriseAuthState>
  request(path: string, init?: EnterpriseAuthRequestInit & { sessionVersion?: string }): Promise<Response>
}
export interface EnterpriseAuthHost {
  grant(identity: { pluginId: string; instanceId: string }): Promise<EnterpriseAuthTransport>
  revoke(transport: EnterpriseAuthTransport): Promise<void>
}
export declare function applyEnterpriseAuth(ctx: Context): void
/** Host-only observer: latest request completion, after full body consumption; cancellation is ignored. */
export declare function bindEnterpriseAuth(ctx: Context, transport: EnterpriseAuthTransport, onRequestSettled?: (error?: unknown) => void): Promise<() => void>
export declare function createEnterpriseAuthTransport(origin: string, capability: string): EnterpriseAuthTransport

/** F009: what a cloud workbench package sees of the signed-in employee. */
export interface WorkbenchCloudState {
  connected: boolean
  enterpriseId?: string
  userId?: string
}
export interface WorkbenchCloud {
  /** Synchronous cached account state; a request after an account change fails with `session_changed`. */
  getState(): WorkbenchCloudState
  /**
   * Call this workbench's hosted service. `path` is relative to the service root
   * (`/apps/{slug}`), e.g. `/api/visits`. Streams and SSE pass through; the employee's
   * credential never reaches the plugin. Infrastructure failures throw EnterpriseAuthError
   * (`not_connected`, `session_changed`, `workbench_unbound`, `authorization_denied`, …).
   */
  request(path: string, init?: EnterpriseAuthRequestInit): Promise<Response>
}
export interface WorkbenchCloudTransport {
  request(identity: { packageName: string; connectionKey: string }, path: string, init?: EnterpriseAuthRequestInit): Promise<Response>
}
export declare function createWorkbenchCloudTransport(origin: string, capability: string): WorkbenchCloudTransport

export declare function inheritEnterpriseAuth(target: Context, source: Context): void
