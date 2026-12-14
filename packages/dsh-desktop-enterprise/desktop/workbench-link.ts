/**
 * F009 D1 (plan v1.4 §4.8 items 6 and 10): a `bisheng://workbench/*` link opened by an external
 * tool. The link only asks; this module checks the directory, the login and the permission,
 * puts the decision in a native message box the page cannot reach, runs the same main-process
 * publish actions the conversation tool uses, and records the outcome in the project.
 */
import { dialog as electronDialog, type BrowserWindow, type MessageBoxOptions, type MessageBoxReturnValue } from 'electron'
import type { WorkbenchDeepLink } from 'dsh-desktop-enterprise/deep-link'
import { CloudPublishError, readPublishProgress, writePublishProgress } from './cloud-publish'
import { isActivePublishState } from './publish-tracker'

export interface WorkbenchLinkDesktop {
  snapshot(): { connected: boolean; connectionKey?: string; base?: string }
  cloudPublish(input: unknown, signal?: AbortSignal): Promise<unknown>
  workbenchCloudContext(input: unknown): Promise<unknown>
}

export interface WorkbenchLinkDialog {
  showMessageBox(window: BrowserWindow, options: MessageBoxOptions): Promise<MessageBoxReturnValue>
}

export type WorkbenchLinkOutcome =
  | { outcome: 'done'; action: WorkbenchDeepLink['action']; result: Record<string, unknown> }
  | { outcome: 'cancelled'; action: WorkbenchDeepLink['action'] }
  | { outcome: 'refused'; action: WorkbenchDeepLink['action']; reason: string }
  | { outcome: 'unsupported'; action: WorkbenchDeepLink['action'] }

