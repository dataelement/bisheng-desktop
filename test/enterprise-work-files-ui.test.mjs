// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { installWorkFiles } from '../packages/dsh-desktop-enterprise/work-files-client.js'

it('offers one shared confirmation from the card and the library, with a separate cloud removal', async ({ onTestFinished }) => {
  const slots = {}, cleanup = [], messages = {}
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  onTestFinished(() => {
    act(() => root.unmount())
    cleanup.forEach(fn => fn?.())
    host.remove()
    vi.unstubAllGlobals()
  })
  const local = [{ sessionId: 'session', sourceId: 'src', filename: 'Weekly.docx', size: 4800, seq: 2, index: 0 }]
  const calls = []
  let items = [], offline = false, denied = false, holdList
  let copyResult, limit, changeAccount
  let account = { connected: true, epoch: 1 }
  const sessions = { projectionsBySession: { session: { values: { title: 'Weekly report' } } } }
  vi.stubGlobal('fetch', async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push(body)
    if (body.operation === 'chatList') return Response.json({ items: [], next_cursor: null, history_state: 'complete' })
    if (body.operation === 'list') {
      if (denied) return Response.json({}, { status: 403 })
      const response = Response.json({ local, cloud: offline ? { unavailable: true, items: [] } : { items } })
      if (holdList) await holdList
      return response
    }
    if (body.operation === 'prepare') return Response.json({ ticket: 'ticket', enterprise: 'Example', size: 4800, modified: 1, version: 'abcdef' })
    if (body.operation === 'upload' && limit) return Response.json({ code: limit }, { status: typeof limit === 'number' ? limit : 413 })
    if (body.operation === 'upload') items = [{ source_id: 'src', file_id: 'f', version_id: 'v' }]
    if (body.operation === 'destinations') return Response.json({ items: body.spaceId ? [] : [{ id: 5, name: 'QA' }] })
    if (body.operation === 'copy') return Response.json(copyResult)
    if (body.operation === 'remove') items = []
    return Response.json({})
  })
  const h = React.createElement
  const subscribe = () => () => {}
  installWorkFiles({
    slots: { inject: (_, fn) => fn(), register: ({ name }, view) => { slots[name] = view } },
    locale: { bind: () => (key, args) => messages[key].replace('{name}', () => args?.name), register: (_, dict) => { Object.assign(messages, dict.zh) } },
    sessions: { list: { subscribe, getSnapshot: () => sessions } }, effect: fn => cleanup.push(fn())
  }, React, {
    Modal: ({ title, description, children, footer }) => h('section', { role: 'dialog' }, title, description, children, footer),
    Toast: ({ text }) => h('div', { role: 'alert' }, text),
    Checkbox: ({ label, checked, onChange }) => h('label', null, h('input', { type: 'checkbox', checked, onChange: e => onChange(e.target.checked) }), label),
    Button: ({ onClick, children, disabled }) => h('button', { onClick, disabled }, children),
    Menu: ({ open, anchor, items, onSelect, portal, align }) => h('div', { 'data-overlay': portal && align }, anchor,
      open && items.filter(item => !item.type).map(item => h('button', { key: item.id, onClick: () => onSelect(item.id) }, item.label)))
  }, { snapshot: () => account, subscribe: callback => { changeAccount = callback; return () => {} } })
  const click = text => act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === text).click())
  const tail = (sessionId, end, kind = 'completed') => h(slots['conversation.chat.turnTail'], {
    sessionId, seq: 3, turn: { end: { seq: end, data: { reason: { kind } } } }
  })
  await act(async () => root.render(h(React.Fragment, null, h(slots.main),
    tail('session', 7), tail('elsewhere', 7), tail('session', 9), tail('session', 7, 'cancelled'),
    h(slots['deliverables.file.actions'], { actionUrl: 'api/present.open?sessionId=session&seq=2&index=0' }),
    h(slots['shell.overlay']))))
  const more = () => act(async () => host.querySelector('tbody [aria-haspopup=menu]').click())
  const agree = async title => {
    const button = () => [...host.querySelectorAll('button')].find(b => b.textContent === title)
    expect(button().disabled).toBe(true)
    await act(async () => host.querySelector('input[type=checkbox]').click())
    expect(button().disabled).toBe(false)
    await click(title)
  }
  expect(host.textContent).toContain('Weekly report')
  expect(host.querySelector('h1').textContent).toBe('资料库')
  expect(host.querySelector('[data-overlay=end]')).toBeTruthy()
  await act(async () => host.querySelector('.bsName').click())
  await more()
  await click('在文件夹中显示')
  expect(calls.filter(c => ['open', 'reveal'].includes(c.operation))).toEqual([
    { operation: 'open', sourceId: 'src' }, { operation: 'reveal', sourceId: 'src' }
  ])
  const card = () => host.querySelector('.bsDelivery')
  expect(card().textContent).toContain('DOCX · 4.7 KB · 本机文件')
  expect(host.querySelector('.bsOutputCard')).toBeNull()
  const original = local[0]
  // No present event. The completion sequence is distinct from the closing text's seq.
  local[0] = { ...original, output: true, outputEnd: 7, filename: '你好.docx' }
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(host.querySelectorAll('.bsOutputCard')).toHaveLength(1)
  expect(host.querySelectorAll('.bsDelivery')).toHaveLength(1)
  const auto = host.querySelector('.bsOutputCard')
  expect(auto.textContent).toContain('你好.docx')
  await act(async () => auto.querySelector('.bsOutputName').click())
  expect(calls.at(-1)).toEqual({ operation: 'open', sourceId: 'src' })
  await act(async () => auto.querySelector('.bsUpload').click())
  expect(calls.at(-1)).toEqual({ operation: 'prepare', sourceId: 'src' })
  await click('取消')
  expect(calls.some(body => body.operation === 'upload')).toBe(false)
  local[0] = { ...original, filename: 'job.command', revealOnly: true }
  await act(async () => window.dispatchEvent(new Event('focus')))
  await act(async () => host.querySelector('.bsName').click())
  expect(calls.at(-1)).toEqual({ operation: 'reveal', sourceId: 'src' })
  await more()
  expect(host.textContent).not.toContain('打开')
  expect(host.textContent).toContain('在文件夹中显示')
  await more()
  local[0] = original
  await act(async () => window.dispatchEvent(new Event('focus')))
  await act(async () => card().querySelector('button.bsUpload').click())
  expect(host.querySelector('[role=dialog]').textContent).toContain('本机版本 abcdef')
  expect(host.textContent).toContain('仅本人')
  await click('取消')
  expect(calls.some(body => body.operation === 'upload')).toBe(false)
  for (const [code, text] of [['tenant_quota','企业资料库空间不足'], ['personal_quota','个人资料空间不足'], ['file_too_large','单个文件不能超过'],
    [409, '云端版本已变化'], [422, '文件名或内容校验失败']]) {
    limit = code
    await act(async () => host.querySelector('.bsUpload').click())
    await agree('确认上传')
    expect(host.querySelector('[role=alert]').textContent).toContain(text)
    await click('刷新')
  }
  limit = undefined
  await click('重试上传')
  await agree('确认上传')
  expect(calls).toContainEqual({ operation: 'upload', confirmed: true, sourceId: 'src', ticket: 'ticket' })
  expect(host.textContent).toContain('本机 · 云端')
  expect(host.querySelector('[role=dialog]')).toBeNull()
  expect(host.querySelector('[role=alert]').textContent).toContain('已上传至我的资料')
  expect(host.querySelector('.bsUpload')).toBeNull()
  expect(card().textContent).toContain('已上云')
  const focus = () => act(async () => window.dispatchEvent(new Event('focus')))
  // Menu actions apply to the cloud version, regardless of the local filename.
  for (const supported of [false, true, undefined]) {
    items[0].supports_knowledge_copy = supported
    await focus()
    await more()
    expect(host.textContent.includes('加入知识空间')).toBe(supported !== false)
    expect(host.textContent).toContain('移除云端副本')
    await more()
  }
  items.push({ source_id: 'elsewhere', file_id: 'f2', version_id: 'v2', filename: 'Elsewhere.xlsx' })
  await focus()
  expect(host.textContent).toContain('Elsewhere.xlsx')
  let release
  offline = true
  holdList = new Promise(resolve => { release = resolve })
  await focus()
  await more()
  await click('移除云端副本')
  expect(host.querySelector('[role=dialog]').textContent).toContain('确认移除')
  await act(async () => release())
  holdList = undefined
  expect(host.querySelector('[role=dialog]').textContent).not.toContain('确认移除')
  expect(host.querySelector('[role=dialog]').textContent).toContain('云端状态未知')
  await act(async () => host.querySelector('[role=dialog] button').click())
  for (let i = 0; i < 2; i++) {
    await focus()
    expect(host.textContent).toContain('Elsewhere.xlsx')
    expect(host.querySelectorAll('tbody tr')).toHaveLength(2)
    expect(card().textContent).toContain('云端状态未知')
    expect(host.querySelectorAll('tbody tr')[1].querySelector('button')).toBeNull()
    await more()
    expect(host.textContent).toContain('在文件夹中显示')
    expect(host.textContent).not.toContain('移除云端副本')
    expect(host.textContent).not.toContain('加入知识空间')
    await more()
  }
  denied = true
  await focus()
  expect(host.querySelector('tbody tr')).toBeNull()
  denied = false
  await focus()
  expect(host.textContent).not.toContain('Elsewhere.xlsx')
  offline = false
  await focus()
  expect(host.textContent).toContain('Elsewhere.xlsx')
  items.pop()
  await focus()
  expect(host.textContent).not.toContain('Elsewhere.xlsx')
  local[0].unavailable = true
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(card().textContent).toContain('源文件不可用 · 已上云')
  expect(host.querySelector('.bsLocation').textContent).toContain('云端副本可下载')
  expect(host.querySelector('button.bsName')).toBeNull()
  await more()
  expect(host.textContent).not.toContain('在文件夹中显示')
  await more()
  delete local[0].unavailable
  local[0].changed = true
  local[0].folder = 'First'
  local.push({ ...local[0], index: 1, sourceId: 'other', folder: 'Second', changed: false })
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(card().textContent).toContain('本机有更新')
  expect(host.querySelector('tbody tr:first-child .bsUpload').textContent).toBe('上传新版本')
  expect([...host.querySelectorAll('.bsHint')].map(n => n.textContent.split(' · ')[0])).toEqual(['First','Second'])
  for (const [pending, status, message] of [
    [true, 5, '已提交，等待知识空间审批'],
    [false, 5, '已加入知识空间，等待处理'],
    [false, 1, '已加入知识空间，正在处理文件'],
    [false, 3, '文件已登记，请在知识空间查看处理异常'],
    [false, 2, '已加入知识空间']
  ]) {
    copyResult = { pending_approval: pending, processing_status: status, file_id: pending ? -10 : 10 }
    await more()
    await click('加入知识空间')
    expect(host.querySelector('[role=dialog]').textContent).toContain('云端旧版')
    await act(async () => {
      const select = host.querySelector('select')
      select.value = '5'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await agree('确认加入')
    expect(host.querySelector('[role=dialog]')).toBeNull()
    expect(host.querySelector('[role=alert]').textContent).toContain(message)
  }
  await more()
  await click('移除云端副本')
  const removal = host.querySelector('[role=dialog]')
  expect(removal.textContent).toContain('Weekly.docx')
  expect(removal.textContent).toContain('5 分钟')
  expect(removal.textContent).toContain('云端旧版')
  expect(removal.textContent).toContain('手机将无法再从资料库下载')
  expect(removal.textContent).not.toContain('资料库 → 我的资料')
  expect(removal.querySelector('dl, input, select')).toBeNull()
  await click('取消')
  expect(calls.some(body => body.operation === 'remove')).toBe(false)
  // The scan started before removal. Its stale reply must never repopulate the offline view.
  holdList = new Promise(resolve => { release = resolve })
  await focus()
  await more()
  await click('移除云端副本')
  offline = true
  await click('确认移除')
  holdList = undefined
  vi.useFakeTimers()
  try {
    await act(async () => release())
    expect(host.textContent).not.toContain('本机 · 云端')
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
  } finally { vi.useRealTimers() }
  expect(host.textContent).toContain('云端状态未知')
  expect(host.textContent).not.toContain('本机 · 云端')
  offline = false
  await focus()
  expect(calls.find(body => body.operation === 'remove')).toMatchObject({ confirmed: true, fileId: 'f', versionId: 'v' })
  expect(host.textContent).not.toContain('本机 · 云端')
  await act(async () => card().querySelector('button.bsUpload').click())
  expect(host.querySelector('[role=dialog]')).not.toBeNull()
  const writeCount = calls.filter(c => c.confirmed).length
  await act(async () => {
    account = { connected: false, epoch: 2 }
    changeAccount()
    window.dispatchEvent(new Event('focus'))
  })
  expect(host.querySelector('[role=dialog], .bsDelivery, tbody tr')).toBeNull()
  expect(host.textContent).not.toContain('Weekly.docx')
  expect(calls.filter(c => c.confirmed)).toHaveLength(writeCount)
})

