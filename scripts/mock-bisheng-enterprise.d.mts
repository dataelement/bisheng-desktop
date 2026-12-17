export interface MockEnterpriseServer {
  state: Record<string, unknown>
  listen(): Promise<string>
  close(): Promise<void>
}
export declare function createMockEnterpriseServer(options?: {
  host?: string
  port?: number
  contractVersion?: '0.4.0' | '0.5.0'
  auditContext?: unknown
  defaultModel?: 'tenant' | 'personal' | 'last' | 'unavailable' | 'tenant-hidden' | 'none'
}): MockEnterpriseServer
export declare const DEFAULT_MODEL_SCENARIOS: Readonly<Record<'tenant' | 'personal' | 'last' | 'unavailable' | 'tenant-hidden' | 'none', {
  tenant: number | null
  personal: { mode: 'model'; model_id: number } | { mode: 'last' } | null
}>>
