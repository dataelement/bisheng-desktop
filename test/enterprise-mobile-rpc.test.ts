import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { EnterpriseMobileRpc, pageMobileSessions, transcriptFollowValue } from '../packages/dsh-desktop-enterprise/desktop/mobile/mobile-rpc'
import { resetMobileTemplateCaches } from '../packages/dsh-desktop-enterprise/desktop/mobile/mobile-template-page'

it('reads session state and forwards a queue edit', async () => {
  const invoke = vi.fn(async (endpoint: string) => {
    if (endpoint === 'session/state') {
      return { ok: true, value: { running: true, queue: [
        { id: 'q1', placement: 'queued', rpcId: 'r1', content: [{ type: 'text', text: '排队一句' }] },
        { id: 'now', placement: 'steering', content: [{ type: 'text', text: '正在插话' }] }
      ] } }
    }
    return { ok: false, error: 'unexpected' }
  })
  const request = vi.fn(async (_path: string, init?: RequestInit) => {
    const sent = JSON.parse(String(init?.body)) as { rpcId: string; payload: { args: { request: unknown } } }
    return Response.json({ rpcId: sent.rpcId, result: { ok: true, value: { accepted: true } } })
  })
  const adapter = new EnterpriseMobileRpc({ port: () => 0, channelToken: () => '', request, forward: vi.fn(), invoke })
  expect(await adapter.dispatch({ method: 'session.state', payload: { sessionId: 's' } })).toEqual({
    ok: true,
    value: { running: true, queue: [{ id: 'q1', rpcId: 'r1', text: '排队一句', editable: true }] }
  })
  expect(invoke).toHaveBeenCalledWith('session/state', { request: { sessionId: 's' } })
  const edited = await adapter.dispatch({
    method: 'session.updateQueue',
    payload: { sessionId: 's', itemId: 'q1', action: { kind: 'edit', content: [{ type: 'text', text: '改过' }] } }
  })
  expect(edited).toEqual({ ok: true, value: { accepted: true } })
  const sent = JSON.parse(String(request.mock.calls[0]?.[1]?.body)) as { payload: { args: { request: { action: unknown } } } }
  expect(sent.payload.args.request).toEqual({
    sessionId: 's', itemId: 'q1', action: { kind: 'edit', content: [{ type: 'text', text: '改过' }] }
  })
  expect((await adapter.dispatch({ method: 'session.updateQueue', payload: { sessionId: 's', itemId: 'q1', action: { kind: 'edit', content: [] } } }))?.ok).toBe(false)
  adapter.dispose()
})

it.each([
  { reason: 'file', queue: [{ id: 'q1', placement: 'queued', content: [{ type: 'text', text: '原文' }, { type: 'file', attachment: { name: '原件.pdf' } }] }] },
  { reason: 'unnamed image', queue: [{ id: 'q1', placement: 'queued', content: [{ type: 'image' }] }] },
  { reason: 'steering', queue: [{ id: 'q1', placement: 'steering', content: [{ type: 'text', text: '原文' }] }] },
  { reason: 'missing item', queue: [{ id: 'other', placement: 'queued', content: [{ type: 'text', text: '其他' }] }] },
  { reason: 'inactive session', queue: null },
  { reason: 'read failure', queue: undefined }
])('does not forward an unsafe queue edit: $reason', async ({ queue }) => {
  const invoke = vi.fn(async () => queue === undefined
    ? { ok: false, error: 'State unavailable.' }
    : { ok: true, value: { queue } })
  const request = vi.fn()
  const adapter = new EnterpriseMobileRpc({ port: () => 0, channelToken: () => '', request, forward: vi.fn(), invoke })
  const result = await adapter.dispatch({
    method: 'session.updateQueue',
    payload: { sessionId: 's', itemId: 'q1', editable: true, action: { kind: 'edit', content: [{ type: 'text', text: '改过' }] } }
  })
  expect(invoke).toHaveBeenCalledWith('session/state', { request: { sessionId: 's' } })
  expect(result?.ok).toBe(false)
  expect(request).not.toHaveBeenCalled()
  adapter.dispose()
})