function setupOutputCards(onTestFinished) {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const rootNode = document.createElement('div')
  const root = createRoot(rootNode)
  const cleanup = [], slots = {}
  let messages, notifyAccount
  const local = []
  let account = { connected: true, epoch: 1 }
  const calls = []
  const fetchList = vi.fn(async (_, init) => {
    const body = JSON.parse(init.body)
    calls.push(body)
    if (body.operation === 'open') return Response.json({}, { status: 404 })
    return Response.json({ local, cloud: { items: [] } })
  })
  vi.stubGlobal('fetch', fetchList)
  onTestFinished(() => {
    act(() => root.unmount())
    cleanup.forEach(stop => stop?.())
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  installWorkFiles({
    slots: { inject: (_, fn) => fn(), register: ({ name }, view) => { slots[name] = view } },
    locale: { bind: () => key => messages[key], register: (_, dict) => { messages = dict.zh } },
    sessions: { list: { subscribe: () => () => {}, getSnapshot: () => ({ projectionsBySession: {} }) } },
    effect: fn => cleanup.push(fn())
  }, React, {
    Toast: ({ text }) => React.createElement('div', { role: 'alert' }, text)
  }, { snapshot: () => account, subscribe: fn => { notifyAccount = fn; return () => {} } })
  const render = count => act(async () => root.render(React.createElement(React.StrictMode, null,
    React.createElement(slots['shell.overlay']),
    ...Array.from({ length: count }, (_, seq) => React.createElement(slots['conversation.chat.turnTail'], {
      key: seq, sessionId: 's', seq: seq - 1, turn: { end: { seq, data: { reason: { kind: 'completed' } } } }
    })))))
  const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(300) })
  const buttons = () => [...rootNode.querySelectorAll('.bsOutputCard .bsUpload')].map(b => b.getAttribute('aria-label'))
  const word = { filename: '你好.docx', sessionId: 's', sourceId: 'word', seq: 6, index: 0, size: 200, output: true, outputEnd: 7 }
  const logout = () => act(async () => {
    account = { connected: false, epoch: 2 }
    notifyAccount()
  })
  return { rootNode, calls, local, render, flush, buttons, word, logout, fetchList }
}

