import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { expect, it, vi } from 'vitest'
import { DesktopHostProcess } from '../src/main/shell/backend/host-process'
import { writeDesktopProductPatch } from '../src/main/shell/product-patch'
import { prepareEnterpriseModels } from '../packages/dsh-desktop-enterprise/desktop/enterprise-model-policy'
import { COMPUTER_USE_OFF_PATCH } from './host/pin-computer-use-off'
import { ensureHostBundle, hostBundle } from './host/host-bundle-helper'
import { projectRoot } from './patch-path'

// Synthetic profile plugin, only in this test's disposable Host. Use the public Session and
// Schedule services to persist an old selection, then observe real timer deliveries after restart.
const probe = `
import { existsSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
export const inject = ['schedule', 'sessionController']
export function apply(ctx) {
  const dir = process.env.DSH_HOME
  const log = item => appendFileSync(join(dir, 'probe.jsonl'), JSON.stringify(item) + '\\n')
  ctx.on('session/event', (session, event) => {
    if (['turn/start','model/selection','request/header','assistant/message','assistant/attempt','turn/end'].includes(event.type))
      log({ session: session.header.id, type: event.type, data: event.data })
  })
  const start = async () => {
    if (process.env.FIXTURE_STAGE === 'seed') {
      const { sessionId } = await ctx.sessionController.create({ sessionId: 'session-scheduled-test' })
      const { agent } = await ctx.sessionController.resolveAgent(sessionId)
      agent.model.select({ provider: 'legacy-private', model: 'retired' })
      const task = process.env.FIXTURE_SINGLE ? undefined : await ctx.schedule.create({
        title: 'Recurring report', prompt: 'scheduled-report-975',
        timing: { kind: 'every', every_seconds: 60 }, target: { kind: 'session', sessionId }
      })
      const once = await ctx.schedule.create({ title: 'One-shot', prompt: 'one-shot-814',
        timing: { kind: 'after', after_seconds: 14 }, target: { kind: 'session', sessionId } })
      log({ type: 'seed', task, once })
    }
    let previous
    const poll = async () => {
      const { items } = await ctx.schedule.list()
      const state = JSON.stringify(items)
      if (state !== previous) log({ type: 'tasks', items })
      previous = state
    }
    await poll()
    const timer = setInterval(() => poll().catch(() => {}), 250)
    ctx.effect(() => () => clearInterval(timer))
  }
  const check = setInterval(() => {
    if (!existsSync(join(dir, process.env.FIXTURE_STAGE + '.ready'))) return
    clearInterval(check)
    start().catch(error => log({ type: 'failure', error: String(error) }))
  }, 50)
  ctx.effect(() => () => clearInterval(check))
}
`
const model = id => ({ id: 'bisheng:' + id, display_name: 'Fixture ' + id,
  capabilities: { streaming: true, tools: true, reasoning_content: false } })
const catalog = { phase: 'connected', connected: true, base: 'https://example.invalid', user: { id: 'fixture' },
  tenant: { id: 'fixture-co' }, connectionKey: 'fixture', revision: 1, modelsAvailable: true,
  audit_context: { fields: ['conversation_id', 'request_kind'] },
  models: [model(12), model(7)], defaultModelSupported: true, defaultModel: {
    personal: { mode: 'model', model_id: 12, unavailable: false },
    tenant: { model_id: 7, visible: true }, effective: { source: 'personal', model_id: 12 }
  } }

