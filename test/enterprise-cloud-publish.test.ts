import { realpath, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { t as listTar } from 'tar'
import { afterEach, describe, expect, it } from 'vitest'
import { createEnterpriseFetch, type EnterpriseFetch } from '../packages/dsh-desktop-enterprise/desktop/platform-fetch'
import { EnterpriseService, type EnterpriseServiceNote } from '../packages/dsh-desktop-enterprise/desktop/enterprise-service'
import { ENTERPRISE_VAULT_FILENAME, SecureEnterpriseCredentialVault, type SafeStorageCryptoAdapter } from '../packages/dsh-desktop-enterprise/desktop/secure-credential-vault'
import {
  CloudPublishError, inspectCloudProject, packCloudProject, publishStateOf, readPublishProgress, writePublishProgress, type PublishProgress
} from '../packages/dsh-desktop-enterprise/desktop/cloud-publish'
import { createMockEnterpriseServer } from '../scripts/mock-bisheng-enterprise.mjs'
import { startEnterpriseCredentialBroker } from '../packages/dsh-desktop-enterprise/desktop/credential-broker'
import { createWorkbenchCloudTransport } from '../packages/dsh-desktop-enterprise/enterprise-auth.js'

const roots: string[] = []
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

const MANIFEST = `manifest_version: 1
kind: workbench
name: 客户回访台账
slug: customer-visits
runtime: python3.12
port: 8000
workbench:
  package: workbench
  service: service
database:
  tables:
    - name: visits
`

async function project(overrides: { manifest?: string; skipPackage?: boolean; skipService?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'cloud-publish-'))
  roots.push(root)
  await writeFile(join(root, 'bisheng-app.yaml'), overrides.manifest ?? MANIFEST)
  if (!overrides.skipPackage) {
    await mkdir(join(root, 'workbench'))
    await writeFile(join(root, 'workbench', 'package.json'), JSON.stringify({ name: '@acme/customer-visits', version: '0.1.0' }))
    await writeFile(join(root, 'workbench', 'server.js'), 'export function apply() {}\n')
  }
  if (!overrides.skipService) {
    await mkdir(join(root, 'service'))
    await writeFile(join(root, 'service', 'main.py'), 'print("hi")\n')
    await writeFile(join(root, 'service', 'app.db'), 'binary')
    await mkdir(join(root, 'service', '__pycache__'))
    await writeFile(join(root, 'service', '__pycache__', 'x.pyc'), 'x')
  }
  await mkdir(join(root, '.local')); await writeFile(join(root, '.local', 'app.db'), 'local data')
  await mkdir(join(root, '.bisheng')); await writeFile(join(root, '.bisheng', 'desktop-publish.json'), '{}')
  await mkdir(join(root, '.git')); await writeFile(join(root, '.git', 'HEAD'), 'ref')
  await writeFile(join(root, '.env'), 'SECRET=1')
  await writeFile(join(root, 'notes.md'), 'ok')
  return root
}

describe('cloud workbench project inspection and packaging', () => {
  it('reads the confirmation facts from the project and nothing else', async () => {
    const root = await project()
    const summary = await inspectCloudProject(root)
    expect(summary).toMatchObject({
      manifest: { name: '客户回访台账', slug: 'customer-visits', kind: 'workbench', package: 'workbench', service: 'service', runtime: 'python3.12', port: 8000 },
      packageName: '@acme/customer-visits', packageVersion: '0.1.0', serviceFiles: 1, tables: ['visits']
    })
    expect(summary.serviceBytes).toBe('print("hi")\n'.length)
  })

  it('refuses anything that is not a cloud workbench project', async () => {
    await expect(inspectCloudProject('relative/path')).rejects.toMatchObject({ code: 'invalid_path' })
    const plain = await mkdtemp(join(tmpdir(), 'cloud-publish-plain-')); roots.push(plain)
    await expect(inspectCloudProject(plain)).rejects.toMatchObject({ code: 'missing_manifest' })
    await expect(inspectCloudProject(await project({ manifest: MANIFEST.replace('kind: workbench', 'kind: app') }))).rejects.toMatchObject({ code: 'not_workbench' })
    await expect(inspectCloudProject(await project({ manifest: MANIFEST.replace('package: workbench', 'package: ../outside') }))).rejects.toMatchObject({ code: 'invalid_manifest' })
    await expect(inspectCloudProject(await project({ skipService: true }))).rejects.toMatchObject({ code: 'invalid_project' })
    await expect(inspectCloudProject(await project({ skipPackage: true }))).rejects.toMatchObject({ code: 'invalid_project' })
    const escaping = await project()
    await rm(join(escaping, 'service'), { recursive: true })
    await symlink(tmpdir(), join(escaping, 'service'))
    await expect(inspectCloudProject(escaping)).rejects.toMatchObject({ code: 'invalid_project' })
    await expect(inspectCloudProject(await project({ manifest: MANIFEST.replace('slug: customer-visits', 'slug: Bad_Slug') }))).rejects.toMatchObject({ code: 'invalid_manifest' })
  })

  it('packs the manifest, workbench and service without data, secrets, local records or ignored files', async () => {
    const root = await project()
    await writeFile(join(root, '.bishengignore'), 'notes.md\n')
    const summary = await inspectCloudProject(root)
    const archive = join(root, '..', `cloud-publish-test-${Date.now()}.tar.gz`)
    cleanups.push(() => rm(archive, { force: true }))
    const packed = await packCloudProject(summary, archive)
    expect(packed.entries).toEqual(['bisheng-app.yaml', 'service', 'workbench'])
    expect(packed.digest).toMatch(/^[a-f0-9]{64}$/u)
    const names: string[] = []
    await new Promise<void>((resolve, reject) => {
      const parser = listTar({ onReadEntry: entry => { names.push(entry.path) } })
      parser.once('error', reject); parser.once('end', resolve)
      parser.end(gunzipSync(packed.bytes))
    })
    const files = names.map(name => name.replace(/^\.\//u, '').replace(/\/$/u, '')).filter(Boolean)
    expect(files).toEqual(expect.arrayContaining(['bisheng-app.yaml', 'workbench/package.json', 'workbench/server.js', 'service/main.py']))
    for (const forbidden of ['service/app.db', 'service/__pycache__', '.local/app.db', '.bisheng/desktop-publish.json', '.git/HEAD', '.env', 'notes.md']) {
      expect(files.some(file => file === forbidden || file.startsWith(`${forbidden}/`))).toBe(false)
    }
  })

  it('writes and reads the progress file atomically and maps server status to the documented states', async () => {
    const root = await project()
    const progress: PublishProgress = { action: 'publish', state: 'submitted', stage: 'received', approvers: [], server: 'https://e', slug: 'customer-visits', packageVersion: '0.1.0', appId: 'a'.repeat(32), deploymentId: 'b'.repeat(32), application: null, rejectReason: null, failure: null, updatedAt: '2026-11-27T00:00:00.000Z' }
    await writePublishProgress(root, progress)
    expect(JSON.parse(await readFile(join(root, '.bisheng', 'desktop-publish.json'), 'utf8'))).toEqual(progress)
    expect(await readPublishProgress(root)).toEqual(progress)
    expect(await readPublishProgress(join(root, 'workbench'))).toBeNull()
    expect(publishStateOf({ status: 'running', stage: 'received' })).toMatchObject({ state: 'submitted', stage: 'received' })
    expect(publishStateOf({ status: 'running', stage: 'precheck_build' })).toMatchObject({ state: 'checking' })
    expect(publishStateOf({ status: 'waiting_approval', stage: 'approval_created', approval: { status: 'pending', approver_names: ['王五'] } })).toMatchObject({ state: 'waiting_approval', approvers: ['王五'] })
    expect(publishStateOf({ status: 'succeeded', stage: 'online' })).toMatchObject({ state: 'online' })
    expect(publishStateOf({ status: 'succeeded', stage: 'pending_online' })).toMatchObject({ state: 'checking', stage: 'pending_online' })
    expect(publishStateOf({ status: 'failed', stage: 'approval_created', approval: { status: 'rejected', reject_reason: '再改改' } })).toMatchObject({ state: 'rejected', rejectReason: '再改改' })
    expect(publishStateOf({ status: 'failed', stage: 'publishing', failure: { code: 'x' } })).toMatchObject({ state: 'failed', failure: { code: 'x' } })
  })
})

function memorySafeStorage(): SafeStorageCryptoAdapter {
  return { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'keychain', encryptString: plainText => Buffer.from(plainText, 'utf8'), decryptString: encrypted => Buffer.from(encrypted as Buffer).toString('utf8') }
}
async function completeBrowserLogin(origin: string, authorizationUrl: string) {
  const authId = new URL(authorizationUrl).searchParams.get('auth_id')
  const html = await (await fetch(`${origin}/__mock/authorize`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ auth_id: authId ?? '', email: 'alice@demo.bisheng.local', password: 'WorkBuddy123!', decision: 'allow' }) })).text()
  const literal = /location\.replace\((".*?")\)/u.exec(html)?.[1]
  expect(literal).toBeTruthy()
  expect(await fetch(new URL(JSON.parse(literal!))).then(response => response.status)).toBe(200)
}
async function waitFor(check: () => boolean) {
  for (let i = 0; i < 400 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 25))
  expect(check()).toBe(true)
}

