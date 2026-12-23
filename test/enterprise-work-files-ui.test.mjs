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
    if (url.startsWith('/api/present.open?')) {
      calls.push({ url, method: init.method })
      return new Response(null, { status: 204 })
    }
    const body = JSON.parse(init.body)
    calls.push(body)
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
  await act(async () => root.render(h(React.Fragment, null, h(slots.main),
    h(slots['deliverables.file.actions'], { actionUrl: 'api/present.open?sessionId=session&seq=2&index=0' }),
    h(slots['shell.overlay']))))
  const more = () => act(async () => host.querySelector('[aria-haspopup=menu]').click())
  const agree = async title => {
    const button = () => [...host.querySelectorAll('button')].find(b => b.textContent === title)
    expect(button().disabled).toBe(true)
    await act(async () => host.querySelector('input[type=checkbox]').click())
    expect(button().disabled).toBe(false)
    await click(title)
  }
  expect(host.textContent).toContain('Weekly report')
  expect(host.querySelector('h2').textContent).toBe('我的资料')
  expect(host.querySelector('[data-overlay=end]')).toBeTruthy()
  await act(async () => host.querySelector('.bsName').click())
  await more()
  await click('在文件夹中显示')
  expect(calls.filter(c => c.url)).toEqual(['open', 'reveal'].map(action => ({
    method: 'POST', url: '/api/present.open?sessionId=session&seq=2&index=0&action=' + action
  })))
  const card = () => host.querySelector('.bsDelivery')
  expect(card().textContent).toContain('DOCX · 4.7 KB · 本机文件')
  await act(async () => card().querySelector('button.bsUpload').click())
  expect(host.querySelector('[role=dialog]').textContent).toContain('本机版本 abcdef')
  expect(host.textContent).toContain('仅本人')
  await click('取消')
  expect(calls.some(body => body.operation === 'upload')).toBe(false)
  for (const [code, text] of [['tenant_quota','企业资料库空间不足'], ['personal_quota','个人资料空间不足'], ['file_too_large','单个文件不能超过'],
    [409, '云端版本已变化'], [422, '文件内容校验失败']]) {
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