const COPY = {
  zh: {
    title: 'BISHENG 客户端', confirmTitle: 'BISHENG 客户端确认', ok: '好', cancel: '取消', publish: '发布',
    notConnected: '客户端还没登录企业账号。请先在客户端登录，再重新打开这个链接。',
    tryUnsupported: '这个版本的 BISHENG 不能从链接启动本机试用。请在 BISHENG 的开发对话里让 AI 调用 bisheng_cloud_workbench 的 try 操作。',
    tryQuestion: (name: string) => `把「${name}」装到这台 BISHENG 试用？`, try: '试用',
    tryFacts: { local: '数据与日志：项目目录下的 .local/（不会上传）', identity: '以谁的身份访问：当前登录的企业账号（等级 owner）', command: (command: string, cwd: string) => `将在本机执行：${command}\n工作目录：${cwd}` },
    tryNoStartup: (reason: string) => `这个项目的云端服务没法启动：${reason}`,
    tryStarted: '本机云端服务已启动，开发版工作台包正在安装。装好后在左上角「工作台」里切换；结果写在项目的 .bisheng/desktop-publish.json。',
    tryLogs: (logs: string) => `服务日志：${logs}`,
    notProject: (reason: string) => `这个目录不能发布：${reason}`,
    runtimeOff: '公司服务器还没开通云端服务，暂时不能发布带云端能力的工作台。',
    noPermission: '你的角色还没有开通「插件和工作台 → 使用云端服务」，这个权限不能在客户端里申请。请联系企业管理员：在管理后台「系统 → 角色管理」里找到你所在的角色，勾上「插件和工作台 → 使用云端服务」并保存，开通后再发布。',
    publishQuestion: (name: string) => `把「${name}」发布到企业？`,
    publishDetail: (facts: string[]) => facts.join('\n'),
    applyGranted: '你已经有「插件和工作台 → 使用云端服务」权限，不用申请，直接发布即可。',
    rebaseLink: (url: string) => `合并好后打开这个链接重新发布：\n${url}`,
    permissionUnknown: '暂时查不到你的权限状态。「插件和工作台 → 使用云端服务」不能在客户端里申请，由企业管理员在管理后台「系统 → 角色管理」里给角色勾选；可以稍后再试，或直接请管理员确认。',
    facts: { path: (directory: string) => `项目目录：${directory}`, type: '类型：云端工作台（工作台包 + 云端服务）', pkg: (name: string, version: string) => `工作台包：${name}${version ? ` v${version}` : ''}`, service: (files: number, size: string) => `云端服务：${files} 个文件，${size}`, server: (base: string) => `发布到：${base}`, update: (version: string) => `更新：企业里已有这个工作台${version ? `（线上 v${version}）` : ''}，这次作为新版本提交`, conflict: (slug: string) => `注意：标识 ${slug} 已被同事的工作台占用，平台会拒绝`, approvers: '审批人：由企业的审批流程指定，提交后可查', visibility: '谁能看到：一开始只有你；你是所有者，可以在管理后台授权给同事', identity: '以谁的身份：当前登录的企业账号', rebase: '基准：以企业里当前的线上版本为基准提交（你已把线上的改动合并进本机项目）' },
    result: {
      started: () => '本机云端服务已启动。',
      installed: () => '开发版已装到本机。',
      submitted: (approvers: string[]) => `已提交，正在平台检查${approvers.length ? `；审批人：${approvers.join('、')}` : ''}。进度写在项目的 .bisheng/desktop-publish.json。`,
      waiting_approval: (approvers: string[]) => `已提交，等待审批${approvers.length ? `：${approvers.join('、')}` : ''}。进度写在项目的 .bisheng/desktop-publish.json。`,
      checking: () => '已提交，平台检查中。进度写在项目的 .bisheng/desktop-publish.json。',
      online: () => '已上线。',
      rejected: (reason: string) => `被驳回${reason ? `：${reason}` : ''}。`,
      failed: (reason: string, action: string) => `${action === 'apply' ? '申请失败' : action === 'try' ? '试用失败' : action === 'status' ? '查询失败' : '发布失败'}${reason ? `：${reason}` : ''}。`,
      need_permission: () => '需要「插件和工作台 → 使用云端服务」权限，这次没有提交。请联系企业管理员：在管理后台「系统 → 角色管理」里找到你所在的角色，勾上「插件和工作台 → 使用云端服务」并保存，开通后再发布。',
      version_conflict: () => '企业里这个工作台已经有更新的版本，本机的内容不是基于它改的，这次没有提交。先在管理后台「构建 → 插件和工作台」看线上版本改了什么、合并进本机项目；合并好后打开带 &rebase=online 的发布链接（见下方），或在对话里说「已合并，按线上最新版本发布」，以线上版本为基准重新发布。',
      pending: (approvers: string[]) => `申请已提交${approvers.length ? `，审批人：${approvers.join('、')}` : ''}。`,
      none: () => '这个项目还没有发布记录。',
      unknown: () => '发布结果未知：服务器没有给出可以判断的回应，这次没有记录。请先打开状态链接确认有没有提交成功，确认没有再重新发布。',
      approved: () => '权限申请已通过。',
      legacyApply: () => '这是旧版本留下的权限申请记录。「使用云端服务」现在由企业管理员在管理后台「系统 → 角色管理」里给角色勾选，请联系管理员确认。',
      other: (state: string) => `当前状态：${state}。`
    },
    statusLine: (progress: Record<string, unknown>) => {
      const lines = [`动作：${String(progress.action ?? '')}`, `状态：${String(progress.state ?? '')}`]
      if (progress.stage) lines.push(`阶段：${String(progress.stage)}`)
      if (Array.isArray(progress.approvers) && progress.approvers.length) lines.push(`审批人：${(progress.approvers as string[]).join('、')}`)
      if (progress.rejectReason) lines.push(`驳回原因：${String(progress.rejectReason)}`)
      if (progress.serverError) lines.push(`服务器暂时查不到：${String(progress.serverError)}`)
      if (progress.updatedAt) lines.push(`更新时间：${String(progress.updatedAt)}`)
      return lines.join('\n')
    }
  },
  en: {
    title: 'BISHENG', confirmTitle: 'BISHENG confirmation', ok: 'OK', cancel: 'Cancel', publish: 'Publish',
    notConnected: 'The client is not signed in to an enterprise account. Sign in first, then open the link again.',
    tryUnsupported: 'This BISHENG cannot start a local trial from a link. Ask the AI in a BISHENG development conversation to run the try action of bisheng_cloud_workbench.',
    tryQuestion: (name: string) => `Install “${name}” into this BISHENG for a local trial?`, try: 'Try',
    tryFacts: { local: 'Data and logs: .local/ inside the project (never uploaded)', identity: 'Accessed as: the signed-in enterprise account (level owner)', command: (command: string, cwd: string) => `Will run on this machine: ${command}\nWorking directory: ${cwd}` },
    tryNoStartup: (reason: string) => `The cloud service of this project cannot be started: ${reason}`,
    tryStarted: 'The local cloud service is running and the development workbench package is being installed. Switch to it under “Workbenches” once installed; the outcome is written to .bisheng/desktop-publish.json.',
    tryLogs: (logs: string) => `Service log: ${logs}`,
    notProject: (reason: string) => `This directory cannot be published: ${reason}`,
    runtimeOff: 'The company server has not enabled the cloud service, so cloud-capable workbenches cannot be published yet.',
    noPermission: 'Your role does not have “Plugins and workbenches → Use cloud service”, and it cannot be applied for from the client. Ask an enterprise administrator to open System → Role management in the admin console, find your role, tick “Plugins and workbenches → Use cloud service” and save; publish again once it is enabled.',
    publishQuestion: (name: string) => `Publish “${name}” to the enterprise?`,
    publishDetail: (facts: string[]) => facts.join('\n'),
    applyGranted: 'You already have “Plugins and workbenches → Use cloud service”; no application is needed, publish directly.',
    rebaseLink: (url: string) => `Once merged, open this link to publish again:\n${url}`,
    permissionUnknown: 'Your permission could not be checked right now. “Plugins and workbenches → Use cloud service” cannot be applied for from the client; an enterprise administrator grants it to your role under System → Role management in the admin console. Try again later, or ask the administrator to confirm.',
    facts: { path: (directory: string) => `Project directory: ${directory}`, type: 'Type: cloud workbench (workbench package + cloud service)', pkg: (name: string, version: string) => `Workbench package: ${name}${version ? ` v${version}` : ''}`, service: (files: number, size: string) => `Cloud service: ${files} files, ${size}`, server: (base: string) => `Publish to: ${base}`, update: (version: string) => `Update: the enterprise already has this workbench${version ? ` (online v${version})` : ''}; this is submitted as a new version`, conflict: (slug: string) => `Note: the slug ${slug} belongs to a colleague's workbench; the platform will refuse`, approvers: 'Approvers: set by the enterprise approval flow, visible after submission', visibility: 'Who sees it: only you at first; as owner you can authorize colleagues in the admin console', identity: 'As: the signed-in enterprise account', rebase: 'Base: the version currently online in the enterprise (you merged its changes into this project)' },
    result: {
      started: () => 'The local cloud service is running.',
      installed: () => 'The development version is installed locally.',
      submitted: (approvers: string[]) => `Submitted; platform checks are running${approvers.length ? `; approvers: ${approvers.join(', ')}` : ''}. Progress is written to .bisheng/desktop-publish.json in the project.`,
      waiting_approval: (approvers: string[]) => `Submitted and waiting for approval${approvers.length ? `: ${approvers.join(', ')}` : ''}. Progress is written to .bisheng/desktop-publish.json in the project.`,
      checking: () => 'Submitted; platform checks are running. Progress is written to .bisheng/desktop-publish.json in the project.',
      online: () => 'Online.',
      rejected: (reason: string) => `Rejected${reason ? `: ${reason}` : ''}.`,
      failed: (reason: string, action: string) => `${action === 'apply' ? 'The application failed' : action === 'try' ? 'The trial failed' : action === 'status' ? 'The status check failed' : 'Publishing failed'}${reason ? `: ${reason}` : ''}.`,
      need_permission: () => 'The “Use cloud service” permission is required; nothing was submitted. Ask an enterprise administrator to open System → Role management in the admin console, find your role, tick “Plugins and workbenches → Use cloud service” and save; publish again once it is enabled.',
      version_conflict: () => 'A newer version of this workbench is online; this project is not based on it, so nothing was submitted. Merge the online changes (admin console → Build → Plugins and workbenches), then open the publish link with &rebase=online (below), or tell the AI “merged, publish on the online version”, to publish on top of it.',
      pending: (approvers: string[]) => `Application submitted${approvers.length ? `; approvers: ${approvers.join(', ')}` : ''}.`,
      none: () => 'This project has no publish record yet.',
      unknown: () => 'The publish result is unknown: the server gave no answer that can be judged, and nothing was recorded. Open the status link first to check whether it was submitted, and publish again only if it was not.',
      approved: () => 'The permission application was approved.',
      legacyApply: () => 'This is a permission application recorded by an earlier version. “Use cloud service” is now granted to roles by an enterprise administrator under System → Role management; ask the administrator to confirm.',
      other: (state: string) => `Current state: ${state}.`
    },
    statusLine: (progress: Record<string, unknown>) => {
      const lines = [`Action: ${String(progress.action ?? '')}`, `State: ${String(progress.state ?? '')}`]
      if (progress.stage) lines.push(`Stage: ${String(progress.stage)}`)
      if (Array.isArray(progress.approvers) && progress.approvers.length) lines.push(`Approvers: ${(progress.approvers as string[]).join(', ')}`)
      if (progress.rejectReason) lines.push(`Reject reason: ${String(progress.rejectReason)}`)
      if (progress.serverError) lines.push(`Server unavailable: ${String(progress.serverError)}`)
      if (progress.updatedAt) lines.push(`Updated: ${String(progress.updatedAt)}`)
      return lines.join('\n')
    }
  }
}

