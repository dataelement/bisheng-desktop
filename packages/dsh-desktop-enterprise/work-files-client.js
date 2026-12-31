const NS = 'enterprise-work-files'
const copy = {
  zh: {
    localFile: '本机文件', synced: '已上云', cloudReady: '云端副本可下载', cloudUnknown: '云端状态未知',
    cloudVersion: '本机有更新，本次操作仅针对云端旧版。', localVersion: '本机版本', refreshCloud: '云端副本已移除或不可用，请刷新资料库。',
    updated: '本机有更新', unavailableFile: '源文件不可用', retryUpload: '重试上传', uploading: '上传中',
    uploadTitle: '上传到企业资料库', agreeUpload: '我同意上传这份原件', agreeAdd: '我同意将此版本加入所选目录',
    confirmUpload: '确认上传', confirmAdd: '确认加入', confirmRemove: '确认移除', modified: '修改于', current: '当前企业',
    removeTitle: '移除“{name}”的云端副本？', destination: '资料库', chooseSpace: '请选择知识空间',
    department: '部门知识空间', joined: '我加入的', created: '我创建的', selectSpace: '选择知识空间',
    tenant_quota: '企业资料库空间不足，请联系管理员释放空间或扩容后重试。', personal_quota: '个人资料空间不足，请移除不再需要的云端副本后重试。',
    file_too_large: '单个文件不能超过 100 MB，请减小文件后重试。', failedUpload: '上传未完成',
    title: '资料库', name: '名称', source: '来源', size: '大小', date: '修改时间', actions: '操作', more: '更多操作',
    local: '本机', both: '本机 · 云端', cloud: '云端', open: '打开', reveal: '在文件夹中显示',
    upload: '上传', replace: '上传新版本', check: '检查新版本', remove: '移除云端副本', add: '加入知识空间',
    invalidUpload: '文件名或内容校验失败，请检查名称、文件大小和内容后重试。',
    changed: '文件、账号或云端版本已变化，请刷新后重新确认。', denied: '请检查企业登录状态及文件权限。',
    unavailable: '云端资料暂不可用，本机文件仍可打开。', missing: '文件已移除或不可用，请刷新后重试。',
    cancel: '取消', retry: '刷新', pending: '处理中…', loading: '正在读取资料…',
    private: '仅本人可见', search: '搜索文件名', clearSearch: '清除', all: '全部来源', work: '工作', filter: '来源筛选，当前{name}',
    count: '共 {name} 个文件', loaded: '已加载 {name} 个文件', usage: '个人存储空间', viewUsage: '查看用量', unlimited: '不限',
    download: '下载', noMatch: '未找到匹配文件', emptyWork: '暂无工作文件', emptyChat: '暂无对话文件',
    chatHint: '对话中生成的文件会自动出现在这里。', workHint: '工作中生成的文件会自动出现在这里。', clear: '清空筛选', viewAll: '查看全部文件',
    empty: '还没有文件', emptyHint: '对话和工作中生成的文件会自动出现在这里。', localHint: '本机文件经你确认后才会上传。', start: '新建会话',
    chat: '对话', original: '查看原会话', hide: '从资料库移除', hideTitle: '从资料库移除“{name}”？', hideHint: '仍可在原会话下载，不会释放存储空间。', hidden: '已从资料库移除',
    chatError: '对话文件暂时无法加载。', chatSync: '正在整理历史对话文件。', chatPartial: '部分历史对话文件暂不可用。', moreChat: '加载更多', copying: '正在加入知识空间',
    privacy: '原件将从本机上传到企业服务器，仅本人可见，可用同一账号在手机下载。预计保留 30 天。',
    old: '上传完成后，手机将下载新版，知识空间副本不变。',
    removal: '手机将无法再从资料库下载。已签发的链接最多还能使用 5 分钟。本机、已下载和知识空间的文件都会保留。',
    independent: '将另存一份云端文件，有目录权限的成员可见。移除个人副本不影响空间文件。',
    folder: '选择子目录', back: '上一级', root: '根目录',
    noSpace: '没有可写入的知识空间', version: '版本', same: '云端已有相同内容，无需重复上传。',
    fail: '操作未完成，请刷新核对文件状态后重试。', limit: '上传受限，请检查文件大小和可用空间后重试。', busy: '当前请求过多，请稍后再试。',
    awaitingApproval: '已提交，等待知识空间审批', queued: '已加入知识空间，等待处理', processing: '已加入知识空间，正在处理文件',
    processingFailed: '文件已登记，请在知识空间查看处理异常',
    uploaded: '已上传至我的资料，手机可下载', copied: '已加入知识空间', removed: '已移除云端副本'
  },
  en: {
    localFile: 'Local file', synced: 'Uploaded', cloudReady: 'Cloud copy available', cloudUnknown: 'Cloud status unknown',
    cloudVersion: 'Local edits are newer. This action only affects the previous cloud version.', localVersion: 'Local version', refreshCloud: 'This copy was removed or is unavailable. Refresh your library.',
    updated: 'Local changes', unavailableFile: 'Source unavailable', retryUpload: 'Retry', uploading: 'Uploading',
    uploadTitle: 'Upload to enterprise library', agreeUpload: 'I agree to upload this original', agreeAdd: 'I agree to add this version to the selected folder',
    confirmUpload: 'Confirm upload', confirmAdd: 'Confirm addition', confirmRemove: 'Confirm removal', modified: 'Modified', current: 'Current enterprise',
    removeTitle: 'Remove cloud copy of “{name}”?', destination: 'Library', chooseSpace: 'Choose a knowledge space',
    department: 'Department', joined: 'Joined', created: 'Created by me', selectSpace: 'Select knowledge space',
    tenant_quota: 'Enterprise storage is full. Ask an administrator to free space or increase capacity, then retry.', personal_quota: 'Personal storage is full. Remove unneeded cloud copies, then retry.',
    file_too_large: 'The maximum file size is 100 MB. Reduce the file size and retry.', failedUpload: 'Upload incomplete',
    title: 'Library', name: 'Name', source: 'Source', size: 'Size', date: 'Modified', actions: 'Actions', more: 'More actions',
    local: 'Local', both: 'Local · Cloud', cloud: 'Cloud', open: 'Open', reveal: 'Show in folder',
    upload: 'Upload', replace: 'Upload new version', check: 'Check for changes', remove: 'Remove cloud copy', add: 'Add to knowledge space',
    invalidUpload: 'File validation failed. Check the name, size and contents, then retry.',
    changed: 'File, account or cloud version changed. Refresh and confirm again.', denied: 'Check enterprise sign-in and file access.',
    unavailable: 'Cloud files unavailable. You can still open local files.', missing: 'File unavailable. Refresh and try again.',
    cancel: 'Cancel', retry: 'Refresh', pending: 'Working…', loading: 'Loading files…',
    private: 'Only visible to you', search: 'Search by file name', clearSearch: 'Clear', all: 'All sources', work: 'Work', filter: 'Filter by source, currently {name}',
    count: '{name} files', loaded: '{name} files loaded', usage: 'Personal storage', viewUsage: 'View usage', unlimited: 'Unlimited',
    download: 'Download', noMatch: 'No matching files', emptyWork: 'No work files yet', emptyChat: 'No chat files yet',
    chatHint: 'Files created in chats appear here automatically.', workHint: 'Files created in Work appear here automatically.', clear: 'Clear filters', viewAll: 'View all files',
    empty: 'No files yet', emptyHint: 'Files from Chat and Work appear here automatically.', localHint: 'Local files are only uploaded with your confirmation.', start: 'New session',
    chat: 'Chat', original: 'Open conversation', hide: 'Remove from library', hideTitle: 'Remove “{name}” from the library?', hideHint: 'The original is still available in the conversation. Storage usage will not change.', hidden: 'Removed from library',
    chatError: 'Chat files could not be loaded.', chatSync: 'Organizing past chat files.', chatPartial: 'Some past chat files are unavailable.', moreChat: 'Load more', copying: 'Adding to knowledge space',
    privacy: 'Upload the original from this computer to your enterprise server. Only you can access it, including on your phone. Expected retention is 30 days.',
    old: 'Your phone will get the new version. Knowledge space copies stay unchanged.',
    removal: 'Library downloads will stop. Existing links may work for 5 more minutes. Local files, downloads and knowledge space copies stay.',
    independent: 'Members with folder access can view this copy. It stays when you remove your personal cloud copy.',
    folder: 'Choose subfolder', back: 'Up one level', root: 'Root',
    noSpace: 'No writable knowledge spaces', version: 'Version', same: 'The same content is already in the cloud.',
    fail: 'Could not complete this action. Refresh and check file status before retrying.', limit: 'Check the file size and available storage before retrying.', busy: 'Too many requests. Try again later.',
    awaitingApproval: 'Submitted for knowledge space approval', queued: 'Added to knowledge space. Queued for processing.',
    processing: 'Added to knowledge space. Processing file.',
    processingFailed: 'File registered. Check the processing error in the knowledge space.',
    uploaded: 'Uploaded to My files', copied: 'Added to knowledge space', removed: 'Cloud copy removed'
  }
}

