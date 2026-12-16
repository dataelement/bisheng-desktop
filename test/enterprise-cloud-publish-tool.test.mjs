import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CONFIRMATION_WAIT_MS, confirmationMode, confirmationWaitMs, installDevelopmentPackage, publishConfirmation, readDecision, registerCloudPublishTool, TOOL_NAME, tryConfirmation } from '../packages/dsh-desktop-enterprise/cloud-publish-tools.js'
import { isDevPackage, registerDevPackage } from '../packages/dsh-desktop-enterprise/workbench-cloud.js'

const roots = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

const summary = { server: 'https://bisheng.example.com', project: { path: '/p', manifest: { name: '客户回访台账', slug: 'customer-visits', kind: 'workbench', package: 'workbench', service: 'service', runtime: 'python3.12', port: 8000 }, packageName: '@acme/customer-visits', packageVersion: '0.1.0', serviceFiles: 3, serviceBytes: 2048, tables: ['visits'] } }

function fixture({ mode = 'workspace-write', connected = true, answer, request, installResult, catalog, installEnterprise, askTimed } = {}) {
  let tool
  const ask = vi.fn(async () => answer ?? { answers: [{ id: 'publish', selected: ['发布（推荐）'] }, { id: 'try', selected: ['试用（推荐）'] }] })
  const calls = []
  const requestMock = vi.fn(async body => {
    calls.push(body)
    if (request) return request(body)
    if (body.action === 'inspect') return summary
    if (body.action === 'try') return { state: 'started', packageName: '@acme/customer-visits', version: '0.1.0', spec: '/tmp/dev.tgz', projectPath: body.path, localUrl: 'http://127.0.0.1:8000', logs: '/p/.local/logs/service.log', ticket: 't' }
    if (body.action === 'tryInstalled') return { action: 'try', state: 'installed', updatedAt: 'now' }
    return { state: 'ok', action: body.action }
  })
  const pluginManager = { installBundle: vi.fn(async () => installResult ?? { application: 'applied', bundle: '@acme/customer-visits', stage: 'enable' }), cancelInstall: vi.fn(async () => {}) }
  const workspaceRoot = roots[roots.length - 1]
  const enterpriseWorkbenchPackages = { open: vi.fn() }
  const scoped = { tools: { register: value => { tool = value } }, sandboxPolicy: { resolve: () => ({ mode, workspaceRoot }) }, userQuestions: askTimed ? { ask, askTimed } : { ask }, pluginManager, enterpriseWorkbenchPackages }
  const installEnterpriseMock = installEnterprise ?? vi.fn(async (_manager, _packages, id) => ({ status: 200, body: { application: 'restart-required', restartRequired: true, install: { id } } }))
  registerCloudPublishTool({ inject: (_names, callback) => callback(scoped) }, { request: requestMock, account: { state: () => connected ? { connected: true, connectionKey: 'k'.repeat(16) } : { connected: false } }, market: () => ({ catalog: async () => ({ data: catalog ?? [{ id: 'e'.repeat(32), packageName: '@acme/customer-visits', currentVersion: { version: '0.1.0' } }] }) }), installEnterprise: installEnterpriseMock })
  const exec = { signal: new AbortController().signal, callId: 'call-1', agent: { id: 'agent', session: {} } }
  return { tool, ask, askTimed, calls, exec, requestMock, pluginManager, installEnterpriseMock, enterpriseWorkbenchPackages }
}
async function workspace() { const root = await mkdtemp(join(tmpdir(), 'cloud-tool-')); roots.push(root); return root }