it('treats a steer that lost the race as accepted', async () => {
  const request = vi.fn(async (_path: string, init?: RequestInit) => {
    const sent = JSON.parse(String(init?.body)) as { rpcId: string }
    return Response.json({
      rpcId: sent.rpcId,
      result: { ok: false, error: { code: 'session/queue-item-not-found', message: 'gone' } }
    })
  })
  const adapter = new EnterpriseMobileRpc({ port: () => 0, channelToken: () => '', request, forward: vi.fn(), invoke: vi.fn() })
  expect(await adapter.dispatch({
    method: 'session.updateQueue',
    payload: { sessionId: 's', itemId: 'q1', action: { kind: 'steer' } }
  })).toEqual({ ok: true, value: { accepted: true } })
  request.mockImplementation(async (_path: string, init?: RequestInit) => {
    const sent = JSON.parse(String(init?.body)) as { rpcId: string }
    return Response.json({
      rpcId: sent.rpcId,
      result: { ok: false, error: { code: 'session/queue-item-not-found', message: 'gone' } }
    })
  })
  expect((await adapter.dispatch({
    method: 'session.updateQueue',
    payload: { sessionId: 's', itemId: 'q1', action: { kind: 'remove' } }
  }))?.ok).toBe(false)
  adapter.dispose()
})

it('pages workspace sessions and omits archived sessions before crossing the gateway', async () => {
  const rows = ['b', 'a', 'hidden', 'other'].map(sessionId => ({ sessionId, updatedAt: 10, projections: { values: { title: sessionId, unused: 'x'.repeat(1000) } } }))
  const transport = { port: () => 0, channelToken: () => 'fixture', request: vi.fn(),
    forward: vi.fn(async () => ({ ok: true, value: { items: [{ workspaceId: 'work', sessionIds: ['a', 'b', 'hidden'] }], archivedSessionIds: ['hidden'] } })),
    invoke: vi.fn(async () => ({ ok: true, value: { items: rows } })) }
  const adapter = new EnterpriseMobileRpc(transport)
  const first = await adapter.dispatch({ method: 'session.listPage', payload: { workspaceId: 'work', limit: 1 } })
  const value = first?.value as { items: Array<{ sessionId: string }>; nextCursor: string }
  expect(value.items).toHaveLength(1)
  expect(JSON.stringify(value)).not.toContain('unused')
  const second = await adapter.dispatch({ method: 'session.listPage', payload: { workspaceId: 'work', limit: 1, cursor: value.nextCursor } })
  const next = second?.value as { items: Array<{ sessionId: string }>; hasMore: boolean }
  expect(new Set([...value.items, ...next.items].map(row => row.sessionId))).toEqual(new Set(['a', 'b']))
  expect(next.hasMore).toBe(false)
  adapter.dispose()
  expect((await adapter.dispatch({ method: 'session.listPage' }))?.ok).toBe(false)
})

it('translates only validated permission choices and cannot forward arbitrary command lines', async () => {
  const invoke = vi.fn(async () => ({ ok: true, value: {} }))
  const adapter = new EnterpriseMobileRpc({ port: () => 0, channelToken: () => '', request: vi.fn(), forward: vi.fn(), invoke })
  const result = await adapter.dispatch({ method: 'permission.select', payload: { sessionId: 's', preset: 'workspace-write' } })
  expect(result).toEqual({ ok: true, value: { preset: 'workspace-write' } })
  expect(invoke).toHaveBeenCalledWith('commands/execute', { agentId: 's', line: '/permission workspace-write', submittedAttachments: [] })
  expect((await adapter.dispatch({ method: 'permission.select', payload: { sessionId: 's', preset: 'workspace-write', command: 'other' } }))?.ok).toBe(false)
  expect(invoke).toHaveBeenCalledTimes(1)
  expect(await adapter.dispatch({ method: 'plugin.install' })).toBeUndefined()
  expect(await adapter.dispatch({ method: 'interaction.pending' })).toBeUndefined()
})

it('builds deterministic bounded cursors for tied timestamps', () => {
  const result = pageMobileSessions({ items: [{ sessionId: 'a', updatedAt: 1 }, { sessionId: 'b', updatedAt: 1 }], limit: 1 })
  expect(result.items).toHaveLength(1)
  const next = pageMobileSessions({ items: [{ sessionId: 'b', updatedAt: 1 }, { sessionId: 'a', updatedAt: 1 }], limit: 1, cursor: result.nextCursor })
  expect(next.items).toHaveLength(1)
  expect(next.items[0]?.sessionId).not.toBe(result.items[0]?.sessionId)
  expect(transcriptFollowValue(null, true, {})).toBeUndefined()
})


