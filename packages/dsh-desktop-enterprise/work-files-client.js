const NS = 'enterprise-work-files'
const copy = {
  zh: {
    localFile: '本机文件', synced: '已上云', cloudReady: '云端副本可下载', cloudUnknown: '云端状态未知',
    cloudVersion: '本机有更新，本次操作仅针对云端旧版。', localVersion: '本机版本', refreshCloud: '云端副本已移除或不可用，请刷新资料库。',
    mine: '我的资料', account: '企业账号', updated: '本机有更新', unavailableFile: '源文件不可用', retryUpload: '重试上传', uploading: '上传中',
    uploadTitle: '上传到企业资料库', agreeUpload: '我同意上传这份原件', agreeAdd: '我同意将此版本加入所选目录',
    confirmUpload: '确认上传', confirmAdd: '确认加入', confirmRemove: '确认移除', modified: '修改于', current: '当前企业',
    removeTitle: '移除“{name}”的云端副本？', destination: '资料库 → 我的资料', chooseSpace: '请选择知识空间',
    department: '部门知识空间', joined: '我加入的', created: '我创建的', selectSpace: '选择知识空间',
    tenant_quota: '企业资料库空间不足，请联系管理员释放空间或扩容后重试。', personal_quota: '个人资料空间不足，请移除不再需要的云端副本后重试。',
    file_too_large: '单个文件不能超过 100 MB，请减小文件后重试。', failedUpload: '上传未完成',
    title: '资料库', name: '名称', session: '来源会话', location: '位置', actions: '操作', more: '更多操作',
    local: '本机', both: '本机 · 云端', cloud: '云端', open: '打开', reveal: '在文件夹中显示',
    upload: '上传', replace: '上传新版本', check: '检查新版本', remove: '移除云端副本', add: '加入知识空间',
    invalidUpload: '文件内容校验失败，请检查本机文件后重新上传。',
    changed: '文件、账号或云端版本已变化，请刷新后重新确认。', denied: '请检查企业登录状态及文件权限。',
    unavailable: '云端资料暂不可用，本机文件仍可打开。', missing: '文件已移除或不可用，请刷新后重试。',
    cancel: '取消', retry: '刷新', pending: '处理中…', loading: '正在读取资料…',
    empty: '还没有资料。Work 会话正式交付的 Word、Excel 和 PPT 会自动显示在这里。',
    privacy: '原件将从本机上传到企业服务器，仅本人可见，可用同一账号在手机下载。预计保留 30 天。',
    old: '上传完成后，手机将下载新版，知识空间副本不变。',
    removal: '手机将无法再从资料库下载。已签发的链接最多还能使用 5 分钟。本机、已下载和知识空间的文件都会保留。',
    independent: '将另存一份云端文件，有目录权限的成员可见。移除个人副本不影响空间文件。',
    folder: '选择子目录', back: '上一级', root: '根目录',
    noSpace: '没有可写入的知识空间', version: '版本', same: '云端已有相同内容，无需重复上传。',
    fail: '操作未完成，请刷新核对文件状态后重试。', limit: '上传受限，请检查文件大小和可用空间后重试。', busy: '当前请求过多，请稍后再试。',
    awaitingApproval: '已提交，等待知识空间审批', queued: '已加入知识空间，等待处理', processing: '已加入知识空间，正在处理文件',
    processingFailed: '文件已登记，请在知识空间查看处理异常',
    uploaded: '已上传至我的资料，手机可下载', copied: '已加入知识空间', removed: '已移除云端副本', sessionFallback: 'Work 会话'
  },
  en: {
    localFile: 'Local file', synced: 'Uploaded', cloudReady: 'Cloud copy available', cloudUnknown: 'Cloud status unknown',
    cloudVersion: 'Local edits are newer. This action only affects the previous cloud version.', localVersion: 'Local version', refreshCloud: 'This copy was removed or is unavailable. Refresh your library.',
    mine: 'My files', account: 'Enterprise account', updated: 'Local changes', unavailableFile: 'Source unavailable', retryUpload: 'Retry', uploading: 'Uploading',
    uploadTitle: 'Upload to enterprise library', agreeUpload: 'I agree to upload this original', agreeAdd: 'I agree to add this version to the selected folder',
    confirmUpload: 'Confirm upload', confirmAdd: 'Confirm addition', confirmRemove: 'Confirm removal', modified: 'Modified', current: 'Current enterprise',
    removeTitle: 'Remove cloud copy of “{name}”?', destination: 'Library → My files', chooseSpace: 'Choose a knowledge space',
    department: 'Department', joined: 'Joined', created: 'Created by me', selectSpace: 'Select knowledge space',
    tenant_quota: 'Enterprise storage is full. Ask an administrator to free space or increase capacity, then retry.', personal_quota: 'Personal storage is full. Remove unneeded cloud copies, then retry.',
    file_too_large: 'The maximum file size is 100 MB. Reduce the file size and retry.', failedUpload: 'Upload incomplete',
    title: 'Library', name: 'Name', session: 'Conversation', location: 'Location', actions: 'Actions', more: 'More actions',
    local: 'Local', both: 'Local · Cloud', cloud: 'Cloud', open: 'Open', reveal: 'Show in folder',
    upload: 'Upload', replace: 'Upload new version', check: 'Check for changes', remove: 'Remove cloud copy', add: 'Add to knowledge space',
    invalidUpload: 'File validation failed. Check the local file and upload it again.',
    changed: 'File, account or cloud version changed. Refresh and confirm again.', denied: 'Check enterprise sign-in and file access.',
    unavailable: 'Cloud files unavailable. You can still open local files.', missing: 'File unavailable. Refresh and try again.',
    cancel: 'Cancel', retry: 'Refresh', pending: 'Working…', loading: 'Loading files…',
    empty: 'Word, Excel and PowerPoint files delivered by Work will appear here.',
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
    uploaded: 'Uploaded to My files', copied: 'Added to knowledge space', removed: 'Cloud copy removed', sessionFallback: 'Work session'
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
  if (result.pending_approval) return 'awaitingApproval'
  // KnowledgeFileStatus values from the platform. Registration can precede indexing.
  if (result.processing_status === 5) return 'queued'
  if ([1, 4].includes(result.processing_status)) return 'processing'
  if ([3, 6, 7].includes(result.processing_status)) return 'processingFailed'
  return 'copied'
}

function coordinates(row) {
  return 'api/present.open?' + new URLSearchParams({ sessionId: row.sessionId, seq: row.seq, index: row.index })
}

function combine({ local, cloud }, previous) {
  // The bridge returns local results even if the cloud request failed.
  const items = cloud.unavailable ? previous.map(row => row.remote).filter(Boolean) : cloud.items
  const bySource = new Map(items.map(item => [item.source_id, item]))
  const rows = local.map(row => {
    const remote = bySource.get(row.sourceId)
    bySource.delete(row.sourceId)
    return { ...row, remote, cloudUnknown: !!cloud.unavailable, url: coordinates(row) }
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

export function installWorkFiles(ctx, React, { Modal, Button, Menu, Checkbox, Toast }, navigation) {
  const h = React.createElement
  const paths = {
    file: 'M6 3h8l4 4v14H6z', fileDetail: 'M14 3v5h4M9 12h6m-6 4h6',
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
      key === 'file' && h('path', { d: paths.fileDetail }),
      key === 'remove' && h('circle', { cx: 12, cy: 12, r: 8 }))
  }
  const extension = row => row.filename.split('.').pop().toUpperCase()
  ctx.effect(() => ctx.locale.register(NS, copy))
  const t = ctx.locale.bind(NS)
  const subscribers = new Set()
  let state = { rows: [], loading: false }
  let lifetime = new AbortController()
  let scanning = false, followUp = false
  let pendingCards = new Set()
  const misses = new Map()
  const publish = patch => {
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
    } catch (error) {
      if (signal.aborted) return
      // A changed owner also returns 409. Never retain prior identity data.
      if ([401, 403, 409].includes(error.status)) reset()
      else publish({ rows: state.rows.map(row => ({ ...row, cloudUnknown: true })) })
      publish({ loading: false, error: errorKey(error) })
    } finally {
      if (!signal.aborted) {
        scanning = false
        if (followUp) {
          followUp = false
          scheduleRefresh()
        }
      }
    }
  }
  function reset() {
    cancelRefresh()
    scanning = followUp = false
    pendingCards.clear()
    misses.clear()
    lifetime.abort()
    lifetime = new AbortController()
    publish({ rows: [], dialog: null, loading: false, message: null, error: null, failed: null })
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
        : { operation: kind === 'add' ? 'copy' : 'remove', fileId: row.remote.file_id, versionId: row.remote.version_id,
            requestId, ...(kind === 'add' ? { spaceId: trail[0].id, parentId: trail.length > 1 ? trail.at(-1).id : null } : {}) }
      const result = await request({ ...body, confirmed: true }, signal)
      if (!signal.aborted) {
        if (kind === 'remove') {
          // A failed refresh must not restore the copy just removed by this account.
          publish({ rows: state.rows.flatMap(item => {
            if (item.remote?.version_id !== row.remote.version_id) return [item]
            return item.url ? [{ ...item, remote: undefined, changed: false }] : []
          }) })
        }
        void refresh()
      }
      const message = kind === 'add' ? copyMessage(result) : kind === 'upload' ? 'uploaded' : 'removed'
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
      text: t(message), tone: ['uploaded', 'removed', 'copied'].includes(message) ? 'success' : undefined,
      onDone: () => publish({ message: null })
    }) : null
    const { kind, busy, row, preview, items, trail } = dialog
    const error = dialog.error || (cloudUnavailable(row) ? 'cloudUnknown' : null)
    const close = () => {
      if (state.dialog?.busy) return
      publish({ dialog: null })
      if (error) void refresh()
    }
    const versionNote = row.changed && row.remote && kind !== 'upload' ? t('cloudVersion') : null
    const valid = !busy && !error && (kind === 'upload' ? preview && !preview.identical : kind === 'remove' || trail.length > 0)
    const submit = kind === 'add' ? 'confirmAdd' : kind === 'remove' ? 'confirmRemove' : 'confirmUpload'
    const title = kind === 'remove' ? 'removeTitle' : kind === 'add' ? 'add' : preview?.replacing ? 'replace' : 'uploadTitle'
    return h(Modal, {
      open: true, onClose: close, closeLabel: t('cancel'), className: 'bsFileModal',
      title: kind === 'remove' ? t(title, { name: row.filename }) : t(title),
      description: kind === 'remove' && valid ? [row.hint, versionNote, t('removal')].filter(Boolean).join(' · ') : undefined,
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
  async function open(row, action) {
    const signal = lifetime.signal
    try {
      await request({ operation: action, sourceId: row.sourceId }, signal)
    } catch { if (!signal.aborted) publish({ error: 'missing' }) }
  }
  function fileStatus(row, dialog, failed) {
    if (dialog?.kind === 'upload' && dialog.busy && dialog.preview && dialog.row.sourceId === row.sourceId) return 'uploading'
    if (row.cloudUnknown) return 'cloudUnknown'
    if (row.unavailable) return row.remote ? 'cloudReady' : null
    if (failed === row.sourceId) return 'failedUpload'
    return row.changed ? 'updated' : null
  }
  function uploadAction(row, dialog, failed) {
    if (!row.url || row.unavailable || (row.remote && !row.changed)) return null
    const pending = dialog?.kind === 'upload' && dialog.row.sourceId === row.sourceId && dialog.busy && dialog.preview
    const label = t(pending ? 'uploading' : failed === row.sourceId ? 'retryUpload' : row.changed ? 'replace' : 'upload')
    return h('button', { type: 'button', className: 'bsUpload', title: label, disabled: !!dialog || row.cloudUnknown,
      'aria-label': label + ' ' + row.filename + (row.hint ? ' ' + row.hint : ''), onClick: () => begin('upload', row) },
      icon('upload', 14), h('span', null, label))
  }
  function Row({ row, title, dialog, failed }) {
    const [menu, setMenu] = React.useState(false)
    const local = row.url && !row.unavailable
    const item = id => ({ id, label: t(id), icon: icon(id), danger: id === 'remove' })
    const items = local ? [item('open'), item('reveal')] : []
    if (row.remote && !row.cloudUnknown) {
      if (items.length) items.push({ type: 'separator', id: 'cloud' })
      items.push(item('add'), item('remove'))
    }
    const click = id => {
      setMenu(false)
      if (id === 'open' || id === 'reveal') void open(row, id)
      else begin(id, row)
    }
    const label = row.filename + (row.hint ? ' · ' + row.hint : '')
    const status = fileStatus(row, dialog, failed)
    return h('tr', null,
      h('td', null, h(local ? 'button' : 'span', { className: 'bsName', title: label, onClick: local ? () => click('open') : undefined },
        h('span', { 'data-ext': extension(row) }, icon('file')),
        h('span', { className: 'bsNameCopy' }, h('span', null, row.filename),
          row.hint && h('small', { className: 'bsHint' }, row.hint), h('small', { className: 'bsInline' }, title)))),
      h('td', { className: 'bsSource', title }, h('span', null, title)),
      h('td', { className: 'bsLocation' }, h('span', null, t(row.unavailable ? 'unavailableFile' : !row.url ? 'cloud' : row.remote ? 'both' : 'local')),
        status && h('small', null, t(status))),
      h('td', null, h('div', { className: 'bsFilesActions' }, uploadAction(row, dialog, failed),
        items.length > 0 && h(Menu, { open: menu, portal: true, align: 'end', dense: true, autoFocus: true,
          className: 'bsMoreAnchor', listClassName: 'bsFileMenu', onClose: () => setMenu(false), onSelect: click, items,
          anchor: h('button', { title: t('more'), 'aria-label': t('more') + ' ' + label, 'aria-expanded': menu,
            'aria-haspopup': 'menu', onClick: () => setMenu(!menu) }, icon('more', 14)) }))))
  }
  function Library() {
    const { rows, loading, error, dialog, failed } = useFiles()
    const sessions = React.useSyncExternalStore(ctx.sessions.list.subscribe, ctx.sessions.list.getSnapshot)
    React.useEffect(() => {
      if (!state.dialog) void refresh()
    }, [])
    return h('section', { className: 'bsFiles', 'aria-label': t('title'), 'aria-busy': loading },
      h('header', null, h('strong', null, t('title')),
        h('span', { className: 'bsFilesDrag', 'aria-hidden': true }),
        h('small', null, t('account'))),
      h('div', { className: 'bsScroll' }, h('div', { className: 'bsLibrary' },
        h('h2', null, t('mine')),
        error && h('p', { role: 'alert' }, t(error), h('button', { onClick: refresh }, t('retry'))),
        loading ? h('p', { role: 'status' }, t('loading')) : !rows.length && !error ? h('p', null, t('empty')) : null,
        rows.length > 0 && h('table', { 'aria-label': t('mine') },
          h('thead', null, h('tr', null, ...['name','session','location','actions'].map(key =>
            h('th', { key, scope: 'col', className: key === 'session' ? 'bsSource' : undefined }, t(key))))),
          h('tbody', null, ...rows.map(row => h(Row, { key: row.sourceId, row, dialog, failed,
            title: sessions.projectionsBySession[row.sessionId]?.values.title || (row.url ? t('sessionFallback') : '—') })))))))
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
    if (!row) return null
    const status = row.unavailable ? [t('unavailableFile'), row.cloudUnknown ? t('cloudUnknown') : row.remote && t('synced')].filter(Boolean).join(' · ')
      : t(fileStatus(row, dialog, failed) || (row.remote ? 'synced' : 'localFile'))
    const meta = [extension(row), row.size != null && formatSize(row.size)].filter(Boolean).join(' · ') + ' · '
    return h('span', { className: 'bsDelivery' },
      h('span', { className: 'bsDeliveryState', role: 'status', title: meta + status },
        h('span', null, meta), status),
      uploadAction(row, dialog, failed))
  }
  ctx.effect(() => {
    let previous = navigation.snapshot()
    const unnav = navigation.subscribe(() => {
      const next = navigation.snapshot()
      if (previous.epoch === next.epoch && previous.connected === next.connected) return
      previous = next
      reset()
      scheduleRefresh()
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
    const onFocus = () => { if (!state.dialog && !scanning) void refresh() }
    window.addEventListener('focus', onFocus)
    const unsub = ctx.sessions.list.subscribe(update)
    scheduleRefresh()
    return () => { window.removeEventListener('focus', onFocus); unnav(); unsub(); reset() }
  })
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.pluginCss = NS
    style.textContent = `
      body :is(.bsFiles,.bsUpload){box-sizing:border-box;color-scheme:light;--ink:#192333;--dim:#5d6778;--paper:#fff;--wash:#f7f8fa;--hair:#eceff3;--hover:#f0f2f6;--accent:#3157bb;--warn:#815b25;font:14px/1.55 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--ink)}
      body[data-ds-dark-theme] :is(.bsFiles,.bsUpload){color-scheme:dark;--ink:var(--dsw-alias-label-primary);--dim:var(--dsw-alias-label-secondary);--paper:var(--dsw-alias-bg-base);--wash:var(--dsw-alias-bg-layer-2);--hair:var(--dsw-alias-border-l2);--hover:var(--dsw-alias-interactive-bg-hover);--accent:var(--dsw-alias-state-business-primary);--warn:#f6c782;}
      .bsFiles{display:flex;flex-direction:column;width:100%;height:100%;min-height:0;overflow:hidden;background:var(--paper)}
      .bsFiles *,.bsFileModal *{box-sizing:border-box}
      .bsFiles header{display:flex;flex:none;align-items:center;justify-content:space-between;gap:10px;height:54px;padding:0 20px;border-bottom:1px solid var(--hair)}
      html[data-platform=darwin] .bsFiles > header{padding-left:max(20px,var(--dsh-frame-leading-clearance,0px))}
      .bsFilesDrag{display:none}
      html[data-platform=darwin]:not([data-fullscreen]) [data-dsh-library-active] .bsFilesDrag:not([inert] *){display:block;flex:1;align-self:stretch;-webkit-app-region:drag}
      .bsFiles header strong{font-size:13px;font-weight:550}
      .bsFiles header small{font-size:11px;color:var(--dim)}
      .bsScroll{padding:17px clamp(16px,3vw,40px) 10px;min-height:0;overflow:auto;flex:1}
      @media(max-width:1200px){.bsScroll{padding-inline:17px}}
      @media(max-width:600px){.bsScroll{padding-inline:12px}}
      .bsLibrary{max-width:760px;margin-inline:auto;container-type:inline-size}
      .bsLibrary h2{margin:0 0 10px;font-size:18px;font-weight:700;line-height:1.35}
      .bsLibrary table{border-collapse:collapse;width:100%;table-layout:fixed;text-align:left;font-size:12px;line-height:1.55;color:var(--dim)}
      .bsLibrary th{padding:6px 8px;color:var(--dim);font-size:11px;font-weight:500;text-align:left}
      .bsLibrary th:nth-child(2){width:22%}.bsLibrary th:nth-child(3){width:103px}.bsLibrary th:last-child{width:132px;text-align:right;padding-right:12px}
      .bsLibrary td{height:35px;border-top:1px solid var(--hair);padding:2px 8px;vertical-align:middle;color:#53617a}
      body[data-ds-dark-theme] .bsLibrary td{color:var(--dim)}
      .bsLibrary tr:hover td{background:var(--wash)}
      .bsLibrary button,body button.bsUpload{cursor:pointer;border:0;background:transparent;font:inherit;color:inherit;padding:0}
      .bsLibrary button:focus-visible,button.bsUpload:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
      .bsLibrary .bsName{display:flex;align-items:center;gap:7px;width:100%;min-width:0;padding:2px 0;text-align:left;color:var(--ink)}
      .bsName:enabled:hover .bsNameCopy>span{color:var(--accent);text-decoration:underline}
      .bsNameCopy{min-width:0}.bsNameCopy>span,.bsSource span,.bsNameCopy small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .bsNameCopy>span{font-size:12px;font-weight:500;line-height:16px}
      .bsNameCopy small{font-size:10px;color:var(--dim)}
      .bsNameCopy .bsHint{white-space:normal;overflow-wrap:anywhere}
      .bsNameCopy .bsInline{display:none}
      .bsName [data-ext]{display:inline-flex;flex:none;color:#3865bd}
      .bsName [data-ext=XLSX]{color:#258062}.bsName [data-ext=PPTX]{color:#aa5d42}
      .bsLocation>span{white-space:nowrap}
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
      .bsLocation{font-size:11px}.bsLocation small{display:block;font-size:10px;color:var(--warn)}
      .bsFilesActions{display:grid;align-items:center;grid-template-columns:minmax(0,1fr) 26px;gap:4px}
      .bsFilesActions .bsMoreAnchor{grid-column:2;grid-row:1}
      .bsFilesActions .bsMoreAnchor button,body button.bsUpload{display:inline-flex;gap:5px;align-items:center;justify-content:center;font-size:11px;white-space:nowrap;height:28px;min-height:28px;padding:0 4px;color:var(--dim);border-radius:8px}
      .bsFilesActions .bsMoreAnchor button{width:26px}
      body .bsFileMenu[role=menu]{min-width:min(172px,calc(100vw - 24px));border-radius:8px;background:var(--dsw-alias-bg-layer-2)}
      body .bsFileMenu [role=menuitem]{font-size:12px;min-height:30px;border-radius:4px}
      .bsFilesActions .bsUpload{grid-column:1;grid-row:1;justify-self:end}
      .bsFilesActions svg,.bsUpload svg{flex:none}
      .bsFilesActions button:hover,body button.bsUpload:hover,.bsFilesActions button[aria-expanded=true]{background:var(--hover);color:var(--ink)}
      .bsFiles .bsLibrary [role=alert] button{color:var(--accent);padding:0 6px}
      @container(max-width:565px){.bsLibrary th:nth-child(3){width:79px}.bsLibrary th:last-child{width:72px}.bsFilesActions{grid-template-columns:26px 26px}.bsFilesActions .bsUpload{width:26px;padding-inline:0}.bsFilesActions .bsUpload span{display:none}}
      @container(max-width:420px){.bsSource{display:none}.bsNameCopy .bsInline{display:block}}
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
  ctx.slots.inject('deliverables.file.actions', () => ctx.slots.register({ name: 'deliverables.file.actions', id: NS }, Card))
}