it('retries a failed output scan on remount and deduplicates successful and empty turns', async ({ onTestFinished }) => {
  const { fetchList, local, word, render, flush, buttons } = setupOutputCards(onTestFinished)
  local.push(word)
  fetchList.mockResolvedValueOnce(Response.json({}, { status: 503 }))
  await render(8)
  await flush()
  expect(buttons()).toEqual([])
  expect(fetchList).toHaveBeenCalledTimes(1)
  await render(0)
  await render(8)
  await flush()
  expect(buttons()).toEqual(['上传 你好.docx'])
  expect(fetchList).toHaveBeenCalledTimes(2)
  await render(0)
  await render(8)
  await flush()
  expect(fetchList).toHaveBeenCalledTimes(2)
})

it.for(['empty', 'other session', 'other turn', 'unavailable'])(
  'recovers late outputs after a 200 snapshot (%s) on remount without focus', async (scenario, { onTestFinished }) => {
    const { fetchList, local, word, render, flush, buttons } = setupOutputCards(onTestFinished)
    if (scenario === 'other session') local.push({ ...word, sessionId: 'elsewhere' })
    if (scenario === 'other turn') local.push({ ...word, outputEnd: 9 })
    if (scenario === 'unavailable') local.push({ ...word, unavailable: true })
    await render(8)
    await flush()
    expect(buttons()).toEqual([])
    expect(fetchList).toHaveBeenCalledTimes(1)
    local.splice(0, local.length, word)
    await render(0)
    await render(8)
    await flush()
    expect(buttons()).toEqual(['上传 你好.docx'])
    await render(0)
    await render(8)
    await flush()
    expect(fetchList).toHaveBeenCalledTimes(2)
  }
)

