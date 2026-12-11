import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyConfirmation, CONFIRMATION_WAIT_MS, confirmationWaitMs, installDevelopmentPackage, publishConfirmation, readDecision, registerCloudPublishTool, TOOL_NAME, tryConfirmation } from '../packages/dsh-desktop-enterprise/cloud-publish-tools.js'
import { isDevPackage, registerDevPackage } from '../packages/dsh-desktop-enterprise/workbench-cloud.js'

const roots = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

const summary = { server: 'https://bisheng.example.com', project: { path: '/p', manifest: { name: '客户回访台账', slug: 'customer-visits', kind: 'workbench', package: 'workbench', service: 'service', runtime: 'python3.12', port: 8000 }, packageName: '@acme/customer-visits', packageVersion: '0.1.0', serviceFiles: 3, serviceBytes: 2048, tables: ['visits'] } }

function fixture({ mode = 'workspace-write', connected = true, answer, request, installResult, catalog, installEnterprise, askTimed } = {}) {
  let tool
  const ask = vi.fn(async () => answer ?? { answers: [{ id: 'publish', selected: ['发布（推荐）'] }, { id: 'apply', selected: ['申请（推荐）'] }, { id: 'try', selected: ['试用（推荐）'] }] })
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
    expect(applyConfirmation('').detail).toContain('制作带云端能力的工作台需要')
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
    expect(await expired.tool.execute({ action: 'apply' }, expired.exec)).toMatchObject({ state: 'unanswered' })
    // What the Harness really does when the card's countdown ends: ask() rejects with ASK_TIMED_OUT. Same answer, nothing submitted.
    const timedOut = fixture()
    timedOut.ask.mockRejectedValue(Object.assign(new Error('ask_user_question timed out before the user answered'), { code: 'ASK_TIMED_OUT' }))
    expect(await timedOut.tool.execute({ action: 'publish', path: root }, timedOut.exec)).toMatchObject({ state: 'unanswered' })
    expect(await timedOut.tool.execute({ action: 'try', path: root }, timedOut.exec)).toMatchObject({ state: 'unanswered' })
    expect(await timedOut.tool.execute({ action: 'apply' }, timedOut.exec)).toMatchObject({ state: 'unanswered' })
    expect(timedOut.calls.map(call => call.action)).toEqual(['inspect', 'inspect'])
    // The host's timed API (what a locked Harness really provides): the card gets a countdown, and its expiry settles as
    // { pending: true } — the unanswered case — while an answer inside the window is used as is. Nothing is submitted on pending.
    const timed = fixture({ askTimed: vi.fn(async () => ({ pending: true, callId: 'call-1' })) })
    expect(await timed.tool.execute({ action: 'publish', path: root }, timed.exec)).toMatchObject({ state: 'unanswered' })
    expect(await timed.tool.execute({ action: 'try', path: root }, timed.exec)).toMatchObject({ state: 'unanswered' })
    expect(await timed.tool.execute({ action: 'apply' }, timed.exec)).toMatchObject({ state: 'unanswered' })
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
    expect((await timed.tool.execute({ action: 'apply' }, timed.exec)).message).toContain('卡片已过期')
    const answered = fixture({ askTimed: vi.fn(async () => ({ answers: [{ id: 'publish', selected: ['发布（推荐）'] }] })) })
    expect(await answered.tool.execute({ action: 'publish', path: root }, answered.exec)).toEqual({ state: 'ok', action: 'publish' })
    const declinedTimed = fixture({ askTimed: vi.fn(async () => ({ answers: [{ id: 'publish', selected: ['取消'] }] })) })
    expect(await declinedTimed.tool.execute({ action: 'publish', path: root }, declinedTimed.exec)).toEqual({ state: 'cancelled' })
    // The tool call itself cancelled or timed out (ASK_ABORTED): that is not "unanswered", it surfaces as the error it is.
    const aborted = fixture()
    aborted.ask.mockRejectedValue(Object.assign(new Error('ask_user_question was aborted before the user answered'), { code: 'ASK_ABORTED' }))
    await expect(aborted.tool.execute({ action: 'publish', path: root }, aborted.exec)).rejects.toThrow('aborted')
    expect(aborted.calls.map(call => call.action)).toEqual(['inspect'])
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
    const first = blocked.tool.execute({ action: 'apply' }, exec)
    await new Promise(resolve => setTimeout(resolve, 5))
    await expect(blocked.tool.execute({ action: 'apply' }, exec)).rejects.toThrow('confirmation is still open')
    release({ answers: [{ id: 'apply', selected: ['取消'] }] })
    expect(await first).toEqual({ state: 'cancelled' })
  })

  it('applies after confirmation and passes guide, status and failures through as results', async () => {
    const root = await workspace()
    const { tool, calls, exec } = fixture()
    expect(await tool.execute({ action: 'apply', path: root, reason: '做共享台账' }, exec)).toEqual({ state: 'ok', action: 'apply' })
    expect(calls[0]).toMatchObject({ action: 'apply', path: root, reason: '做共享台账' })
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