it.each(['empty', 'switched'])('EM04/05 resumes a personal-model schedule on the original company default (%s)', async scenario => {
  await ensureHostBundle()
  const home = await mkdtemp(join(tmpdir(), 'enterprise-schedule-'))
  const directory = join(home, 'profiles/desktop')
  const plugin = join(directory, 'node_modules/schedule-probe')
  const single = scenario === 'switched'
  let snapshot = catalog
  const requests = []
  const retiredCalls = []
  const broker = createServer(async (request, response) => {
    if (request.url?.startsWith('/retired')) {
      retiredCalls.push(request.url)
      response.writeHead(410).end()
    } else if (request.url === '/v1/chat') {
      let text = ''
      for await (const part of request) text += part
      const { request: body, connectionKey } = JSON.parse(text)
      body.testConnection = connectionKey
      requests.push(body)
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const chunk = { id: 'fixture', object: 'chat.completion.chunk', model: body.model,
        choices: [{ index: 0, delta: { role: 'assistant', content: 'schedule-finished' }, finish_reason: 'stop' }] }
      response.end('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n')
    } else {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify(snapshot))
    }
  })
  await new Promise(resolve => broker.listen(0, '127.0.0.1', resolve))
  const events = async () => {
    const text = await readFile(join(home, 'probe.jsonl'), 'utf8').catch(() => '')
    return text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  }
  let host
  let output = ''
  const boot = async stage => {
    const metadata = createRequire(import.meta.url)('../package.json')
    const patch = await writeDesktopProductPatch(home, 'desktop', metadata)
    if (stage !== 'seed') await prepareEnterpriseModels(home, false)
    host = new DesktopHostProcess({
      node: process.execPath, entry: hostBundle, runtimeDir: projectRoot,
      projectDir: directory, dshHome: home, profile: 'desktop', environment: {
        HOME: home, FIXTURE_STAGE: stage, ...(single ? { FIXTURE_SINGLE: '1' } : {}), DSH_DESKTOP_PATCH_FILE: patch,
        DSH_DESKTOP_ENTERPRISE_BROKER_URL: 'http://127.0.0.1:' + broker.address().port,
        DSH_DESKTOP_ENTERPRISE_BROKER_CAPABILITY: 'fixture-capability'
      }, onOutput: (_source, chunk) => { output = (output + chunk).slice(-4000) }
    })
    const ready = await host.start()
    expect(ready.enabledPlugins).toContain('include:schedule-probe')
    expect(ready.enabledPlugins.includes('include:llm-pi-ai')).toBe(stage === 'seed')
    await writeFile(join(home, stage + '.ready'), '')
  }
  try {
    await mkdir(plugin, { recursive: true })
    await writeFile(join(plugin, 'package.json'), JSON.stringify({ name: 'schedule-probe', version: '1.0.0', type: 'module', main: './index.js' }))
    await writeFile(join(plugin, 'index.js'), probe)
    await writeFile(join(directory, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop', private: true, dependencies: { 'schedule-probe': '1.0.0' },
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } }
    }))
    await writeFile(join(directory, 'cordis.yml'), '[]\n')
    await writeFile(join(home, '.credentials.yaml'), 'version: 1\nrefs: { FIXTURE_OLD_KEY: dummy-test-only }\n', { mode: 0o600 })
    await writeFile(join(directory, 'cordis.patch.yml'), COMPUTER_USE_OFF_PATCH +
      `- id: llm-pi-ai
  config:
    providers:
      legacy-private:
        api: openai-completions
        apiKeyEnv: FIXTURE_OLD_KEY
        baseURL: http://127.0.0.1:${broker.address().port}/retired
        models:
          - { id: retired, contextWindow: 8192, maxTokens: 1024 }
` +
      '- insert:\n    - id: schedule-probe\n      name: schedule-probe\n- id: agent-default-model\n  config: { provider: legacy-private, model: retired }\n')
    await boot('seed')
    const { task, once } = await vi.waitFor(async () => {
      const seed = (await events()).find(row => row.type === 'seed')
      expect(seed).toBeDefined()
      return seed
    }, { timeout: 4500 })
    await host.stop()
    expect(requests).toHaveLength(0)
    expect((await events()).filter(row => row.type === 'model/selection').at(-1).data)
      .toEqual({ provider: 'legacy-private', model: 'retired' })
    // A due reminder must remain pending while the company has no available model.
    snapshot = single
      ? { ...catalog, revision: 2, tenant: { id: 'other' }, connectionKey: 'other' }
      : { ...catalog, revision: 2, modelsAvailable: false, models: [] }
    await boot(scenario)
    await new Promise(resolve => setTimeout(resolve, Math.max(0, Date.parse(once.scheduledAt) - Date.now()) + 1500))
    const paused = await events()
    const pending = paused.filter(row => row.type === 'tasks').at(-1).items.find(item => item.id === once.id)
    expect(pending.status).toBe('active')
    expect(pending.lastDelivery).toBeUndefined()
    expect(paused.some(row => row.type === 'turn/start')).toBe(false)
    expect(requests).toHaveLength(0)
    // No restart, task edit or second due timer. The regular catalog poll must
    // reactivate the overdue reminder before the 60-second recurring task.
    snapshot = { ...catalog, revision: 3 }
    expect(await readFile(join(home, '.credentials.yaml'), 'utf8')).not.toContain('FIXTURE_OLD_KEY')
    expect(await readFile(join(directory, 'cordis.patch.yml'), 'utf8')).not.toContain('legacy-private')
    const completed = async count => vi.waitFor(async () => {
      const rows = await events()
      const turns = rows.filter(row => row.type === 'turn/end')
      expect(turns).toHaveLength(count)
      const replies = rows.filter(row => row.type === 'assistant/message')
      expect(replies).toHaveLength(count)
      for (const reply of replies) {
        expect(reply.session).toBe(once.target.sessionId)
        expect(reply.data.message.content).toContainEqual({ type: 'text', text: 'schedule-finished' })
        expect(reply.data.message.source.model).toBe('bisheng:7')
      }
      expect(turns.every(row => row.data.reason.kind === 'completed')).toBe(true)
      const items = rows.filter(row => row.type === 'tasks').at(-1).items
      expect(items.find(item => item.title === 'One-shot').status).toBe('ended')
      if (single) return
      const current = items.find(item => item.id === task.id)
      expect(current.target).toEqual(task.target)
      expect(current.status).toBe('active')
      expect(current.everySeconds).toBe(60)
      const due = Date.parse(task.scheduledAt) + (count - 1) * 60000
      expect(Date.parse(current.scheduledAt)).toBe(due)
      if (count > 1) {
        expect(current.lastDelivery.targetSessionId).toBe(task.target.sessionId)
        expect(Date.parse(current.lastDelivery.scheduledAt)).toBe(due - 60000)
      }
      return current
    }, { timeout: count === 1 ? 39000 : 70000, interval: 400 })
    await completed(1)
    expect(JSON.stringify(requests[0].messages)).toContain('one-shot-814')
    expect(requests[0].testConnection).toBe(catalog.connectionKey)
    if (single) {
      expect((await events()).filter(row => row.type === 'tasks').at(-1).items).toHaveLength(1)
      expect(requests).toHaveLength(1)
      expect(retiredCalls).toHaveLength(0)
      return
    }
    const first = await completed(2)
    await host.stop()
    await boot('restarted')
    const second = await completed(3)
    expect(second.lastDelivery.messageId).not.toBe(first.lastDelivery.messageId)
    expect(requests.map(item => item.model)).toEqual(['bisheng:7', 'bisheng:7', 'bisheng:7'])
    for (const body of requests) {
      expect(body.audit_context).toMatchObject({ conversation_id: task.target.sessionId, request_kind: 'chat' })
    }
    for (const body of requests.slice(1)) {
      // Harness appends system reminders after the new instruction. Exclude preceding turns
      // so a reminder merely present in history cannot satisfy the next delivery check.
      const lastReply = body.messages.findLastIndex(message => message.role === 'assistant')
      const newInput = body.messages.slice(lastReply + 1)
      expect(newInput.some(message => message.role === 'user' && JSON.stringify(message.content).includes('scheduled-report-975'))).toBe(true)
    }
    expect(retiredCalls).toEqual([])
    const rows = await events()
    const afterSeed = rows.slice(rows.findIndex(row => row.type === 'seed') + 1)
    expect(afterSeed.filter(row => row.type === 'model/selection').map(row => row.data))
      .toEqual([{ provider: 'bisheng-enterprise', model: 'bisheng:7' }])
    expect(rows.filter(row => row.type === 'assistant/attempt')).toEqual([])
    console.info('Synthetic schedule', { models: requests.map(item => item.model), retiredCalls: retiredCalls.length,
      first: first.lastDelivery.deliveredAt, second: second.lastDelivery.deliveredAt, next: second.scheduledAt })
  } catch (error) {
    console.error(output, (await events()).map(row => [row.type, row.error, row.data?.provider, row.data?.model, row.data?.reason]), requests.map(body => body.model))
    throw error
  } finally {
    await host?.stop()
    broker.closeAllConnections()
    broker.close()
    await rm(home, { recursive: true, force: true })
  }
}, 190000)
