import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { EnterpriseMobileRpc, pageMobileSessions, transcriptFollowValue } from '../packages/dsh-desktop-enterprise/desktop/mobile/mobile-rpc'
import { resetMobileTemplateCaches } from '../packages/dsh-desktop-enterprise/desktop/mobile/mobile-template-page'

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

it('posts an image upload with its media type and leaves an ordinary file unchanged', async () => {
  const request = vi.fn(async (_url: string | URL | Request) => Response.json({ ok: true, value: { receiptId: 'r1' } }))
  const adapter = new EnterpriseMobileRpc({
    port: () => 0,
    channelToken: () => '',
    request,
    forward: vi.fn(),
    invoke: vi.fn()
  })
  const started = await adapter.dispatch({
    method: 'session.uploadStart',
    payload: { sessionId: 's1', name: 'a.png', totalBytes: 4, mediaType: 'image/png' }
  })
  const uploadId = (started?.value as { uploadId?: string } | undefined)?.uploadId
  expect(uploadId).toBeTypeOf('string')
  expect((await adapter.dispatch({
    method: 'session.uploadChunk',
    payload: { uploadId, index: 0, data: Buffer.from('png!').toString('base64') }
  }))?.ok).toBe(true)
  expect((await adapter.dispatch({
    method: 'session.uploadFinish',
    payload: { uploadId }
  }))?.ok).toBe(true)
  expect(String(request.mock.calls[0]?.[0])).toContain('mediaType=image%2Fpng')
  const plain = await adapter.dispatch({
    method: 'session.uploadStart',
    payload: { sessionId: 's1', name: 'note.txt', totalBytes: 2, mediaType: 'text/plain' }
  })
  const plainId = (plain?.value as { uploadId?: string } | undefined)?.uploadId
  await adapter.dispatch({
    method: 'session.uploadChunk',
    payload: { uploadId: plainId, index: 0, data: Buffer.from('hi').toString('base64') }
  })
  await adapter.dispatch({ method: 'session.uploadFinish', payload: { uploadId: plainId } })
  expect(String(request.mock.calls[1]?.[0])).not.toContain('mediaType')
  adapter.dispose()
})

it('seeds a phone image from the upload bytes before the receipt returns', async () => {
  const jpeg = Buffer.from(
    '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCfAFEB/9k=',
    'base64'
  )
  const attachment = {
    attachmentId: `sha256:${'ab'.repeat(32)}`,
    mediaType: 'image/jpeg',
    bytes: jpeg.length,
    width: 1,
    height: 1
  }
  let release: (() => void) | undefined
  const remembered: Array<{ sessionId?: string; url?: string; attachment?: { attachmentId?: string } }> = []
  const rememberPhoneImage = vi.fn(async (preview: { sessionId?: string; url?: string; attachment?: { attachmentId?: string } }) => {
    remembered.push(preview)
    await new Promise<void>(resolve => { release = resolve })
  })
  const request = vi.fn(async () => Response.json({ ok: true, value: { receiptId: 'r1', image: attachment } }))
  const adapter = new EnterpriseMobileRpc({
    port: () => 0,
    channelToken: () => '',
    request,
    forward: vi.fn(),
    invoke: vi.fn()
  }, rememberPhoneImage)
  const started = await adapter.dispatch({
    method: 'session.uploadStart',
    payload: { sessionId: 's1', name: 'a.jpg', totalBytes: jpeg.length, mediaType: 'image/jpeg' }
  })
  const uploadId = (started?.value as { uploadId?: string } | undefined)?.uploadId
  expect((await adapter.dispatch({
    method: 'session.uploadChunk',
    payload: { uploadId, index: 0, data: jpeg.toString('base64') }
  }))?.ok).toBe(true)
  let settled = false
  const finished = adapter.dispatch({ method: 'session.uploadFinish', payload: { uploadId } })
  void finished.then(() => { settled = true })
  await vi.waitFor(() => expect(rememberPhoneImage).toHaveBeenCalledTimes(1))
  expect(settled).toBe(false)
  expect(remembered[0]?.sessionId).toBe('s1')
  expect(remembered[0]?.attachment?.attachmentId).toBe(attachment.attachmentId)
  expect(remembered[0]?.url?.startsWith('data:image/jpeg;base64,')).toBe(true)
  release?.()
  expect(await finished).toEqual({ ok: true, value: { receiptId: 'r1' } })
  const plain = new EnterpriseMobileRpc({
    port: () => 0,
    channelToken: () => '',
    request: vi.fn(async () => Response.json({ ok: true, value: { receiptId: 'r2' } })),
    forward: vi.fn(),
    invoke: vi.fn()
  }, rememberPhoneImage)
  const text = await plain.dispatch({
    method: 'session.uploadStart',
    payload: { sessionId: 's1', name: 'note.txt', totalBytes: 2 }
  })
  const textId = (text?.value as { uploadId?: string } | undefined)?.uploadId
  await plain.dispatch({
    method: 'session.uploadChunk',
    payload: { uploadId: textId, index: 0, data: Buffer.from('hi').toString('base64') }
  })
  expect(await plain.dispatch({ method: 'session.uploadFinish', payload: { uploadId: textId } })).toEqual({
    ok: true,
    value: { receiptId: 'r2' }
  })
  expect(rememberPhoneImage).toHaveBeenCalledTimes(1)
  adapter.dispose()
  plain.dispose()
})

