import { lstat, readFile } from 'node:fs/promises'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { parseCredentialsDocument, renderFlatLayoutMigration } from '@deepseek-ai/dsh-credentials-local'
import { join } from 'node:path'
import { isMap, isScalar, isSeq, parseDocument, stringify, visit, type Alias, type Document, type Node } from 'yaml'

// Messages search sends model prompts directly to a provider, outside llm/stream.
const disabled = ['llm-deepseek', 'llm-deepseek-account', 'llm-pi-ai', 'web-search-deepseek', 'ui-settings-models']
const packages = new Set([
  '@deepseek-ai/dsh-web-search-deepseek',
  '@deepseek-ai/dsh-llm-deepseek-api-key', '@deepseek-ai/dsh-llm-deepseek-account',
  '@deepseek-ai/dsh-llm-pi-ai', '@deepseek-ai/dsh-llm-pi-ai/provider', '@deepseek-ai/dsh-client-ui-settings-models'
])
const marker = '\n# Enterprise desktop model policy\n'
const profileFiles = [
  'cordis.patch.yml', 'profiles/desktop/cordis.patch.yml', 'profiles/desktop-safe-mode/cordis.patch.yml',
  'profiles/web/cordis.patch.yml', 'settings.yaml', 'settings.yaml.imported', 'settings.yaml.pre-model-list-backup'
]

// Only desktop-owned paths. Never follow a link into a separate CLI/Web installation.
async function readManaged(home: string, relative: string): Promise<string | undefined> {
  let path = ''
  for (const part of [home, ...relative.split('/')]) {
    path = join(path, part)
    const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
    if (!info) return undefined
    if (info.isSymbolicLink()) throw new Error('Linked desktop configuration cannot be migrated.')
    if (part === '.credentials.yaml' && process.platform !== 'win32' && (info.mode & 0o077) !== 0) {
      throw new Error('Desktop credentials require owner-only permissions (chmod 600).')
    }
  }
  return readFile(path, 'utf8')
}

async function replace(home: string, file: string, before: string, after: string): Promise<void> {
  if (before === after) return
  const path = join(home, file)
  await withFileLock(path, async () => {
    if (await readManaged(home, file) !== before) throw new Error('Desktop configuration changed during migration.')
    await writeFileAtomic(path, after, { mode: 0o600 })
  })
}

// A removed setting may own an anchor used by a surviving setting. Move the
// anchor to the first surviving alias without expanding or duplicating secrets.
function retainAnchors(doc: Document): () => string {
  const targets = new Map<Alias, Node>()
  visit(doc, {
    Alias(_, alias) {
      const target = alias.resolve(doc)
      if (target) targets.set(alias, target)
    }
  })
  return () => {
    visit(doc, {
      Alias(_, alias) {
        const target = targets.get(alias)
        if (target && alias.resolve(doc) !== target) return target
      }
    })
    return doc.toString({ lineWidth: 0 })
  }
}

function cleanProfile(text: string, refs: Set<string>, tools: Map<string, string>): string {
  const doc = parseDocument(text, { logLevel: 'silent' })
  // Leave malformed files to the existing recovery flow. An unreadable legacy backup
  // must not prevent startup or allow a key mentioned in it to be discarded.
  if (doc.errors.length) return text
  const render = retainAnchors(doc)
  let changed = false
  function collect(node: unknown): void {
    if (isMap(node)) {
      const ref = node.get('apiKeyEnv')
      if (typeof ref === 'string') refs.add(ref)
      for (const pair of node.items) collect(pair.value)
    } else if (isSeq(node)) node.items.forEach(collect)
  }
  function personalDefault(config: unknown): boolean {
    return isMap(config) && config.has('provider') && config.get('provider') !== 'bisheng-enterprise'
  }
  // Provider, billing and endpoint may reside in different configuration layers.
  function collectTools(config: unknown, fields: string[]): void {
    if (!isMap(config)) return
    for (const prefix of ['search', 'fetch']) {
      for (const field of fields) {
        const key = prefix + field
        const value = config.get(key)
        if (typeof value === 'string') tools.set(key, value.trim())
      }
    }
  }
  function cleanSearch(config: unknown): void {
    collectTools(config, ['Provider'])
    if (isMap(config) && config.get('searchProvider') === 'deepseek-official') {
      config.delete('searchProvider')
      changed = true
    }
  }
  function cleanRows(rows: unknown): void {
    if (!isSeq(rows)) return
    for (let i = rows.items.length - 1; i >= 0; i--) {
      const row = rows.items[i]
      if (!isMap(row)) continue
      const id = row.get('id')
      if (id === 'web-deepseek-api' || row.get('name') === '@deepseek-ai/dsh-web-deepseek-api') {
        collectTools(row.get('config', true), ['ApiKeyEnv', 'BaseURL', 'Billing'])
      }
      if (id === 'web' || row.get('name') === '@deepseek-ai/dsh-web') cleanSearch(row.get('config', true))
      const insert = row.get('insert', true)
      if (isSeq(insert)) {
        if (!insert.items.length) continue
        cleanRows(insert)
        if (insert.items.length) continue
      } else if (disabled.includes(String(id)) || packages.has(String(row.get('name')))) {
        collect(row.get('config', true))
      } else if (id !== 'agent-default-model' || !personalDefault(row.get('config', true))) continue
      rows.items.splice(i, 1)
      changed = true
    }
  }
  const root = doc.contents
  if (isMap(root)) {
    cleanSearch(root.get('web', true))
    collectTools(root.get('web-deepseek-api', true), ['ApiKeyEnv', 'BaseURL', 'Billing'])
    for (const key of [...disabled, 'agent-default-model']) {
      const config = root.get(key, true)
      if (key === 'agent-default-model' && !personalDefault(config)) continue
      collect(config)
      if (root.delete(key)) changed = true
    }
  } else cleanRows(root)
  return changed ? render() : text
}

