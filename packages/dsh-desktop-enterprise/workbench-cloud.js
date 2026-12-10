import { Service } from '@deepseek-ai/cordis'
import { EnterpriseAuthError } from './enterprise-auth.js'

/**
 * F009 A1 — `ctx.workbenchCloud`: a workbench package reaches the hosted service of
 * its own cloud workbench. Identity comes from the caller's Cordis context, not from
 * arguments: the nearest fiber that the Loader created names the entry module, the
 * Plugin Manager says which installed bundle owns that module, and only a bundle the
 * enterprise catalog installed (F022 provenance) is a workbench with a cloud service.
 */

/** The Loader entry that owns this context, walking up to the fiber the Loader started. */
export function callerEntry(ctx) {
  for (let current = ctx; current; current = Object.getPrototypeOf(current)) {
    if (!Object.hasOwn(current, 'fiber')) continue
    const fiber = current.fiber
    const name = fiber?.entry?.options?.name
    if (typeof name === 'string' && name) return { name, fiber }
  }
  return undefined
}

/** Entry modules are `pkg` or `pkg/sub`; the longest installed bundle name that owns the module wins. */
export function bundleForEntry(entryName, bundleNames) {
  let owner
  for (const name of bundleNames) {
    if (typeof name !== 'string' || !name) continue
    if ((entryName === name || entryName.startsWith(`${name}/`)) && (!owner || name.length > owner.length)) owner = name
  }
  return owner
}

const denied = message => new EnterpriseAuthError('authorization_denied', message, 403)

/**
 * Packages installed by a confirmed local trial (F009 E1); the main process forwards their calls to
 * the local service. Remembered in a small file so a Harness or Desktop restart — applying a replaced
 * package needs the former — does not turn a development package back into "an unknown bundle"
 * (the online swap and the channel both ask this set).
 */
const devPackages = new Set()
let devPackageFile
let devPackageWrite = Promise.resolve()
function persistDevPackages() {
  if (!devPackageFile) return
  const rows = [...devPackages]
  const file = devPackageFile
  devPackageWrite = devPackageWrite.then(async () => {
    const { mkdir, rename, rm, writeFile } = await import('node:fs/promises')
    const { dirname } = await import('node:path')
    await mkdir(dirname(file), { recursive: true })
    if (!rows.length) { await rm(file, { force: true }); return }
    const temporary = `${file}.${process.pid}.tmp`
    await writeFile(temporary, JSON.stringify(rows, null, 2), 'utf8')
    await rename(temporary, file)
  }).catch(error => { console.warn('[enterprise] development package list not saved', error) })
}
/** Point the set at its file and load what the previous process left (best effort). */
export async function configureDevPackageStore(file) {
  devPackageFile = file
  try {
    const { readFile } = await import('node:fs/promises')
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    if (Array.isArray(parsed)) for (const name of parsed) if (typeof name === 'string' && name) devPackages.add(name)
  } catch (error) { if (error?.code !== 'ENOENT') console.warn('[enterprise] development package list unreadable', error) }
  return [...devPackages]
}
/** Tests: forget the file and every remembered package. */
export function resetDevPackageStore() { devPackageFile = undefined; devPackages.clear() }
export function devPackagesSettled() { return devPackageWrite }
export function registerDevPackage(packageName) { if (typeof packageName === 'string' && packageName && !devPackages.has(packageName)) { devPackages.add(packageName); persistDevPackages() } }
export function forgetDevPackage(packageName) { if (devPackages.delete(packageName)) persistDevPackages() }
export function isDevPackage(packageName) { return devPackages.has(packageName) }

/**
 * @param ctx Enterprise plugin context (provides the service for every plugin).
 * @param options.transport `createWorkbenchCloudTransport(...)`.
 * @param options.account `{ state() }` — the enterprise plugin's cached account state.
 * @param options.installs `() => Promise<Record<string, { pluginName, revoked? }>>` — enterprise install provenance.
 * @param options.trials `() => Promise<Array<{ packageName }>>` — local trials the Desktop is still running
 *   (optional). A Harness restart — which applying a replaced package requires — empties the in-memory
 *   list of trial packages; a caller unknown to both lists is checked against the Desktop once.
 */
export function applyWorkbenchCloud(ctx, { transport, account, installs, trials }) {
  let manager
  ctx.inject(['pluginManager'], scoped => {
    manager = scoped.pluginManager
    return () => { if (manager === scoped.pluginManager) manager = undefined }
  })
  async function runningTrial(packageName) {
    if (typeof trials !== 'function') return false
    try {
      const list = await trials()
      return Array.isArray(list) && list.some(item => item && item.packageName === packageName)
    } catch { return false }
  }
  async function resolveCaller(caller) {
    const entry = callerEntry(caller)
    if (!entry) throw denied('This context does not belong to an installed workbench.')
    if (!manager) throw new EnterpriseAuthError('request_failed', 'Plugin Manager is unavailable.', 503)
    const bundles = await manager.listBundles()
    const packageName = bundleForEntry(entry.name, (Array.isArray(bundles) ? bundles : [])
      .filter(bundle => bundle && bundle.installed !== false).map(bundle => bundle.name))
    if (!packageName) throw denied('This context does not belong to an installed workbench.')
    if (!devPackages.has(packageName)) {
      const records = Object.values(await installs())
      const record = records.find(item => item?.pluginName === packageName)
      if (record?.revoked) throw denied('This workbench is no longer authorized for the current account.')
      if (!record) {
        if (!(await runningTrial(packageName))) throw denied('Only enterprise workbenches may use the cloud workbench service.')
        registerDevPackage(packageName)
      }
    }
    // A stopped fiber must not keep calling through a captured context.
    if (entry.fiber.uid == null) throw denied('This workbench instance was stopped.')
    return packageName
  }
  function publicState() {
    const state = account.state()
    const connected = state?.connected === true && typeof state.connectionKey === 'string' && state.connectionKey.length > 0
    return Object.freeze({
      connected,
      ...(connected && state.user?.id !== undefined ? { userId: String(state.user.id) } : {}),
      ...(connected && state.tenant?.id !== undefined ? { enterpriseId: String(state.tenant.id) } : {})
    })
  }
  ctx.provide('workbenchCloud', {
    [Service.tracker]: { property: 'ctx' },
    getState() { return publicState() },
    async request(path, init = {}) {
      const packageName = await resolveCaller(this.ctx)
      const state = account.state()
      if (state?.connected !== true || typeof state.connectionKey !== 'string' || !state.connectionKey) {
        throw new EnterpriseAuthError('not_connected', 'Sign in to BiSheng to use the cloud workbench service.', 401)
      }
      return transport.request({ packageName, connectionKey: state.connectionKey }, path, init)
    }
  })
}