it('rechecks an older mounted turn once when a newer output was already indexed', async ({ onTestFinished }) => {
  const { fetchList, local, word, render, flush, buttons } = setupOutputCards(onTestFinished)
  local.push({ ...word, sourceId: 'newer', outputEnd: 9, filename: '新文件.docx' })
  await render(10)
  await flush()
  expect(buttons()).toEqual(['上传 新文件.docx'])
  local.push(word)
  await render(0)
  await render(8)
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(buttons()).toEqual(['上传 你好.docx'])
  expect(fetchList).toHaveBeenCalledTimes(2)
})

it('keeps a newer turn queued across a failed scan without rescanning earlier successful turns', async ({ onTestFinished }) => {
  const { fetchList, local, word, render, flush, buttons } = setupOutputCards(onTestFinished)
  await render(4)
  await flush()
  let finish
  fetchList.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await render(6)
  await flush()
  await render(8)
  await flush()
  expect(fetchList).toHaveBeenCalledTimes(2)
  local.push(word)
  await act(async () => finish(Response.json({}, { status: 503 })))
  await flush()
  expect(buttons()).toEqual(['上传 你好.docx'])
  await render(0)
  await render(8)
  await flush()
  expect(fetchList).toHaveBeenCalledTimes(3)
})

it('shows indexed outputs on cold chat mount and subsequent turns without present, focus or library navigation', async ({ onTestFinished }) => {
  const { rootNode, calls, local, render, flush, buttons, word, logout } = setupOutputCards(onTestFinished)
  await flush()
  local.push(word)
  await render(8)
  await flush()
  expect(buttons()).toEqual(['上传 你好.docx'])
  const next = { ...word, seq: 9, outputEnd: 10, filename: 'README', sourceId: 'readme', revealOnly: true }
  local.push(next, { ...next, index: 1, filename: '附件.zip', sourceId: 'zip' },
    { ...next, index: 2, filename: 'missing.txt', sourceId: 'missing', unavailable: true },
    { ...next, index: 3, filename: 'explicit.docx', sourceId: 'explicit', output: false })
  await render(11)
  await flush()
  expect(buttons()).toEqual(['上传 你好.docx', '上传 README', '上传 附件.zip'])
  await render(0)
  await render(11)
  await flush()
  expect(calls.map(c => c.operation)).toEqual(['list', 'list', 'list'])
  // The user moved the Word file after rendering. The chat must explain the failure
  // and retire the stale card even though the library page is not mounted.
  local.shift()
  await act(async () => rootNode.querySelector('.bsOutputName').click())
  await flush()
  expect(rootNode.querySelector('[role=alert]')?.textContent).toContain('源文件不可用')
  expect(buttons()).toEqual(['上传 README', '上传 附件.zip'])
  expect(calls.slice(3).map(c => c.operation)).toEqual(['open', 'list'])
  await logout()
  expect(rootNode.querySelector('.bsOutputCard')).toBeNull()
})