async function request(body, signal) {
  const response = await fetch('/api/enterprise.work-files', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal
  })
  if (!response.ok) {
    const code = response.status === 413 ? (await response.json().catch(() => null))?.code : undefined
    throw Object.assign(new Error('Work file request failed'), { status: response.status, code })
  }
  return response.json()
}

function errorKey(error, kind) {
  if (kind === 'upload' && error.status === 422) return 'invalidUpload'
  if (error.status === 413 && ['tenant_quota', 'personal_quota', 'file_too_large'].includes(error.code)) return error.code
  return ({ 401: 'denied', 403: 'denied', 404: 'missing', 409: 'changed', 410: 'missing', 413: 'limit', 429: 'busy' })[error.status] || 'fail'
}

function formatSize(bytes) {
  return bytes >= 1024 * 1024 ? (bytes / (1024 * 1024)).toFixed(1) + ' MB' : (bytes / 1024).toFixed(1) + ' KB'
}

function copyMessage(result) {
  if (result.status === 'copying') return 'copying'
  if (result.status === 'failed' || result.status === 'rejected') return 'fail'
  if (result.status === 'approving' || result.pending_approval) return 'awaitingApproval'
  // KnowledgeFileStatus values from the platform. Registration can precede indexing.
  if (result.processing_status === 5) return 'queued'
  if ([1, 4].includes(result.processing_status)) return 'processing'
  if ([3, 6, 7].includes(result.processing_status)) return 'processingFailed'
  return 'copied'
}

function coordinates(row) {
  if (row.output) return 'local-output:' + row.sourceId
  return 'api/present.open?' + new URLSearchParams({ sessionId: row.sessionId, seq: row.seq, index: row.index })
}

const fileIcons = {
  DOC: 'Doc', DOCX: 'Doc', WPS: 'Doc', PPT: 'Pptx', PPTX: 'Pptx', DPS: 'Pptx', XLS: 'Xls', XLSX: 'Xls', ET: 'Xls',
  CSV: 'Csv', MD: 'Md', MARKDOWN: 'Md', HTML: 'Html', HTM: 'Html', MP3: 'Audio', WAV: 'Audio', M4A: 'Audio',
  AAC: 'Audio', FLAC: 'Audio', OGG: 'Audio', MP4: 'Video', MOV: 'Video', WEBM: 'Video', AVI: 'Video', MKV: 'Video'
}

function displaySize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = bytes ? Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1) : 0
  return Number((bytes / 1024 ** i).toFixed(1)) + units[i]
}

function modifiedTime(row) {
  if (row.chat) return row.time
  if (row.remote && !row.changed && row.remote.modified_at_ms != null) return row.remote.modified_at_ms
  return row.modified ?? row.time
}

function displayDate(time) {
  if (time == null) return '—'
  const date = new Date(time)
  const pad = n => String(n).padStart(2, '0')
  return date.getFullYear() + '/' + pad(date.getMonth() + 1) + '/' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
}

function combine({ local, cloud }, previous) {
  // The bridge returns local results even if the cloud request failed.
  const items = cloud.unavailable ? previous.map(row => row.remote).filter(Boolean) : cloud.items
  const bySource = new Map(items.map(item => [item.source_id, item]))
  const rows = local.map(row => {
    const remote = bySource.get(row.sourceId)
    bySource.delete(row.sourceId)
    return { ...row, remote, cloudUnknown: !!cloud.unavailable, cloudDisabled: !!cloud.disabled, url: coordinates(row) }
  })
  for (const remote of bySource.values()) rows.push({ sourceId: remote.source_id, filename: remote.filename, sessionId: remote.session_id, remote, cloudUnknown: !!cloud.unavailable })
  const counts = new Map()
  for (const row of rows) {
    const name = row.filename.normalize().toLowerCase()
    counts.set(name, (counts.get(name) || 0) + 1)
  }
  for (const row of rows) {
    if (counts.get(row.filename.normalize().toLowerCase()) > 1) {
      row.hint = [row.folder, row.time && new Date(row.time).toLocaleString(), '#' + row.sourceId.slice(0, 8)].filter(Boolean).join(' · ')
    }
  }
  return rows
}

