import type { Context } from '@deepseek-ai/cordis'
import type { EnterpriseAuthRequestInit, EnterpriseAuthTransport } from './enterprise-auth-client.js'
export { EnterpriseAuthError } from './enterprise-auth-client.js'
export type { EnterpriseAuth, EnterpriseAppClient, EnterpriseAppOptions, EnterpriseAppTransportInit, EnterpriseAuthState, EnterpriseAuthRequestInit, EnterpriseAuthErrorCode, EnterpriseAuthTransport } from './enterprise-auth-client.js'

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
