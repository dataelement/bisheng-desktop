import { chmod, mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { parse } from 'yaml'
import { prepareEnterpriseModels } from '../packages/dsh-desktop-enterprise/desktop/enterprise-model-policy'
import { writeDesktopProductPatch } from '../src/main/shell/product-patch'
import { projectRoot } from './patch-path'

let home: string
const path = (name: string) => join(home, name)
const write = (name: string, text: string) => writeFile(path(name), text, { mode: 0o600 })
const read = (name: string) => readFile(path(name), 'utf8')
const profile = 'profiles/desktop/cordis.patch.yml'
const credentials = '.credentials.yaml'
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'enterprise-model-test-'))
  await mkdir(path('profiles/desktop'), { recursive: true })
  await writeDesktopProductPatch(home, 'desktop', { dshDesktopHostPlugins: ['dsh-desktop-enterprise'] })
})
afterEach(async () => { await rm(home, { recursive: true, force: true }) })

it.each([false, true])('composes enterprise-only routes and keeps the picker (safe mode %s)', async safe => {
  const overlay = await writeDesktopProductPatch(home, safe ? 'safe' : 'desktop', { dshDesktopHostPlugins: ['dsh-desktop-enterprise'] })
  await prepareEnterpriseModels(home, safe)
  const first = await readFile(overlay, 'utf8')
  await prepareEnterpriseModels(home, safe)
  expect(await readFile(overlay, 'utf8')).toBe(first)
  const bundle = (name: string) => loadOverlayPatches('test', join(projectRoot, 'node_modules/@deepseek-ai', name, 'cordis.patch.yml'))
  const entries = composeEntries([bundle('dsh-base'), bundle('dsh-web-app'),
    [{ id: 'llm-pi-ai', disabled: false }], loadOverlayPatches('test', overlay)])
  for (const id of ['llm-pi-ai', 'llm-deepseek-account', 'llm-deepseek', 'web-search-deepseek', 'ui-settings-models']) {
    expect(entries.find(row => row.id === id)?.disabled).toBe(true)
  }
  expect(entries.filter(row => row.id === 'dsh-desktop-enterprise' && !row.disabled)).toHaveLength(safe ? 0 : 1)
  expect(entries.some(row => row.id === 'schedule' && !row.disabled)).toBe(!safe)
  expect(entries.some(row => row.name?.includes('ui-model') && !row.disabled)).toBe(true)
})

it('removes desktop-only provider data and keys without rewriting sessions, schedules or shared keys', async () => {
  await write(profile, `- id: llm-pi-ai
  config:
    providers:
      private: { apiKeyEnv: PRIVATE_KEY, baseURL: https://private.invalid }
      shared: { apiKeyEnv: SHARED_KEY }
- id: agent-default-model
  config: { provider: private, model: retired, reasoningEffort: high }
- id: mcp
  config: { auth: SHARED_KEY }
- insert:
    - id: extra
      name: '@deepseek-ai/dsh-llm-pi-ai/provider'
      config: { apiKeyEnv: EXTRA_KEY }
    - id: unrelated
      name: custom
`)
  await write('cordis.patch.yml', '- id: agent-default-model\n  config: { provider: bisheng-enterprise, model: "bisheng:4", reasoningEffort: high }\n')
  await write('settings.yaml.imported', 'llm-pi-ai: { providers: [{ apiKeyEnv: OLD_KEY }] }\ntheme: dark\n')
  await write(credentials, `version: 1
refs: { PRIVATE_KEY: a, SHARED_KEY: b, OTHER_KEY: c, OLD_KEY: d, EXTRA_KEY: e, DEEPSEEK_API_KEY: f }
records:
  llm-pi-ai/private: { kind: api-key, key: x }
  deepseek-account-platform/default: { kind: api-key, key: y }
`)
  await write('sessions', 'untouched')
  await write('schedule.json', 'untouched')
  await prepareEnterpriseModels(home, false)
  expect(parse(await read(profile))).toEqual([
    { id: 'mcp', config: { auth: 'SHARED_KEY' } }, { insert: [{ id: 'unrelated', name: 'custom' }] }
  ])
  expect(parse(await read('settings.yaml.imported'))).toEqual({ theme: 'dark' })
  expect(parse(await read('cordis.patch.yml'))[0].config).toEqual({ provider: 'bisheng-enterprise', model: 'bisheng:4', reasoningEffort: 'high' })
  expect(parse(await read(credentials))).toEqual({ version: 1, refs: { SHARED_KEY: 'b', OTHER_KEY: 'c' },
    records: { 'deepseek-account-platform/default': { kind: 'api-key', key: 'y' } } })
  if (process.platform !== 'win32') expect((await stat(path(credentials))).mode & 0o777).toBe(0o600)
  const before = await stat(path(credentials))
  await prepareEnterpriseModels(home, false)
  expect((await stat(path(credentials))).ino).toBe(before.ino)
  expect(await read('sessions')).toBe('untouched')
  expect(await read('schedule.json')).toBe('untouched')
})

it('removes Messages search including aliases, keeping normal web providers and shared keys', async () => {
  await write(profile, `- id: web-search-deepseek
  config: { apiKeyEnv: LEGACY_SEARCH }
- id: web
  config: { searchProvider: deepseek-official, fetchProvider: http }
- id: web-deepseek-api
  config: { searchApiKeyEnv: DEEPSEEK_API_KEY }
- insert:
    - id: other-search
      name: '@deepseek-ai/dsh-web-search-deepseek'
      config: { apiKeyEnv: SEARCH_ALIAS }
`)
  await write(credentials, 'version: 1\nrefs: { DEEPSEEK_API_KEY: shared, LEGACY_SEARCH: legacy, SEARCH_ALIAS: alias }\n')
  await prepareEnterpriseModels(home, false)
  expect(parse(await read(profile))).toEqual([
    { id: 'web', config: { fetchProvider: 'http' } },
    { id: 'web-deepseek-api', config: { searchApiKeyEnv: 'DEEPSEEK_API_KEY' } }
  ])
  expect(parse(await read(credentials)).refs).toEqual({ DEEPSEEK_API_KEY: 'shared' })
})