it('reads one change summary and leaves the diff on the desktop', async () => {
  const request = vi.fn(async (path: string) => {
    if (path.startsWith('/api/changes.summary?')) {
      return Response.json({
        turn: 4,
        total: 1,
        files: [{ path: 'out/报告.docx', display: '报告.docx', added: 12, deleted: 3, hunks: ['secret'] }]
      })
    }
    return new Response('missing', { status: 404 })
  })
  const adapter = new EnterpriseMobileRpc({ port: () => 0, channelToken: () => '', request, forward: vi.fn(), invoke: vi.fn() })
  const result = await adapter.dispatch({ method: 'session.changes', payload: { sessionId: 'session-1', seq: 9 } })
  expect(result).toEqual({
    ok: true,
    value: { files: [{ path: 'out/报告.docx', display: '报告.docx', added: 12, deleted: 3 }], turn: 4, total: 1 }
  })
  expect(request.mock.calls[0]?.[0]).toBe('/api/changes.summary?sessionId=session-1&seq=9')
  expect(JSON.stringify(result)).not.toContain('secret')
  expect((await adapter.dispatch({ method: 'session.changes', payload: { sessionId: 'session-1' } }))?.ok).toBe(false)
  request.mockResolvedValueOnce(new Response('gone', { status: 404 }))
  expect((await adapter.dispatch({ method: 'session.changes', payload: { sessionId: 'session-1', seq: 10 } }))?.ok).toBe(false)
  adapter.dispose()
})

it('serves phone Work and Chat cases from the enterprise catalog without a session', async () => {
  const catalog = { work: [{ id: 'work' }], chat: [{ id: 'chat' }], batches: { work: [['work']], chat: [['chat']] } }
  const request = vi.fn(async (_path: string, _init?: RequestInit) => Response.json(catalog))
  const adapter = new EnterpriseMobileRpc({ port: () => 0, channelToken: () => '', request, forward: vi.fn(), invoke: vi.fn() })
  expect(await adapter.dispatch({ method: 'office.call', payload: { endpoint: 'welcome-cases' } })).toEqual({ ok: true, value: {
    cases: catalog.work, batches: catalog.batches.work, chat: catalog.chat, chatBatches: catalog.batches.chat
  } })
  expect(request.mock.calls[0]?.[0]).toBe('/api/enterprise.workbenches/welcome-cases.json')
  adapter.dispose()
})

it('answers a repeated ppt preview from the process cache', async () => {
  resetMobileTemplateCaches()
  const sharp = (await import('sharp')).default
  const bytes = await sharp({
    create: { width: 32, height: 18, channels: 3, background: { r: 20, g: 40, b: 80 } }
  }).png().toBuffer()
  const image = `data:image/png;base64,${bytes.toString('base64')}`
  let catalogCalls = 0
  const request = vi.fn(async (_path: string, init?: RequestInit) => {
    const sent = JSON.parse(String(init?.body ?? '{}')) as { rpcId?: string }
    catalogCalls += 1
    return Response.json({
      rpcId: sent.rpcId,
      result: {
        ok: true,
        value: {
          templates: [{ id: 'flow', title: '流程图', revision: '1', origin: 'personal', previewImages: [image] }]
        }
      }
    })
  })
  const adapter = new EnterpriseMobileRpc({ port: () => 0, channelToken: () => '', request, forward: vi.fn(), invoke: vi.fn() })
  const first = await adapter.dispatch({ method: 'ppt.call', payload: { endpoint: 'template/preview', templateId: 'flow', revision: '1' } })
  const second = await adapter.dispatch({ method: 'ppt.call', payload: { endpoint: 'template/preview', templateId: 'flow', revision: '1' } })
  expect(catalogCalls).toBe(1)
  expect(second).toEqual(first)
  expect(JSON.stringify(second?.value)).toContain('data:image/jpeg;base64,')
  await adapter.dispatch({ method: 'ppt.call', payload: { endpoint: 'template/preview', templateId: 'flow', revision: '2' } })
  expect(catalogCalls).toBe(2)
  adapter.dispose()
})

  it('pages the desktop sidebar order and leaves hidden rows off the page', () => {
    const items = [
      { sessionId: 'old', updatedAt: 1, blank: false, projections: { values: { title: '旧的' } } },
      { sessionId: 'child', updatedAt: 9, origin: 'subagent', projections: { values: { title: '子会话' } } },
      { sessionId: 'blank-other', updatedAt: 8, blank: true },
      { sessionId: 'blank-open', updatedAt: 2, blank: true },
      { sessionId: 'pinned-old', updatedAt: 3, blank: false, projections: { values: { title: '置顶旧' } } },
      { sessionId: 'pinned-new', updatedAt: 4, blank: false, projections: { values: { title: '置顶新' } } },
      { sessionId: 'fresh', updatedAt: 7, blank: false, origin: 'main', projections: { values: { title: '新的' } } },
      { sessionId: 'stray', updatedAt: 6, blank: false, projections: { values: { title: '未分组' } } }
    ]
    const membership = new Set(['old', 'child', 'blank-other', 'blank-open', 'pinned-old', 'pinned-new', 'fresh'])
    const first = pageMobileSessions({
      items,
      sessionIds: membership,
      archivedSessionIds: new Set(['old']),
      pinnedSessionIds: new Set(['pinned-old', 'pinned-new']),
      openSessionId: 'blank-open',
      limit: 2
    })
    expect(first.items.map((item) => item.sessionId)).toEqual(['blank-open', 'pinned-new'])
    expect(first.items[0]).toMatchObject({ blank: true, sessionId: 'blank-open' })
    expect(first.hasMore).toBe(true)

    const second = pageMobileSessions({
      items,
      sessionIds: membership,
      archivedSessionIds: new Set(['old']),
      pinnedSessionIds: new Set(['pinned-old', 'pinned-new']),
      openSessionId: 'blank-open',
      cursor: first.nextCursor,
      limit: 2
    })
    expect(second.items.map((item) => item.sessionId)).toEqual(['pinned-old', 'fresh'])
    expect(second.items[1]?.origin).toBe('main')
    expect(second.hasMore).toBe(false)
    expect(second.nextCursor).toBeUndefined()

    const stray = pageMobileSessions({
      items,
      excludeSessionIds: membership,
      openSessionId: 'blank-open'
    })
    expect(stray.items.map((item) => item.sessionId)).toEqual(['stray'])
  })

