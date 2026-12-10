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