it('refreshes newly mounted delivery actions as one batch without opening the library', async ({ onTestFinished }) => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const rootNode = document.createElement('div')
  const root = createRoot(rootNode)
  const cleanup = [], slots = {}
  let local = [], messages, notifyAccount, notifySession
  let account = { connected: true, epoch: 1 }
  let projectionsBySession = {}
  const calls = []
  vi.stubGlobal('fetch', async (_, init) => {
    calls.push(JSON.parse(init.body))
    return Response.json({ local, cloud: { items: [] } })
  })
  onTestFinished(() => {
    act(() => root.unmount())
    cleanup.forEach(stop => stop?.())
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  installWorkFiles({
    slots: { inject: (_, fn) => fn(), register: ({ name }, view) => { slots[name] = view } },
    locale: { bind: () => key => messages[key], register: (_, dict) => { messages = dict.zh } },
    sessions: { list: { subscribe: fn => { notifySession = fn; return () => {} }, getSnapshot: () => ({ projectionsBySession }) } },
    effect: fn => cleanup.push(fn())
  }, React, {}, { snapshot: () => account, subscribe: fn => { notifyAccount = fn; return () => {} } })
  const render = seq => act(async () => root.render(React.createElement(React.StrictMode, null,
    ...[0, 1, 2].map(index => React.createElement(slots['deliverables.file.actions'], {
      key: index, actionUrl: 'api/present.open?sessionId=s&seq=' + seq + '&index=' + index
    })))))
  const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(300) })
  const buttons = () => [...rootNode.querySelectorAll('.bsUpload')].map(b => b.getAttribute('aria-label'))
  await flush()
  expect(calls).toHaveLength(1)
  // The completed turn is already indexed, but its list projection has not changed.
  local = ['A.docx', 'B.xlsx', 'C.pptx'].map((filename, index) => ({
    filename, index, sessionId: 's', sourceId: 'src' + index, seq: 2, size: 100
  }))
  await render(2)
  await flush()
  expect(buttons()).toEqual(['上传 A.docx', '上传 B.xlsx', '上传 C.pptx'])
  expect(calls).toHaveLength(2)
  await render(2)
  await flush()
  expect(calls).toHaveLength(2)
  // Reused slots, a completion notification and a missing (ineligible) row.
  local = [{ ...local[0], seq: 5 }]
  await render(5)
  projectionsBySession = { s: { values: { desktopWorkCompletion: { seq: 6 } } } }
  notifySession()
  await flush()
  expect(buttons()).toEqual(['上传 A.docx'])
  await flush()
  expect(calls).toEqual(Array(3).fill({ operation: 'list' }))
  await render(8)
  account = { connected: false, epoch: 2 }
  await act(async () => notifyAccount())
  await flush()
  expect(buttons()).toEqual([])
  expect(calls).toHaveLength(3)
})