function cleanCredentials(text: string, refs: Set<string>, retained: string[]): string {
  const migrated = renderFlatLayoutMigration(text) ?? text
  try {
    parseCredentialsDocument(migrated, '.credentials.yaml')
  } catch {
    throw new Error('Cannot safely update desktop credentials.')
  }
  const doc = parseDocument(migrated, { logLevel: 'silent' })
  const root = doc.contents
  if (!isMap(root)) return text
  const keys = root.get('refs', true)
  const records = root.get('records', true)
  const render = retainAnchors(doc)
  let changed = false
  if (isMap(keys)) {
    for (const ref of refs) {
      if (retained.some(source => source.includes(ref))) continue
      if (keys.delete(ref)) changed = true
    }
  }
  if (isMap(records)) {
    for (const { key } of [...records.items]) {
      if (isScalar(key) && typeof key.value === 'string' && key.value.startsWith('llm-pi-ai/')) {
        records.delete(key.value)
        changed = true
      }
    }
  }
  return changed ? render() : text
}

// Reapply the final overlay on Host restarts. No session, task, external Web home or environment edits.
export async function prepareEnterpriseModels(home: string, safeMode: boolean): Promise<void> {
  const product = 'desktop-product.patch.yml'
  const original = await readManaged(home, product)
  if (original === undefined) throw new Error('Missing desktop product configuration.')
  const base = original.split(marker)[0]
  const overlay = base + marker + stringify([
    ...disabled.map(id => ({ id, disabled: true })),
    // Recovery intentionally cannot load installation plugins, including the enterprise broker.
    // Leave queued tasks to normal startup instead of consuming a delivery with no provider.
    ...(safeMode ? [{ id: 'schedule', disabled: true }, { id: 'ui-schedule', disabled: true }] : [])
  ])
  await replace(home, product, original, overlay)

  const refs = new Set(['DEEPSEEK_API_KEY'])
  // Inherit the root patch separately for each active profile. Imported and
  // backup settings must never override a live tool's implicit credential.
  let sharedDefault = false
  const rootTools = new Map<string, string>()
  const profiles = []
  for (const path of profileFiles) {
    const text = await readManaged(home, path)
    if (text === undefined) continue
    const tools = path === 'cordis.patch.yml' ? rootTools :
      new Map<string, string>(path.startsWith('profiles/') ? rootTools : undefined)
    profiles.push({ path, text, result: cleanProfile(text, refs, tools) })
    for (const prefix of ['search', 'fetch']) {
      if (tools.get(prefix + 'ApiKeyEnv')) continue
      const billing = tools.get(prefix + 'Billing') || 'auto'
      const selected = tools.get(prefix + 'Provider') === 'deepseek-' + prefix + '-api'
      if (tools.get(prefix + 'BaseURL') || billing === 'api-key' || (selected && billing === 'auto')) {
        sharedDefault = true
      }
    }
  }
  if (sharedDefault) refs.delete('DEEPSEEK_API_KEY')
  // Remove keys first. An interrupted run can still discover their names in the original profiles.
  const credentials = '.credentials.yaml'
  const text = await readManaged(home, credentials)
  if (text !== undefined) {
    const result = cleanCredentials(text, refs, profiles.map(file => file.result))
    await replace(home, credentials, text, result)
  }
  for (const file of profiles) {
    await replace(home, file.path, file.text, file.result)
  }
}