interface Platform {
  origin: string
  deploys: Array<{ fields: Record<string, string>; packageBytes: number; authorization: string | null }>
  deployAnswer: () => { status: number; body: unknown }
  statusAnswer: () => unknown
  applyCalls: Array<{ path: string; cookie: string | null; body: unknown }>
  credentialRequests: Array<{ authorization: string | null; body: unknown }>
  market: unknown[]
  pending: boolean
  cloudAllowed: boolean
  contextAnswer: null | (() => Response)
  /** When set, the context answer's body arrives only after this resolves (a slow server). */
  delayBody: null | (() => Promise<void>)
  /** When set, the deploy answer's body arrives only after this resolves. */
  delayDeployBody: null | (() => Promise<void>)
  appDetail: Record<string, unknown> | null
  /** The record's application no longer exists on the platform (deleted). */
  appGone: boolean
  /** A server from before the detail route: plain HTTP 404 without a platform envelope. */
  appDetailPlain404: boolean
  applyStatusCode: number
  instanceStatus: string
}

async function connectedService() {
  const mock = createMockEnterpriseServer({ port: 0 })
  const origin = await mock.listen()
  cleanups.push(() => mock.close())
  const app = 'a'.repeat(32), deployment = 'b'.repeat(32), version = 'c'.repeat(32)
  const platform: Platform = {
    origin, deploys: [], applyCalls: [], credentialRequests: [], market: [], pending: false, cloudAllowed: false, contextAnswer: null, delayBody: null, delayDeployBody: null, appDetail: null, appGone: false, appDetailPlain404: false, applyStatusCode: 200, instanceStatus: 'pending',
    deployAnswer: () => ({ status: 200, body: { status_code: 200, status_message: 'SUCCESS', data: { app_id: app, deployment_id: deployment, version_id: version } } }),
    statusAnswer: () => ({ status_code: 200, data: { deployment_id: deployment, app_id: app, version_id: version, stage: 'approval_created', status: 'waiting_approval', approval: { status: 'pending', approver_names: ['王五'] }, entry_url: `${origin}/apps/customer-visits/` } })
  }
  const fetchImpl: EnterpriseFetch = createEnterpriseFetch(async (input, init) => {
    const url = new URL(input)
    const headers = new Headers(init?.headers)
    if (url.pathname === '/api/v1/dsh/web-session') return Response.json({ cookie: 'web-session-cookie-' + 'x'.repeat(24), cookie_name: 'bs_session', expires_in: 300 })
    if (url.pathname === '/api/v1/dev-toolkit/cloud-workbench-guide.md') return new Response('# 「云端工作台」规范\n\n版本：2026-11-27（v1）\n\n正文', { headers: { 'content-type': 'text/markdown; charset=utf-8' } })
    if (url.pathname === '/api/v1/dsh/apps/dev-credential') {
      platform.credentialRequests.push({ authorization: headers.get('authorization'), body: JSON.parse(init?.body as string) })
      return Response.json({ status_code: 200, data: { credential_id: 'c1', token: 'bs-dev-secret', expires_at: 'later', access_token: 'obo-token', capability_ref: 'dev:visits', env: { OPENAI_API_KEY: 'bs-dev-secret', BISHENG_PLATFORM_API_BASE: origin }, declaration: { models: ['Qwen'], knowledge: [] } } })
    }
    if (url.pathname === `/api/v1/dsh/apps/${'f'.repeat(32)}` && init?.method === 'GET') return Response.json({ status_code: 200, data: { app_id: 'f'.repeat(32), slug: 'customer-visits', kind: 'workbench', state: 'online', current_version_id: 'g'.repeat(32), pending_version_id: null } })
    if (url.pathname === `/api/v1/dsh/apps/${app}` && init?.method === 'GET') {
      platform.applyCalls.push({ path: url.pathname, cookie: null, body: undefined })
      if (platform.appGone) return Response.json({ status_code: 16101, status_message: 'Application not found' }, { status: 404 })
      if (platform.appDetailPlain404) return new Response('not found', { status: 404 })
      return platform.appDetail ? Response.json({ status_code: 200, data: platform.appDetail }) : Response.json({ status_code: 500, status_message: 'temporarily unavailable' }, { status: 503 })
    }
    if (url.pathname === '/api/v1/dsh/workbench-cloud/context') {
      platform.applyCalls.push({ path: url.pathname, cookie: headers.get('cookie'), body: undefined })
      if (platform.contextAnswer) return platform.contextAnswer()
      if (platform.delayBody) {
        const gate = platform.delayBody()
        const payload = JSON.stringify({ runtime_enabled: true, administrator: false, cloud_allowed: true, can_apply: false, pending_application: null })
        // Like a real fetch, the body read fails once the request's signal aborts.
        const stream = new ReadableStream({
          async start(controller) {
            const abort = () => controller.error(new DOMException('The operation was aborted.', 'AbortError'))
            if (init?.signal?.aborted) return abort()
            init?.signal?.addEventListener('abort', abort, { once: true })
            await gate
            if (!init?.signal?.aborted) { controller.enqueue(new TextEncoder().encode(payload)); controller.close() }
          }
        })
        return new Response(stream, { headers: { 'content-type': 'application/json' } })
      }
      return Response.json({ runtime_enabled: true, administrator: false, cloud_allowed: platform.cloudAllowed, can_apply: !platform.cloudAllowed, pending_application: null })
    }
    if (url.pathname === '/api/v1/dsh/market/workbenches') return Response.json({ status_code: 200, status_message: 'SUCCESS', data: { data: platform.market, total: platform.market.length } })
    if (url.pathname === '/api/v1/dsh/apps/deploy') {
      const form = init?.body as FormData
      const fields: Record<string, string> = {}
      let packageBytes = 0
      for (const [key, value] of form.entries()) { if (value instanceof Blob) packageBytes = value.size; else fields[key] = String(value) }
      platform.deploys.push({ fields, packageBytes, authorization: headers.get('authorization') })
      const answer = platform.deployAnswer()
      if (platform.delayDeployBody) {
        const gate = platform.delayDeployBody()
        const stream = new ReadableStream({
          async start(controller) {
            const abort = () => controller.error(new DOMException('The operation was aborted.', 'AbortError'))
            if (init?.signal?.aborted) return abort()
            init?.signal?.addEventListener('abort', abort, { once: true })
            await gate
            if (!init?.signal?.aborted) { controller.enqueue(new TextEncoder().encode(JSON.stringify(answer.body))); controller.close() }
          }
        })
        return new Response(stream, { status: answer.status, headers: { 'content-type': 'application/json' } })
      }
      return Response.json(answer.body, { status: answer.status })
    }
    if (url.pathname === `/api/v1/dsh/apps/${app}/deployments/${deployment}`) return Response.json(platform.statusAnswer())
    if (/^\/api\/v1\/approval\/instances\/\d+$/u.test(url.pathname)) {
      platform.applyCalls.push({ path: url.pathname, cookie: headers.get('cookie'), body: undefined })
      return Response.json({ status_code: 200, data: { id: 52, status: platform.instanceStatus, current_approver_names: '王五', tasks: platform.instanceStatus === 'rejected' ? [{ status: 'rejected', comment: '先不开' }] : [] } })
    }
    if (url.pathname.startsWith('/api/v1/approval/menu-access/')) {
      platform.applyCalls.push({ path: url.pathname + url.search, cookie: headers.get('cookie'), body: init?.body ? JSON.parse(init.body as string) : undefined })
      if (url.pathname.endsWith('/pending-check')) return Response.json({ status_code: 200, data: { has_pending: platform.pending, instance_id: platform.pending ? 51 : null, status: platform.pending ? 'pending' : null } })
      if (platform.applyStatusCode !== 200) return Response.json({ status_code: platform.applyStatusCode, status_message: 'disabled', data: null })
      return Response.json({ status_code: 200, data: { instance_id: 52, approver_names: ['王五'] } })
    }
    return fetch(input, init)
  })
  const directory = await mkdtemp(join(tmpdir(), 'cloud-publish-service-')); roots.push(directory)
  const entries: EnterpriseServiceNote[] = []
  const service = new EnterpriseService({ vault: new SecureEnterpriseCredentialVault(join(directory, ENTERPRISE_VAULT_FILENAME), memorySafeStorage()), fetchImpl, allowInsecureLoopback: true, note: entry => { entries.push(entry) } })
  await service.restore()
  cleanups.push(() => service.stop())
  await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
  await waitFor(() => service.snapshot().connected)
  const connectionKey = service.snapshot().connectionKey!
  return { service, platform, entries, connectionKey, ids: { app, deployment, version }, call: (body: Record<string, unknown>) => service.cloudPublish({ connectionKey, ...body }) }
}