it('serializes slow scans, coalesces late cards and forgets misses on a completion or account change', async ({ onTestFinished }) => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  const root = createRoot(host)
  const slots = {}, cleanup = [], scans = []
  let messages, changeAccount, complete, epoch = 1, seq = 0
  vi.stubGlobal('fetch', (_, init) => new Promise(resolve => scans.push({ resolve, signal: init.signal })))
  onTestFinished(() => {
    act(() => root.unmount())
    cleanup.forEach(stop => stop?.())
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  installWorkFiles({
    slots: { inject: (_, fn) => fn(), register: ({ name }, view) => { slots[name] = view } },
    locale: { bind: () => key => messages[key], register: (_, dict) => { messages = dict.zh } },
    sessions: { list: {
      subscribe: fn => { complete = fn; return () => {} },
      getSnapshot: () => ({ projectionsBySession: { s: { values: { desktopWorkCompletion: { seq } } } } })
    } },
    effect: fn => cleanup.push(fn())
  }, React, {}, { snapshot: () => ({ connected: true, epoch }), subscribe: fn => { changeAccount = fn; return () => {} } })
  const render = count => act(async () => root.render(React.createElement(React.Fragment, null,
    ...Array.from({ length: count }, (_, index) => React.createElement(slots['deliverables.file.actions'], {
      key: index, actionUrl: 'api/present.open?sessionId=s&seq=1&index=' + index
    })))))
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(100) })
  const focus = () => act(async () => window.dispatchEvent(new Event('focus')))
  const row = { filename: 'A.docx', index: 0, sessionId: 's', sourceId: 'src', seq: 1, size: 42 }
  const reply = (index, local = [], status = 200) => act(async () => {
    scans[index].resolve(Response.json({ local, cloud: { items: [] } }, { status }))
  })
  await tick()
  for (const count of [10, 40, 100]) {
    await render(count)
    await tick()
    await focus()
  }
  expect(scans).toHaveLength(1)
  await reply(0)
  await tick()
  expect(scans).toHaveLength(2)
  await reply(1)
  await render(0)
  await render(100)
  await tick()
  expect(scans).toHaveLength(2)
  complete()
  await tick()
  expect(scans).toHaveLength(3)
  await reply(2, [row])
  expect(host.querySelector('.bsUpload')).toBeTruthy()
  await focus()
  await reply(3, [], 503)
  expect(host.querySelector('.bsUpload')).toBeTruthy()
  await focus()
  await reply(4, [], 403)
  expect(host.querySelector('.bsUpload')).toBeNull()
  await focus()
  seq++
  complete()
  epoch++
  await act(async () => changeAccount())
  await tick()
  expect(scans[5].signal.aborted).toBe(true)
  await reply(6)
  await reply(5, [row])
  await tick()
  expect(scans).toHaveLength(7)
  expect(host.querySelector('.bsUpload')).toBeNull()
})