it('refuses to touch linked external paths', async () => {
  if (process.platform === 'win32') return
  await symlink(path('profiles/desktop'), path('profiles/web'))
  await expect(prepareEnterpriseModels(home, false)).rejects.toThrow('Linked')
})

it('retains migration inputs on malformed credentials and never reports their contents', async () => {
  const original = '- id: llm-deepseek\n'
  await write(profile, original)
  await write(credentials, 'version: 1\nrefs: [malformed-private-value')
  await expect(prepareEnterpriseModels(home, false)).rejects.toThrow(/^Cannot safely update desktop credentials\.$/)
  expect(await read(profile)).toBe(original)
})

it('handles pre-release flat credentials and skips a damaged obsolete backup', async () => {
  await write('settings.yaml.pre-model-list-backup', 'bad: [')
  await write(credentials, 'DEEPSEEK_API_KEY: obsolete\nOTHER_KEY: retained\n')
  await prepareEnterpriseModels(home, false)
  expect(parse(await read(credentials))).toEqual({ version: 1, refs: { OTHER_KEY: 'retained' } })
  expect(await read('settings.yaml.pre-model-list-backup')).toBe('bad: [')
})

it.skipIf(process.platform === 'win32')('never migrates a linked harness root or a public credentials file', async () => {
  const original = 'version: 1\nrefs: { DEEPSEEK_API_KEY: old, OTHER: keep }\n'
  await write(credentials, original)
  const link = path('linked-home')
  await symlink(home, link)
  await expect(prepareEnterpriseModels(link, false)).rejects.toThrow('Linked')
  expect(await read(credentials)).toBe(original)
  await chmod(path(credentials), 0o644)
  await expect(prepareEnterpriseModels(home, false)).rejects.toThrow('permissions')
  expect(await read(credentials)).toBe(original)
})

it('preserves remaining YAML aliases when their original key or plugin is removed', async () => {
  await write(credentials, 'version: 1\nrefs: { DEEPSEEK_API_KEY: &shared fixture, EXTRA: *shared, OTHER: *shared }\n')
  await write(profile, '- id: llm-pi-ai\n  config: { timeout: &duration 8000 }\n- id: mcp\n  config: { timeout: *duration }\n')
  await prepareEnterpriseModels(home, false)
  expect(parse(await read(credentials)).refs).toEqual({ EXTRA: 'fixture', OTHER: 'fixture' })
  expect(parse(await read(profile))).toEqual([{ id: 'mcp', config: { timeout: 8000 } }])
})

it.each(['search', 'fetch'])('keeps the implicit key of an independently configured %s endpoint', async capability => {
  await write(profile, `- id: web-deepseek-api
  config: { ${capability}BaseURL: https://tools.example.invalid }
- id: llm-deepseek
`)
  await write(credentials, 'version: 1\nrefs: { DEEPSEEK_API_KEY: shared }\n')
  await prepareEnterpriseModels(home, false)
  expect(parse(await read(credentials)).refs.DEEPSEEK_API_KEY).toBe('shared')
})

it.each(['search', 'fetch'])('EM06 preserves the default key for %s API billing without endpoint overrides', async capability => {
  await write(profile, `- id: web
  config: { ${capability}Provider: deepseek-${capability}-api }
- id: web-deepseek-api
  config: { ${capability}Billing: api-key }
- id: llm-deepseek
`)
  await write(credentials, 'version: 1\nrefs: { DEEPSEEK_API_KEY: shared }\n')
  await prepareEnterpriseModels(home, false)
  await prepareEnterpriseModels(home, false)
  expect(parse(await read(credentials)).refs.DEEPSEEK_API_KEY).toBe('shared')
})

it.each(['search', 'fetch'])('EM06 protects selected %s auto billing but cleans account-only keys', async capability => {
  for (const billing of ['auto', undefined, 'account']) {
    await write(profile, `- id: web
  config: { ${capability}Provider: deepseek-${capability}-api }
- id: llm-deepseek
`)
    await write('cordis.patch.yml', billing ? `- id: web-deepseek-api
  config: { ${capability}Billing: ${billing} }
` : '[]')
    await write(credentials, 'version: 1\nrefs: { DEEPSEEK_API_KEY: shared }\n')
    await prepareEnterpriseModels(home, false)
    expect(parse(await read(credentials)).refs.DEEPSEEK_API_KEY).toBe(billing === 'account' ? undefined : 'shared')
  }
})

it('EM06 ignores obsolete billing overrides when identifying active shared credentials', async () => {
  await write(profile, '- id: web\n  config: { fetchProvider: deepseek-fetch-api }\n- id: web-deepseek-api\n  config: { fetchBilling: api-key }\n')
  await write('settings.yaml.imported', 'web-deepseek-api: { fetchBilling: account }\n')
  await write(credentials, 'version: 1\nrefs: { DEEPSEEK_API_KEY: shared }\n')
  await prepareEnterpriseModels(home, false)
  expect(parse(await read(credentials)).refs.DEEPSEEK_API_KEY).toBe('shared')
})
