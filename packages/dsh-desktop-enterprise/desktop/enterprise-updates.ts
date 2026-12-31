import { createHash } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseDesktopUpdateConfig } from '../../../src/main/update/update-config'
import type { ManagedPolicy, UpdateProvider, UpdateSession } from '../../../src/main/update/managed-update'
import type { EnterpriseFetch } from './platform-fetch'
import type { EnterpriseService } from './enterprise-service'

const official = 'https://dshdesktop.com/work/updates/'
// The platform and signed archive still use this wire identifier.
const edition = 'standard'

// A bare token is sufficient only for HTTPS. HTTP permission belongs to the
// current login, including its deployment prefix, never to a feed or redirect.
type UpdateAccess = string | Awaited<ReturnType<EnterpriseService['updateAccess']>>

async function readStandardConfig(appPath: string, signal: AbortSignal) {
  const metadata = JSON.parse(await readFile(join(appPath, 'package.json'), { encoding: 'utf8', signal }))
  const config = metadata.dshDesktopUpdates
  // Never reinterpret a previously branded package as the standard client.
  if (config?.edition !== undefined && config.edition !== edition) throw new Error('unmatched')
  return parseDesktopUpdateConfig(config)
}

// The platform also uses 404 for update_not_found (wrong edition or no matching
// release). Only a missing route on a legacy platform permits the packaged feed.
async function missingRoute(response: Response): Promise<boolean> {
  const reason = response.status === 404 ? 'Not Found' : 'Method Not Allowed'
  const body = (await response.text()).trim()
  if (!body || body === reason) return true
  try {
    const detail = JSON.parse(body)
    return detail?.detail === reason && Object.keys(detail).length === 1
  } catch {
    return false
  }
}

// Remember support across logins and restarts. A temporary route outage on a
// managed installation must never silently switch an intranet user to public.
export function createUpdateResolver(base: string, appPath: string, userDataPath: string) {
  const service = new URL(base)
  if (!service.pathname.endsWith('/')) service.pathname += '/'
  const id = createHash('sha256').update(service.href).digest('hex')
  const marker = join(userDataPath, 'update-settings-' + id + '.seen')
  let supported = false

  return async (fetchImpl: EnterpriseFetch, access: UpdateAccess, signal: AbortSignal, version: string): Promise<ManagedPolicy> => {
    const packaged = await readStandardConfig(appPath, signal)
    signal.throwIfAborted()
    const policy = await enterprisePolicy(fetchImpl, base, access, signal, version)
    signal.throwIfAborted()
    if (policy === 'legacy') {
      if (supported) return 'unmatched'
      try {
        await stat(marker)
        supported = true
        return 'unmatched'
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      if (packaged.strategy !== 'feed') throw new Error('Invalid packaged update source')
      return { root: packaged.updatesBaseUrl, auto: true }
    }
    if (!supported) {
      await writeFile(marker, '', { flag: 'a', mode: 0o600 })
      supported = true
    }
    return policy
  }
}

export async function enterprisePolicy(fetchImpl: EnterpriseFetch, base: string, access: UpdateAccess, signal: AbortSignal,
  version: string, platform = process.platform, arch = process.arch): Promise<ManagedPolicy | 'legacy'> {
  const target = platform === 'darwin' && ['arm64', 'x64'].includes(arch) ? 'macos'
    : platform === 'win32' && arch === 'x64' ? 'windows' : undefined
  if (!target) return 'unmatched'
  const service = new URL(base)
  const confirmedHttp = service.protocol === 'http:' && typeof access !== 'string' && access.confirmedHttpBase === base
  if ((!confirmedHttp && service.protocol !== 'https:') || service.username || service.password || service.search || service.hash) {
    throw new Error('Invalid update service')
  }
  if (!service.pathname.endsWith('/')) service.pathname += '/'
  const url = new URL('api/v1/dsh/update-settings', service)
  url.search = new URLSearchParams({ edition, version, platform: target, arch }).toString()
  const authorization = 'Bearer ' + (typeof access === 'string' ? access : access.token)
  const response = await fetchImpl(url.href, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]), redirect: 'error',
    credentials: 'omit', cache: 'no-store', headers: { authorization }
  })
  if (response.status === 404 || response.status === 405) {
    return await missingRoute(response) ? 'legacy' : 'unmatched'
  }
  if (!response.ok) throw new Error('Update service unavailable')
  const envelope = await response.json()
  const data = envelope?.data
  if (envelope?.status_code !== 200 || !data || typeof data.auto_check !== 'boolean' ||
    typeof data.revision !== 'string') throw new Error('Invalid update settings')
  if (data.edition !== edition) return 'unmatched'
  // Only an explicit null is the platform's unconfigured state. An absent field is invalid.
  if (data.source === null || data.source === 'official') return { root: official, auto: data.auto_check }
  const path = 'api/v1/dsh/updates/feed/' + target + '/' + arch + '/'
  if (data.source !== 'local' || data.feed_path !== path) throw new Error('Invalid update feed')
  if (service.protocol !== 'https:') return 'unmatched'
  return { root: new URL(path, service).href, authorization, auto: data.auto_check, edition }
}

let active: UpdateSession | undefined
const listeners = new Set<() => void>()
export const enterpriseUpdates: UpdateProvider = {
  current: () => active,
  subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) }
}

export function bindUpdateSession(service: EnterpriseService, fetchImpl: EnterpriseFetch, version: string, appPath: string, userDataPath: string) {
  let sessionVersion: string | null | undefined
  function publish(session?: UpdateSession) {
    active = session
    for (const listener of listeners) listener()
  }
  function signedOut() {
    if (sessionVersion === null) return
    sessionVersion = null
    // Allow manual checks on the login screen without polling during account switches.
    publish({
      scope: 'signed-out',
      async resolve(signal) {
        const config = await readStandardConfig(appPath, signal)
        if (config.strategy !== 'feed') throw new Error('Invalid packaged update source')
        return { root: config.updatesBaseUrl, auto: false }
      }
    })
  }
  const unsubscribe = service.subscribeMobileAccessAccount(({ base, accessToken }) => {
    const auth = service.authState()
    if (!auth.connected) return signedOut()
    const next = base && accessToken ? auth.sessionVersion : undefined
    if (next === sessionVersion) return
    sessionVersion = next
    if (!next || !base) return publish()
    const resolveUpdate = createUpdateResolver(base, appPath, userDataPath)
    publish({
      scope: service.snapshot().connectionKey ?? next,
      async resolve(signal) {
        const access = await service.updateAccess(next, base)
        signal.throwIfAborted()
        return resolveUpdate(fetchImpl, access, signal, version)
      }
    })
  })
  return { signedOut, dispose() { unsubscribe(); publish() } }
}
