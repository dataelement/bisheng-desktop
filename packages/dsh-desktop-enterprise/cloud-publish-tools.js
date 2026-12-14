import { realpath } from 'node:fs/promises'
import { isAbsolute, relative } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { forgetDevPackage, isDevPackage, registerDevPackage } from './workbench-cloud.js'

/**
 * F009 C1 — `bisheng_cloud_workbench` (plan v1.4 §4.9.4): the Agent's handle on a cloud
 * workbench project. try / publish ask the employee first through the host's
 * question card (`ctx.userQuestions.ask`): the question belongs to this tool call, the
 * answer can only come from the UI, and the model only sees the outcome.
 */

export const TOOL_NAME = 'bisheng_cloud_workbench'
const ACTIONS = ['guide', 'try', 'publish', 'status']
const DESCRIPTION = '做带云端能力的 BISHENG 工作台时用。guide：取「云端工作台」规范全文；try：把项目装到这台 BISHENG 本机试用；publish：把项目发布到企业，只有用户明确要求时才调用；status：查本机试用和发布进度。返回 need_permission 表示当前账号没有「使用云端服务」权限：不能在对话里申请，告诉用户请企业管理员在管理后台「系统 → 角色管理」里给他所在的角色勾上「插件和工作台 → 使用云端服务」，开通后再继续。try、publish 都会由客户端在对话里请用户确认，你不能替用户回答，也不要催；用户取消或写了意见时按他的意思处理；返回 unanswered 表示确认卡片到期没人回答、什么都没做，告诉用户卡片已过期、说一声你再重新发起，不要说成超时或失败；publish 返回 unknown 表示服务器没给出能判断的回应、结果未知且没有记录：先用 status 查，确认没有提交成功再问用户要不要重新发布，不要说成发布失败。publish 返回 version_conflict 表示企业里有更新的线上版本、这次没提交：把 message 原样告诉用户，等用户说已合并后再以 rebase_online 重新 publish。登录和凭据都由客户端处理，你拿不到、也不需要任何令牌或密钥；不要让用户提供。'

const TRY_OPTION = '试用（推荐）'
const PUBLISH_OPTION = '发布（推荐）'
const CANCEL_OPTION = '取消'

