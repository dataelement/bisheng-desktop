/**
 * Cloud workbench channel (F009 A1): a workbench package's Harness entry reaches
 * its own hosted service through the Desktop main process. The employee's web
 * session never leaves this process; the plugin only sees status and bodies.
 */
import { EnterpriseAuthError } from './enterprise-auth'

export const WORKBENCH_CLOUD_TOTAL_TIMEOUT_MS = 30 * 60_000
export const WORKBENCH_CLOUD_IDLE_TIMEOUT_MS = 120_000
export const WORKBENCH_CLOUD_MAX_RESPONSE_BYTES = 32 * 1024 * 1024
/** A fresh exchange is cheaper than a request that expires in flight. */
export const WORKBENCH_CLOUD_SESSION_MARGIN_MS = 15_000
export const WORKBENCH_CLOUD_SLUG_TTL_MS = 5 * 60_000
export const WORKBENCH_CLOUD_SLUG_MISS_TTL_MS = 15_000

const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/u
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/u
const CONNECTION_KEY = /^[a-f0-9]{16}$/u
const CHANNEL_KEYS = ['packageName', 'connectionKey', 'path', 'method', 'headers', 'body', 'bodyEncoding']

export interface WorkbenchCloudEnvelope {
  packageName: string
  connectionKey: string
  /** The remaining fields are handed to the auth request parser untouched. */
  request: Record<string, unknown>
}

export function parseWorkbenchCloudEnvelope(input: unknown): WorkbenchCloudEnvelope {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new EnterpriseAuthError('invalid_request', 400)
  const value = input as Record<string, unknown>
  if (Object.keys(value).some(key => !CHANNEL_KEYS.includes(key))) throw new EnterpriseAuthError('invalid_request', 400)
  const { packageName, connectionKey, ...request } = value
  if (typeof packageName !== 'string' || packageName.length > 214 || !PACKAGE_NAME.test(packageName) ||
      typeof connectionKey !== 'string' || !CONNECTION_KEY.test(connectionKey)) {
    throw new EnterpriseAuthError('invalid_request', 400)
  }
  return { packageName, connectionKey, request }
}

/**
 * The service path stays under the workbench's own `/apps/{slug}/` root. The URL
 * parser normalizes dot segments, so refuse them before they can climb out, and
 * refuse encoded separators the entry proxy might decode differently.
 */
export function workbenchServicePath(slug: string, path: string): string {
  if (!SLUG.test(slug)) throw new EnterpriseAuthError('workbench_unbound', 404)
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') ||
      /(^|\/)\.\.?(\/|$|\?|#)/u.test(path.split('?')[0] ?? '') || /%2e|%2f|%5c|%00/iu.test(path)) {
    throw new EnterpriseAuthError('invalid_request', 400)
  }
  const prefix = `/apps/${slug}`
  const url = new URL(prefix + path, 'https://enterprise.invalid')
  if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) throw new EnterpriseAuthError('invalid_request', 400)
  return prefix + path
}

export interface WorkbenchCloudSlugSource {
  /** One page of the employee-facing enterprise workbench list (`/api/v1/dsh/market/workbenches`). */
  page(page: number, size: number): Promise<unknown>
}

/**
 * Find the hosted application slug of the enterprise workbench with this package
 * name. Only a cloud workbench that is currently enabled has a reachable service.
 */
export async function resolveWorkbenchSlug(packageName: string, source: WorkbenchCloudSlugSource): Promise<string | undefined> {
  const size = 100
  let total = Number.POSITIVE_INFINITY
  for (let page = 1; (page - 1) * size < total && page <= 50; page++) {
    const result = await source.page(page, size)
    const data = unwrap(result)
    const rows = Array.isArray(data.data) ? data.data : []
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue
      const item = row as Record<string, unknown>
      if (item.package_name !== packageName) continue
      const cloud = item.cloud
      if (item.source !== 'cloud' || item.disabled === true || !cloud || typeof cloud !== 'object') return undefined
      const slug = (cloud as Record<string, unknown>).slug
      return typeof slug === 'string' && SLUG.test(slug) ? slug : undefined
    }
    total = typeof data.total === 'number' && Number.isFinite(data.total) ? data.total : rows.length < size ? 0 : total
    if (!rows.length) break
  }
  return undefined
}

export interface OwnCloudApp { appId: string; currentVersionId: string | null; state: string | null; packageName: string | null; packageVersion: string | null; publisherUserId: number | string | null; disabled: boolean }

/**
 * The cloud workbench already published under this slug, if any (F009): a project without a
 * local publish record — a fresh checkout, a copy made by the Agent — must still be submitted as
 * an update of the employee's own application, because the platform treats a second application
 * with the same slug as a conflict (16103).
 */
