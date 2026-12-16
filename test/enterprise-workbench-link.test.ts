import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, MessageBoxOptions } from 'electron'
vi.mock('electron', () => ({ dialog: { showMessageBox: vi.fn() } }))
import { describeResult, handleWorkbenchLink } from '../packages/dsh-desktop-enterprise/desktop/workbench-link'
import { CloudPublishError, readPublishProgress, writePublishProgress } from '../packages/dsh-desktop-enterprise/desktop/cloud-publish'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })
const parent = { isDestroyed: () => false } as BrowserWindow
const summary = { server: 'https://bisheng.example.com', project: { path: '/p', manifest: { name: '客户回访台账', slug: 'customer-visits' }, packageName: '@acme/customer-visits', packageVersion: '0.1.0', serviceFiles: 3, serviceBytes: 2048 }, startup: { command: ['node', 'server.js'], source: 'entry', cwd: '/p/service' } }

function fixture({ connected = true, context = { runtimeEnabled: true, cloudAllowed: true, canApply: false }, answer = 1, publish = { state: 'waiting_approval', approvers: ['王五'] }, inspect = summary as Record<string, unknown> } = {}) {
  const boxes: Array<Record<string, unknown>> = []
  const dialog = { showMessageBox: vi.fn(async (_window: BrowserWindow, options: MessageBoxOptions) => { boxes.push(options as unknown as Record<string, unknown>); return { response: options.type === 'question' ? answer : 0, checkboxChecked: false } }) }
  const calls: Array<Record<string, unknown>> = []
  const desktop = {
    snapshot: () => connected ? { connected: true, connectionKey: 'k'.repeat(16), base: 'https://bisheng.example.com' } : { connected: false },
    cloudPublish: vi.fn(async (input: unknown) => {
      const body = input as Record<string, unknown>
      calls.push(body)
      if (body.action === 'inspect') { if (body.path === '/not-a-project') throw new CloudPublishError('bisheng-app.yaml must declare kind: workbench.', 'not_workbench'); return inspect }
      if (body.action === 'publish') return publish
      if (body.action === 'status') return { state: 'waiting_approval', stage: 'approval_created', approvers: ['王五'], updatedAt: '2026-11-27T00:00:00Z', action: 'publish' }
      if (body.action === 'try') return { state: 'started', ticket: 'ticket-1', localUrl: 'http://127.0.0.1:8123', logs: '/p/.local/logs/service.log' }
      return {}
    }),
    workbenchCloudContext: vi.fn(async () => context)
  }
  return { dialog, desktop, boxes, calls }
}
async function project() { const root = await mkdtemp(join(tmpdir(), 'wb-link-')); roots.push(root); await mkdir(join(root, 'workbench')); await writeFile(join(root, 'bisheng-app.yaml'), 'kind: workbench\n'); return root }