it('forwards open/pinned ordering and pages ungrouped sessions independently', async () => {
  const items = [
    { sessionId: 'blank', blank: true, updatedAt: 1 },
    { sessionId: 'pin', updatedAt: 2, origin: 'main' },
    { sessionId: 'recent', updatedAt: 10 },
    { sessionId: 'other-workspace', updatedAt: 12 },
    { sessionId: 'stray', updatedAt: 11 },
    { sessionId: 'child', origin: 'subagent', updatedAt: 15 },
    { sessionId: 'closed-blank', blank: true, updatedAt: 16 }
  ]
  const adapter = new EnterpriseMobileRpc({ port: () => 0, channelToken: () => '', request: vi.fn(),
    forward: vi.fn(async () => ({ ok: true, value: { items: [
      { workspaceId: 'a', sessionIds: ['blank', 'pin', 'recent'] },
      { workspaceId: 'b', sessionIds: ['other-workspace'] }
    ], pinnedSessionIds: ['pin'] } })),
    invoke: vi.fn(async () => ({ ok: true, value: { items } })) })
  const first = await adapter.dispatch({ method: 'session.listPage', payload: { workspaceId: 'a', openSessionId: 'blank', limit: 2 } })
  expect(first?.value).toMatchObject({ items: [{ sessionId: 'blank' }, { sessionId: 'pin', origin: 'main' }], nextCursor: 'pinned:2:pin', hasMore: true })
  const next = await adapter.dispatch({ method: 'session.listPage', payload: { workspaceId: 'a', openSessionId: 'blank', cursor: 'pinned:2:pin', limit: 2 } })
  expect(next?.value).toMatchObject({ items: [{ sessionId: 'recent' }], hasMore: false })
  const stray = await adapter.dispatch({ method: 'session.listPage', payload: { ungrouped: true } })
  expect(stray?.value).toMatchObject({ items: [{ sessionId: 'stray' }], hasMore: false })
  const invalidCursor = pageMobileSessions({ items, openSessionId: 'blank', cursor: '10:recent' })
  expect(invalidCursor.items[0]?.sessionId).toBe('blank')
  adapter.dispose()
})

