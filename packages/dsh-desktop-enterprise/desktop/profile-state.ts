import { readMobileDownload, type MobileAppState, type MobileDownload } from './mobile-download'
import { parseDisplayProfile } from '../display-profile.js'
import type { EnterprisePublicIdentity } from './enterprise-service'

export type ProfileRefreshReason = 'account' | 'foreground' | 'image' | 'window-focus' | 'profile-update'

const PROFILE_FRESHNESS_MS = 60_000

/** Display metadata is memory-only: storage signatures must not enter the credential vault. */
export class EnterpriseProfileState {
  user: EnterprisePublicIdentity | undefined
  private attemptedAt = -Infinity
  private succeededAt = -Infinity
  private failures = 0
  private unsupported = false
  private download?: MobileDownload

  constructor(private readonly productName?: string) {}

  mobileApp(now: number): MobileAppState | undefined {
    if (!this.download) return
    const { qr, used } = this.download
    // Let the last verified download remain accessible during refresh backoff.
    const age = now - this.succeededAt
    return this.failures === 0 && age >= 0 && age < PROFILE_FRESHNESS_MS && used !== undefined ? { qr, used } : { qr }
  }

  clear(): void {
    this.download = undefined
    this.user = undefined
    this.attemptedAt = -Infinity
    this.succeededAt = -Infinity
    this.failures = 0
    this.unsupported = false
  }

  due(reason: ProfileRefreshReason, now: number): boolean {
    if (this.unsupported) return false
    if (reason === 'profile-update') return true
    // Returning to the native window can follow an external web save even
    // when the previous profile read was very recent.
    const freshnessMs = reason === 'window-focus' ? 0 : reason === 'foreground' ? 5_000 : PROFILE_FRESHNESS_MS
    const retryMs = this.failures ? Math.min(300_000, 60_000 * 2 ** Math.min(this.failures, 3)) : freshnessMs
    return now - this.attemptedAt >= retryMs && now - this.succeededAt >= freshnessMs
  }

  begin(now: number): void { this.attemptedAt = now }
  fail(unsupported = false): void {
    this.failures += 1
    this.unsupported = unsupported
    if (unsupported && !this.user) this.download = readMobileDownload({}, this.productName)
  }

  apply(body: unknown, base: string, userId: string, tenantId: string, now: number): void {
    this.user = parseDisplayProfile(body, base, userId, tenantId)
    this.download = readMobileDownload(body, this.productName, this.download)
    this.succeededAt = now
    this.failures = 0
  }
}