describe('bisheng://workbench links', () => {
  it('tells the employee when the publish updates their own application or collides with a colleague\'s slug (F009)', async () => {
    const root = await project()
    const own = fixture({ inspect: { ...summary, existing: { appId: 'a'.repeat(32), mine: true, packageVersion: '1.0.0' } } })
    await handleWorkbenchLink({ url: 'bisheng://workbench/publish?path=x', action: 'publish', path: root }, { desktop: own.desktop, parent, chinese: true, dialog: own.dialog })
    expect(String(own.boxes[0]!.detail)).toContain('更新：企业里已有这个工作台（线上 v1.0.0），这次作为新版本提交')
    const taken = fixture({ inspect: { ...summary, existing: { appId: 'a'.repeat(32), mine: false } } })
    await handleWorkbenchLink({ url: 'bisheng://workbench/publish?path=x', action: 'publish', path: root }, { desktop: taken.desktop, parent, chinese: false, dialog: taken.dialog })
    expect(String(taken.boxes[0]!.detail)).toContain("Note: the slug customer-visits belongs to a colleague's workbench; the platform will refuse")
    const fresh = fixture()
    await handleWorkbenchLink({ url: 'bisheng://workbench/publish?path=x', action: 'publish', path: root }, { desktop: fresh.desktop, parent, chinese: true, dialog: fresh.dialog })
    expect(String(fresh.boxes[0]!.detail)).not.toContain('更新：')
  })

  it('publishes only after the native question is confirmed, with facts read by the main process', async () => {
    const root = await project()
    const { dialog, desktop, boxes, calls } = fixture()
    const outcome = await handleWorkbenchLink({ url: 'bisheng://workbench/publish?path=x', action: 'publish', path: root }, { desktop, parent, chinese: true, dialog })
    expect(outcome).toMatchObject({ outcome: 'done', action: 'publish', result: { state: 'waiting_approval' } })
    expect(calls.map(call => call.action)).toEqual(['inspect', 'publish'])
    expect(calls[1]).toMatchObject({ path: root, connectionKey: 'k'.repeat(16) })
    // Cancel is the default answer: a link brings the window forward, Enter must not publish.
    expect(boxes[0]).toMatchObject({ type: 'question', message: '把「客户回访台账」发布到企业？', buttons: ['取消', '发布'], defaultId: 0, cancelId: 0, noLink: true })
    expect(String(boxes[0]!.detail)).toContain('项目目录：/p')
    expect(String(boxes[0]!.detail)).toContain('@acme/customer-visits v0.1.0')
    expect(String(boxes[0]!.detail)).toContain('3 个文件，2.0 KB')
    expect(String(boxes[0]!.detail)).toContain('发布到：https://bisheng.example.com')
    expect(boxes[1]).toMatchObject({ type: 'info', message: '已提交，等待审批：王五。进度写在项目的 .bisheng/desktop-publish.json。' })
    expect(dialog.showMessageBox).toHaveBeenCalledTimes(2)
    // No usable receipt: "unknown, check the status first", never "publishing failed" (the server may have taken it).
    const unreadable = fixture()
    const answer = unreadable.desktop.cloudPublish.getMockImplementation()!
    unreadable.desktop.cloudPublish.mockImplementation(async (input: unknown) => {
      if ((input as Record<string, unknown>).action === 'publish') throw new CloudPublishError('The server returned no usable publish receipt (HTTP 502).', 'invalid_response', 502)
      return answer(input)
    })
    expect(await handleWorkbenchLink({ url: '', action: 'publish', path: root }, { desktop: unreadable.desktop, parent, chinese: true, dialog: unreadable.dialog })).toMatchObject({ outcome: 'done', result: { state: 'unknown' } })
    expect(unreadable.boxes[1]!.message).toContain('发布结果未知')
    expect(unreadable.boxes[1]!.message).not.toContain('发布失败')
  })

  it('records a cancelled publish in the project and submits nothing', async () => {
    const root = await project()
    const { desktop, calls, dialog } = fixture({ answer: 0 })
    expect(await handleWorkbenchLink({ url: '', action: 'publish', path: root }, { desktop, parent, chinese: true, dialog })).toEqual({ outcome: 'cancelled', action: 'publish' })
    expect(calls.map(call => call.action)).toEqual(['inspect'])
    expect(await readPublishProgress(root)).toMatchObject({ action: 'publish', state: 'cancelled', slug: 'customer-visits', packageVersion: '0.1.0', server: 'https://bisheng.example.com' })
  })

  it('answers a conflict with the exact link that publishes on top of the online version', async () => {
    const root = await project()
    const { desktop, dialog, boxes } = fixture({ publish: { state: 'version_conflict', approvers: [] } })
    await handleWorkbenchLink({ url: `bisheng://workbench/publish?path=${encodeURIComponent(root)}`, action: 'publish', path: root }, { desktop, parent, chinese: true, dialog })
    const detail = String(boxes[1]!.detail)
    const url = new URL(detail.slice(detail.indexOf('bisheng://')))
    expect(url.searchParams.get('path')).toBe(root)
    expect(url.searchParams.get('rebase')).toBe('online')
  })

  it('keeps an earlier release still in flight when this publish box is declined', async () => {
    const root = await project()
    const inFlight = { action: 'publish' as const, state: 'waiting_approval', stage: 'approval_created', approvers: ['王五'], server: 'https://bisheng.example.com', slug: 'customer-visits', packageVersion: '0.1.0', appId: 'a'.repeat(32), deploymentId: 'b'.repeat(32), application: null, rejectReason: null, failure: null, updatedAt: '2026-12-14T00:00:00Z' }
    await writePublishProgress(root, inFlight)
    const { desktop, dialog } = fixture({ answer: 0 })
    expect(await handleWorkbenchLink({ url: '', action: 'publish', path: root }, { desktop, parent, chinese: true, dialog })).toEqual({ outcome: 'cancelled', action: 'publish' })
    expect(await readPublishProgress(root)).toEqual(inFlight)
  })

  it('explains and does nothing when signed out, when the directory is not a project or when permission is missing', async () => {
    const root = await project()
    const offline = fixture({ connected: false })
    expect(await handleWorkbenchLink({ url: '', action: 'publish', path: root }, { desktop: offline.desktop, parent, chinese: true, dialog: offline.dialog })).toMatchObject({ outcome: 'refused', reason: 'not_connected' })
    expect(offline.boxes[0]).toMatchObject({ type: 'info', message: expect.stringContaining('还没登录企业账号') })
    expect(offline.desktop.cloudPublish).not.toHaveBeenCalled()
    const notProject = fixture()
    expect(await handleWorkbenchLink({ url: '', action: 'publish', path: '/not-a-project' }, { desktop: notProject.desktop, parent, chinese: true, dialog: notProject.dialog })).toMatchObject({ outcome: 'refused', reason: 'not_workbench' })
    expect(notProject.boxes[0]!.message).toContain('kind: workbench')
    const denied = fixture({ context: { runtimeEnabled: true, cloudAllowed: false, canApply: true } })
    expect(await handleWorkbenchLink({ url: '', action: 'publish', path: root }, { desktop: denied.desktop, parent, chinese: true, dialog: denied.dialog })).toMatchObject({ outcome: 'refused', reason: 'no_permission' })
    expect(denied.boxes[0]!.message).toContain('「系统 → 角色管理」')
    expect(denied.boxes[0]!.message).toContain('勾上「插件和工作台 → 使用云端服务」')
    expect(denied.boxes[0]!.message).not.toContain('bisheng://workbench/apply')
    expect(denied.calls.map(call => call.action)).toEqual(['inspect'])
    const runtimeOff = fixture({ context: { runtimeEnabled: false, cloudAllowed: false, canApply: false } })
    expect(await handleWorkbenchLink({ url: '', action: 'publish', path: root }, { desktop: runtimeOff.desktop, parent, chinese: false, dialog: runtimeOff.dialog })).toMatchObject({ outcome: 'refused', reason: 'runtime_disabled' })
    expect(runtimeOff.boxes[0]!.message).toContain('cloud service')
  })

  it('shows status without changing anything, answers an apply link with who to ask and starts a trial through the page relay', async () => {
    const root = await project()
    const status = fixture()
    const shown = await handleWorkbenchLink({ url: '', action: 'status', path: root }, { desktop: status.desktop, parent, chinese: true, dialog: status.dialog })
    expect(shown).toMatchObject({ outcome: 'done', action: 'status' })
    expect(status.calls.map(call => call.action)).toEqual(['inspect', 'status'])
    expect(status.boxes[0]).toMatchObject({ type: 'info', message: '已提交，等待审批：王五。进度写在项目的 .bisheng/desktop-publish.json。' })
    expect(String(status.boxes[0]!.detail)).toContain('阶段：approval_created')
    // An apply link (from an older prompt) submits nothing: it says who grants the permission, or that it is already there.
    const apply = fixture({ context: { runtimeEnabled: true, cloudAllowed: false, canApply: true } })
    expect(await handleWorkbenchLink({ url: '', action: 'apply', path: '/not-a-project' }, { desktop: apply.desktop, parent, chinese: true, dialog: apply.dialog })).toEqual({ outcome: 'unsupported', action: 'apply' })
    expect(apply.calls).toEqual([])
    expect(apply.boxes).toHaveLength(1)
    expect(apply.boxes[0]).toMatchObject({ type: 'info', buttons: ['好'], message: expect.stringContaining('不能在客户端里申请') })
    expect(apply.boxes[0]!.message).toContain('勾上「插件和工作台 → 使用云端服务」')
    const granted = fixture()
    expect(await handleWorkbenchLink({ url: '', action: 'apply', path: root }, { desktop: granted.desktop, parent, chinese: false, dialog: granted.dialog })).toEqual({ outcome: 'unsupported', action: 'apply' })
    expect(granted.boxes[0]!.message).toContain('publish directly')
    expect(granted.calls).toEqual([])
    // The server's cloud_allowed ignores the runtime switch, so a server without the cloud runtime says exactly that.
    const runtimeOff = fixture({ context: { runtimeEnabled: false, cloudAllowed: true, canApply: false } })
    await handleWorkbenchLink({ url: '', action: 'apply', path: root }, { desktop: runtimeOff.desktop, parent, chinese: true, dialog: runtimeOff.dialog })
    expect(runtimeOff.boxes[0]!.message).toContain('公司服务器还没开通云端服务')
    // A context that could not be read claims neither "you have it" nor "you lack it".
    const unknown = fixture()
    unknown.desktop.workbenchCloudContext.mockRejectedValueOnce(new Error('offline'))
    await handleWorkbenchLink({ url: '', action: 'apply', path: root }, { desktop: unknown.desktop, parent, chinese: true, dialog: unknown.dialog })
    expect(unknown.boxes[0]!.message).toContain('暂时查不到你的权限状态')
    expect(unknown.boxes[0]!.message).not.toMatch(/还没有开通|直接发布/u)
    await expect(readPublishProgress(root)).resolves.toBeNull()
    const noRelay = fixture()
    expect(await handleWorkbenchLink({ url: '', action: 'try', path: root }, { desktop: noRelay.desktop, parent, chinese: true, dialog: noRelay.dialog })).toEqual({ outcome: 'unsupported', action: 'try' })
    expect(noRelay.calls.map(call => call.action)).toEqual(['inspect'])
    const trial = fixture()
    const notify = vi.fn()
    const started = await handleWorkbenchLink({ url: '', action: 'try', path: root }, { desktop: trial.desktop, parent, chinese: true, dialog: trial.dialog, notifyDevInstall: notify })
    expect(started).toMatchObject({ outcome: 'done', action: 'try', result: { state: 'started' } })
    expect(trial.calls.map(call => call.action)).toEqual(['inspect', 'try'])
    expect(trial.boxes[0]).toMatchObject({ type: 'question', message: '把「客户回访台账」装到这台 BISHENG 试用？', buttons: ['取消', '试用'], defaultId: 0, cancelId: 0 })
    expect(String(trial.boxes[0]!.detail)).toContain('项目目录：/p')
    expect(String(trial.boxes[0]!.detail)).toContain('将在本机执行：node server.js')
    expect(String(trial.boxes[0]!.detail)).toContain('工作目录：/p/service')
    const noStartup = fixture({ inspect: { ...summary, startup: { error: 'no Procfile', cwd: '/p/service' } } })
    expect(await handleWorkbenchLink({ url: '', action: 'try', path: root }, { desktop: noStartup.desktop, parent, chinese: true, dialog: noStartup.dialog, notifyDevInstall: vi.fn() })).toMatchObject({ outcome: 'refused', reason: 'no_startup' })
    expect(String(noStartup.boxes[0]!.message)).toContain('没法启动：no Procfile')
    // Only the trial asks the main process to resolve the startup command (it runs interpreters); the reason names what is missing.
    expect(noStartup.calls.find(call => call.action === 'inspect')).toMatchObject({ startup: true })
    const noPython = fixture({ inspect: { ...summary, startup: { error: 'No working Python 3 was found', code: 'no_python', cwd: '/p/service' } } })
    expect(await handleWorkbenchLink({ url: '', action: 'try', path: root }, { desktop: noPython.desktop, parent, chinese: true, dialog: noPython.dialog, notifyDevInstall: vi.fn() })).toMatchObject({ outcome: 'refused', reason: 'no_python' })
    const publishing = fixture()
    await handleWorkbenchLink({ url: '', action: 'publish', path: root }, { desktop: publishing.desktop, parent, chinese: true, dialog: publishing.dialog })
    expect(publishing.calls.find(call => call.action === 'inspect')).not.toHaveProperty('startup')
    expect(notify).toHaveBeenCalledWith('ticket-1')
    expect(trial.boxes[1]).toMatchObject({ type: 'info', message: expect.stringContaining('本机云端服务已启动'), detail: '服务日志：/p/.local/logs/service.log' })
    const declinedTrial = fixture({ answer: 0 })
    expect(await handleWorkbenchLink({ url: '', action: 'try', path: root }, { desktop: declinedTrial.desktop, parent, chinese: true, dialog: declinedTrial.dialog, notifyDevInstall: vi.fn() })).toEqual({ outcome: 'cancelled', action: 'try' })
    expect(await readPublishProgress(root)).toMatchObject({ action: 'try', state: 'cancelled' })
  })

  it('describes every documented state in both languages', () => {
    expect(describeResult({ state: 'need_permission' }, true)).toContain('「系统 → 角色管理」')
    expect(describeResult({ state: 'need_permission' }, false)).toContain('System → Role management')
    expect(describeResult({ state: 'rejected', rejectReason: '再改改' }, true)).toBe('被驳回：再改改。')
    expect(describeResult({ state: 'failed', message: 'kind_mismatch' }, false)).toBe('Publishing failed: kind_mismatch.')
    expect(describeResult({ state: 'failed', failure: { code: 16121, message: 'The application runtime is unavailable' } }, false)).toBe('Publishing failed: The application runtime is unavailable.')
    expect(describeResult({ state: 'failed', failure: { code: 'precheck' } }, true)).toBe('发布失败：precheck。')
    expect(describeResult({ action: 'apply', state: 'failed', message: '此功能未开放申请' }, true)).toBe('申请失败：此功能未开放申请。')
    expect(describeResult({ action: 'try', state: 'failed', message: 'port busy' }, false)).toBe('The trial failed: port busy.')
    // An application submitted by an earlier version is still described while it is followed.
    expect(describeResult({ action: 'apply', state: 'pending', approvers: ['王五'] }, true)).toBe('申请已提交，审批人：王五。')
    expect(describeResult({ action: 'apply', state: 'approved' }, true)).toBe('权限申请已通过。')
    for (const state of ['already_granted', 'already_pending', 'not_allowed', 'scenario_off']) {
      expect(describeResult({ action: 'apply', state }, true)).toContain('旧版本留下的权限申请记录')
      expect(describeResult({ action: 'apply', state }, false)).toContain('earlier version')
    }
    expect(describeResult({ state: 'unknown' }, true)).toContain('发布结果未知')
    expect(describeResult({ state: 'unknown' }, false)).toContain('result is unknown')
    expect(describeResult({ state: 'version_conflict' }, true)).toContain('&rebase=online')
    expect(describeResult({ state: 'version_conflict' }, false)).toContain('&rebase=online')
    expect(describeResult({ state: 'online' }, false)).toBe('Online.')
    expect(describeResult({ state: 'weird' }, true)).toBe('当前状态：weird。')
  })
})