function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** The line about an application that already exists under the project's slug (F009). */
function existingFact(existing: unknown, slug: string, facts: { update: (version: string) => string; conflict: (slug: string) => string }): string[] {
  if (!existing || typeof existing !== 'object') return []
  const record = existing as Record<string, unknown>
  if (record.mine === true) return [facts.update(typeof record.packageVersion === 'string' ? record.packageVersion : '')]
  return [facts.conflict(slug)]
}

export function describeResult(result: Record<string, unknown>, chinese: boolean): string {
  const copy = COPY[chinese ? 'zh' : 'en'].result
  const approvers = Array.isArray(result.approvers) ? (result.approvers as unknown[]).filter((name): name is string => typeof name === 'string') : []
  const state = String(result.state ?? '')
  switch (state) {
    case 'started': return copy.started()
    case 'installed': return copy.installed()
    case 'submitted': return copy.submitted(approvers)
    case 'waiting_approval': return copy.waiting_approval(approvers)
    case 'checking': return copy.checking()
    case 'online': return copy.online()
    case 'rejected': return copy.rejected(typeof result.rejectReason === 'string' ? result.rejectReason : '')
    case 'failed': {
      // A fresh refusal carries `message`; a recorded publish (status) nests the platform failure.
      const failure = result.failure && typeof result.failure === 'object' ? result.failure as Record<string, unknown> : undefined
      const message = [result.message, failure?.message, result.reason, failure?.code].find((value): value is string => typeof value === 'string' && value.length > 0) ?? ''
      return copy.failed(message, String(result.action ?? ''))
    }
    case 'need_permission': return copy.need_permission()
    case 'version_conflict': return copy.version_conflict()
    case 'pending': return copy.pending(approvers)
    case 'unknown': return copy.unknown()
    case 'approved': return copy.approved()
    // States only an earlier version's in-client application could record.
    case 'already_granted': case 'already_pending': case 'not_allowed': case 'scenario_off': return copy.legacyApply()
    case 'none': return copy.none()
    default: return copy.other(state)
  }
}