it('combines chat pages with Work, handles empty/error and drops stale results on account changes', async ({ onTestFinished }) => {
  const host = document.createElement('div'), slots = {}, cleanup = []
  const root = createRoot(host), session = { projectionsBySession: {} }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  onTestFinished(() => {
    act(() => root.unmount())
    cleanup.forEach(dispose => dispose?.())
    vi.unstubAllGlobals()
  })
  let account = { epoch: 1, connected: true }, notify, messages, local = [], cloud = [], disabled = false
  const chat = vi.fn()
  const startSession = vi.fn(), open = vi.fn()
  const makeRow = i => ({ entry_id: 'c_' + i, name: i === 4 ? 'deck.pptx' : 'chart-' + i + '.png',
    modified_at: '2026-12-20T10:00:00Z', conversation_id: 'convo' + i, actions: ['open_conversation'] })
  const page = (items, next_cursor = null, history_state = 'complete') => Response.json({ items, next_cursor, history_state })
  const rows = () => host.querySelectorAll('tbody tr')
  vi.stubGlobal('fetch', (_, init) => {
    const body = JSON.parse(init.body)
    if (body.operation === 'list') return Response.json({ local, cloud: { items: cloud, disabled } })
    expect(body.operation).toBe('chatList')
    return chat(body.cursor)
  })
  installWorkFiles({
    layout: { selectPanel: vi.fn() }, uiWorkspace: { startSession },
    slots: { inject: (_, fn) => fn(), register: ({ name }, view) => { slots[name] = view } },
    locale: { bind: () => key => messages[key], register: (_, dict) => { messages = dict.zh } },
    sessions: { list: { subscribe: () => () => {}, getSnapshot: () => session } },
    effect: fn => cleanup.push(fn())
  }, React, { Menu: ({ anchor }) => anchor }, { snapshot: () => account, subscribe: fn => { notify = fn; return () => {} }, open })
  chat.mockResolvedValueOnce(page([]))
  await act(async () => root.render(React.createElement(slots.main)))
  expect(host.querySelectorAll('tbody tr')).toHaveLength(0)
  expect([...host.querySelectorAll('thead th')].map(cell => cell.textContent)).toEqual(['名称', '来源', '大小', '修改时间', '操作'])
  expect(host.querySelector('[role=searchbox]')).not.toBeNull()
  await act(async () => host.querySelector('.bsEmpty button').click())
  expect(startSession).toHaveBeenCalledTimes(1)
  const focus = () => act(async () => window.dispatchEvent(new Event('focus')))
  for (const invalid of [Response.json({}, { status: 400 }), page([], 'resume.expired')]) {
    chat.mockResolvedValueOnce(page([], 'resume.expired')).mockResolvedValueOnce(invalid).mockResolvedValueOnce(page([]))
    await focus()
    await act(async () => host.querySelector('.bsMoreChat').click())
    expect(chat).toHaveBeenLastCalledWith('resume.expired')
    await act(async () => host.querySelector('[role=alert] button').click())
    expect(chat).toHaveBeenLastCalledWith(undefined)
    expect(host.querySelector('.bsEmpty')).not.toBeNull()
  }
  chat.mockResolvedValueOnce(page([], 'resume.1')).mockResolvedValueOnce(Response.json({}, { status: 503 }))
    .mockResolvedValueOnce(page([0, 1, 2, 3, 4].map(makeRow), 'second'))
  await focus()
  expect(host.querySelector('.bsEmpty')).toBeNull()
  await act(async () => host.querySelector('.bsMoreChat').click())
  expect(chat).toHaveBeenLastCalledWith('resume.1')
  await act(async () => host.querySelector('[role=alert] button').click())
  expect(chat).toHaveBeenLastCalledWith('resume.1')
  expect(rows()).toHaveLength(5)
  expect(host.querySelector('.bsUpload')).toBeNull()
  await act(async () => rows()[4].querySelector('.bsName').click())
  expect(open).toHaveBeenCalledWith('convo4')
  chat.mockResolvedValueOnce(page([makeRow(4), makeRow(5)]))
  await act(async () => host.querySelector('.bsMoreChat').click())
  expect(rows()).toHaveLength(6)
  local = [{ sessionId: 's', sourceId: 'src', filename: 'deck.pptx', seq: 1, index: 0 }]
  disabled = true
  const workRows = local
  local = []
  chat.mockResolvedValueOnce(page([]))
  await focus()
  expect(host.textContent).toContain('还没有文件')
  expect(host.querySelector('[role=alert]')).toBeNull()
  local = workRows
  chat.mockResolvedValueOnce(page([]))
  await focus()
  expect(rows().length).toBe(1)
  expect(host.querySelector('.bsUpload, [role=alert]')).toBeNull()
  expect(host.querySelector('.bsName').disabled).toBe(false)
  disabled = false
  cloud = [{ source_id: 'src', filename: 'deck.pptx', version_id: 'ver' }]
  chat.mockResolvedValueOnce(page([makeRow(4)]))
  await focus()
  expect(rows()).toHaveLength(2)
  expect(host.textContent).toContain('本机 · 云端')
  chat.mockResolvedValueOnce(Response.json({}, { status: 503 }))
  await focus()
  expect(host.textContent).toContain('对话文件暂时无法加载')
  expect(rows()).toHaveLength(1)
  local = []; cloud = []
  chat.mockResolvedValueOnce(page([], null, 'syncing'))
  await focus()
  expect(host.querySelector('.bsEmpty')).toBeNull()
  expect(host.textContent).toContain('整理历史对话')
  let late
  chat.mockImplementationOnce(() => new Promise(resolve => { late = resolve }))
  await focus()
  account = { connected: false, epoch: 2 }
  await act(async () => notify())
  await act(async () => late(page([makeRow(1)])))
  expect(rows()).toHaveLength(0)
  expect(host.textContent).not.toContain('chart-1.png')
})

