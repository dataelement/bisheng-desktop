import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { emptyState, validateState, MAX_STATE_BYTES } from './cloud-workbench-state.js'
import { validCloudId } from './cloud-record.js'

/**
 * Run before Host startup: strip the retired F130 cloud entries out of the host's workbench
 * state so an upgrade from 1.3.0 keeps a valid `state.json`. The original bytes stay archived.
 */
export function adoptLegacyCloudState(root) {
  const path = join(root, 'state.json')
  if (!existsSync(path)) return false
  const raw = readFileSync(path)
  if (raw.length > MAX_STATE_BYTES) throw new Error('Workbench state exceeds its size limit.')
  const saved = JSON.parse(raw.toString('utf8'))
  if (!saved.state || (!Object.hasOwn(saved.state, 'cloudWorkbenches') && !Object.hasOwn(saved.state, 'cloudDevelopmentSessions') && !JSON.stringify(saved.state).includes('cloud:'))) return false
  if (!Number.isSafeInteger(saved.revision) || saved.revision < 0 || saved.revision === Number.MAX_SAFE_INTEGER) throw new Error('Invalid legacy workbench revision.')
  const state = validateState({ favorites: [], hiddenWorkspaces: {}, ...saved.state })
  const lock = join(root, '.enterprise-cloud-adoption.lock')
  // Refuse concurrent startup. An interrupted lock is evidence, never silently discarded.
  writeFileSync(lock, JSON.stringify({ pid: process.pid }), { flag: 'wx', mode: 0o600 })
  const temporary = join(root, `.state-${randomUUID()}.tmp`)
  try {
    const digest = createHash('sha256').update(raw).digest('hex')
    const backup = join(root, `state.v131-${digest}.json`)
    if (!existsSync(backup)) writeFileSync(backup, raw, { flag: 'wx', mode: 0o600 })
    else if (!readFileSync(backup).equals(raw)) throw new Error('Legacy state backup conflicts with current data.')
    const archive = join(root, 'enterprise-cloud-v131.json')
    if (!existsSync(archive)) writeFileSync(archive, raw, { flag: 'wx', mode: 0o600 })
    else if (!readFileSync(archive).equals(raw)) throw new Error('Legacy cloud state already exists with different content.')
    const projected = emptyState()
    for (const key of ['added', 'pinned', 'favorites']) projected[key] = state[key].filter(id => !validCloudId(id))
    projected.active = validCloudId(state.active) ? null : state.active
    projected.sessionBindings = Object.fromEntries(Object.entries(state.sessionBindings).filter(([, owner]) => !validCloudId(owner)))
    for (const key of ['recentSessions', 'notes', 'hiddenWorkspaces']) projected[key] = Object.fromEntries(Object.entries(state[key]).filter(([owner]) => !validCloudId(owner)))
    validateState(projected)
    writeFileSync(temporary, JSON.stringify({ revision: saved.revision + 1, state: projected }), { flag: 'wx', mode: 0o600 })
    if (!readFileSync(path).equals(raw)) throw new Error('Workbench state changed during legacy adoption.')
    renameSync(temporary, path)
    return true
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary)
    unlinkSync(lock)
  }
}