it('registers an image echo before forwarding the phone prompt and abandons it on failure', async () => {
  const jpeg = Buffer.from(
    '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCfAFEB/9k=',
    'base64'
  )
  const order: string[] = []
  const begin = vi.fn(async () => { order.push('echo'); return 'request-1' })
  const abandon = vi.fn(async () => { order.push('abandon') })
  const forward = vi.fn(async () => { order.push('forward'); return { ok: false, error: 'rejected' } })
  const adapter = new EnterpriseMobileRpc({
    port: () => 0, channelToken: () => '',
    request: vi.fn(async () => Response.json({ ok: true, value: { receiptId: 'r1', image: {
      attachmentId: `sha256:${'ab'.repeat(32)}`, mediaType: 'image/jpeg', bytes: jpeg.length, width: 1, height: 1
    } } })),
    forward, invoke: vi.fn()
  }, undefined, { begin, abandon })
  const started = await adapter.dispatch({ method: 'session.uploadStart', payload: {
    sessionId: 's1', name: 'a.jpg', totalBytes: jpeg.length, mediaType: 'image/jpeg'
  } })
  const uploadId = (started?.value as { uploadId: string }).uploadId
  await adapter.dispatch({ method: 'session.uploadChunk', payload: { uploadId, index: 0, data: jpeg.toString('base64') } })
  await adapter.dispatch({ method: 'session.uploadFinish', payload: { uploadId } })
  const payload = { sessionId: 's1', mode: 'steer', content: [{ type: 'text', text: '看看' }, { type: 'file', receiptId: 'r1' }] }
  expect(await adapter.dispatch({ method: 'session.prompt', payload })).toEqual({ ok: false, error: 'rejected' })
  expect(order).toEqual(['echo', 'forward', 'abandon'])
  expect(begin).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', mode: 'steer', text: '看看', attachments: [expect.objectContaining({ type: 'image' })] }))
  expect(forward).toHaveBeenCalledWith('session.prompt', { ...payload, requestId: 'request-1' })
  expect(abandon).toHaveBeenCalledWith('request-1')
  adapter.dispose()
})

it('shrinks one session attachment and refuses an id that is not an image reference', async () => {
  const jpeg = Buffer.from(
    '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCfAFEB/9k=',
    'base64'
  )
  const attachment = {
    attachmentId: `sha256:${'ab'.repeat(32)}`,
    mediaType: 'image/jpeg',
    bytes: jpeg.length,
    width: 1,
    height: 1
  }
  const invoke = vi.fn(async () => ({ ok: true, value: { attachment, data: jpeg.toString('base64') } }))
  const adapter = new EnterpriseMobileRpc({
    port: () => 0,
    channelToken: () => '',
    request: vi.fn(),
    forward: vi.fn(),
    invoke
  })
  const opened = await adapter.dispatch({
    method: 'session.attachment',
    payload: { sessionId: 's1', attachment }
  })
  const image = (opened?.value as { image?: string } | undefined)?.image
  expect(opened?.ok).toBe(true)
  expect(image?.startsWith('data:image/jpeg;base64,')).toBe(true)
  expect(invoke).toHaveBeenCalledWith('session/attachment', { request: { sessionId: 's1', attachment } })
  expect((await adapter.dispatch({
    method: 'session.attachment',
    payload: { sessionId: 's1', attachment: { ...attachment, attachmentId: 'sha256:nope' } }
  }))?.ok).toBe(false)
  expect(invoke).toHaveBeenCalledTimes(1)
  adapter.dispose()
})
