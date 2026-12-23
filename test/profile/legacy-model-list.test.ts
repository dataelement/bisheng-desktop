import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { parseDocument } from 'yaml'
import ts from 'typescript'
import { restoreLegacyModelLists } from '../../src/main/profile/legacy-model-list'

const homes: string[] = []
afterEach(async () => {
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })))
})

const SECRET = 'sk-test-secret-value'
const CREDENTIALS = `version: 1\nrefs:\n  OOO_API_KEY: ${SECRET}\n`

const LEGACY = `locale:
  preference: zh
llm-deepseek:
  apiKey: ${SECRET}
  models:
    - id: deepseek-chat
      name: DeepSeek Chat
      contextWindow: 128000
      maxTokens: 8192
      inputModalities: [text]
      imageDetail: high
      imageMaxBytes: 1048576
    - id: ""
    - id: deepseek-chat
      name: duplicate
llm-pi-ai:
  providers:
    - provider: ooo
      displayName: ooo
      baseURL: https://example.com/v1
      api: openai-completions
      apiKeyEnv: OOO_API_KEY
      apiKey: ${SECRET}
      maxRetries: 2
      maxRetryDelayMs: 1000
      imageTargetBytes: 32
      models:
        - id: my-model
          name: My Model
          inputModalities: [text, image]
          imageDetail: low
    - provider: ""
      baseURL: https://skip.example/v1
      models:
        - id: skipped-model
    - provider: blank-url
      baseURL: ""
      models:
        - id: also-skipped
`

