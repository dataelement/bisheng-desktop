import type { UsageEvent } from './usage-telemetry.js'

export declare function usageStatDay(ms: number): string
export declare function nextUsageMidnight(ms: number): number
/** Public rc.5 context bindings are isolated in the JS adapter; no Host internals are imported. */
export declare function createUsageHarness(options: {
  ctx: unknown
  emit: (event: UsageEvent) => void
  isActive?: () => boolean
  now?: () => number
  note?: (reason: string, details?: Record<string, unknown>) => void
}): { cut(boundary: number, observed?: number): void; reset(options?: { retire?: boolean }): void; dispose(): void }