describe('bisheng_cloud_workbench tool', () => {
  it('builds the confirmation cards from the project facts and reads decisions strictly', () => {
    const card = publishConfirmation(summary, summary.server, ' 首次发布 ')
    expect(card).toMatchObject({ id: 'publish', header: 'BISHENG 客户端确认 · 发布到企业', question: '把「客户回访台账」发布到企业？' })
    expect(card.detail).toContain('@acme/customer-visits v0.1.0')
    expect(card.detail).toContain('3 个文件，2.0 KB')
    expect(card.detail).toContain('发布到：https://bisheng.example.com')
    const update = publishConfirmation({ ...summary, existing: { mine: true, packageVersion: '1.0.0', appId: 'a'.repeat(32) } }, summary.server, '')
    expect(update.detail).toContain('- 更新：企业里已有这个工作台（线上 v1.0.0），这次作为新版本提交')
    const taken = publishConfirmation({ ...summary, existing: { mine: false, publisherUserId: 9 } }, summary.server, '')
    expect(taken.detail).toContain('- 注意：标识 customer-visits 已被同事的工作台占用，平台会拒绝')
    expect(card.detail).not.toContain('更新：')
    expect(card.detail).toContain('发布说明：首次发布')
    expect(card.options.map(option => option.label)).toEqual(['发布（推荐）', '取消'])
    expect(readDecision({ answers: [{ id: 'publish', selected: ['发布（推荐）'] }] }, 'publish', '发布（推荐）')).toEqual({ approved: true })
    expect(readDecision({ answers: [{ id: 'publish', selected: ['取消'] }] }, 'publish', '发布（推荐）')).toEqual({ approved: false })
    // The employee's own words never count as approval, even next to the approving option.
    expect(readDecision({ answers: [{ id: 'publish', selected: ['发布（推荐）'], custom: '先等等' }] }, 'publish', '发布（推荐）')).toEqual({ approved: false, userNote: '先等等' })
    expect(readDecision({ answers: [] }, 'publish', '发布（推荐）')).toEqual({ approved: false, unanswered: true })
    expect(readDecision(undefined, 'publish', '发布（推荐）')).toEqual({ approved: false, unanswered: true })
  })

  it('publishes only after the card is approved, with facts from inspect and the model note as text', async () => {
    const root = await workspace()
    const { tool, ask, calls, exec } = fixture()
    expect(tool.name).toBe(TOOL_NAME)
    const result = await tool.execute({ action: 'publish', path: root, notes: '首次发布' }, exec)
    expect(result).toEqual({ state: 'ok', action: 'publish' })
    expect(calls.map(call => call.action)).toEqual(['inspect', 'publish'])
    expect(calls[1]).toMatchObject({ path: await realpath(root), notes: '首次发布', connectionKey: 'k'.repeat(16) })
    expect(ask).toHaveBeenCalledOnce()
    const request = ask.mock.calls[0][0]
    expect(request.questions[0].question).toBe('把「客户回访台账」发布到企业？')
    expect(request.questions[0].detail).toContain('首次发布')
    expect(request.wait).toEqual({ callId: 'call-1' })
    expect(request.agent).toBe(exec.agent)
  })

  it('treats cancel, skip and a written opinion as not publishing and hands the opinion back', async () => {
    const root = await workspace()
    // rebase_online: only passed on after the card says so; the card and the request both carry it.
    const rebased = fixture()
    await rebased.tool.execute({ action: 'publish', path: root, rebase_online: true }, rebased.exec)
    expect(rebased.ask.mock.calls[0][0].questions[0].detail).toContain('以企业里当前的线上版本为基准')
    expect(rebased.calls.find(call => call.action === 'publish')).toMatchObject({ rebaseOnline: true })
    const plain = fixture()
    await plain.tool.execute({ action: 'publish', path: root }, plain.exec)
    expect(plain.ask.mock.calls[0][0].questions[0].detail).not.toContain('基准')
    expect(plain.calls.find(call => call.action === 'publish')).not.toHaveProperty('rebaseOnline')
    const { tool, calls, exec } = fixture({ answer: { answers: [{ id: 'publish', selected: [], custom: '下周再发' }] } })
    expect(await tool.execute({ action: 'publish', path: root }, exec)).toEqual({ state: 'cancelled', userNote: '下周再发' })
    // The card expired without an answer (the employee never clicked): not a cancellation, and nothing was submitted.
    const expired = fixture({ answer: { answers: [] } })
    expect(await expired.tool.execute({ action: 'publish', path: root }, expired.exec)).toMatchObject({ state: 'unanswered', message: expect.stringContaining('BISHENG 客户端确认') })
    expect(expired.calls.map(call => call.action)).toEqual(['inspect'])
    expect(await expired.tool.execute({ action: 'try', path: root }, expired.exec)).toMatchObject({ state: 'unanswered' })
    // What the Harness really does when the card's countdown ends: ask() rejects with ASK_TIMED_OUT. Same answer, nothing submitted.
    const timedOut = fixture()
    timedOut.ask.mockRejectedValue(Object.assign(new Error('ask_user_question timed out before the user answered'), { code: 'ASK_TIMED_OUT' }))
    expect(await timedOut.tool.execute({ action: 'publish', path: root }, timedOut.exec)).toMatchObject({ state: 'unanswered' })
    expect(await timedOut.tool.execute({ action: 'try', path: root }, timedOut.exec)).toMatchObject({ state: 'unanswered' })
    expect(timedOut.calls.map(call => call.action)).toEqual(['inspect', 'inspect'])
    // The host's timed API (what a locked Harness really provides): the card gets a countdown, and its expiry settles as
    // { pending: true } — the unanswered case — while an answer inside the window is used as is. Nothing is submitted on pending.
    const timed = fixture({ askTimed: vi.fn(async () => ({ pending: true, callId: 'call-1' })) })
    expect(await timed.tool.execute({ action: 'publish', path: root }, timed.exec)).toMatchObject({ state: 'unanswered' })
    expect(await timed.tool.execute({ action: 'try', path: root }, timed.exec)).toMatchObject({ state: 'unanswered' })
    expect(timed.ask).not.toHaveBeenCalled()
    expect(timed.calls.map(call => call.action)).toEqual(['inspect', 'inspect'])
    const [timedRequest, timedCallId, timedWindow] = timed.askTimed.mock.calls[0]
    expect(timedRequest.wait).toEqual({ callId: 'call-1', timed: true }); expect(timedCallId).toBe('call-1')
    expect(timedWindow).toBe(CONFIRMATION_WAIT_MS); expect(timedWindow).toBeLessThan(30 * 60 * 1000)
    // The window setting: any positive finite value (rounded down, at least 1 s, at most 15 min); anything else is the 15-minute default.
    expect(confirmationWaitMs(undefined)).toBe(15 * 60 * 1000); expect(confirmationWaitMs('abc')).toBe(15 * 60 * 1000); expect(confirmationWaitMs('-5')).toBe(15 * 60 * 1000)
    expect(confirmationWaitMs('0.5')).toBe(1_000); expect(confirmationWaitMs('1.5')).toBe(1_000); expect(confirmationWaitMs('120000.7')).toBe(120_000)
    expect(confirmationWaitMs('Infinity')).toBe(15 * 60 * 1000); expect(confirmationWaitMs('99999999999')).toBe(15 * 60 * 1000)
    // The card is gone once it expired: the message asks to have it raised again, not to click it.
    expect((await timed.tool.execute({ action: 'publish', path: root }, timed.exec)).message).toContain('卡片已过期')
    const answered = fixture({ askTimed: vi.fn(async () => ({ answers: [{ id: 'publish', selected: ['发布（推荐）'] }] })) })
    expect(await answered.tool.execute({ action: 'publish', path: root }, answered.exec)).toEqual({ state: 'ok', action: 'publish' })
    const declinedTimed = fixture({ askTimed: vi.fn(async () => ({ answers: [{ id: 'publish', selected: ['取消'] }] })) })
    expect(await declinedTimed.tool.execute({ action: 'publish', path: root }, declinedTimed.exec)).toEqual({ state: 'cancelled' })
    // The tool call itself cancelled or timed out (ASK_ABORTED): that is not "unanswered", it surfaces as the error it is.
    const aborted = fixture()
    aborted.ask.mockRejectedValue(Object.assign(new Error('ask_user_question was aborted before the user answered'), { code: 'ASK_ABORTED' }))
    await expect(aborted.tool.execute({ action: 'publish', path: root }, aborted.exec)).rejects.toThrow('aborted')
    expect(aborted.calls.map(call => call.action)).toEqual(['inspect'])
    // The same on the timed path the real Harness takes: a cancelled call surfaces, nothing is submitted.
    const abortedTimed = fixture({ askTimed: vi.fn(async () => { throw Object.assign(new Error('aborted'), { code: 'ASK_ABORTED' }) }) })
    await expect(abortedTimed.tool.execute({ action: 'publish', path: root }, abortedTimed.exec)).rejects.toThrow('aborted')
    expect(abortedTimed.calls.map(call => call.action)).toEqual(['inspect'])
    // A countdown rejection while the call itself is being cancelled is the cancellation, not "unanswered".
    const cancelling = fixture()
    const controller = new AbortController()
    cancelling.ask.mockImplementation(async () => { controller.abort(); throw Object.assign(new Error('timed out'), { code: 'ASK_TIMED_OUT' }) })
    await expect(cancelling.tool.execute({ action: 'publish', path: root }, { ...cancelling.exec, signal: controller.signal })).rejects.toThrow('timed out')
    expect(cancelling.ask).toHaveBeenCalledTimes(1)
    expect(cancelling.calls.map(call => call.action)).toEqual(['inspect'])
    expect(calls.map(call => call.action)).toEqual(['inspect'])
  })

  it('refuses outside the workspace, in read-only sessions, when signed out and when another card is open', async () => {
    const root = await workspace()
    const { tool, exec } = fixture()
    await expect(tool.execute({ action: 'publish', path: tmpdir() }, exec)).rejects.toThrow('workspace')
    await expect(tool.execute({ action: 'publish', path: 'relative' }, exec)).rejects.toThrow('absolute')
    await expect(tool.execute({ action: 'bogus' }, exec)).rejects.toThrow(/must be one of|Unsupported action/u)
    const readOnly = fixture({ mode: 'read-only' })
    await expect(readOnly.tool.execute({ action: 'publish', path: root }, exec)).rejects.toThrow('writable')
    expect(await readOnly.tool.execute({ action: 'status', path: root }, exec)).toEqual({ state: 'ok', action: 'status' })
    const offline = fixture({ connected: false })
    expect(await offline.tool.execute({ action: 'guide' }, exec)).toMatchObject({ state: 'failed', reason: 'not_connected' })
    expect(offline.requestMock).not.toHaveBeenCalled()
    let release
    const blocked = fixture({ answer: new Promise(resolve => { release = resolve }) })
    const first = blocked.tool.execute({ action: 'try', path: root }, exec)
    await new Promise(resolve => setTimeout(resolve, 5))
    await expect(blocked.tool.execute({ action: 'publish', path: root }, exec)).rejects.toThrow('confirmation is still open')
    release({ answers: [{ id: 'try', selected: ['取消'] }] })
    expect(await first).toEqual({ state: 'cancelled' })
  })

  it('has no apply operation, and passes guide, status and failures through as results', async () => {
    const root = await workspace()
    const { tool, calls, exec, ask } = fixture()
    // The permission cannot be applied for from a conversation: the tool says who to ask instead (2026-12-11).
    expect(tool.description).not.toMatch(/apply：|申请「使用云端服务」权限/u)
    expect(tool.description).toContain('「插件和工作台 → 使用云端服务」')
    expect(tool.description).toContain('管理后台「系统 → 角色管理」')
    expect(tool.parameters.reason).toBeUndefined()
    await expect(tool.execute({ action: 'apply', path: root }, exec)).rejects.toThrow('"action" must be one of')
    expect(calls).toEqual([])
    expect(ask).not.toHaveBeenCalled()
    expect(await tool.execute({ action: 'guide' }, exec)).toEqual({ state: 'ok', action: 'guide' })
    const trial = fixture()
    const installed = await trial.tool.execute({ action: 'try', path: root }, exec)
    expect(installed).toMatchObject({ state: 'installed', application: 'applied', packageName: '@acme/customer-visits', localUrl: 'http://127.0.0.1:8000', restartRequired: false })
    expect(trial.calls.map(call => call.action)).toEqual(['inspect', 'try', 'tryInstalled'])
    expect(trial.pluginManager.installBundle).toHaveBeenCalledWith('/tmp/dev.tgz', expect.objectContaining({ expectedName: '@acme/customer-visits', expectedVersion: '0.1.0', replace: true }))
    expect(trial.ask.mock.calls[0][0].questions[0]).toMatchObject({ id: 'try', question: '把「客户回访台账」装到这台 BISHENG 试用？' })
    expect(isDevPackage('@acme/customer-visits')).toBe(true)
    const declined = fixture({ answer: { answers: [{ id: 'try', selected: ['取消'] }] } })
    expect(await declined.tool.execute({ action: 'try', path: root }, exec)).toEqual({ state: 'cancelled' })
    expect(declined.pluginManager.installBundle).not.toHaveBeenCalled()
    // A failed install stops the service it started and reports the log location.
    const broken = fixture({ installResult: { application: 'failed', error: { message: 'bad bundle' } } })
    expect(await broken.tool.execute({ action: 'try', path: root }, exec)).toMatchObject({ state: 'failed', reason: 'install_failed', message: 'bad bundle', logs: '/p/.local/logs/service.log' })
    expect(broken.calls.map(call => call.action)).toEqual(['inspect', 'try', 'stopTry'])
    expect(tryConfirmation({ project: summary.project, localTrial: { url: 'x' } }).detail).toContain('会先停掉再重启')
    expect(await installDevelopmentPackage(undefined, { spec: '/x' }, async () => ({}), root, exec)).toMatchObject({ state: 'failed', reason: 'plugin_manager_unavailable' })
    const failing = fixture({ request: async () => { throw Object.assign(new Error('boom'), { code: 'request_failed' }) } })
    expect(await failing.tool.execute({ action: 'status', path: root }, exec)).toEqual({ state: 'failed', reason: 'request_failed', message: 'boom' })
    // A publish answer without a usable receipt is "unknown", never "failed": the server may have taken it.
    const unreadable = fixture({ request: async body => { if (body.action === 'inspect') return summary; throw Object.assign(new Error('no usable publish receipt'), { code: 'invalid_response' }) } })
    expect(await unreadable.tool.execute({ action: 'publish', path: root }, exec)).toEqual({ state: 'unknown', reason: 'invalid_response', message: 'no usable publish receipt' })
    expect(unreadable.tool.description).toContain('publish 返回 unknown')
    // The real path: the main process's CloudPublishError crosses the credential broker as `{ status, errorCode }`
    // (requestBrokerJson), without `code` — still "unknown".
    const brokered = fixture({ request: async body => { if (body.action === 'inspect') return summary; throw Object.assign(new Error('The server returned no usable publish receipt (HTTP 502)'), { status: 502, errorCode: 'invalid_response' }) } })
    expect(await brokered.tool.execute({ action: 'publish', path: root }, exec)).toMatchObject({ state: 'unknown', reason: 'invalid_response' })
    const refused = fixture({ request: async body => { if (body.action === 'inspect') return summary; throw Object.assign(new Error('boom'), { status: 400, errorCode: 'invalid_request' }) } })
    expect(await refused.tool.execute({ action: 'publish', path: root }, exec)).toMatchObject({ state: 'failed', reason: 'invalid_request' })
  })


  it('replaces the development version with the enterprise version once the publish is online', async () => {
    const root = await workspace()
    const online = fixture({ request: async body => body.action === 'status' ? { action: 'publish', state: 'online', packageName: '@acme/customer-visits', slug: 'customer-visits' } : { state: 'stopped' } })
    registerDevPackage('@acme/customer-visits')
    const result = await online.tool.execute({ action: 'status', path: root }, online.exec)
    expect(result).toMatchObject({ state: 'online', enterpriseVersion: { state: 'replaced', catalogId: 'e'.repeat(32), application: 'restart-required', restartRequired: true } })
    expect(online.installEnterpriseMock).toHaveBeenCalledWith(online.pluginManager, online.enterpriseWorkbenchPackages, 'e'.repeat(32))
    expect(online.calls.map(call => call.action)).toEqual(['status', 'stopTry'])
    expect(isDevPackage('@acme/customer-visits')).toBe(false)
    // Not yet visible in the enterprise catalog: keep the development version and say so.
    registerDevPackage('@acme/customer-visits')
    const hidden = fixture({ catalog: [], request: async body => body.action === 'status' ? { state: 'online', packageName: '@acme/customer-visits' } : {} })
    expect(await hidden.tool.execute({ action: 'status', path: root }, hidden.exec)).toMatchObject({ enterpriseVersion: { state: 'pending', reason: 'enterprise_not_visible' } })
    expect(isDevPackage('@acme/customer-visits')).toBe(true)
    // A package that was never a local trial is left alone.
    const plain = fixture({ request: async body => body.action === 'status' ? { state: 'online', packageName: 'other' } : {} })
    expect(await plain.tool.execute({ action: 'status', path: root }, plain.exec)).not.toHaveProperty('enterpriseVersion')
  })
})

