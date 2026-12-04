export { validateEnterpriseAppId, assertEnterprisePublicRequestPath } from './enterprise-apps-contract.js'

export const ENTERPRISE_APP_REQUEST_MAX_BYTES: number

export interface EnterpriseAppContext {
  base: string
  userId: string
  tenantId: string
  sessionVersion: string
}
export interface EnterpriseAppAccessOptions {
  appId: string
  appBaseUrl: string
  appScopes?: string[]
  path: string
  /** Trusted, active plugin instance; not an application allowlist. */
  plugin: { pluginId: string; instanceId: string }
  base: string
  /** Sent only to BiSheng; never sent directly to the business application. */
  accessToken: string
  context: EnterpriseAppContext
  fetchImpl?: typeof fetch
  signal?: AbortSignal
  tokenCache?: EnterpriseAppTokenCache
  assertCurrent: () => void
}
/** Host-only result. Reuses only a current, previously authorized audience grant. */
export declare function resolveEnterpriseAppAccess(options: EnterpriseAppAccessOptions): Promise<{ endpoint: string; accessToken: string; invalidate?: () => void }>

interface CachedAppToken { accessToken: string; expiresAt: number }
/** Host-only cache; callers must validate identity and routing before resolving a key. */
export interface EnterpriseAppTokenCache {
  clear(): void
  clearPlugin(plugin: { pluginId: string; instanceId: string }): void
  resolve(key: string, plugin: { pluginId: string; instanceId: string },
    load: (signal: AbortSignal) => Promise<CachedAppToken>, signal?: AbortSignal, exchangeVersion?: string): Promise<CachedAppToken & { invalidate: () => void }>
}
export declare function createEnterpriseAppTokenCache(): EnterpriseAppTokenCache