it('writes saved model ids into the desktop profile and drops fields the new schema rejects', async () => {
  const home = await makeHome()
  await writeFile(join(home, 'settings.yaml'), LEGACY)
  await writeFile(join(home, '.credentials.yaml'), CREDENTIALS)
  await mkdir(join(home, 'profiles', 'desktop'), { recursive: true })
  const other = '- id: other\n  disabled: !!js process.platform === "win32"\n  config:\n    keep: true\n'
  await writeFile(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), other)
  const notes: string[] = []
  expect(await restoreLegacyModelLists(home, line => notes.push(line))).toBe('restored')

  const patch = await readFile(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')
  expect(patch).toContain('disabled: !!js process.platform === "win32"')
  expect(patch).not.toContain(SECRET)
  expect(patch).not.toContain('imageDetail')
  expect(patch).not.toContain('imageMaxBytes')
  expect(patch).not.toContain('maxRetries')
  expect(patch).not.toContain('imageTargetBytes')
  expect(patch).not.toContain('skipped-model')
  expect(patch.match(/id: llm-deepseek/g)).toHaveLength(1)
  expect(patch.match(/id: llm-pi-ai/g)).toHaveLength(1)

  const models = readModels(patch, 'llm-deepseek')
  expect(models).toEqual([{
    id: 'deepseek-chat',
    name: 'DeepSeek Chat',
    contextWindow: 128000,
    maxTokens: 8192,
    inputModalities: ['text']
  }])
  const providers = readProviders(patch)
  expect(providers.ooo).toEqual({
    displayName: 'ooo',
    baseURL: 'https://example.com/v1',
    api: 'openai-completions',
    apiKeyEnv: 'OOO_API_KEY',
    models: [{ id: 'my-model', name: 'My Model', inputModalities: ['text', 'image'] }]
  })
  expect(providers['blank-url']).toBeUndefined()
  expect(await readFile(join(home, '.credentials.yaml'), 'utf8')).toBe(CREDENTIALS)
  expect(await readFile(join(home, 'settings.yaml.pre-model-list-backup'), 'utf8')).toBe(LEGACY)
  const remaining = await readFile(join(home, 'settings.yaml'), 'utf8')
  expect(remaining).toContain('preference: zh')
  expect(remaining).not.toContain('llm-deepseek')
  expect(remaining).toContain('llm-pi-ai')
  expect(remaining).toContain('skipped-model')
  expect(notes).toEqual(['[model-list] restored llm-deepseek', '[model-list] restored llm-pi-ai'])

  const saved = patch.replace('deepseek-chat', 'removed-by-user').replace('my-model', 'removed-provider-model')
  await writeFile(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), saved)
  expect(await restoreLegacyModelLists(home)).toBe('unchanged')
  expect(await readFile(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')).toBe(saved)
})

it('restores an already renamed settings file without inventing an omitted model list', async () => {
  const home = await makeHome()
  const imported = `llm-pi-ai:
  providers:
    custom:
      displayName: custom
      baseURL: https://gateway.example/v1
      api: openai-completions
llm-deepseek:
  baseURL: https://api.deepseek.com/anthropic
`
  await writeFile(join(home, 'settings.yaml.imported'), imported)
  expect(await restoreLegacyModelLists(home)).toBe('restored')
  const patch = await readFile(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')
  expect(patch).not.toContain('llm-deepseek')
  expect(patch).not.toContain('models:')
  expect(readProviders(patch).custom).toEqual({
    displayName: 'custom',
    baseURL: 'https://gateway.example/v1',
    api: 'openai-completions'
  })
  expect(await readFile(join(home, 'settings.yaml.imported'), 'utf8')).toBe(imported)
  await writeFile(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), '[]\n')
  expect(await restoreLegacyModelLists(home)).toBe('unchanged')
  expect(await readFile(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')).toBe('[]\n')
})

it('does not replace model lists already saved in the desktop profile', async () => {
  const home = await makeHome()
  await writeFile(join(home, 'settings.yaml'), 'llm-deepseek:\n  models:\n    - id: from-legacy\n')
  const existing = `- id: llm-deepseek
  name: "@deepseek-ai/dsh-llm-deepseek-api-key"
  config:
    models:
      - id: from-desktop
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      ooo:
        models:
          - id: desktop-custom
`
  await mkdir(join(home, 'profiles', 'desktop'), { recursive: true })
  await writeFile(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), existing)
  await writeFile(join(home, 'settings.yaml'), `${await readFile(join(home, 'settings.yaml'), 'utf8')}llm-pi-ai:\n  providers:\n    ooo:\n      baseURL: https://legacy.example/v1\n      models:\n        - id: legacy-custom\n    extra:\n      baseURL: https://extra.example/v1\n      models:\n        - id: extra-model\n`)
  expect(await restoreLegacyModelLists(home)).toBe('restored')
  const patch = await readFile(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')
  expect(readModels(patch, 'llm-deepseek')).toEqual([{ id: 'from-desktop' }])
  const providers = readProviders(patch)
  expect(providers.ooo).toEqual({ models: [{ id: 'desktop-custom' }] })
  expect(providers.extra).toEqual({
    baseURL: 'https://extra.example/v1',
    models: [{ id: 'extra-model' }]
  })
  expect(patch.match(/id: llm-deepseek/g)).toHaveLength(1)
})

it('leaves an unreadable profile patch and the credentials file unchanged', async () => {
  const home = await makeHome()
  await writeFile(join(home, 'settings.yaml'), 'llm-deepseek:\n  models:\n    - id: deepseek-chat\n')
  await writeFile(join(home, '.credentials.yaml'), CREDENTIALS)
  await mkdir(join(home, 'profiles', 'desktop'), { recursive: true })
  await writeFile(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), 'keep: true\n')
  expect(await restoreLegacyModelLists(home)).toBe('skipped')
  expect(await readFile(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')).toBe('keep: true\n')
  expect(await readFile(join(home, 'settings.yaml'), 'utf8')).toContain('deepseek-chat')
  expect(await readFile(join(home, '.credentials.yaml'), 'utf8')).toBe(CREDENTIALS)
  expect(await restoreLegacyModelLists(home)).toBe('skipped')
})

it('restores model lists only on a normal launch after the profile copy', async () => {
  const source = await readFile(join(import.meta.dirname, '../../src/main/shell/app.ts'), 'utf8')
  const tree = ts.createSourceFile('app.ts', source, ts.ScriptTarget.Latest, true)
  const calls = new Map<string, ts.CallExpression>()
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)
      && ['migrateWebProfile', 'restoreLegacyModelLists'].includes(node.expression.text)) {
      if (calls.has(node.expression.text)) throw new Error('Expected one startup call to ' + node.expression.text)
      calls.set(node.expression.text, node)
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  const migrate = calls.get('migrateWebProfile')
  const restore = calls.get('restoreLegacyModelLists')
  if (!migrate || !restore) throw new Error('Expected profile copy and legacy model restoration')
  expect(restore.getStart(tree)).toBeGreaterThan(migrate.getStart(tree))
  let normalLaunch: ts.IfStatement | undefined
  for (let owner: ts.Node | undefined = restore.parent; owner; owner = owner.parent) {
    if (ts.isIfStatement(owner) && owner.expression.getText(tree) === '!safeMode') { normalLaunch = owner; break }
  }
  expect(normalLaunch).toBeDefined()
  for (const node of [migrate, restore]) {
    expect(ts.isArrowFunction(node.parent)).toBe(true)
    const tracked = node.parent.parent
    if (!ts.isCallExpression(tracked)) throw new Error('Expected tracked startup stage')
    expect(tracked.expression.getText(tree)).toBe('runStartupDataStep')
  }
})

async function makeHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'dsh-model-list-'))
  homes.push(home)
  return home
}

function readModels(patch: string, id: string): unknown {
  const config = entryConfig(patch, id)
  return isRecord(config) ? config.models : undefined
}

function readProviders(patch: string): Record<string, unknown> {
  const config = entryConfig(patch, 'llm-pi-ai')
  return isRecord(config) && isRecord(config.providers) ? config.providers : {}
}

function entryConfig(patch: string, id: string): unknown {
  const document = parseDocument(patch)
  const data = document.toJS()
  if (!Array.isArray(data)) return undefined
  const entry = data.find(item => isRecord(item) && item.id === id)
  return isRecord(entry) ? entry.config : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