describe('confirmation waits: timed only when the host and the caller support it', () => {
  it('runs timed with askTimed and a live agent, and untimed (no countdown, no expiry claim) otherwise', async () => {
    const root = await workspace()
    const ask = vi.fn(), askTimed = vi.fn()
    expect(confirmationMode({ ask, askTimed }, { agent: {} })).toBe('timed')
    expect(confirmationMode({ ask }, { agent: {} })).toBe('untimed')
    expect(confirmationMode({ ask, askTimed }, {})).toBe('untimed')
    // An older host without askTimed: a plain ask, no `timed` flag and no window are passed.
    const old = fixture()
    expect(await old.tool.execute({ action: 'publish', path: root }, old.exec)).toEqual({ state: 'ok', action: 'publish' })
    expect(old.ask.mock.calls[0][0].wait).toEqual({ callId: 'call-1' })
    expect(old.ask.mock.calls[0]).toHaveLength(1)
    // A call without an agent never takes the timed path, even when the host has it.
    const agentless = fixture({ askTimed: vi.fn(async () => ({ pending: true, callId: 'call-1' })) })
    const { agent: _agent, ...withoutAgent } = agentless.exec
    expect(await agentless.tool.execute({ action: 'status', path: root }, withoutAgent)).toEqual({ state: 'ok', action: 'status' })
    agentless.ask.mockResolvedValueOnce({ answers: [{ id: 'try', selected: ['试用（推荐）'] }] })
    await agentless.tool.execute({ action: 'try', path: root }, withoutAgent)
    expect(agentless.askTimed).not.toHaveBeenCalled()
    expect(agentless.ask).toHaveBeenCalledTimes(1)
    // Untimed: the tool call's own limit cancels the wait — that surfaces as a cancellation, never as "expired".
    const limited = fixture()
    limited.ask.mockRejectedValue(Object.assign(new Error('ask_user_question was aborted before the user answered'), { code: 'ASK_ABORTED' }))
    await expect(limited.tool.execute({ action: 'publish', path: root }, limited.exec)).rejects.toThrow('aborted')
    expect(limited.calls.map(call => call.action)).toEqual(['inspect'])
  })
})

