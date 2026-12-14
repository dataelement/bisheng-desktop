export declare const ENTERPRISE_LOGIN_PROTOCOL = "bisheng"
export declare const ENTERPRISE_LOGIN_DEV_PROTOCOL = "bisheng-dev"
export interface EnterpriseLoginDeepLink {
  url: string
  serverUrl: string
}
export interface EnterpriseUrlOptions {
  /** Retained for compatibility; literal loopback HTTP is always allowed. */
  allowInsecureLoopback?: boolean
  /** Legacy name: permits all non-loopback HTTP origins after risk confirmation. */
  allowInsecurePrivateHttp?: boolean
  /** Product protocol schemes accepted for third-party login callbacks. */
  protocols?: readonly string[]
}
export declare function isInsecurePrivateHttpOrigin(value: string): boolean
export declare function normalizeEnterpriseServerUrl(
  value: string,
  options?: EnterpriseUrlOptions
): string
export declare function resolveEnterpriseUrl(path: string, base: string): URL
export declare function parseEnterpriseLoginDeepLink(
  value: string,
  options?: EnterpriseUrlOptions
): EnterpriseLoginDeepLink
export declare function enterpriseLoginDeepLinkFromArgv(
  argv: readonly string[],
  options?: EnterpriseUrlOptions
): EnterpriseLoginDeepLink | undefined
export type WorkbenchLinkAction = 'try' | 'publish' | 'status' | 'apply'
export declare const WORKBENCH_LINK_ACTIONS: readonly WorkbenchLinkAction[]
export interface WorkbenchDeepLink {
  url: string
  action: WorkbenchLinkAction
  path: string
  /** publish only: the employee merged the newer online version and publishes on top of it. */
  rebaseOnline?: true
}
export declare function parseWorkbenchDeepLink(value: string, options?: EnterpriseUrlOptions): WorkbenchDeepLink
export declare function workbenchDeepLinkFromArgv(argv: readonly string[], options?: EnterpriseUrlOptions): WorkbenchDeepLink | undefined
