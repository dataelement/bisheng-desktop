/**
 * Progress of in-flight publishes and permission applications (F009 F1, plan v1.4 §4.8 item 12).
 *
 * Polls only while something is in flight: every 10 seconds at first, slowing to one minute
 * while nothing changes, resetting when a state changes. Tracked projects persist in a small
 * file so a restarted Desktop picks them up again and reads the server once more.
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export const TRACKER_FIRST_DELAY_MS = 10_000
export const TRACKER_MAX_DELAY_MS = 60_000
export const TRACKER_BACKOFF = 1.5
const MAX_TRACKED = 32

export type TrackedAction = 'publish' | 'apply'
export interface TrackedProject { path: string; action: TrackedAction; state: string; since: string; name?: string; packageName?: string }
export interface TrackerEvent { item: TrackedProject; previous: string; progress: Record<string, unknown> }

const ACTIVE: Record<TrackedAction, Set<string>> = {
  publish: new Set(['submitted', 'checking', 'waiting_approval']),
  apply: new Set(['pending'])
}

export function isActivePublishState(action: TrackedAction, state: string): boolean {
  return ACTIVE[action].has(state)
}

export class PublishTracker {
  private items = new Map<string, TrackedProject>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private delay = TRACKER_FIRST_DELAY_MS
  private ticking = false
  private stopped = false
  private pending: Promise<void> = Promise.resolve()

  constructor(private readonly options: {
    file: string
    poll: (item: TrackedProject) => Promise<Record<string, unknown> | null>
    changed: (event: TrackerEvent) => void
    now?: () => number
    log?: (line: string) => void
  }) {}

  list(): TrackedProject[] {
    return [...this.items.values()]
  }

  /** Re-read what was in flight when the Desktop last ran; the first poll follows shortly. */
  async restore(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.options.file, 'utf8')) as unknown
      const rows = Array.isArray(parsed) ? parsed : []
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue
        const item = row as Partial<TrackedProject>
        if (typeof item.path !== 'string' || (item.action !== 'publish' && item.action !== 'apply') || typeof item.state !== 'string') continue
        if (!isActivePublishState(item.action, item.state)) continue
        this.items.set(item.path, { path: item.path, action: item.action, state: item.state, since: typeof item.since === 'string' ? item.since : new Date(this.now()).toISOString(), ...(typeof item.name === 'string' ? { name: item.name } : {}), ...(typeof item.packageName === 'string' ? { packageName: item.packageName } : {}) })
      }
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT') this.options.log?.(`[enterprise] publish tracker state unreadable: ${error instanceof Error ? error.message : String(error)}`)
    }
    this.schedule(this.items.size ? TRACKER_FIRST_DELAY_MS : undefined)
  }

  /** Start (or refresh) following one project; a finished state untracks it. */
  async track(path: string, action: TrackedAction, state: string, meta: { name?: string; packageName?: string } = {}): Promise<void> {
    if (this.stopped) return
    if (!isActivePublishState(action, state)) {
      if (this.items.delete(path)) await this.persist()
      this.schedule(this.items.size ? undefined : null)
      return
    }
    const existing = this.items.get(path)
    if (this.items.size >= MAX_TRACKED && !existing) { this.options.log?.('[enterprise] publish tracker full; not following another project'); return }
    this.items.set(path, { path, action, state, since: existing?.since ?? new Date(this.now()).toISOString(), ...(meta.name ? { name: meta.name } : existing?.name ? { name: existing.name } : {}), ...(meta.packageName ? { packageName: meta.packageName } : existing?.packageName ? { packageName: existing.packageName } : {}) })
    await this.persist()
    this.delay = TRACKER_FIRST_DELAY_MS
    this.schedule(TRACKER_FIRST_DELAY_MS)
  }

  async untrack(path: string): Promise<void> {
    if (this.items.delete(path)) await this.persist()
    if (!this.items.size) this.schedule(null)
  }

  stop(): void {
    this.stopped = true
    this.schedule(null)
  }

  /** One round over every tracked project. Exposed for tests and for an explicit "check now". */
  async tick(): Promise<void> {
    if (this.ticking || this.stopped) return
    this.ticking = true
    let changed = false
    try {
      for (const item of [...this.items.values()]) {
        let progress: Record<string, unknown> | null
        try { progress = await this.options.poll(item) } catch (error) {
          this.options.log?.(`[enterprise] publish progress poll failed for ${item.path}: ${error instanceof Error ? error.message : String(error)}`)
          continue
        }
        if (!progress || typeof progress.state !== 'string') continue
        if (progress.state === item.state) continue
        const previous = item.state
        item.state = progress.state
        if (typeof progress.packageName === 'string') item.packageName = progress.packageName
        changed = true
        if (!isActivePublishState(item.action, item.state)) this.items.delete(item.path)
        try { this.options.changed({ item: { ...item }, previous, progress }) } catch (error) {
          this.options.log?.(`[enterprise] publish progress listener failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    } finally {
      this.ticking = false
      this.delay = changed ? TRACKER_FIRST_DELAY_MS : Math.min(Math.round(this.delay * TRACKER_BACKOFF), TRACKER_MAX_DELAY_MS)
      // Schedule before the disk write so a slow or failing write never stalls the next poll.
      this.schedule(this.items.size ? this.delay : null)
    }
    if (changed) void this.persist()
  }

  /** Resolves once every state write issued so far has finished (tests and shutdown). */
  settled(): Promise<void> {
    return this.pending
  }

  private schedule(delay: number | null | undefined): void {
    if (delay === null) {
      if (this.timer) clearTimeout(this.timer)
      this.timer = undefined
      return
    }
    if (this.stopped || !this.items.size) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => { this.timer = undefined; void this.tick() }, delay ?? this.delay)
    this.timer.unref?.()
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  private persist(): Promise<void> {
    const rows = [...this.items.values()]
    const write = async () => {
      await mkdir(dirname(this.options.file), { recursive: true })
      if (!rows.length) { await rm(this.options.file, { force: true }); return }
      const temporary = `${this.options.file}.${process.pid}.tmp`
      try {
        await writeFile(temporary, JSON.stringify(rows, null, 2), { flag: 'w' })
        await rename(temporary, this.options.file)
      } finally { await rm(temporary, { force: true }) }
    }
    // Writes are serialized so a later, smaller state never loses to an earlier, slower one.
    this.pending = this.pending.then(write).catch(error => { this.options.log?.(`[enterprise] publish tracker state not saved: ${error instanceof Error ? error.message : String(error)}`) })
    return this.pending
  }
}