it('returns one workspace image and refuses a document or a path that leaves the workspace', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'session-image-'))
  const outside = await mkdtemp(path.join(tmpdir(), 'session-image-out-'))
  const jpeg = Buffer.from(
    '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCfAFEB/9k=',
    'base64'
  )
  try {
    await writeFile(path.join(root, 'photo.jpg'), jpeg)
    await writeFile(path.join(outside, 'secret.png'), jpeg)
    await symlink(path.join(outside, 'secret.png'), path.join(root, 'link.png'))
    const invoke = vi.fn()
    const adapter = new EnterpriseMobileRpc({
      port: () => 0,
      channelToken: () => '',
      request: vi.fn(),
      invoke,
      forward: vi.fn(async () => ({
        ok: true,
        value: { items: [{ workspaceId: 'work', path: root, sessionIds: ['s1'] }] }
      }))
    })
    const opened = await adapter.dispatch({
      method: 'session.image',
      payload: { sessionId: 's1', path: 'photo.jpg' }
    })
    const image = (opened?.value as { image?: string } | undefined)?.image
    expect(opened?.ok).toBe(true)
    expect(image?.startsWith('data:image/jpeg;base64,')).toBe(true)
    expect(invoke).not.toHaveBeenCalled()
    for (const filePath of ['../secret.png', 'notes/a.docx', 'link.png', '/etc/photo.png']) {
      expect((await adapter.dispatch({
        method: 'session.image',
        payload: { sessionId: 's1', path: filePath }
      }))?.ok).toBe(false)
    }
    expect((await adapter.dispatch({
      method: 'session.image',
      payload: { sessionId: 'other', path: 'photo.jpg' }
    }))?.ok).toBe(false)
    adapter.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

it('limits Work delivery RPC to account-bound coordinates and rejects file paths', async () => {
  let owner = 'alice'
  const transport = { port: () => 0, channelToken: () => 'fixture', forward: vi.fn(), invoke: vi.fn(),
    request: vi.fn(async (_path: string, _init: RequestInit) => Response.json({ items: [] })) }
  const adapter = new EnterpriseMobileRpc(transport, () => owner)
  const method = 'work.listDeliverables'
  expect((await adapter.dispatch({ method, payload: { path: '/private' } }))?.ok).toBe(false)
  expect((await adapter.dispatch({ method: 'work.requestUpload', payload: { confirmed: true } }))?.ok).toBe(false)
  expect(transport.request).not.toHaveBeenCalled()
  expect((await adapter.dispatch({ method, payload: { sessionId: 'session' } }))?.ok).toBe(true)
  expect(JSON.parse(String(transport.request.mock.calls[0]?.[1].body))).toEqual({
    operation: 'mobileList', account: 'alice', sessionId: 'session'
  })
  transport.request.mockImplementationOnce(async () => { owner = 'bob'; return Response.json({ items: [] }) })
  expect((await adapter.dispatch({ method }))?.ok).toBe(false)
})

it('passes only stable upload rejection codes through the mobile bridge', async () => {
  const payload = { sessionId: 'session', sourceId: 'src', sourceVersion: 'v1', requestId: 'req',
    grant: 'secret', expectedVersion: null, confirmed: true }
  const request = vi.fn<() => Promise<Response>>()
  const adapter = new EnterpriseMobileRpc({ port: () => 0, channelToken: () => '', request,
    forward: vi.fn(), invoke: vi.fn() }, () => 'alice')
  const upload = () => adapter.dispatch({ method: 'work.requestUpload', payload })
  for (const [status, code, error] of [
    [401, null, 'permission_denied'], [403, null, 'permission_denied'], [404, null, 'source_unavailable'],
    [422, null, 'source_unavailable'], [409, null, 'source_changed'], [429, null, 'busy'],
    [409, 'version_conflict', 'version_conflict'], [413, 'personal_quota', 'personal_quota'], [413, 'tenant_quota', 'tenant_quota'],
    [413, 'file_too_large', 'file_too_large'], [413, '/private', 'unavailable'],
    [500, 'tenant_quota', 'unavailable'], [200, null, 'unavailable']
  ] as const) {
    request.mockResolvedValueOnce(Response.json({ code, error: 'private detail' }, { status }))
    expect(await upload()).toEqual({ ok: false, error })
  }
  request.mockRejectedValueOnce(new Error('private detail'))
  expect(await upload()).toEqual({ ok: false, error: 'unavailable' })
  request.mockResolvedValueOnce(Response.json({ accepted: true, taskId: 't' }))
  expect(await upload()).toEqual({ ok: true, value: { accepted: true, taskId: 't' } })
})