describe('confirmation card contract with the Harness question projection', () => {
  it('never lists this tool\'s card as answerable after its window, while ask_user_question\'s own card is', async () => {
    // The Harness keeps a question answerable past its window only when its projection tracks the call as
    // `continued`, and the Client removes every card the projection does not list. If a Harness upgrade starts
    // tracking other tools' cards, the "expired, raise it again" answer must change: this test is the alarm.
    const { applyUserQuestionEvent } = await import('@deepseek-ai/dsh-user-questions/src/projection.ts')
    const question = { id: 'try', header: 'BISHENG 客户端确认 · 本机试用', question: '试用？', options: [{ label: '试用（推荐）', description: '' }, { label: '取消', description: '' }] }
    const pending = callId => [{ type: 'text', text: JSON.stringify({ pending: true, callId }) }]
    const events = [
      { type: 'request/header', data: { header: { tools: [{ name: 'ask_user_question', parameters: { properties: { questions: {}, timeout: {} } } }, { name: TOOL_NAME, parameters: { properties: { action: {} } } }] } } },
      { type: 'tool/call', data: { name: TOOL_NAME, callId: 'ours', arguments: JSON.stringify({ action: 'try', path: '/p' }) } },
      { type: 'tool/result', data: { message: { toolCallId: 'ours', content: pending('ours') } } },
      { type: 'tool/call', data: { name: 'ask_user_question', callId: 'native', arguments: JSON.stringify({ questions: [question], timeout: 60 }) } },
      { type: 'tool/result', data: { message: { toolCallId: 'native', content: pending('native') } } }
    ]
    const fold = events.reduce(applyUserQuestionEvent, { timed: false, questions: { active: [], settled: [] } })
    expect(fold.questions.active.map(row => [row.callId, row.state])).toEqual([['native', 'continued']])
  })
})