/**
 * Handle one accepted link. Every branch ends in a native message box; nothing happens
 * without the employee clicking the confirming button.
 */
export async function handleWorkbenchLink(link: WorkbenchDeepLink, deps: {
  desktop: WorkbenchLinkDesktop
  parent: BrowserWindow
  chinese: boolean
  dialog?: WorkbenchLinkDialog
  /** Hands a link-started trial's ticket to the page so the Harness installs the development package. */
  notifyDevInstall?: (ticket: string) => void
}): Promise<WorkbenchLinkOutcome> {
  const dialog = deps.dialog ?? electronDialog
  const copy = COPY[deps.chinese ? 'zh' : 'en']
  const inform = async (message: string, detail?: string) => {
    await dialog.showMessageBox(deps.parent, { type: 'info', title: copy.title, message, ...(detail ? { detail } : {}), buttons: [copy.ok], defaultId: 0, cancelId: 0, noLink: true })
  }
  const refuse = async (reason: string, message: string): Promise<WorkbenchLinkOutcome> => {
    await inform(message)
    return { outcome: 'refused', action: link.action, reason }
  }
  const state = deps.desktop.snapshot()
  if (!state.connected || !state.connectionKey) return refuse('not_connected', copy.notConnected)
  const connectionKey = state.connectionKey
  const call = async (body: Record<string, unknown>) => record(await deps.desktop.cloudPublish({ connectionKey, ...body }))
  // apply: the permission can no longer be applied for from the client (2026-12-11). A link copied from an
  // older prompt still gets an answer — who to ask and what to tick — and nothing is submitted or recorded.
  if (link.action === 'apply') {
    const context = record(await deps.desktop.workbenchCloudContext({ connectionKey }).catch(() => ({})))
    // The server's cloud_allowed ignores whether the cloud runtime is on, so the runtime comes first; a context that
    // could not be read says nothing either way.
    await inform(context.runtimeEnabled === false ? copy.runtimeOff : context.cloudAllowed === true ? copy.applyGranted : context.cloudAllowed === false ? copy.noPermission : copy.permissionUnknown)
    return { outcome: 'unsupported', action: link.action }
  }
  let summary: Record<string, unknown>
  try { summary = await call({ action: 'inspect', path: link.path, ...(link.action === 'try' ? { startup: true } : {}) }) } catch (error) {
    const reason = error instanceof CloudPublishError ? error.code : 'invalid_project'
    return refuse(reason, copy.notProject(error instanceof Error ? error.message : String(error)))
  }
  const project = record(summary.project)
  const manifest = record(project.manifest)
  const server = typeof summary.server === 'string' ? summary.server : state.base ?? ''
  if (link.action === 'try') {
    if (!deps.notifyDevInstall) {
      await inform(copy.tryUnsupported)
      return { outcome: 'unsupported', action: link.action }
    }
    const startup = record(summary.startup)
    // The reason names what is missing (`no_python`, a missing entry, …) so callers and the audit can tell them apart.
    if (typeof startup.error === 'string') return refuse(typeof startup.code === 'string' ? startup.code : 'no_startup', copy.tryNoStartup(startup.error))
    const command = Array.isArray(startup.command) ? (startup.command as unknown[]).filter((part): part is string => typeof part === 'string').join(' ') : ''
    const facts = [
      copy.facts.path(typeof project.path === 'string' ? project.path : link.path),
      copy.facts.pkg(typeof project.packageName === 'string' ? project.packageName : '—', typeof project.packageVersion === 'string' ? project.packageVersion : ''),
      copy.facts.service(Number(project.serviceFiles ?? 0), sizeText(Number(project.serviceBytes ?? 0))),
      copy.tryFacts.command(command || '—', typeof startup.cwd === 'string' ? startup.cwd : '—'),
      copy.tryFacts.local, copy.tryFacts.identity
    ]
    // Cancel is the default: a link raised this window, so a stray Enter must not start anything.
    const answer = await dialog.showMessageBox(deps.parent, {
      type: 'question', title: copy.confirmTitle, message: copy.tryQuestion(String(manifest.name ?? '')), detail: facts.join('\n'),
      buttons: [copy.cancel, copy.try], defaultId: 0, cancelId: 0, noLink: true
    })
    if (deps.parent.isDestroyed() || answer.response !== 1) {
      await writePublishProgress(link.path, { action: 'try', state: 'cancelled', stage: null, approvers: [], server, slug: typeof manifest.slug === 'string' ? manifest.slug : null, packageVersion: typeof project.packageVersion === 'string' ? project.packageVersion : null, application: null, rejectReason: null, failure: null, updatedAt: new Date().toISOString() }).catch(() => undefined)
      return { outcome: 'cancelled', action: link.action }
    }
    const result: Record<string, unknown> = await call({ action: 'try', path: link.path }).catch(error => ({ action: link.action, state: 'failed', message: error instanceof Error ? error.message : String(error) }))
    if (result.state === 'started' && typeof result.ticket === 'string') {
      deps.notifyDevInstall(result.ticket)
      await inform(copy.tryStarted, typeof result.logs === 'string' ? copy.tryLogs(result.logs) : undefined)
      return { outcome: 'done', action: link.action, result }
    }
    await inform(describeResult(result, deps.chinese))
    return { outcome: 'done', action: link.action, result }
  }
  if (link.action === 'status') {
    const result = await call({ action: 'status', path: link.path }).catch(error => ({ action: link.action, state: 'failed', message: error instanceof Error ? error.message : String(error) }))
    await inform(describeResult(result, deps.chinese), result.state === 'none' || result.state === 'failed' ? undefined : copy.statusLine(result))
    return { outcome: 'done', action: link.action, result }
  }
  // publish
  const context = record(await deps.desktop.workbenchCloudContext({ connectionKey }).catch(() => ({})))
  if (context.runtimeEnabled === false) return refuse('runtime_disabled', copy.runtimeOff)
  if (context.cloudAllowed === false) return refuse('no_permission', copy.noPermission)
  const facts = [
    copy.facts.path(typeof project.path === 'string' ? project.path : link.path),
    copy.facts.type,
    copy.facts.pkg(typeof project.packageName === 'string' ? project.packageName : '—', typeof project.packageVersion === 'string' ? project.packageVersion : ''),
    copy.facts.service(Number(project.serviceFiles ?? 0), sizeText(Number(project.serviceBytes ?? 0))),
    ...existingFact(summary.existing, String(manifest.slug ?? ''), copy.facts),
    copy.facts.server(server), copy.facts.approvers, copy.facts.visibility, copy.facts.identity,
    ...(link.rebaseOnline ? [copy.facts.rebase] : [])
  ]
  const answer = await dialog.showMessageBox(deps.parent, {
    type: 'question', title: copy.confirmTitle, message: copy.publishQuestion(String(manifest.name ?? '')), detail: copy.publishDetail(facts),
    buttons: [copy.cancel, copy.publish], defaultId: 0, cancelId: 0, noLink: true
  })
  if (deps.parent.isDestroyed() || answer.response !== 1) {
    // Declining this box must not lose track of an earlier release still in flight (its deployment id is in the record).
    const previous = await readPublishProgress(link.path).catch(() => null)
    if (previous && previous.action === 'publish' && isActivePublishState('publish', previous.state)) return { outcome: 'cancelled', action: link.action }
    await writePublishProgress(link.path, { action: 'publish', state: 'cancelled', stage: null, approvers: [], server, slug: typeof manifest.slug === 'string' ? manifest.slug : null, packageVersion: typeof project.packageVersion === 'string' ? project.packageVersion : null, application: null, rejectReason: null, failure: null, updatedAt: new Date().toISOString() }).catch(() => undefined)
    return { outcome: 'cancelled', action: link.action }
  }
  // No usable receipt is not a failure: the server may have taken the release, so the employee checks the status first.
  const result = await call({ action: 'publish', path: link.path, ...(link.rebaseOnline ? { rebaseOnline: true } : {}) }).catch(error => error instanceof CloudPublishError && error.code === 'invalid_response'
    ? { action: link.action, state: 'unknown', message: error.message }
    : { action: link.action, state: 'failed', message: error instanceof Error ? error.message : String(error) })
  // A conflict comes with the exact link to publish on top of the online version: nobody has to edit a URL by hand.
  const rebaseUrl = (() => {
    try { const url = new URL(link.url); url.searchParams.set('rebase', 'online'); return url.toString() } catch { return `bisheng://workbench/publish?path=${encodeURIComponent(link.path)}&rebase=online` }
  })()
  await inform(describeResult(result, deps.chinese), result.state === 'version_conflict' ? copy.rebaseLink(rebaseUrl) : undefined)
  return { outcome: 'done', action: link.action, result }
}