export async function resolveCloudAppBySlug(slug: string, source: WorkbenchCloudSlugSource): Promise<OwnCloudApp | undefined> {
  const size = 100
  let total = Number.POSITIVE_INFINITY
  for (let page = 1; (page - 1) * size < total && page <= 50; page++) {
    const result = await source.page(page, size)
    const data = unwrap(result)
    const rows = Array.isArray(data.data) ? data.data : []
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue
      const item = row as Record<string, unknown>
      const cloud = item.cloud
      if (item.source !== 'cloud' || !cloud || typeof cloud !== 'object') continue
      const record = cloud as Record<string, unknown>
      if (record.slug !== slug || typeof record.app_id !== 'string' || !record.app_id) continue
      const version = item.current_version && typeof item.current_version === 'object' ? item.current_version as Record<string, unknown> : {}
      return {
        appId: record.app_id,
        currentVersionId: typeof record.current_version_id === 'string' ? record.current_version_id : null,
        state: typeof record.state === 'string' ? record.state : null,
        packageName: typeof item.package_name === 'string' ? item.package_name : null,
        packageVersion: typeof version.version === 'string' ? version.version : null,
        publisherUserId: (typeof item.publisher_user_id === 'number' && Number.isSafeInteger(item.publisher_user_id)) || (typeof item.publisher_user_id === 'string' && item.publisher_user_id.length > 0) ? item.publisher_user_id : null,
        disabled: item.disabled === true
      }
    }
    total = typeof data.total === 'number' && Number.isFinite(data.total) ? data.total : rows.length < size ? 0 : total
    if (!rows.length) break
  }
  return undefined
}

function unwrap(result: unknown): Record<string, unknown> {
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new EnterpriseAuthError('request_failed', 502)
  const body = result as Record<string, unknown>
  if (body.status_code !== undefined && body.status_code !== 200) throw new EnterpriseAuthError('request_failed', 502)
  const data = body.data
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new EnterpriseAuthError('request_failed', 502)
  return data as Record<string, unknown>
}

/** Per-account slug memory. A miss is remembered briefly so a flood of requests cannot page the list repeatedly. */
export class WorkbenchSlugCache {
  private readonly entries = new Map<string, { slug: string | undefined; expiresAt: number; inFlight?: Promise<string | undefined> }>()
  constructor(private readonly now: () => number = Date.now) {}

  async resolve(connectionKey: string, packageName: string, source: WorkbenchCloudSlugSource): Promise<string> {
    const key = `${connectionKey}:${packageName}`
    const cached = this.entries.get(key)
    let slug: string | undefined
    if (cached && cached.expiresAt > this.now()) slug = cached.slug
    else if (cached?.inFlight) slug = await cached.inFlight
    else {
      const inFlight = resolveWorkbenchSlug(packageName, source)
      this.entries.set(key, { slug: undefined, expiresAt: 0, inFlight })
      try {
        slug = await inFlight
        this.entries.set(key, { slug, expiresAt: this.now() + (slug ? WORKBENCH_CLOUD_SLUG_TTL_MS : WORKBENCH_CLOUD_SLUG_MISS_TTL_MS) })
      } catch (error) {
        this.entries.delete(key)
        throw error
      }
    }
    if (!slug) throw new EnterpriseAuthError('workbench_unbound', 404)
    return slug
  }

  forget(connectionKey: string, packageName: string): void {
    this.entries.delete(`${connectionKey}:${packageName}`)
  }

  clear(): void {
    this.entries.clear()
  }
}

/** What the Desktop needs before it writes a workbench development instruction (plan v1.4 §4.9.1). */
export interface WorkbenchCloudContext {
  runtimeEnabled: boolean
  administrator: boolean
  cloudAllowed: boolean
  /** Still parsed (the server sends it), but the Desktop no longer offers an application (2026-12-11). */
  canApply: boolean
  pendingApplication: { instanceId: number; status: string } | null
}

export function parseWorkbenchCloudContext(value: unknown): WorkbenchCloudContext {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Object.assign(new Error('Invalid workbench cloud context.'), { status: 502 })
  const body = value as Record<string, unknown>
  for (const key of ['runtime_enabled', 'administrator', 'cloud_allowed', 'can_apply']) {
    if (typeof body[key] !== 'boolean') throw Object.assign(new Error('Invalid workbench cloud context.'), { status: 502 })
  }
  const pending = body.pending_application
  let pendingApplication: WorkbenchCloudContext['pendingApplication'] = null
  if (pending !== null && pending !== undefined) {
    if (!pending || typeof pending !== 'object' || Array.isArray(pending)) throw Object.assign(new Error('Invalid workbench cloud context.'), { status: 502 })
    const row = pending as Record<string, unknown>
    if (!Number.isSafeInteger(row.instance_id) || typeof row.status !== 'string') throw Object.assign(new Error('Invalid workbench cloud context.'), { status: 502 })
    pendingApplication = { instanceId: row.instance_id as number, status: row.status }
  }
  return {
    runtimeEnabled: body.runtime_enabled as boolean,
    administrator: body.administrator as boolean,
    cloudAllowed: body.cloud_allowed as boolean,
    canApply: body.can_apply as boolean,
    pendingApplication
  }
}