describe('cloud workbench publishing through the enterprise service', () => {
  it('publishes as the employee, records the receipt and the first status in the progress file', async () => {
    const { platform, call, ids, entries } = await connectedService()
    const root = await project()
    const result = await call({ action: 'publish', path: root, notes: '首次发布' }) as Record<string, unknown>
    expect(result).toMatchObject({ state: 'waiting_approval', appId: ids.app, deploymentId: ids.deployment, versionId: ids.version, approvers: ['王五'], slug: 'customer-visits', packageVersion: '0.1.0' })
    expect(platform.deploys).toHaveLength(1)
    expect(platform.deploys[0]!.authorization).toMatch(/^Bearer .+/u)
    expect(platform.deploys[0]!.fields).toEqual({ release_notes: '首次发布' })
    expect(platform.deploys[0]!.packageBytes).toBeGreaterThan(100)
    const saved = await readPublishProgress(root)
    expect(saved).toMatchObject({ action: 'publish', state: 'waiting_approval', stage: 'approval_created', approvers: ['王五'], server: platform.origin, appId: ids.app, deploymentId: ids.deployment })
    expect(entries.map(entry => entry.event)).toContain('cloud_publish_submitted')
    // A second publish of the same project updates the known app. The base is what the platform says
    // is online: nothing while the first version still waits for approval (its deployment's version
    // never went online), that version once it did.
    platform.appDetail = { app_id: ids.app, slug: 'customer-visits', kind: 'workbench', state: 'draft', current_version_id: null }
    await call({ action: 'publish', path: root })
    expect(platform.deploys[1]!.fields).toEqual({ app_id: ids.app })
    platform.appDetail = { app_id: ids.app, slug: 'customer-visits', kind: 'workbench', state: 'online', current_version_id: ids.version }
    await call({ action: 'publish', path: root })
    expect(platform.deploys[2]!.fields).toEqual({ app_id: ids.app, base_version_id: ids.version })
    // The base once declared is the content's base from then on (remembered in the record): with the platform's own
    // record unavailable and nothing saying the platform moved, the next release repeats it; it is never dropped for a failed deployment.
    platform.appDetail = null
    platform.statusAnswer = () => ({ status_code: 200, data: { deployment_id: ids.deployment, app_id: ids.app, version_id: ids.version, stage: 'precheck_build', status: 'failed', failure: { code: 16125, message: 'Insufficient runtime capacity' } } })
    await call({ action: 'publish', path: root })
    expect(platform.deploys[3]!.fields).toEqual({ app_id: ids.app, base_version_id: ids.version })
    platform.statusAnswer = () => ({ status_code: 200, data: { deployment_id: ids.deployment, app_id: ids.app, version_id: ids.version, stage: 'online', status: 'succeeded', entry_url: `${platform.origin}/apps/customer-visits/` } })
    await call({ action: 'publish', path: root })
    expect(platform.deploys[4]!.fields).toEqual({ app_id: ids.app, base_version_id: ids.version })
    // The recorded application was deleted on the platform (business code 16101): the record is stale, published as a new application.
    platform.appGone = true
    await call({ action: 'publish', path: root })
    expect(platform.deploys[5]!.fields).toEqual({})
    expect(entries.some(entry => entry.event === 'cloud_publish_record_stale' && entry.code === '16101')).toBe(true)
    platform.appGone = false
    // A plain HTTP 404 is a server without the detail route, not a deleted application: the app_id is kept and the fallbacks decide.
    platform.appDetail = null; platform.appDetailPlain404 = true
    platform.statusAnswer = () => ({ status_code: 200, data: { deployment_id: ids.deployment, app_id: ids.app, version_id: ids.version, stage: 'online', status: 'succeeded' } })
    await call({ action: 'publish', path: root })
    expect(platform.deploys[6]!.fields).toEqual({ app_id: ids.app, base_version_id: ids.version })
    platform.appDetailPlain404 = false
  })

  it('sends the version its content is based on as the base, follows its own releases, and stops (with a way out) when the platform moved', async () => {
    const { platform, call, ids } = await connectedService()
    const root = await project()
    const r = (n: number) => `r${n}`.padEnd(32, String(n % 10))
    let next = 0
    const deployed: string[] = []
    // Each submission is a new version; its deployment waits for approval.
    platform.deployAnswer = () => { const version = r(++next); deployed.push(version); return { status: 200, body: { status_code: 200, status_message: 'SUCCESS', data: { app_id: ids.app, deployment_id: ids.deployment, version_id: version } } } }
    platform.statusAnswer = () => ({ status_code: 200, data: { deployment_id: ids.deployment, app_id: ids.app, version_id: deployed.at(-1), stage: 'approval_created', status: 'waiting_approval', approval: { status: 'pending', approver_names: ['王五'] } } })
    const online = (version: string | null) => { platform.appDetail = { app_id: ids.app, slug: 'customer-visits', kind: 'workbench', state: version ? 'online' : 'draft', current_version_id: version } }
    const last = () => platform.deploys.at(-1)!.fields

    // First release: a new application, no base.
    await call({ action: 'publish', path: root })
    expect(last()).toEqual({})
    // It went online (nobody asked for status): the next release is based on it — our own release is never a "newer version".
    online(r(1))
    await call({ action: 'publish', path: root })
    expect(last()).toEqual({ app_id: ids.app, base_version_id: r(1) })
    online(r(2))
    await call({ action: 'publish', path: root })
    expect(last()).toEqual({ app_id: ids.app, base_version_id: r(2) })
    // A trial in between, and a failed attempt, keep the project's identity and base.
    await writePublishProgress(root, { action: 'try', state: 'installed', stage: null, approvers: [], server: platform.origin, slug: 'customer-visits', packageVersion: '1.0.0', application: 'applied', rejectReason: null, failure: null, updatedAt: 'now' })
    expect(await readPublishProgress(root)).toMatchObject({ action: 'try', appId: ids.app, baseVersionId: r(2), versionId: r(3) })
    const keep = platform.deployAnswer
    platform.deployAnswer = () => ({ status: 400, body: { status_code: 16201, status_message: 'Package invalid' } })
    expect(await call({ action: 'publish', path: root })).toMatchObject({ state: 'failed' })
    expect(await readPublishProgress(root)).toMatchObject({ appId: ids.app, baseVersionId: r(2) })
    platform.deployAnswer = keep

    // Someone else's release is online now: nothing is uploaded, the base is not swapped, the answer says what to do.
    const colleague = 'v9'.padEnd(32, '9')
    online(colleague)
    const uploads = platform.deploys.length
    expect(await call({ action: 'publish', path: root })).toMatchObject({ state: 'version_conflict', localBase: r(2), platformCurrent: colleague, message: expect.stringContaining('rebase') })
    expect(platform.deploys.length).toBe(uploads)
    expect(await readPublishProgress(root)).toMatchObject({ state: 'version_conflict', appId: ids.app, baseVersionId: r(2), conflictVersionId: colleague })
    // The detail route missing (plain 404) and the catalog saying the same: still a conflict, still no upload.
    platform.appDetail = null; platform.appDetailPlain404 = true
    platform.market = [{ id: 'w1', package_name: '@acme/customer-visits', display_name: '客户回访台账', source: 'cloud', disabled: false, publisher_user_id: 'x', current_version: { id: 'm'.repeat(32), version: '1.0.0' }, cloud: { app_id: ids.app, slug: 'customer-visits', state: 'online', current_version_id: colleague } }]
    expect(await call({ action: 'publish', path: root })).toMatchObject({ state: 'version_conflict', platformCurrent: colleague })
    expect(platform.deploys.length).toBe(uploads)
    platform.appDetailPlain404 = false; platform.market = []
    // "On top of the online version" only works for the version the conflict showed: a newer one meanwhile is another conflict.
    const newer = 'va'.padEnd(32, 'a')
    online(newer)
    expect(await call({ action: 'publish', path: root, rebaseOnline: true })).toMatchObject({ state: 'version_conflict', platformCurrent: newer })
    expect(platform.deploys.length).toBe(uploads)
    expect(await readPublishProgress(root)).toMatchObject({ conflictVersionId: newer })
    // The way out: the employee merged that version and says so — published on top of it.
    await call({ action: 'publish', path: root, rebaseOnline: true })
    expect(last()).toEqual({ app_id: ids.app, base_version_id: newer })
    expect(await readPublishProgress(root)).toMatchObject({ baseVersionId: newer })
    // Nothing online any more (taken offline): not a conflict, and no base, as the platform expects.
    online(null)
    await call({ action: 'publish', path: root })
    expect(last()).toEqual({ app_id: ids.app })
    // The server's own check (16102) reads the same way. Our previous release is still waiting for approval here,
    // so the record keeps tracking it (state and deployment unchanged) instead of being replaced by the conflict.
    const inFlight = await readPublishProgress(root)
    expect(inFlight).toMatchObject({ state: 'waiting_approval' })
    platform.deployAnswer = () => ({ status: 400, body: { status_code: 16102, status_message: 'The published version changed. Fetch source again and merge your changes.' } })
    expect(await call({ action: 'publish', path: root })).toMatchObject({ state: 'version_conflict' })
    expect(await readPublishProgress(root)).toMatchObject({ state: 'waiting_approval', deploymentId: inFlight!.deploymentId, appId: ids.app })
    // The online version cannot be determined: "on top of the online version" is refused, nothing recorded or uploaded.
    platform.appDetail = null; platform.appDetailPlain404 = true
    await writePublishProgress(root, { ...(await readPublishProgress(root))!, state: 'failed', deploymentId: undefined as unknown as string })
    const before = platform.deploys.length
    expect(await call({ action: 'publish', path: root, rebaseOnline: true })).toMatchObject({ state: 'failed', reason: 'version_unknown' })
    expect(platform.deploys.length).toBe(before)
    platform.appDetailPlain404 = false
  })

  it('treats the first release as based on nothing, so a colleague\'s later release is still a conflict', async () => {
    const { platform, call, ids } = await connectedService()
    const root = await project()
    await call({ action: 'publish', path: root })
    expect(await readPublishProgress(root)).toMatchObject({ appId: ids.app, baseVersionId: '' })
    platform.appDetail = { app_id: ids.app, slug: 'customer-visits', kind: 'workbench', state: 'online', current_version_id: 'vc'.padEnd(32, 'c').replace(/^vc/u, 'dd') }
    await writePublishProgress(root, { ...(await readPublishProgress(root))!, state: 'failed' })
    expect(await call({ action: 'publish', path: root })).toMatchObject({ state: 'version_conflict', localBase: null })
    // The record of another server is not carried into this one.
    await writePublishProgress(root, { action: 'try', state: 'installed', stage: null, approvers: [], server: 'https://other.example', slug: 'customer-visits', packageVersion: '1.0.0', application: 'applied', rejectReason: null, failure: null, updatedAt: 'now' })
    expect(await readPublishProgress(root)).not.toHaveProperty('appId')
    // A record from another server is not used to publish here either: this is a new application on this server.
    await writePublishProgress(root, { action: 'publish', state: 'failed', stage: null, approvers: [], server: 'https://other.example', slug: 'customer-visits', packageVersion: '1.0.0', appId: 'e'.repeat(32), deploymentId: 'd'.repeat(32), baseVersionId: 'b'.repeat(32), application: null, rejectReason: null, failure: null, updatedAt: 'now' })
    platform.appDetail = null
    await call({ action: 'publish', path: root })
    expect(platform.deploys.at(-1)!.fields).toEqual({})
  })

  it('submits a project without a local record as an update of the employee\'s own application, never of a colleague\'s', async () => {
    const { platform, call, service, entries, ids } = await connectedService()
    const me = service.snapshot().user?.id
    const cloudRow = (publisher: unknown) => ({ id: 'w1', package_name: '@acme/customer-visits', display_name: '客户回访台账', source: 'cloud', disabled: false, publisher_user_id: publisher,
      current_version: { id: 'm'.repeat(32), version: '1.0.0' }, cloud: { app_id: 'f'.repeat(32), slug: 'customer-visits', state: 'online', current_version_id: 'e'.repeat(32) } })
    platform.market = [cloudRow(me)]
    const root = await project()
    expect(await call({ action: 'inspect', path: root })).toMatchObject({ existing: { appId: 'f'.repeat(32), currentVersionId: 'e'.repeat(32), packageVersion: '1.0.0', mine: true } })
    await call({ action: 'publish', path: root })
    expect(platform.deploys.at(-1)!.fields).toEqual({ app_id: 'f'.repeat(32), base_version_id: 'e'.repeat(32) })
    // A failed attempt leaves the record with the application but no deployment: the platform's own record of the
    // application says what is online (the catalog only stands in when that record is unavailable).
    platform.market = [cloudRow(me)]
    platform.deployAnswer = () => ({ status: 400, body: { status_code: 16102, status_message: 'The published version changed. Fetch source again and merge your changes.' } })
    const again = await project()
    await writePublishProgress(again, { action: 'publish', state: 'failed', stage: null, approvers: [], server: platform.origin, slug: 'customer-visits', packageVersion: '0.1.0', packageName: '@acme/customer-visits', appId: 'f'.repeat(32), application: null, rejectReason: null, failure: { code: '16102', message: 'x' }, updatedAt: 'then' })
    await call({ action: 'publish', path: again })
    expect(platform.deploys.at(-1)!.fields).toEqual({ app_id: 'f'.repeat(32), base_version_id: 'g'.repeat(32) })
    // Not in the catalog (registration failed or never happened): the platform's own answer is the base.
    platform.market = []
    const unlisted = await project()
    await writePublishProgress(unlisted, { action: 'publish', state: 'failed', stage: null, approvers: [], server: platform.origin, slug: 'customer-visits', packageVersion: '0.1.0', packageName: '@acme/customer-visits', appId: 'f'.repeat(32), application: null, rejectReason: null, failure: { code: '16102', message: 'x' }, updatedAt: 'then' })
    await call({ action: 'publish', path: unlisted })
    expect(platform.deploys.at(-1)!.fields).toEqual({ app_id: 'f'.repeat(32), base_version_id: 'g'.repeat(32) })
    platform.deployAnswer = () => ({ status: 200, body: { status_code: 200, status_message: 'SUCCESS', data: { app_id: ids.app, deployment_id: ids.deployment, version_id: ids.version } } })
    // A draft whose first attempt failed (no online version): addressed by id, without a base.
    platform.market = [{ ...cloudRow(me), cloud: { app_id: 'f'.repeat(32), slug: 'customer-visits', state: 'draft', current_version_id: null } }]
    const retry = await project()
    await call({ action: 'publish', path: retry })
    expect(platform.deploys.at(-1)!.fields).toEqual({ app_id: 'f'.repeat(32) })
    platform.market = [cloudRow(me)]
    // Once recorded, the project's own record wins over the catalog.
    expect(await call({ action: 'inspect', path: root })).toMatchObject({ existing: null })
    // A colleague's application under the same slug: reported, but never addressed.
    platform.market = [cloudRow('someone-else')]
    const other = await project()
    expect(await call({ action: 'inspect', path: other })).toMatchObject({ existing: { appId: 'f'.repeat(32), mine: false } })
    await call({ action: 'publish', path: other })
    expect(platform.deploys.at(-1)!.fields).toEqual({})
    // No catalog at all: still publishes, as a new application.
    platform.market = []
    const third = await project()
    expect(await call({ action: 'inspect', path: third })).toMatchObject({ existing: null })
  })

  it('turns the missing-permission refusal into need_permission and other refusals into failed, both recorded', async () => {
    const { platform, call } = await connectedService()
    const root = await project()
    platform.deployAnswer = () => ({ status: 400, body: { status_code: 16234, status_message: 'Publishing a cloud workbench requires the permission' } })
    expect(await call({ action: 'publish', path: root })).toMatchObject({ state: 'need_permission', menuKey: 'plugin_workbench_cloud' })
    expect(await readPublishProgress(root)).toMatchObject({ state: 'need_permission' })
    platform.deployAnswer = () => ({ status: 400, body: { status_code: 16202, status_message: 'kind_mismatch' } })
    expect(await call({ action: 'publish', path: root })).toMatchObject({ state: 'failed', reason: '16202', message: 'kind_mismatch' })
    expect(await readPublishProgress(root)).toMatchObject({ state: 'failed', failure: { code: '16202' } })
  })

  it('reports status from the progress file plus the server, and reads the guide with its version', async () => {
    const { platform, call, ids } = await connectedService()
    const root = await project()
    expect(await call({ action: 'status', path: root })).toMatchObject({ state: 'none', slug: 'customer-visits' })
    await call({ action: 'publish', path: root })
    platform.statusAnswer = () => ({ status_code: 200, data: { deployment_id: ids.deployment, app_id: ids.app, version_id: ids.version, stage: 'online', status: 'succeeded', approval: { status: 'approved', approver_names: ['王五'] }, entry_url: 'https://e/apps/customer-visits/' } })
    expect(await call({ action: 'status', path: root })).toMatchObject({ state: 'online', stage: 'online', entryUrl: 'https://e/apps/customer-visits/' })
    expect(await readPublishProgress(root)).toMatchObject({ state: 'online' })
    const guide = await call({ action: 'guide' }) as Record<string, unknown>
    expect(guide).toMatchObject({ version: '2026-11-27（v1）', url: `${platform.origin}/api/v1/dev-toolkit/cloud-workbench-guide.md` })
    expect(String(guide.markdown)).toContain('正文')
  })

  it('applies for the cloud menu with the web session, once, and reports the role setting honestly', async () => {
    const { platform, call, service } = await connectedService()
    const root = await project()
    expect(await call({ action: 'apply', path: root, reason: '做共享台账' })).toMatchObject({ state: 'pending', instanceId: 52, approvers: ['王五'], menuKey: 'plugin_workbench_cloud' })
    expect(platform.applyCalls.map(entry => entry.path)).toEqual(['/api/v1/dsh/workbench-cloud/context', '/api/v1/approval/menu-access/pending-check?menu_key=plugin_workbench_cloud', '/api/v1/approval/menu-access/apply'])
    expect(platform.applyCalls[0]!.cookie).toBeNull()
    expect(platform.applyCalls[2]!.cookie).toBe('bs_session=web-session-cookie-' + 'x'.repeat(24))
    expect(platform.applyCalls[2]!.body).toEqual({ menu_key: 'plugin_workbench_cloud', menu_name: '插件和工作台 → 使用云端服务', reason: '做共享台账' })
    expect(await readPublishProgress(root)).toMatchObject({ action: 'apply', state: 'pending', approvers: ['王五'], instanceId: 52 })
    // Status for an application reads the approval instance with the web session and records the outcome.
    const events: Array<{ path: string; state: string }> = []
    const off = service.onCloudPublish(event => { events.push({ path: event.path, state: event.progress.state }) })
    expect(await call({ action: 'status', path: root })).toMatchObject({ action: 'apply', state: 'pending' })
    platform.instanceStatus = 'approved'
    expect(await call({ action: 'status', path: root })).toMatchObject({ action: 'apply', state: 'approved' })
    expect(platform.applyCalls.filter(entry => entry.path === '/api/v1/approval/instances/52').every(entry => entry.cookie?.startsWith('bs_session='))).toBe(true)
    platform.instanceStatus = 'rejected'
    expect(await call({ action: 'status', path: root })).toMatchObject({ action: 'apply', state: 'rejected', rejectReason: '先不开' })
    expect(events.map(event => event.state)).toEqual(['approved', 'rejected'])
    off()
    platform.pending = true
    expect(await call({ action: 'apply' })).toMatchObject({ state: 'already_pending', instanceId: 51 })
    platform.pending = false; platform.applyStatusCode = 18111
    expect(await call({ action: 'apply' })).toMatchObject({ state: 'not_allowed', code: 18111, reason: expect.stringContaining('显示未授权菜单'), fix: expect.stringContaining('系统 → 角色') })
    platform.applyStatusCode = 18106
    expect(await call({ action: 'apply' })).toMatchObject({ state: 'scenario_off', code: 18106, reason: expect.stringContaining('审批场景'), fix: expect.stringContaining('menu_access_request') })
    // A role that already grants the menu: no application is sent at all, and the Agent hears "publish directly".
    platform.cloudAllowed = true
    const before = platform.applyCalls.length
    expect(await call({ action: 'apply', path: root })).toMatchObject({ state: 'already_granted', administrator: false, reason: expect.stringContaining('直接发布'), menuKey: 'plugin_workbench_cloud' })
    expect(platform.applyCalls.slice(before).map(entry => entry.path)).toEqual(['/api/v1/dsh/workbench-cloud/context'])
    expect(await readPublishProgress(root)).toMatchObject({ action: 'apply', state: 'already_granted' })
  })

  it('treats the permission pre-check as best effort with a noted reason, but never swallows a cancelled request', async () => {
    const { platform, call, entries, service } = await connectedService()
    const skipped = () => entries.filter(entry => entry.event === 'cloud_context_precheck_skipped')
    // A server from before the route: the application itself decides, nothing to note.
    platform.contextAnswer = () => new Response('not found', { status: 404 })
    expect(await call({ action: 'apply' })).toMatchObject({ state: 'pending', instanceId: 52 })
    expect(skipped()).toEqual([])
    // Other failures fall through too, each with the sanitized reason recorded.
    platform.contextAnswer = () => Response.json({ error: 'boom' }, { status: 500 })
    expect(await call({ action: 'apply' })).toMatchObject({ state: 'pending' })
    platform.contextAnswer = () => Response.json({ runtime_enabled: 'yes' })
    expect(await call({ action: 'apply' })).toMatchObject({ state: 'pending' })
    platform.contextAnswer = () => { throw new TypeError('fetch failed') }
    expect(await call({ action: 'apply' })).toMatchObject({ state: 'pending' })
    expect(skipped().map(entry => [entry.status, entry.code])).toEqual([[500, undefined], [200, 'invalid_context'], [undefined, 'request_failed']])
    // A cancelled request is the caller's decision and surfaces as such.
    const controller = new AbortController()
    platform.contextAnswer = () => { controller.abort(); throw new DOMException('aborted', 'AbortError') }
    await expect(service.cloudPublish({ connectionKey: service.snapshot().connectionKey!, action: 'apply' }, controller.signal)).rejects.toThrow(/aborted/u)
    expect(platform.applyCalls.filter(entry => entry.path.startsWith('/api/v1/approval/menu-access/apply')).length).toBe(4)
  })

  it('never decides on a response whose body arrived after the account changed or the request was cancelled', async () => {
    const { platform, service, call } = await connectedService()
    const root = await project()
    // The account changes while the context body is still in flight: the (now stale) "already granted" answer is dropped.
    let release = () => {}
    platform.delayBody = () => new Promise<void>(resolve => { release = resolve })
    const inFlight = call({ action: 'apply', path: root })
    await waitFor(() => platform.applyCalls.some(entry => entry.path === '/api/v1/dsh/workbench-cloud/context'))
    await service.logout()
    release()
    await expect(inFlight).rejects.toThrow('Enterprise account changed.')
    expect(platform.applyCalls.filter(entry => entry.path.startsWith('/api/v1/approval/')).length).toBe(0)
    await expect(readPublishProgress(root)).resolves.toBeNull()
    // Cancelled while the body is in flight: the cancellation surfaces, nothing continues.
    const controller = new AbortController()
    const reconnected = await connectedService()
    reconnected.platform.delayBody = () => new Promise<void>(() => {})
    const cancelled = reconnected.service.cloudPublish({ connectionKey: reconnected.service.snapshot().connectionKey!, action: 'apply', path: root }, controller.signal)
    await waitFor(() => reconnected.platform.applyCalls.some(entry => entry.path === '/api/v1/dsh/workbench-cloud/context'))
    controller.abort()
    await expect(cancelled).rejects.toThrow()
    expect(reconnected.platform.applyCalls.filter(entry => entry.path.startsWith('/api/v1/approval/')).length).toBe(0)
    // The deploy answer too: a publish cancelled while the (accepted) answer's body is still arriving is not recorded as failed.
    const third = await connectedService()
    const target = await project()
    third.platform.delayDeployBody = () => new Promise<void>(() => {})
    const aborter = new AbortController()
    const publishing = third.service.cloudPublish({ connectionKey: third.service.snapshot().connectionKey!, action: 'publish', path: target }, aborter.signal)
    await waitFor(() => third.platform.deploys.length === 1)
    aborter.abort()
    await expect(publishing).rejects.toThrow()
    await expect(readPublishProgress(target)).resolves.toBeNull()
    // HTTP 200 with a `null` body: no usable receipt. Reported as such, and the earlier record (with its deployment id) is kept.
    const fourth = await connectedService()
    const kept = await project()
    await fourth.call({ action: 'publish', path: kept })
    const before = await readPublishProgress(kept)
    expect(before).toMatchObject({ state: 'waiting_approval', appId: fourth.ids.app, deploymentId: fourth.ids.deployment })
    fourth.platform.deployAnswer = () => ({ status: 200, body: null as unknown as Record<string, unknown> })
    await expect(fourth.call({ action: 'publish', path: kept })).rejects.toMatchObject({ code: 'invalid_response' })
    expect(await readPublishProgress(kept)).toEqual(before)
    // A gateway's error page (no platform verdict) and a verdict without a receipt are the same: nothing known, nothing recorded.
    fourth.platform.deployAnswer = () => ({ status: 502, body: '<html>Bad Gateway</html>' as unknown as Record<string, unknown> })
    await expect(fourth.call({ action: 'publish', path: kept })).rejects.toMatchObject({ code: 'invalid_response' })
    fourth.platform.deployAnswer = () => ({ status: 200, body: { status_code: 200, data: null } })
    await expect(fourth.call({ action: 'publish', path: kept })).rejects.toMatchObject({ code: 'invalid_response' })
    // The status code is named, and a 5xx with a platform error body counts as unknown too.
    await expect(fourth.call({ action: 'publish', path: kept })).rejects.toThrow('HTTP 200')
    fourth.platform.deployAnswer = () => ({ status: 500, body: { error: { code: 'internal', message: 'boom' } } })
    await expect(fourth.call({ action: 'publish', path: kept })).rejects.toMatchObject({ code: 'invalid_response', message: expect.stringContaining('HTTP 500: boom') })
    expect(await readPublishProgress(kept)).toEqual(before)
    // A real refusal (platform verdict) is still recorded as failed.
    fourth.platform.deployAnswer = () => ({ status: 400, body: { status_code: 16201, status_message: 'Package invalid' } })
    expect(await fourth.call({ action: 'publish', path: kept })).toMatchObject({ state: 'failed', reason: '16201' })
  })

  it('rejects malformed requests, stale accounts and non-project paths without touching the server', async () => {
    const { platform, call, service } = await connectedService()
    await expect(call({ action: 'deploy' })).rejects.toBeInstanceOf(CloudPublishError)
    await expect(call({ action: 'publish', path: tmpdir() })).rejects.toMatchObject({ code: 'missing_manifest' })
    await expect(service.cloudPublish({ connectionKey: 'd'.repeat(16), action: 'guide' })).rejects.toMatchObject({ code: 'session_changed', status: 409 })
    expect(platform.deploys).toHaveLength(0)
  })
})