export function installWorkFiles(ctx, React, { Modal, Button, Menu, Checkbox, Toast, FileTypeIcon }, navigation) {
  const h = React.createElement
  const paths = {
    lock: 'M5 11h14q2 0 2 2v7q0 2-2 2H5q-2 0-2-2v-7q0-2 2-2M7 11V7a5 5 0 0 1 10 0v4M12 16v1',
    search: 'M17.5 17.5 22 22M19 10.5a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0',
    clear: 'M6 6l12 12M6 18 18 6', check: 'm5 12 4 4L19 6', chevron: 'm6 9 6 6 6-6',
    desc: 'M12 5v14m-7-7 7 7 7-7', asc: 'M12 19V5m-7 7 7-7 7 7', next: 'M5 12h14m-7-7 7 7-7 7',
    cloud: 'M6.5 19a6.5 6.5 0 1 1 6.3-8.8H17a4.4 4.4 0 1 1 0 8.8Z',
    download: 'M12 3v12m-5-5 5 5 5-5M3 15v4q0 2 2 2h14q2 0 2-2v-4',
    upload: 'M7.4 18a4.5 4.5 0 1 1-.6-8.9 5.5 5.5 0 0 1 10.4 1.2 3.9 3.9 0 1 1 .4 7.7H7.4ZM12 16v-5m-2 2 2-2 2 2',
    open: 'M13 5h6v6m0-6-8 8M19 13v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5',
    reveal: 'M3 19V6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z',
    add: 'M3.5 5.5h6A2.5 2.5 0 0 1 12 8v12a3 3 0 0 0-2.5-1.5h-6Zm17 0h-6A2.5 2.5 0 0 0 12 8v12a3 3 0 0 1 2.5-1.5h6ZM6 9h3m6 0h3',
    remove: 'M8.5 12h7'
  }
  function icon(key, size = 15) {
    return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      key === 'more' ? [5, 12, 19].map(cx => h('circle', { key: cx, cx, cy: 12, r: 1 })) : h('path', { d: paths[key] }),
      key === 'remove' && h('circle', { cx: 12, cy: 12, r: 8 }))
  }
  const extension = row => {
    const dot = row.filename.lastIndexOf('.')
    return dot > 0 ? row.filename.slice(dot + 1).toUpperCase() : ''
  }
  ctx.effect(() => ctx.locale.register(NS, copy))
  const t = ctx.locale.bind(NS)
  const subscribers = new Set()
  const defaults = { search: '', q: '', source: 'all', order: 'desc', quota: null }
  let state = { ...defaults, rows: [], loading: true, chats: [] }
  let usageRevision = 0
  async function refreshUsage() {
    const bridge = window.dshEnterpriseChat
    // The host treats usage() as an explicit retry. A passive read must never restart a failed login.
    const account = navigation.snapshot()
    if (!libraryVisible || !account.connected || account.phase !== 'ready' || !bridge?.usage) return
    const revision = ++usageRevision
    try {
      const { storage } = await bridge.usage()
      if (revision === usageRevision) publish({ quota: storage?.status === 'ready' ? storage.data : null })
    } catch {
      if (revision === usageRevision) publish({ quota: null })
    }
  }
  let chatRequest
  let libraryVisible = false
  let lifetime = new AbortController()
  let scanning = false, followUp = false
  let pendingCards = new Set()
  const misses = new Map()
  // Many historical turns can be mounted together. Index once per list
  // snapshot instead of scanning the library in every turn component.
  const outputs = new Map()
  // A 200 list is a snapshot, not a guarantee that a completed turn is indexed.
  const pendingTails = new Map()
  const recentTails = new Map()
  const publish = patch => {
    if (patch.rows && patch.rows !== state.rows) {
      outputs.clear()
      for (const row of patch.rows) {
        if (!row.output || row.unavailable || !Number.isSafeInteger(row.outputEnd)) continue
        const key = row.sessionId + ':' + row.outputEnd
        if (!outputs.has(key)) outputs.set(key, [])
        outputs.get(key).push(row)
      }
    }
    state = { ...state, ...patch }
    for (const notify of subscribers) notify()
  }
  const subscribe = callback => { subscribers.add(callback); return () => subscribers.delete(callback) }
  const snapshot = () => state
  const useFiles = () => React.useSyncExternalStore(subscribe, snapshot)
  let refreshTimer
  const scheduleRefresh = () => {
    if (!navigation.snapshot().connected) return
    if (scanning) followUp = true
    else if (refreshTimer === undefined) refreshTimer = setTimeout(refresh, 50)
  }
  const cancelRefresh = () => {
    clearTimeout(refreshTimer)
    refreshTimer = undefined
  }
  const refresh = async () => {
    cancelRefresh()
    if (!navigation.snapshot().connected) return
    if (scanning) {
      followUp = true
      return
    }
    scanning = true
    const signal = lifetime.signal
    const previousRows = state.rows
    const tails = new Map(pendingTails)
    const batch = pendingCards
    pendingCards = new Set()
    publish({ loading: !state.rows.length, error: null })
    try {
      const result = await request({ operation: 'list' }, signal)
      // A removal may have already updated the list and queued a fresh scan.
      if (signal.aborted || previousRows !== state.rows) return
      const rows = combine(result, previousRows)
      // Suppress only repeated mounts of URLs actually covered by this scan.
      // A completion, explicit refresh or new URL must still reach the host.
      const found = new Set(rows.map(row => row.url))
      const now = Date.now()
      for (const [url, until] of misses) if (until <= now || found.has(url)) misses.delete(url)
      for (const url of batch) {
        if (misses.size >= 512) break
        if (!found.has(url)) misses.set(url, now + 2000)
      }
      publish({ rows, loading: false, error: result.cloud.unavailable ? 'unavailable' : null })
      // Coalesce older virtualized siblings briefly only after the requested
      // output is visible. Never suppress a missing target on the next mount.
      for (const [id, tail] of recentTails) if (tail.until <= now) recentTails.delete(id)
      for (const [id, end] of tails) {
        if (outputs.has(id + ':' + end)) recentTails.set(id, { end, until: now + 2000 })
      }
    } catch (error) {
      if (signal.aborted) return
      // A changed owner also returns 409. Never retain prior identity data.
      if ([401, 403, 409].includes(error.status)) reset()
      else publish({ rows: state.rows.map(row => ({ ...row, cloudUnknown: true })) })
      publish({ loading: false, error: errorKey(error) })
    } finally {
      if (!signal.aborted) {
        // Do not retire a newer turn that arrived while this scan was in flight.
        for (const [id, end] of tails) {
          if (pendingTails.get(id) === end) pendingTails.delete(id)
        }
        scanning = false
        if (followUp) {
          followUp = false
          scheduleRefresh()
        }
      }
    }
  }
  // Chat history is paged only while the library is visible. Work delivery
  // cards have an independent refresh cycle and must never scan chat history.
  async function loadChats(cursor) {
    if (!libraryVisible || !navigation.snapshot().connected) return
    chatRequest?.abort()
    if (state.source === 'work') {
      publish({ chats: [], cursor: null, chatLoading: false, chatError: null, history: null })
      return
    }
    const controller = new AbortController()
    chatRequest = controller
    const signal = AbortSignal.any([controller.signal, lifetime.signal])
    publish({ chatLoading: true, chatError: null })
    try {
      const page = await request({ operation: 'chatList', cursor: cursor ?? undefined, order: state.order, q: state.q || undefined }, signal)
      if (signal.aborted) return
      if (cursor && page.next_cursor === cursor) throw Object.assign(new Error('Repeated library cursor'), { status: 400 })
      const entries = new Map(cursor ? state.chats.map(row => [row.chat.entry_id, row]) : [])
      for (const chat of page.items) {
        entries.set(chat.entry_id, { sourceId: 'chat:' + chat.entry_id, filename: chat.name, chat,
          time: Date.parse(chat.modified_at) })
      }
      publish({ chats: [...entries.values()], cursor: page.next_cursor, history: page.history_state, chatLoading: false })
    } catch (error) {
      if (signal.aborted) return
      const denied = [401, 403, 409].includes(error.status)
      // Only transient failures can be retried with the same cursor.
      const retryCursor = !denied && error.status !== 400 ? cursor : null
      publish({ chats: retryCursor ? state.chats : [], cursor: retryCursor, history: null,
        chatLoading: false, chatError: denied ? 'denied' : 'chatError' })
    }
  }
  function reset() {
    cancelRefresh()
    scanning = followUp = false
    pendingCards.clear()
    pendingTails.clear()
    recentTails.clear()
    misses.clear()
    lifetime.abort()
    lifetime = new AbortController()
    usageRevision++
    publish({ ...defaults, rows: [], chats: [], cursor: null, history: null, chatError: null, chatLoading: false, dialog: null, loading: false, message: null, error: null, failed: null })
  }
  async function run(action) {
    if (state.dialog?.busy) return
    const signal = lifetime.signal
    publish({ dialog: { ...state.dialog, busy: true, error: null }, message: null })
    try {
      const patch = await action(signal)
      if (!signal.aborted) publish(patch)
    } catch (error) {
      if (!signal.aborted) publish({ dialog: { ...state.dialog, busy: false, error: errorKey(error, state.dialog.kind) },
        failed: state.dialog.kind === 'upload' ? state.dialog.row.sourceId : state.failed })
    }
  }
  const begin = (kind, row) => {
    if (state.dialog || row.cloudUnknown) return
    const dialog = { kind, row, requestId: crypto.randomUUID(), trail: [] }
    publish({ dialog, message: null })
    if (kind === 'upload') void run(async signal => {
      const preview = await request({ operation: 'prepare', sourceId: row.sourceId }, signal)
      return { dialog: { ...dialog, preview } }
    })
    if (kind === 'add') browse(dialog, [])
  }
  function browse(dialog, trail) {
    void run(async signal => {
      const { items } = await request({ operation: 'destinations', spaceId: trail[0]?.id,
        parentId: trail.length > 1 ? trail.at(-1).id : undefined }, signal)
      return { dialog: { ...dialog, trail, items, spaces: trail.length ? dialog.spaces : items, consent: false } }
    })
  }
  function cloudUnavailable(row) {
    return state.rows.find(item => item.sourceId === row.sourceId)?.cloudUnknown
  }
  function confirm(dialog) {
    if (cloudUnavailable(dialog.row)) return
    const { row, kind, preview, requestId, trail } = dialog
    if (kind !== 'remove' && !dialog.consent) return
    void run(async signal => {
      const body = kind === 'upload'
        ? { operation: 'upload', sourceId: row.sourceId, ticket: preview.ticket }
        : { ...(row.chat
              ? { operation: kind === 'add' ? 'chatCopy' : 'chatHide', entryId: row.chat.entry_id, revision: row.chat.revision }
              : { operation: kind === 'add' ? 'copy' : 'remove', fileId: row.remote.file_id, versionId: row.remote.version_id }),
            requestId, ...(kind === 'add' ? { spaceId: trail[0].id, parentId: trail.length > 1 ? trail.at(-1).id : null } : {}) }
      const result = await request({ ...body, confirmed: true }, signal)
      if (!signal.aborted) {
        if (row.chat) {
          if (kind === 'remove') {
            chatRequest?.abort()
            publish({ chats: state.chats.filter(item => item.sourceId !== row.sourceId), chatLoading: false })
            void loadChats()
          }
        } else if (kind === 'remove') {
          // A failed refresh must not restore the copy just removed by this account.
          publish({ rows: state.rows.flatMap(item => {
            if (item.remote?.version_id !== row.remote.version_id) return [item]
            return item.url ? [{ ...item, remote: undefined, changed: false }] : []
          }) })
        }
        if (!row.chat) void refresh()
        if (!row.chat || kind === 'add') void refreshUsage()
      }
      const message = kind === 'add' ? copyMessage(result) : kind === 'upload' ? 'uploaded' : row.chat ? 'hidden' : 'removed'
      return { dialog: null, message, failed: state.failed === row.sourceId ? null : state.failed }
    })
  }
  function Destination({ dialog }) {
    const { spaces, items, trail } = dialog
    if (!spaces.length) return h('p', { role: 'status' }, t('noSpace'))
    const choose = (choices, path) => e => {
      const next = choices.find(item => item.id === Number(e.target.value))
      if (next) browse(dialog, [...path, next])
    }
    return h(React.Fragment, null,
      h('select', { value: trail[0]?.id ?? '', 'aria-label': t('selectSpace'), onChange: choose(spaces, []) },
        h('option', { value: '', disabled: true }, t('chooseSpace')),
        ...spaces.map(space => h('option', { key: space.id, value: space.id },
          space.name, space.group && ' · ' + t(space.group === 'mine' ? 'created' : space.group)))),
      trail.length > 0 && h('div', { className: 'bsPath' },
        h('span', null, [t('root'), ...trail.slice(1).map(item => item.name)].join(' / ')),
        trail.length > 1 && h(Button, { size: 'sm', onClick: () => browse(dialog, trail.slice(0, -1)) }, t('back'))),
      trail.length > 0 && items.length > 0 && h('select', { value: '', 'aria-label': t('folder'), onChange: choose(items, trail) },
        h('option', { value: '', disabled: true }, t('folder')),
        ...items.map(item => h('option', { key: item.id, value: item.id }, item.name))),
      h('p', null, t('independent')))
  }
  function Dialog() {
    const { dialog, message } = useFiles()
    if (!dialog) return message ? h(Toast, {
      text: t(message), tone: ['uploaded', 'removed', 'hidden', 'copied'].includes(message) ? 'success' : undefined,
      onDone: () => publish({ message: null })
    }) : null
    const { kind, busy, row, preview, items, trail } = dialog
    const error = dialog.error || (cloudUnavailable(row) ? 'cloudUnknown' : null)
    const close = () => {
      if (state.dialog?.busy) return
      publish({ dialog: null })
      if (error) {
        if (row.chat) void loadChats()
        else void refresh()
      }
    }
    const versionNote = row.changed && row.remote && kind !== 'upload' ? t('cloudVersion') : null
    const valid = !busy && !error && (kind === 'upload' ? preview && !preview.identical : kind === 'remove' || trail.length > 0)
    const submit = kind === 'add' ? 'confirmAdd' : kind === 'remove' ? 'confirmRemove' : 'confirmUpload'
    const title = kind === 'remove' ? (row.chat ? 'hideTitle' : 'removeTitle') : kind === 'add' ? 'add' : preview?.replacing ? 'replace' : 'uploadTitle'
    return h(Modal, {
      open: true, onClose: close, closeLabel: t('cancel'), className: 'bsFileModal',
      title: kind === 'remove' ? t(title, { name: row.filename }) : t(title),
      description: kind === 'remove' && valid ? [row.hint, versionNote, t(row.chat ? 'hideHint' : 'removal')].filter(Boolean).join(' · ') : undefined,
      footer: h(React.Fragment, null,
        h(Button, { variant: 'outline', onClick: close, disabled: busy, 'data-modal-autofocus': true }, t(error ? 'retry' : 'cancel')),
        valid && h(Button, { disabled: kind !== 'remove' && !dialog.consent, variant: 'primary', onClick: () => confirm(dialog) }, t(submit)))
    }, kind === 'remove' && valid ? undefined : h('div', { className: 'bsFilesConfirm' },
      kind !== 'remove' && h('div', { className: 'bsFileSubject' }, row.filename,
        row.hint && h('small', null, row.hint),
        versionNote && h('small', null, versionNote),
        preview && h('small', null, [formatSize(preview.size), t('modified') + ' ' + new Date(preview.modified).toLocaleString(),
          preview.version && t('localVersion') + ' ' + preview.version.slice(0, 8)].filter(Boolean).join(' · '))),
      busy ? h('p', { role: 'status' }, t('pending')) : error ? h('p', { role: 'alert' }, t(kind === 'remove' && error === 'missing' ? 'refreshCloud' : error)) : h(React.Fragment, null,
        preview && (preview.identical ? h('p', null, t('same')) : h(React.Fragment, null,
          h('div', null, preview.enterprise || t('current'), ' · ', t('destination')),
          h('p', null, t('privacy'), preview.replacing && ' ' + t('old')))),
        kind === 'add' && items && h(Destination, { dialog }),
        valid && kind !== 'remove' && h(Checkbox, {
          checked: !!dialog.consent, label: t(kind === 'add' ? 'agreeAdd' : 'agreeUpload'),
          onChange: consent => publish({ dialog: { ...dialog, consent } })
        }))))
  }
  async function open(row, action, fromCard = false) {
    const signal = lifetime.signal
    try {
      await request({ operation: action, sourceId: row.sourceId }, signal)
    } catch (error) {
      if (signal.aborted) return
      if (!fromCard) return publish({ error: 'missing' })
      const reason = errorKey(error)
      publish({ message: reason === 'missing' ? 'unavailableFile' : reason })
      if (reason === 'missing') void refresh()
    }
  }
  function fileStatus(row, dialog, failed) {
    if (dialog?.kind === 'upload' && dialog.busy && dialog.preview && dialog.row.sourceId === row.sourceId) return 'uploading'
    if (row.cloudUnknown) return 'cloudUnknown'
    if (row.unavailable) return row.remote ? 'cloudReady' : null
    if (failed === row.sourceId) return 'failedUpload'
    return row.changed ? 'updated' : null
  }
  function uploadAction(row, dialog, failed) {
    if (!row.url || row.unavailable || row.cloudDisabled || (row.remote && !row.changed)) return null
    const pending = dialog?.kind === 'upload' && dialog.row.sourceId === row.sourceId && dialog.busy && dialog.preview
    const label = t(pending ? 'uploading' : failed === row.sourceId ? 'retryUpload' : row.changed ? 'replace' : 'upload')
    return h('button', { type: 'button', className: 'bsUpload', title: label, disabled: !!dialog || row.cloudUnknown,
      'aria-label': label + ' ' + row.filename + (row.hint ? ' ' + row.hint : ''), onClick: () => begin('upload', row) },
      icon('upload', 14), h('span', null, label))
  }
  function artwork(id, size) {
    return h('svg', { width: size, height: size, 'aria-hidden': true },
      h('use', { href: '/api/enterprise.workbenches/library-artwork.svg#' + id }))
  }
  function Row({ row, title, dialog, failed }) {
    const [menu, setMenu] = React.useState(false)
    const [saving, setSaving] = React.useState(false)
    const local = row.url && !row.unavailable
    const canDownload = row.chat ? row.chat.actions.includes('download') : !local && row.remote && !row.cloudUnknown
    async function download() {
      if (saving) return
      const signal = lifetime.signal
      setSaving(true)
      try {
        await request(row.chat
          ? { operation: 'chatDownload', entryId: row.chat.entry_id, revision: row.chat.revision }
          : { operation: 'workDownload', fileId: row.remote.file_id, versionId: row.remote.version_id }, signal)
      } catch (error) {
        if (!signal.aborted) publish({ message: errorKey(error) })
      } finally {
        if (!signal.aborted) setSaving(false)
      }
    }
    const item = id => ({ id, label: t(id), icon: icon(id), danger: id === 'remove' })
    const canOpen = row.chat?.actions.includes('open_conversation')
    const items = []
    if (local && !row.revealOnly) items.push(item('open'))
    if (local) items.push(item('reveal'))
    if (row.chat) {
      if (canOpen) items.push({ ...item('open'), label: t('original') })
      if (row.chat.actions.includes('copy')) items.push(item('add'))
      if (row.chat.actions.includes('hide')) items.push({ ...item('remove'), label: t('hide') })
    }
    if (row.remote && !row.cloudUnknown) {
      if (items.length) items.push({ type: 'separator', id: 'cloud' })
      // Older platforms omit the flag. Keep their existing Office workflow.
      if (row.remote.supports_knowledge_copy !== false) items.push(item('add'))
      items.push(item('remove'))
    }
    const click = id => {
      setMenu(false)
      if (id === 'open' && canOpen) {
        ctx.layout.selectPanel(null)
        void navigation.open(row.chat.conversation_id)
      } else if (id === 'open' || id === 'reveal') void open(row, id)
      else begin(id, row)
    }
    const label = row.filename + (row.hint ? ' · ' + row.hint : '')
    const status = fileStatus(row, dialog, failed)
    const date = displayDate(modifiedTime(row))
    return h('tr', null,
      h('td', null, h(local || canOpen ? 'button' : 'span', { className: 'bsName', title: canOpen ? t('original') + ' · ' + label : local && row.revealOnly ? t('reveal') + ' · ' + label : label,
        onClick: local || canOpen ? () => click(local && row.revealOnly ? 'reveal' : 'open') : undefined },
        artwork(fileIcons[extension(row)] || 'Txt', 20),
        h('span', { className: 'bsNameCopy' }, h('span', null, row.filename),
          row.hint && h('small', { className: 'bsHint' }, row.hint)),
        !row.chat && h('small', { className: 'bsLocation' }, h('span', null, t(row.unavailable ? 'unavailableFile' : !row.url ? 'cloud' : row.remote ? 'both' : 'local')),
          status && h('small', null, t(status))))),
      h('td', { className: 'bsSource', title }, t(row.chat ? 'chat' : 'work'),
        !row.chat && title && h('span', { className: 'bsSession' }, title)),
      h('td', { className: 'bsSize' }, displaySize(row.chat ? row.chat.size_bytes : row.size ?? row.remote?.size)),
      h('td', null, h('time', { title: date }, date)),
      h('td', null, h('div', { className: 'bsFilesActions' }, uploadAction(row, dialog, failed),
        canDownload && h('button', { type: 'button', className: 'bsDownload', title: t('download'), disabled: saving,
          'aria-label': t('download') + ' ' + label, onClick: download }, icon('download', 16)),
        items.length > 0 && h(Menu, { open: menu, portal: true, align: 'end', dense: true, autoFocus: true,
          className: 'bsMoreAnchor', listClassName: 'bsFileMenu', onClose: () => setMenu(false), onSelect: click, items,
          anchor: h('button', { title: t('more'), 'aria-label': t('more') + ' ' + label, 'aria-expanded': menu,
            'aria-haspopup': 'menu', onClick: () => setMenu(!menu) }, icon('more', 16)) }))))
  }
  function EmptyLibrary({ source, q }) {
    const intro = !q && source === 'all'
    const title = q ? 'noMatch' : intro ? 'empty' : source === 'chat' ? 'emptyChat' : 'emptyWork'
    return h('div', { className: 'bsEmpty' },
      artwork('empty', 120),
      h('h2', { role: 'status' }, t(title)),
      !q && h('p', null, intro ? h(React.Fragment, null, t('emptyHint'), h('br'), t('localHint'))
        : t(source === 'work' ? 'workHint' : 'chatHint')),
      h('button', { type: 'button', onClick: () => intro ? ctx.uiWorkspace.startSession() : filter({ source: 'all', q: '', search: '' }) },
        t(intro ? 'start' : q ? 'clear' : 'viewAll'), icon('next')))
  }
  function filter(patch) {
    if (Object.entries(patch).every(([key, value]) => state[key] === value)) return
    publish({ ...patch, chats: [], cursor: null, history: null, chatError: null })
    void loadChats()
  }
  function SourceFilter({ source }) {
    const [open, setOpen] = React.useState(false)
    return h(Menu, { open, portal: true, align: 'start', dense: true, autoFocus: true,
      listClassName: 'bsFileMenu', onClose: () => setOpen(false), onSelect: id => {
        setOpen(false)
        filter({ source: id })
      },
      items: ['all', 'chat', 'work'].map(id => ({ id, label: t(id), icon: id === source ? icon('check') : undefined })),
      anchor: h('button', { type: 'button', className: 'bsFilter', 'aria-label': t('filter', { name: t(source) }),
        'aria-haspopup': 'menu', 'aria-expanded': open, onClick: () => setOpen(!open) },
        t(source === 'all' ? 'source' : source), icon('chevron', 13)) })
  }
  function Usage({ quota }) {
    const small = quota && (quota.limit < 0 ? quota.used : quota.limit) < 1
    const amount = gb => Number((small ? gb * 1024 : gb).toFixed(2)) + (small ? ' MB' : ' GB')
    const openUsage = () => window.dispatchEvent(new CustomEvent('dsh-desktop:open-settings-section', { detail: { id: 'enterprise-account' } }))
    return h('button', { type: 'button', className: 'bsUsage', onClick: openUsage },
      icon('cloud'), quota && t('usage') + ' ' + amount(quota.used) + ' / ' + (quota.limit < 0 ? t('unlimited') : amount(quota.limit)),
      h('span', null, t('viewUsage')))
  }
  function Library() {
    const { rows: work, chats, cursor, chatLoading, chatError, history, loading, error, dialog, failed, source, q, search, order, quota } = useFiles()
    const rows = React.useMemo(() => {
      const term = q.normalize().toLowerCase()
      const matching = source === 'chat' ? [] : work.filter(row => row.filename.normalize().toLowerCase().includes(term))
      return [...matching, ...chats].sort((a, b) => {
        const left = modifiedTime(a), right = modifiedTime(b)
        if (left == null || right == null) return Number(left == null) - Number(right == null)
        return order === 'asc' ? left - right : right - left
      })
    }, [work, chats, source, order, q])
    const workVisible = source !== 'chat'
    const busy = (workVisible && loading) || chatLoading
    const problem = workVisible && error
    const empty = !rows.length && !busy && !problem && !chatError && !cursor && (source === 'work' || history === 'complete')
    const sessions = React.useSyncExternalStore(ctx.sessions.list.subscribe, ctx.sessions.list.getSnapshot)
    React.useEffect(() => {
      libraryVisible = true
      if (!state.dialog) { void refresh(); void loadChats(); void refreshUsage() }
      return () => { libraryVisible = false; chatRequest?.abort(); usageRevision++ }
    }, [])
    React.useEffect(() => {
      if (search.trim() === q) return
      const timer = setTimeout(() => filter({ q: search.trim() }), 250)
      return () => clearTimeout(timer)
    }, [search, q])
    const scroll = React.useRef(null)
    React.useEffect(() => { if (scroll.current) scroll.current.scrollTop = 0 }, [source, q, order])
    const ascending = order === 'asc'
    return h('section', { className: 'bsFiles', 'aria-label': t('title'), 'aria-busy': !!busy },
      h('div', { className: 'bsLibrary' },
        h('header', null, h('h1', null, t('title')),
          h('i', { className: 'bsFilesDrag', 'aria-hidden': true }),
          h('span', null, icon('lock', 14), h('span', null, t('private')))),
        h('div', { className: 'bsSearch' }, icon('search', 16),
          h('input', { type: 'text', role: 'searchbox', maxLength: 1024, 'aria-label': t('search'), placeholder: t('search'),
            value: search, onChange: event => publish({ search: event.target.value }) }),
          search && h('button', { type: 'button', 'aria-label': t('clearSearch'), onClick: () => publish({ search: '' }) }, icon('clear', 14))),
        h('div', { className: 'bsScroll', ref: scroll },
          h('table', { 'aria-label': t('title') },
            h('thead', null, h('tr', null,
              h('th', { scope: 'col' }, t('name')),
              h('th', { scope: 'col' }, h(SourceFilter, { source })),
              h('th', { scope: 'col', className: 'bsSize' }, t('size')),
              h('th', { scope: 'col', 'aria-sort': ascending ? 'ascending' : 'descending' },
                h('button', { type: 'button', className: 'bsSort', onClick: () => filter({ order: ascending ? 'desc' : 'asc' }) },
                  t('date'), icon(order, 13))),
              h('th', { scope: 'col' }, t('actions')))),
            h('tbody', null, ...rows.map(row => h(Row, { key: row.sourceId, row, dialog, failed,
              title: row.chat ? t('chat') : sessions.projectionsBySession[row.sessionId]?.values.title })))),
          chatError && h('p', { role: 'alert' }, t(chatError), h('button', { onClick: () => loadChats(cursor) }, t('retry'))),
          history && history !== 'complete' && !chatLoading && h('p', { role: 'status' },
            t(history === 'partial' ? 'chatPartial' : 'chatSync'), h('button', { onClick: () => loadChats() }, t('retry'))),
          problem && h('p', { role: 'alert' }, t(error), h('button', { onClick: () => {
            void refresh()
            if (!history) void loadChats()
          } }, t('retry'))),
          busy && h('p', { role: 'status' }, t('loading')),
          empty && h(EmptyLibrary, { source, q })),
        h('footer', null,
          (!busy || !!rows.length) && !problem && !chatError && h('span', null, t(cursor ? 'loaded' : 'count', { name: String(rows.length) })),
          cursor && !chatError && h('button', { type: 'button', className: 'bsMoreChat', disabled: !!chatLoading,
            onClick: () => loadChats(cursor) }, t('moreChat')),
          h(Usage, { quota }))))
  }
  function Card({ actionUrl }) {
    const { rows, dialog, failed } = useFiles()
    const row = rows.find(item => item.url === actionUrl)
    // A completed turn can mount before its list projection arrives. Batch the
    // cards and let the host wait for its pending index writes and check ownership.
    React.useEffect(() => {
      if (state.rows.some(item => item.url === actionUrl) || misses.get(actionUrl) > Date.now()) return
      pendingCards.add(actionUrl)
      scheduleRefresh()
    }, [actionUrl])
    return row ? h(Delivery, { row, dialog, failed }) : null
  }
  function Delivery({ row, dialog, failed }) {
    const status = row.unavailable ? [t('unavailableFile'), row.cloudUnknown ? t('cloudUnknown') : row.remote && t('synced')].filter(Boolean).join(' · ')
      : t(fileStatus(row, dialog, failed) || (row.remote ? 'synced' : 'localFile'))
    const meta = [extension(row), row.size != null && formatSize(row.size)].filter(Boolean).join(' · ')
    return h('span', { className: 'bsDelivery' },
      h('span', { className: 'bsDeliveryState', role: 'status', title: meta + status },
        meta && h('span', null, meta + ' · '), status),
      uploadAction(row, dialog, failed))
  }
  function OutputCards({ sessionId, turn }) {
    const end = turn?.end?.data?.reason?.kind === 'completed' ? turn.end.seq : undefined
    const rows = React.useSyncExternalStore(subscribe, () => outputs.get(sessionId + ':' + end))
    React.useEffect(() => {
      // A newly completed turn can render before its session-list projection.
      // Coalesce simultaneous mounts and ignore virtualized re-mounts.
      if (rows || !sessionId || !Number.isSafeInteger(end)) return
      const signal = lifetime.signal
      const enqueue = () => {
        if (signal.aborted || outputs.has(sessionId + ':' + end)) return
        if (end <= (pendingTails.get(sessionId) ?? -1)) return
        pendingTails.set(sessionId, end)
        scheduleRefresh()
      }
      const recent = recentTails.get(sessionId)
      const delay = recent && end < recent.end ? recent.until - Date.now() : 0
      if (delay <= 0) return enqueue()
      // A newer output does not prove that a still-mounted older turn is empty.
      const timer = setTimeout(enqueue, delay)
      return () => clearTimeout(timer)
    }, [sessionId, end, rows])
    return rows ? h(OutputList, { rows }) : null
  }
  function OutputList({ rows }) {
    const { dialog, failed } = useFiles()
    return h('div', { className: 'bsOutputs' }, rows.map(row =>
      h('div', { className: 'bsOutputCard', key: row.sourceId },
        h('button', { type: 'button', className: 'bsOutputName', title: row.filename,
          'aria-label': t(row.revealOnly ? 'reveal' : 'open') + ' ' + row.filename,
          onClick: () => open(row, row.revealOnly ? 'reveal' : 'open', true) },
          h('span', { className: 'bsOutputIcon' }, FileTypeIcon
            ? h(FileTypeIcon, { path: row.filename, size: 20 }) : artwork(fileIcons[extension(row)] || 'Txt', 20)),
          h('span', { className: 'bsOutputTitle' }, row.filename)),
        h(Delivery, { row, dialog, failed }))))
  }
  ctx.effect(() => {
    let previous = navigation.snapshot()
    const unnav = navigation.subscribe(() => {
      const next = navigation.snapshot()
      // Chat may recreate its view (new epoch) without switching platform, tenant or member.
      // Older hosts without a stable account scope still invalidate by epoch.
      const sameScope = previous.projectScope === next.projectScope &&
        (next.projectScope || previous.epoch === next.epoch)
      const becameReady = previous.phase !== 'ready' && next.phase === 'ready'
      const sameAccount = previous.connected === next.connected && sameScope
      previous = next
      if (sameAccount) {
        if (becameReady) {
          void refreshUsage()
          if (state.chatError && !state.chatLoading) void loadChats()
          if (state.error) scheduleRefresh()
        }
        return
      }
      reset()
      if (next.connected) {
        publish({ loading: true })
        void refreshUsage()
        void loadChats()
        scheduleRefresh()
      }
    })
    const seen = new Map()
    const update = () => {
      const { projectionsBySession } = ctx.sessions.list.getSnapshot()
      for (const [id, projection] of Object.entries(projectionsBySession)) {
        const seq = projection.values.desktopWorkCompletion?.seq
        if (seq !== undefined && seen.get(id) !== seq) { seen.set(id, seq); scheduleRefresh() }
      }
    }
    // A conversation card may be visible even when the library is unmounted.
    const onFocus = () => {
      if (!state.dialog && !scanning) void refresh()
      if (!state.dialog && !state.chatLoading) void loadChats()
      if (!state.dialog) void refreshUsage()
    }
    window.addEventListener('focus', onFocus)
    const unsub = ctx.sessions.list.subscribe(update)
    scheduleRefresh()
    return () => { window.removeEventListener('focus', onFocus); unnav(); unsub(); reset() }
  })
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.pluginCss = NS
    style.textContent = `
      body :is(.bsFiles,.bsUpload){box-sizing:border-box;--ink:var(--dsw-alias-label-primary);--dim:var(--dsw-alias-label-tertiary);--paper:var(--dsw-alias-bg-base);--hair:var(--dsw-alias-border-l3);--hover:var(--dsw-alias-interactive-bg-hover);--accent:var(--dsw-alias-state-business-primary);--warn:var(--dsw-alias-state-error-primary);font:14px/22px var(--dsw-font-family,-apple-system),sans-serif;color:var(--ink)}
      /* Same desktop frame and title as the embedded Knowledge module (ModuleHome). */
      .bsFiles{width:100%;height:100%;min-height:0;overflow:auto;background:var(--paper);container-type:inline-size;--library-gutter:clamp(24px,4vw,48px);padding:56px var(--library-gutter) 48px;scrollbar-gutter:stable;-webkit-font-smoothing:antialiased}
      .bsFiles::-webkit-scrollbar{width:5px}
      .bsFiles *,.bsFileModal *{box-sizing:border-box}
      .bsLibrary{display:flex;flex-direction:column;margin-inline:auto;max-width:960px;height:100%}
      .bsLibrary button,body button.bsUpload{cursor:pointer;border:0;background:transparent;font:inherit;color:inherit;padding:0}
      .bsLibrary button:disabled{opacity:.5;cursor:default}
      .bsLibrary button:focus-visible,button.bsUpload:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
      .bsLibrary header,.bsLibrary footer,.bsLibrary header span,.bsLibrary .bsUsage,.bsLibrary .bsSearch{display:flex;align-items:center;gap:8px;flex:none;font-size:12px;line-height:20px;color:var(--dim)}
      .bsLibrary header{min-height:32px;align-items:flex-start;justify-content:space-between}
      html[data-platform=darwin] .bsLibrary header{padding-left:max(0px,calc(var(--dsh-frame-leading-clearance,0px) - var(--library-gutter)))}
      .bsFilesDrag{display:none}
      html[data-platform=darwin]:not([data-fullscreen]) [data-dsh-library-active] .bsFilesDrag:not([inert] *){display:block;flex:1 0 32px;min-width:32px;align-self:stretch;-webkit-app-region:drag}
      .bsLibrary header span{min-height:28px}
      /* Collapsed macOS sidebars leave ~160px leading clearance. Keep a drag gap
         between the title and privacy label; the label shrinks before the gap does. */
      .bsLibrary header>span{flex:0 1 auto;min-width:0}
      .bsLibrary header>span>span{display:block;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .bsLibrary h1{font:var(--dsw-font-l-20,500 20px/28px var(--dsw-font-family,-apple-system),sans-serif);letter-spacing:normal;margin:0;color:var(--ink);flex:none;white-space:nowrap}
      .bsLibrary .bsSearch{height:32px;margin:16px 0 12px;padding:0 12px;border:1px solid var(--hair);border-radius:6px}
      .bsLibrary .bsSearch:focus-within{border-color:var(--accent)}
      .bsSearch input{line-height:22px;background:none;border:none;outline:none;box-shadow:none;flex:1;min-width:0;padding:0;color:var(--ink);font-family:inherit;font-size:14px}
      .bsSearch input::placeholder{color:var(--dim)}
      .bsSearch button{display:flex}
      .bsLibrary .bsScroll{flex:1;min-height:120px;overflow:auto;display:flex;flex-direction:column}
      .bsLibrary table{flex:none;border-spacing:0;border-collapse:separate;width:100%;table-layout:fixed;text-align:left;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
      .bsLibrary thead{position:sticky;top:0;background:var(--paper);z-index:1}
      .bsLibrary th{padding:8px;color:var(--dim);font-size:12px;line-height:20px;font-weight:400;text-align:left;border-bottom:1px solid var(--hair)}
      .bsLibrary th:nth-child(2){width:16%}.bsLibrary th.bsSize{width:12%}.bsLibrary th:nth-child(4){width:24%}.bsLibrary th:last-child{width:88px;text-align:center}
      .bsLibrary th button{display:flex;gap:4px;align-items:center}
      .bsLibrary th button:hover,.bsLibrary .bsName:enabled:hover,.bsLibrary .bsUsage:hover{color:var(--accent)}
      .bsLibrary td{padding:6px 8px;vertical-align:middle;border-bottom:1px solid var(--hair);height:45px}
      .bsLibrary tr:hover td{background:var(--hover)}
      .bsLibrary .bsName{display:flex;align-items:center;gap:8px;width:100%;min-width:0;text-align:left;font-size:14px;line-height:22px;color:var(--ink)}
      .bsLibrary svg{flex:none;display:block}
      .bsNameCopy{min-width:0}.bsNameCopy>span,.bsNameCopy small,.bsSession{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .bsSession,.bsNameCopy small,.bsLocation{font-size:11px;line-height:15px;color:var(--dim)}
      .bsLocation{white-space:nowrap}
      .bsLibrary footer{min-height:32px;flex-wrap:wrap;justify-content:flex-end;margin:16px 8px 0}
      .bsLibrary footer>span{margin-right:auto}
      .bsLibrary .bsUsage span,.bsLibrary button.bsMoreChat,.bsLibrary .bsEmpty button,.bsLibrary [role=status] button{color:var(--accent)}
      .bsLibrary .bsEmpty{display:flex;flex:1;min-height:320px;flex-direction:column;align-items:center;justify-content:center;padding-inline:16px;text-align:center}
      .bsLibrary .bsEmpty>svg{color:var(--accent);margin-bottom:16px}
      .bsLibrary .bsEmpty h2{margin:0;font-size:16px;line-height:24px;font-weight:500}
      .bsLibrary .bsEmpty p{margin:4px 0 0;color:var(--dim)}
      .bsLibrary .bsEmpty button{display:flex;align-items:center;gap:8px;margin-top:16px;height:32px}
      .bsLibrary .bsScroll>p{font-size:13px;text-align:center;color:var(--dim);margin:20px 0}
      .bsLibrary .bsScroll>p button{margin-left:8px}
      @container(max-width:740px){.bsLibrary .bsSize{display:none}.bsLibrary th:nth-child(4){width:148px}}
      @container(max-width:540px){.bsLibrary :is(td,th){padding-inline:2px}.bsLibrary th:nth-child(4){width:96px}.bsLibrary th:nth-child(2){width:58px}.bsLibrary th:last-child{width:68px}.bsLibrary .bsName>svg{display:none}.bsLibrary .bsName{display:block}.bsLibrary .bsEmpty>svg{width:80px;height:80px}.bsLibrary .bsUsage{gap:4px}.bsLibrary footer{margin-inline:0}}
      .bsOutputs{display:grid;gap:8px;min-width:0;margin-top:4px;container-type:inline-size}
      .bsOutputCard{position:relative;display:flex;align-items:center;gap:10px;min-width:0;height:60px;box-sizing:border-box;padding:8px 10px;border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-card-fill);color:var(--dsw-alias-label-primary)}
      .bsOutputCard:hover{background:var(--dsw-alias-card-fill-hover)}
      .bsOutputCard .bsOutputName{display:flex;flex:1;min-width:0;align-items:center;gap:10px;cursor:pointer;background:none;color:inherit;border:0;padding:0;text-align:start}
      .bsOutputIcon{flex:none;display:grid;place-items:center;width:40px;height:40px;box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-card-tile-fill)}
      .bsOutputTitle{align-self:flex-start;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:500 13px/20px var(--dsw-font-family,sans-serif)}
      .bsOutputCard .bsDeliveryState{position:absolute;inset-inline:60px 122px;bottom:12px;overflow:hidden;text-overflow:ellipsis;pointer-events:none}
      @container(max-width:390px){.bsOutputCard .bsDeliveryState{inset-inline-end:50px}}
      .bsDelivery{display:inline-flex;align-items:center;gap:6px;min-width:0}
      .bsDeliveryState{font:11px/16px -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--dsw-alias-state-business-primary);white-space:nowrap}
      .bsDeliveryState>span{color:var(--dsw-alias-label-secondary)}
      [data-presented-files-row]:has(.bsDelivery){grid-template-columns:minmax(0,1fr);gap:8px}
      [data-presented-file]:has(.bsDelivery){container-type:inline-size;border-radius:10px;font:14px/1.55 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}
      /* Keep the native file action and preview target. Use the secondary line
         only while there is no open/reveal feedback from the host. */
      [data-presented-file]:has(.bsDelivery) [data-presented-description]:not([role=status]){opacity:0}
      [data-presented-file] .bsDeliveryState{position:absolute;inset-inline-start:0;bottom:0;max-width:calc(100% - 122px);overflow:hidden;text-overflow:ellipsis;pointer-events:none}
      [data-presented-file]:has([data-presented-description][role=status]) .bsDeliveryState{display:none}
      @media(hover:hover){
        [data-presented-file]:has(.bsDelivery):hover [data-presented-description]:not([role=status]){opacity:1}
        [data-presented-file]:hover .bsDeliveryState{display:none}
      }
      @container(max-width:370px){.bsDeliveryState>span{display:none}}
      @container(max-width:390px){.bsDelivery button.bsUpload span{display:none}.bsDelivery{gap:2px}}
      @container(max-width:320px){[data-presented-file] .bsDeliveryState{max-width:calc(100% - 86px)}}
      .bsFilesActions{display:grid;align-items:center;grid-template-columns:32px 32px;gap:2px;justify-content:center}
      .bsFilesActions .bsMoreAnchor{grid-column:2;grid-row:1}
      .bsFilesActions .bsMoreAnchor button,.bsFilesActions .bsDownload,body button.bsUpload{display:inline-flex;gap:5px;align-items:center;justify-content:center;font-size:11px;white-space:nowrap;height:32px;min-height:28px;padding:0 4px;color:var(--dim);border-radius:6px}
      .bsFilesActions .bsMoreAnchor button,.bsFilesActions .bsDownload,.bsFilesActions button.bsUpload{width:32px}
      .bsFilesActions .bsUpload span{display:none}
      .bsDelivery button.bsUpload{height:28px}
      body .bsFileMenu[role=menu]{min-width:min(172px,calc(100vw - 24px));border-radius:8px;background:var(--dsw-alias-bg-layer-2)}
      body .bsFileMenu [role=menuitem]{font-size:12px;min-height:30px;border-radius:4px}
      .bsFilesActions .bsUpload{grid-column:1;grid-row:1;justify-self:end}
      .bsFilesActions svg,.bsUpload svg{flex:none}
      .bsFilesActions button:hover,body button.bsUpload:hover,.bsFilesActions button[aria-expanded=true]{background:var(--hover);color:var(--ink)}
      .bsFiles .bsLibrary [role=alert] button{color:var(--accent);padding:0 6px}
      body .bsFileModal[role=dialog]{font-family:var(--dsw-font-family,-apple-system),sans-serif;max-height:100%;overflow:auto;overflow-wrap:anywhere}
      .bsFilesConfirm{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;overflow-wrap:anywhere;font-size:14px;line-height:21px;color:var(--dsw-alias-label-primary)}
      .bsFilesConfirm p{margin:0;color:var(--dsw-alias-label-secondary)}
      .bsFilesConfirm [role=alert]{color:var(--dsw-alias-state-error-primary)}
      .bsFileSubject{font-weight:500}
      .bsFileSubject small{display:block;font-size:12px;line-height:18px;font-weight:400;color:var(--dsw-alias-label-secondary)}
      .bsFilesConfirm select{width:100%;height:34px;padding:0 8px;font:inherit;color:inherit;border:1px solid var(--dsw-alias-border-l4);border-radius:8px;background:var(--dsw-alias-bg-layer-1)}
      .bsPath{display:flex;align-items:center;justify-content:space-between;gap:8px}
      .bsPath button{flex:none}
    `
    document.head.appendChild(style)
    return () => style.remove()
  })
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: NS }, Library))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: NS }, Dialog))
  ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({ name: 'conversation.chat.turnTail', id: NS }, OutputCards))
  ctx.slots.inject('deliverables.file.actions', () => ctx.slots.register({ name: 'deliverables.file.actions', id: NS }, Card))
}
