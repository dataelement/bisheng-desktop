import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyConfirmation, publishConfirmation, readDecision, registerCloudPublishTool, TOOL_NAME } from '../packages/dsh-desktop-enterprise/cloud-publish-tools.js'

const roots = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

const summary = { server: 'https://bisheng.example.com', project: { path: '/p', manifest: { name: '客户回访台账', slug: 'customer-visits', kind: 'workbench', package: 'workbench', service: 'service', runtime: 'python3.12', port: 8000 }, packageName: '@acme/customer-visits', packageVersion: '0.1.0', serviceFiles: 3, serviceBytes: 2048, tables: ['visits'] } }

function fixture({ mode = 'workspace-write', connected = true, answer, request } = {}) {
  let tool
  const ask = vi.fn(async () => answer ?? { answers: [{ id: 'publish', selected: ['发布（推荐）'] }, { id: 'apply', selected: ['申请（推荐）'] }] })
  const calls = []
  const requestMock = vi.fn(async body => { calls.push(body); return request ? request(body) : body.action === 'inspect' ? summary : { state: 'ok', action: body.action } })
  const workspaceRoot = roots[roots.length - 1]
  const scoped = { tools: { register: value => { tool = value } }, sandboxPolicy: { resolve: () => ({ mode, workspaceRoot }) }, userQuestions: { ask } }
  registerCloudPublishTool({ inject: (_names, callback) => callback(scoped) }, { request: requestMock, account: { state: () => connected ? { connected: true, connectionKey: 'k'.repeat(16) } : { connected: false } } })
  const exec = { signal: new AbortController().signal, callId: 'call-1', agent: { id: 'agent', session: {} } }
  return { tool, ask, calls, exec, requestMock }
}
async function workspace() { const root = await mkdtemp(join(tmpdir(), 'cloud-tool-')); roots.push(root); return root }

describe('bisheng_cloud_workbench tool', () => {
  it('builds the confirmation cards from the project facts and reads decisions strictly', () => {
    const card = publishConfirmation(summary, summary.server, ' 首次发布 ')
    expect(card).toMatchObject({ id: 'publish', header: 'BISHENG 客户端确认 · 发布到企业', question: '把「客户回访台账」发布到企业？' })
    expect(card.detail).toContain('@acme/customer-visits v0.1.0')
    expect(card.detail).toContain('3 个文件，2.0 KB')
    expect(card.detail).toContain('发布到：https://bisheng.example.com')
    expect(card.detail).toContain('发布说明：首次发布')
    expect(card.options.map(option => option.label)).toEqual(['发布（推荐）', '取消'])
    expect(applyConfirmation('').detail).toContain('制作带云端能力的工作台需要')
    expect(readDecision({ answers: [{ id: 'publish', selected: ['发布（推荐）'] }] }, 'publish', '发布（推荐）')).toEqual({ approved: true })
    expect(readDecision({ answers: [{ id: 'publish', selected: ['取消'] }] }, 'publish', '发布（推荐）')).toEqual({ approved: false })
    // The employee's own words never count as approval, even next to the approving option.
    expect(readDecision({ answers: [{ id: 'publish', selected: ['发布（推荐）'], custom: '先等等' }] }, 'publish', '发布（推荐）')).toEqual({ approved: false, userNote: '先等等' })
    expect(readDecision({ answers: [] }, 'publish', '发布（推荐）')).toEqual({ approved: false })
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
    const { tool, calls, exec } = fixture({ answer: { answers: [{ id: 'publish', selected: [], custom: '下周再发' }] } })
    expect(await tool.execute({ action: 'publish', path: root }, exec)).toEqual({ state: 'cancelled', userNote: '下周再发' })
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
    expect(await tool.execute({ action: 'try', path: root }, exec)).toMatchObject({ state: 'failed', reason: 'try_unavailable' })
    const failing = fixture({ request: async () => { throw Object.assign(new Error('boom'), { code: 'request_failed' }) } })
    expect(await failing.tool.execute({ action: 'status', path: root }, exec)).toEqual({ state: 'failed', reason: 'request_failed', message: 'boom' })
  })
})