const TRIAL_SERVICE = `
const http = require('node:http')
http.createServer((request, response) => {
  if (request.url === '/') { response.writeHead(200); response.end('ok'); return }
  let body = ''
  request.on('data', chunk => { body += chunk })
  request.on('end', () => { response.writeHead(200, { 'content-type': 'application/json', 'x-bisheng-access-level': request.headers['x-bisheng-access-level'] || '' }); response.end(JSON.stringify({ url: request.url, body, headers: request.headers, key: process.env.OPENAI_API_KEY })) })
}).listen(Number(process.env.PORT), '127.0.0.1')
`

describe('local trial through the enterprise service and the cloud channel', () => {
  it('issues a development credential, starts the service, packs the package and forwards channel calls with identity headers', async () => {
    const { service, platform, call, connectionKey } = await connectedService()
    const root = await project({ manifest: MANIFEST.replace('runtime: python3.12', 'runtime: node20').replace('port: 8000\n', '') + 'capabilities:\n  models:\n    - name: Qwen\n' })
    await rm(join(root, 'service', 'main.py'))
    await writeFile(join(root, 'service', 'server.js'), TRIAL_SERVICE)
    const started = await call({ action: 'try', path: root }) as Record<string, unknown>
    try {
      expect(started).toMatchObject({ state: 'started', packageName: '@acme/customer-visits', version: '0.1.0' })
      expect(String(started.spec)).toMatch(/workbench\.tgz$/u)
      expect(platform.credentialRequests).toHaveLength(1)
      expect(platform.credentialRequests[0]!.body).toEqual({ slug: 'customer-visits', capabilities: { models: [{ name: 'Qwen' }] } })
      expect(platform.credentialRequests[0]!.authorization).toMatch(/^Bearer /u)
      expect(await call({ action: 'tryInstalled', path: root, application: 'applied' })).toMatchObject({ action: 'try', state: 'installed', application: 'applied', localUrl: started.localUrl })
      expect(await readPublishProgress(root)).toMatchObject({ action: 'try', state: 'installed' })
      expect((await call({ action: 'inspect', path: root }) as Record<string, unknown>).localTrial).toMatchObject({ packageName: '@acme/customer-visits' })
      // The channel now reaches the local service as the employee, no enterprise slug lookup involved.
      const broker = await startEnterpriseCredentialBroker(service, { allowInsecureLoopback: true })
      cleanups.push(() => broker.stop())
      const transport = createWorkbenchCloudTransport(broker.url, broker.capability)
      const response = await transport.request({ packageName: '@acme/customer-visits', connectionKey }, '/api/visits?x=1', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'hi' })
      expect(response.status).toBe(200)
      expect(response.headers.get('x-bisheng-access-level')).toBe('owner')
      const echo = await response.json() as { url: string; body: string; headers: Record<string, string>; key: string }
      expect(echo).toMatchObject({ url: '/api/visits?x=1', body: 'hi', key: 'bs-dev-secret' })
      expect(echo.headers).toMatchObject({ 'x-bisheng-subject-kind': 'human', 'x-bisheng-access-level': 'owner', 'x-bisheng-app-id': 'dev:customer-visits', 'x-bisheng-access-token': 'obo-token' })
      expect(echo.headers['x-bisheng-user-id']).toBeTruthy()
      expect(echo.headers.authorization).toBeUndefined()
      await expect(transport.request({ packageName: '@acme/customer-visits', connectionKey }, '/../escape')).rejects.toMatchObject({ errorCode: 'invalid_request' })
      const ticket = String(started.ticket)
      expect(await call({ action: 'claimTry', ticket })).toMatchObject({ packageName: '@acme/customer-visits', spec: started.spec })
      await expect(call({ action: 'claimTry', ticket })).rejects.toMatchObject({ code: 'invalid_ticket' })
      // What a restarted Harness asks for: the trials this Desktop still runs.
      const trials = (await call({ action: 'trials' }) as { trials: Array<Record<string, unknown>> }).trials
      expect(trials).toHaveLength(1)
      expect(trials[0]).toMatchObject({ packageName: '@acme/customer-visits', slug: 'customer-visits', localUrl: started.localUrl })
      expect(await realpath(String(trials[0]?.projectPath))).toBe(await realpath(root))
    } finally {
      expect(await call({ action: 'stopTry', path: root })).toMatchObject({ state: 'stopped', wasRunning: true })
      expect(await call({ action: 'trials' })).toEqual({ trials: [] })
      await rm(String(started.spec), { force: true }).catch(() => undefined)
    }
  })

  it('records a service that cannot start as a failed trial', async () => {
    const { call } = await connectedService()
    const root = await project({ manifest: MANIFEST.replace('runtime: python3.12', 'runtime: node20').replace('port: 8000\n', '') })
    await rm(join(root, 'service', 'main.py'))
    await writeFile(join(root, 'service', 'Procfile'), 'web: node nope.js\n')
    await writeFile(join(root, 'service', 'nope.js'), 'process.exit(2)\n')
    const result = await call({ action: 'try', path: root }) as Record<string, unknown>
    expect(result).toMatchObject({ state: 'failed', reason: 'service_exited' })
    expect(String(result.logs)).toContain('.local')
    expect(await readPublishProgress(root)).toMatchObject({ action: 'try', state: 'failed' })
  })
})
