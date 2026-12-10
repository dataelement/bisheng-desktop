import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type { Context } from '@deepseek-ai/cordis'
import type { EnterpriseAuth, WorkbenchCloud } from './enterprise-auth.js'
import type { AuditContextField } from './contract.js'
export { EnterpriseAuthError } from './enterprise-auth.js'
export type { EnterpriseAuth, EnterpriseAppClient, EnterpriseAuthState, EnterpriseAuthRequestInit, EnterpriseAuthErrorCode, WorkbenchCloud, WorkbenchCloudState } from './enterprise-auth.js'
export type { UsageEvent, UsageEventBatch, UsageAccepted } from './usage-telemetry.js'

export interface EnterpriseAuditCapability {
  fields: AuditContextField[]
}

export interface EnterpriseBrokerEndpoint {
  origin: string
  capability: string
}

export interface EnterpriseBrokerInput {
  origin?: string
  url?: string
  capability: string
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Optional Windows x64 file operations, relative to the active session policy root. */
    windowsWorkspaceFiles?: {
      ensureDirectory(execution: ToolExecution, relative: string): void
      createDirectory(execution: ToolExecution, relative: string): void
      writeNewFile(execution: ToolExecution, relative: string, bytes: Buffer): void
      replaceFile(execution: ToolExecution, relative: string, bytes: Buffer): void
      readFile(execution: ToolExecution, relative: string, limit: number): Buffer
      publishDirectory(execution: ToolExecution, relative: string, siblingName: string): void
    }
    enterpriseAuth: EnterpriseAuth
    /** F009: available to installed enterprise workbench packages whose workbench has a cloud service. */
    workbenchCloud: WorkbenchCloud
    enterpriseBroker?: EnterpriseBrokerEndpoint
  }
}

export declare const name = "dsh-desktop-enterprise"
export declare const inject: readonly ["connection", "llm", "loader"]
export declare const BISHENG_PROVIDER_ROUTE = "bisheng-enterprise"
export declare function provideEnterpriseBroker(
  ctx: unknown,
  broker: EnterpriseBrokerInput
): EnterpriseBrokerEndpoint | null
export declare function apply(ctx: Context, config?: { broker?: EnterpriseBrokerInput }): void