it('keeps one module heading and the same controls while changing source, sorting and searching', async ({ onTestFinished }) => {
  const host = document.createElement('div'), slots = {}, cleanup = [], calls = []
  const root = createRoot(host), session = { projectionsBySession: {} }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  onTestFinished(() => {
    act(() => root.unmount())
    cleanup.forEach(fn => fn?.())
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  let account = { connected: true, epoch: 1, phase: 'error', projectScope: 'tenant-account' }, notify
  const usage = vi.fn(async () => ({ storage: { status: 'ready', data: { used: 0.5, limit: 1 } } }))
  vi.stubGlobal('dshEnterpriseChat', { usage })
  vi.stubGlobal('fetch', async (_, init) => {
    const body = JSON.parse(init.body)
    calls.push(body)
    if (body.operation === 'list') return Response.json({ local: [], cloud: { items: [] } })
    if (body.operation === 'chatDownload') return Response.json({ ok: true })
    const file = { entry_id: 'c_1', name: 'deck.pptx', revision: 'r1', actions: ['download'],
      size_bytes: 1024, modified_at: '2026-12-20T10:00:00Z' }
    return Response.json({ items: body.q ? [] : [file], next_cursor: null, history_state: 'complete' })
  })
  let messages
  const subscribe = () => () => {}
  const Menu = ({ open, anchor, items, onSelect }) => React.createElement(React.Fragment, null, anchor,
    open && items.map(({ id, label }) => React.createElement('button', { key: id, 'data-source': id, onClick: () => onSelect(id) }, label)))
  installWorkFiles({
    slots: { inject: (_, fn) => fn(), register: ({ name }, view) => { slots[name] = view } },
    locale: { bind: () => (key, args) => messages[key].replace('{name}', () => args?.name), register: (_, dict) => { messages = dict.zh } },
    sessions: { list: { subscribe, getSnapshot: () => session } }, effect: fn => cleanup.push(fn())
  }, React, { Menu }, { snapshot: () => account, subscribe: fn => { notify = fn; return () => {} } })
  const click = selector => act(async () => host.querySelector(selector).click())
  await act(async () => root.render(React.createElement(slots.main)))
  const controls = () => [...host.querySelectorAll('h1, [role=searchbox], thead, .bsUsage')]
  const initial = controls()
  expect(initial).toHaveLength(4)
  expect(initial[0].textContent).toBe('资料库')
  expect(host.textContent).not.toMatch(/我的资料|企业账号|对话文件自动保存在云端/)
  // Usage is an explicit retry in the host. Failures change the Chat epoch without changing account.
  expect(usage).not.toHaveBeenCalled()
  await click('.bsFilter')
  await click('[data-source="chat"]')
  const before = calls.length
  for (const epoch of [2, 3]) {
    account = { ...account, epoch }
    await act(async () => { notify(); await vi.advanceTimersByTimeAsync(300) })
  }
  expect(usage).not.toHaveBeenCalled()
  expect(calls).toHaveLength(before)
  expect(host.querySelector('.bsFilter').textContent).toBe('对话')
  account = { ...account, phase: 'ready' }
  await act(async () => { notify(); notify() })
  expect(usage).toHaveBeenCalledTimes(1)
  expect(initial[3].textContent).toContain('0.5 GB / 1 GB')
  await click('.bsDownload')
  expect(calls.at(-1)).toEqual({ operation: 'chatDownload', entryId: 'c_1', revision: 'r1' })
  await click('.bsSort')
  expect(calls.at(-1)).toMatchObject({ operation: 'chatList', order: 'asc' })
  await click('.bsFilter')
  await click('[data-source="work"]')
  expect(host.textContent).toContain('暂无工作文件')
  expect(host.textContent).toContain('共 0 个文件')
  expect(host.querySelector('.bsDownload')).toBeNull()
  controls().forEach((node, i) => expect(node).toBe(initial[i]))
  await click('.bsEmpty button')
  expect(host.textContent).toContain('deck.pptx')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(initial[1], 'missing')
    initial[1].dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { await vi.advanceTimersByTimeAsync(260) })
  expect(calls.at(-1)).toMatchObject({ operation: 'chatList', order: 'asc', q: 'missing' })
  expect(host.textContent).toContain('未找到匹配文件')
  controls().forEach((node, i) => expect(node).toBe(initial[i]))
  // An account switch must clear the filter even if the view epoch is reused.
  account = { ...account, projectScope: 'another-account', phase: 'error' }
  await act(async () => notify())
  expect(initial[1].value).toBe('')
  expect(initial[3].textContent).not.toContain('0.5 GB')
  expect(usage).toHaveBeenCalledTimes(1)
})