function sizeText(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** The card body (plan §4.8 item 10): only facts the main process read from the project. */
export function publishConfirmation(summary, server, notes, rebaseOnline = false) {
  const { project } = summary
  const lines = [
    '- 类型：云端工作台（工作台包 + 云端服务）',
    `- 工作台包：${project.packageName || '（未命名）'}${project.packageVersion ? ` v${project.packageVersion}` : ''}`,
    `- 云端服务：${project.serviceFiles} 个文件，${sizeText(project.serviceBytes)}`,
    project.tables.length ? `- 数据表：${project.tables.join('、')}（删表、删列由平台预检判定，有则会再确认）` : '- 数据表：清单未声明',
    ...(summary.existing && typeof summary.existing === 'object'
      ? [summary.existing.mine === true
        ? `- 更新：企业里已有这个工作台${summary.existing.packageVersion ? `（线上 v${summary.existing.packageVersion}）` : ''}，这次作为新版本提交`
        : `- 注意：标识 ${project.manifest.slug || ''} 已被同事的工作台占用，平台会拒绝`]
      : []),
    `- 发布到：${server}`,
    `- 发布说明：${notes && notes.trim() ? notes.trim() : '（无）'}`,
    '- 审批人：由企业的审批流程指定，提交后可查',
    '- 谁能看到：一开始只有你；你是所有者，可以在管理后台授权给同事',
    '- 以谁的身份：当前登录的企业账号',
    ...(rebaseOnline ? ['- 基准：以企业里当前的线上版本为基准提交（你已把线上的改动合并进本机项目）'] : [])
  ]
  return {
    id: 'publish', header: 'BISHENG 客户端确认 · 发布到企业', question: `把「${project.manifest.name}」发布到企业？`, detail: lines.join('\n'),
    options: [{ label: PUBLISH_OPTION, description: '打包工作台包和云端服务，以你的身份提交，进入平台检查和审批' }, { label: CANCEL_OPTION, description: '不发布，回到对话' }]
  }
}

/** Local trial card (plan §4.10): what gets installed, what gets started, where its data lives. */
export function tryConfirmation(summary) {
  const { project } = summary
  const lines = [
    `- 工作台包：${project.packageName || '（未命名）'}${project.packageVersion ? ` v${project.packageVersion}` : ''}（装到这台 BISHENG，标「开发版」）`,
    `- 云端服务：${project.serviceFiles} 个文件，${sizeText(project.serviceBytes)}；运行时 ${project.manifest.runtime}，在本机 127.0.0.1 启动`,
    `- 数据与日志：项目目录下的 .local/（不会上传）`,
    `- 以谁的身份访问：当前登录的企业账号（等级 owner）`,
    summary.localTrial ? '- 已有一个本机服务在跑，会先停掉再重启' : '- 这次是首次试用'
  ]
  return {
    id: 'try', header: 'BISHENG 客户端确认 · 本机试用', question: `把「${project.manifest.name}」装到这台 BISHENG 试用？`, detail: lines.join('\n'),
    options: [{ label: TRY_OPTION, description: '启动本机云端服务并安装开发版工作台包' }, { label: CANCEL_OPTION, description: '先不装' }]
  }
}

/** What the confirmation card is told the employee did not answer in time; the Agent must say so, not "cancelled". */
export const UNANSWERED = Object.freeze({
  state: 'unanswered',
  message: '确认卡片在等待时限内没有被回答，已经过期，什么都没有做（没有安装或发布）。请告诉用户：卡片已过期，说一声就重新发起，到时请在对话里的「BISHENG 客户端确认」卡片上点选项。'
})

/**
 * How long the confirmation card waits for the employee. The tool call has 30 minutes in all, and after the card
 * a publish may still spend several minutes uploading and reading status, so the window is at most 15 minutes.
 * The window is not a hard ceiling on the wall clock: while the employee has the card focused or is editing it, the
 * Client pauses the countdown and the Host does not time it; an answer given then still returns to this call.
 */
export function confirmationWaitMs(value = process.env.BISHENG_CONFIRM_WAIT_MS) {
  const number = Number(value)
  // Any positive finite value counts (rounded down, at least 1 second); anything else means the default.
  return Number.isFinite(number) && number > 0 ? Math.min(Math.max(Math.floor(number), 1_000), 15 * 60 * 1000) : 15 * 60 * 1000
}
export const CONFIRMATION_WAIT_MS = confirmationWaitMs()

/**
 * Ask the employee through the confirmation card as a *timed* wait: the card shows a countdown, and when it
 * ends unanswered the Harness settles the call with `{ pending: true }` instead of letting the tool call run into
 * its own timeout — that pending result is the "unanswered" case. The card belongs to this tool call and is gone
 * after that, so the employee is asked to have it raised again.
 * Why "gone" and not "still answerable": a pending question stays answerable only when the Harness tracks it as
 * `continued`, and that tracking is limited to calls of the `ask_user_question` tool itself
 * (`@deepseek-ai/dsh-user-questions` projection: `event.data.name !== ASK_USER_QUESTION_TOOL` → not tracked). The
 * Client keeps a card only while its request is live or the projection lists its call
 * (`dsh-client-ui-user-questions` `publishContinuedQuestions` → `card.remove()`), so this tool's card is removed when
 * the window ends and a later click cannot reach the agent. Checked on a real Desktop (2026-12-14): after the
 * window the card and its buttons are gone and nothing is installed.
 * Known limit: when no Client is attached to answer (no window showing the conversation), the timed wait still
 * runs its whole window before settling as pending, so the employee hears "expired" without having seen a card.
 * On Desktop the conversation is always shown in a window, so this needs a session driven elsewhere.
 * A cancelled tool call (`ASK_ABORTED`) and any other error surface.
 *
 * Two modes, and only the first one promises a deadline:
 * - **Timed** — the host offers `askTimed` and the call comes from a live agent (`exec.agent`): countdown on the
 *   card, the window above, and the "unanswered" answer when it ends.
 * - **Untimed (compatibility)** — an older host without `askTimed`, or a call made without an agent: a plain
 *   `ask` with no countdown. It waits until the employee answers or the tool call itself is cancelled (its own
 *   30-minute limit included), and that cancellation surfaces as the error it is; nothing here claims the card
 *   "expired". The one exception is a host that itself rejects with `ASK_TIMED_OUT`: that host closed the card, so
 *   "unanswered" is still the truth. The Harness version V1.5.0 ships provides `askTimed`, and every call from a
 *   conversation has an agent, so Desktop always runs timed.
 */
export function confirmationMode(userQuestions, exec) {
  return exec.agent && typeof userQuestions.askTimed === 'function' ? 'timed' : 'untimed'
}

export async function askConfirmation(userQuestions, request, exec) {
  const scoped = { ...request, ...(exec.agent ? { agent: exec.agent } : {}), signal: exec.signal }
  try {
    if (confirmationMode(userQuestions, exec) === 'timed') {
      const result = await userQuestions.askTimed({ ...scoped, wait: { callId: exec.callId, timed: true } }, exec.callId, CONFIRMATION_WAIT_MS)
      return result && result.pending === true ? { answers: [] } : result
    }
    return await userQuestions.ask({ ...scoped, wait: { callId: exec.callId } })
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ASK_TIMED_OUT' && !exec.signal?.aborted) return { answers: [] }
    throw error
  }
}

/** The outcome of one card: the chosen option, or the employee's own words standing in for a cancel. */
export function readDecision(answer, questionId, approveLabel) {
  const item = (answer?.answers || []).find(entry => entry.id === questionId)
  // No answer item at all: the card expired or was never answered. An explicit "取消" always carries an item.
  if (!item) return { approved: false, unanswered: true }
  const custom = typeof item.custom === 'string' && item.custom.trim() ? item.custom.trim() : undefined
  const approved = !custom && Array.isArray(item.selected) && item.selected.includes(approveLabel)
  return approved ? { approved: true } : { approved: false, ...(custom ? { userNote: custom } : {}) }
}

/** Install the development package the main process packed, then let it reach the local service. */
export async function installDevelopmentPackage(manager, started, call, path, exec) {
  if (!manager?.installBundle) return { state: 'failed', reason: 'plugin_manager_unavailable', message: 'Plugin Manager is unavailable in this session.' }
  const requestId = `cloud-trial-${exec?.callId ?? Date.now()}`
  const cancel = () => { void manager.cancelInstall?.(requestId)?.catch?.(() => undefined) }
  exec?.signal?.addEventListener('abort', cancel, { once: true })
  let result
  try {
    result = await manager.installBundle(started.spec, { expectedName: started.packageName, expectedVersion: started.version, replace: true, requestId })
  } catch (error) {
    await call({ action: 'stopTry', path }).catch(() => undefined)
    return { state: 'failed', reason: 'install_failed', message: error?.message || String(error), localUrl: started.localUrl, logs: started.logs }
  } finally { exec?.signal?.removeEventListener('abort', cancel) }
  const application = result?.application
  if (!['applied', 'restart-required'].includes(application)) {
    await call({ action: 'stopTry', path }).catch(() => undefined)
    return { state: 'failed', reason: 'install_failed', application: application ?? null, message: result?.error?.diagnostic || result?.error?.message || 'Plugin Manager did not install the development package.', localUrl: started.localUrl, logs: started.logs }
  }
  registerDevPackage(started.packageName)
  let saved = {}
  try { saved = await call({ action: 'tryInstalled', path, application }) } catch { /* the trial is running even if the record could not be written */ }
  return { state: 'installed', application, packageName: started.packageName, version: started.version, localUrl: started.localUrl, logs: started.logs, restartRequired: application === 'restart-required', ...(saved.updatedAt ? { recordedAt: saved.updatedAt } : {}) }
}

/**
 * AC-07: once the publish is online, the local development version gives way to the enterprise
 * version of the same package (same replacement path as the market); the local service stops.
 */
export async function replaceDevelopmentWithEnterprise({ manager, packages, market, packageName, call, path, install }) {
  if (!packageName || !isDevPackage(packageName)) return undefined
  let catalog
  try { catalog = await market().catalog() } catch (error) { return { state: 'pending', reason: 'catalog_unavailable', message: error?.message } }
  const item = (catalog?.data || []).find(entry => entry.packageName === packageName)
  if (!item) return { state: 'pending', reason: 'enterprise_not_visible', message: 'The enterprise catalog does not list this workbench for the account yet.' }
  try {
    const installed = await install(manager, packages, item.id)
    if (installed.status !== 200) return { state: 'failed', reason: 'install_failed', message: installed.body?.error, catalogId: item.id }
    forgetDevPackage(packageName)
    await call({ action: 'stopTry', path }).catch(() => undefined)
    return { state: 'replaced', catalogId: item.id, application: installed.body.application, restartRequired: installed.body.restartRequired === true }
  } catch (error) { return { state: 'failed', reason: 'install_failed', message: error?.message || String(error), catalogId: item.id } }
}

export function registerCloudPublishTool(ctx, { request, account, market, installEnterprise }) {
  const installEnterpriseWorkbench = installEnterprise ?? (async () => ({ status: 503, body: { error: 'Enterprise install is unavailable.' } }))
  // One confirmation at a time (plan §4.9.4): the conversation card and the link's native box share this lock.
  let confirming = false
  // A publish answer without a usable receipt is not a failure: the server may have taken it, so it reads as unknown.
  // The main process's errors reach this plugin through the credential broker, which carries the code as `errorCode`
  // (`requestBrokerJson`); an in-process error carries it as `code`.
  const codeOf = error => (typeof error?.code === 'string' && error.code) || (typeof error?.errorCode === 'string' && error.errorCode) || undefined
  const describe = error => ({ state: codeOf(error) === 'invalid_response' ? 'unknown' : 'failed', reason: codeOf(error) || 'request_failed', message: error?.message || String(error) })
  ctx.inject(['tools', 'sandboxPolicy', 'userQuestions', 'pluginManager', 'enterpriseWorkbenchPackages'], scoped => {
    scoped.tools.register(defineTool({
      name: TOOL_NAME,
      description: DESCRIPTION,
      parameters: {
        action: { type: 'string', enum: ACTIONS, required: true },
        path: { type: 'string', description: '项目绝对路径（try、publish、status 必填）：含 bisheng-app.yaml 且 kind: workbench 的目录。' },
        notes: { type: 'string', description: 'publish 用：一句发布说明，原样显示在确认卡片里。' },
        rebase_online: { type: 'boolean', description: 'publish 用：只在上一次 publish 返回 version_conflict、且用户明确说已把线上版本的改动合并进本机项目之后才传 true，以企业里当前的线上版本为基准提交；确认卡片会写明。其他情况不要传。' }
      },
      output: { schema: { type: 'object', additionalProperties: true, properties: {} }, render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
      timeoutMs: 30 * 60 * 1000,
      isConcurrencySafe: () => false,
      presentCall: args => ({ card: 'generic', kind: 'execute', title: `BISHENG 云端工作台 · ${args?.action ?? ''}`, rawInput: args }),
      async execute(input, exec) {
        exec.signal?.throwIfAborted()
        const action = input?.action
        if (!ACTIONS.includes(action)) throw new Error(`Unsupported action; use one of ${ACTIONS.join(', ')}.`)
        const state = account.state()
        if (!state?.connected || !state.connectionKey) return { state: 'failed', reason: 'not_connected', message: '客户端还没登录企业账号，请先在客户端登录。' }
        const call = body => request({ ...body, connectionKey: state.connectionKey })
        let path
        if (['try', 'publish', 'status'].includes(action)) {
          if (typeof input.path !== 'string' || !isAbsolute(input.path)) throw new Error('path must be the absolute path of the project directory.')
          const policy = scoped.sandboxPolicy.resolve(exec.agent ? { session: exec.agent.session } : {})
          if (action !== 'status' && !['workspace-write', 'danger-full-access'].includes(policy.mode)) throw new Error('A writable session is required to try or publish a workbench.')
          path = await realpath(input.path)
          if (policy.mode === 'workspace-write' && policy.workspaceRoot) {
            const inside = relative(await realpath(policy.workspaceRoot), path)
            if (inside.startsWith('..') || isAbsolute(inside)) throw new Error('The project must be inside this conversation’s workspace.')
          }
        }
        exec.signal?.throwIfAborted()
        if (action === 'guide') {
          try { return await call({ action: 'guide' }) } catch (error) { return describe(error) }
        }
        if (action === 'status') {
          let progress
          try { progress = await call({ action: 'status', path }) } catch (error) { return describe(error) }
          if (progress?.state === 'online' && market) {
            const replaced = await replaceDevelopmentWithEnterprise({ manager: scoped.pluginManager, packages: scoped.enterpriseWorkbenchPackages, market, packageName: progress.packageName, call, path, install: installEnterpriseWorkbench })
            if (replaced) return { ...progress, enterpriseVersion: replaced }
          }
          return progress
        }
        if (confirming) throw new Error('Another BISHENG confirmation is still open; wait for the employee to answer it first.')
        confirming = true
        try {
          if (action === 'try') {
            let summary
            try { summary = await call({ action: 'inspect', path }) } catch (error) { return describe(error) }
            const answer = await askConfirmation(scoped.userQuestions, { questions: [tryConfirmation(summary)] }, exec)
            const decision = readDecision(answer, 'try', TRY_OPTION)
            if (decision.unanswered) return { ...UNANSWERED }
            if (!decision.approved) return { state: 'cancelled', ...(decision.userNote ? { userNote: decision.userNote } : {}) }
            exec.signal?.throwIfAborted()
            let started
            try { started = await call({ action: 'try', path }) } catch (error) { return describe(error) }
            if (started.state !== 'started') return started
            return installDevelopmentPackage(scoped.pluginManager, started, body => call(body), path, exec)
          }
          // publish: the card shows what the main process read from the project, never the model's words.
          let summary
          try { summary = await call({ action: 'inspect', path }) } catch (error) { return describe(error) }
          const notes = typeof input.notes === 'string' ? input.notes : ''
          const answer = await askConfirmation(scoped.userQuestions, { questions: [publishConfirmation(summary, summary.server, notes, input.rebase_online === true)] }, exec)
          const decision = readDecision(answer, 'publish', PUBLISH_OPTION)
          if (decision.unanswered) return { ...UNANSWERED }
          if (!decision.approved) return { state: 'cancelled', ...(decision.userNote ? { userNote: decision.userNote } : {}) }
          exec.signal?.throwIfAborted()
          try { return await call({ action: 'publish', path, ...(notes ? { notes } : {}), ...(input.rebase_online === true ? { rebaseOnline: true } : {}) }) } catch (error) { return describe(error) }
        } finally { confirming = false }
      }
    }))
  })
}
