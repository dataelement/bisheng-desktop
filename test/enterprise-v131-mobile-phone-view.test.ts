import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { boundedMobileResponse, chunkFramePieces, MAX_CHUNK_FRAME_BYTES, MAX_MOBILE_FRAME_BYTES } from '../packages/dsh-desktop-enterprise/desktop/mobile/mobile-access-client'
import { projectChangesSummary, projectLiveAssistantFrame, projectMobileOfficeCatalog, projectSessionState, projectTranscriptFrame, projectTranscriptHistory } from '../packages/dsh-desktop-enterprise/desktop/mobile/mobile-phone-view'
import { TEMPLATE_PAGE_BYTE_BUDGET, mobileCoverShrinkCount, projectMobileTemplatePage, projectMobileTemplatePreview, resetMobileTemplateCaches } from '../packages/dsh-desktop-enterprise/desktop/mobile/mobile-template-page'
import { parseWorkDispatch } from '../packages/dsh-desktop-enterprise/desktop/mobile/mobile-work-rpc'

describe('phone transcript projection', () => {
  it('keeps the fields the phone parser uses and drops tool output', () => {
    const full = {
      events: [
        { type: 'turn/start', time: 10, data: { turn: 1 } },
        {
          type: 'user/message',
          time: 10,
          data: {
            source: { kind: 'user' },
            content: [{ type: 'text', text: '你好' }]
          }
        },
        {
          type: 'user/message',
          data: { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'hidden' }] }
        },
        {
          type: 'assistant/chunk',
          data: { turn: 1, step: 1, chunk: { type: 'reasoning-delta', text: 'think' } }
        },
        {
          type: 'assistant/chunk',
          data: { turn: 1, step: 1, chunk: { type: 'text-delta', text: '回' } }
        },
        {
          type: 'assistant/message',
          time: 20,
          data: {
            turn: 1,
            step: 1,
            message: {
              content: [
                { type: 'reasoning', text: 'think' },
                { type: 'text', text: '回复' }
              ]
            },
            usage: { inputTokens: 3, outputTokens: 1, totalTokens: 4, cacheReadTokens: 0, secret: true },
            toolResult: 'x'.repeat(1000)
          }
        },
        { type: 'turn/end', time: 21, data: { turn: 1, reason: { kind: 'completed' }, extra: true } },
        { type: 'tool/result', data: { output: 'y'.repeat(1000) } }
      ],
      projections: { turnOutline: 'secret' },
      hasMore: false
    }
    expect(projectTranscriptHistory(full)).toEqual({
      events: [
        { type: 'turn/start', time: 10 },
        {
          type: 'user/message',
          time: 10,
          data: { source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] }
        },
        { type: 'context/status', data: { kind: 'runtime-context' } },
        {
          type: 'assistant/chunk',
          data: { turn: 1, step: 1, chunk: { type: 'reasoning-delta', text: 'think' } }
        },
        {
          type: 'assistant/chunk',
          data: { turn: 1, step: 1, chunk: { type: 'text-delta', text: '回' } }
        },
        {
          type: 'assistant/message',
          time: 20,
          data: {
            turn: 1,
            step: 1,
            message: {
              content: [
                { type: 'reasoning', text: 'think' },
                { type: 'text', text: '回复' }
              ]
            },
            usage: { inputTokens: 3, outputTokens: 1, totalTokens: 4, cacheReadTokens: 0 }
          }
        },
        { type: 'turn/end', time: 21, data: { reason: { kind: 'completed' } } }
      ],
      hasMore: false
    })
  })

  it('drops hidden interval memory and replacement messages', () => {
    const projected = projectTranscriptHistory({
      events: [
        {
          type: 'user/message',
          surfaceOp: 'append',
          data: {
            id: 'prompt-1',
            source: { kind: 'user' },
            content: [{ type: 'text', text: '你好' }]
          }
        },
        {
          type: 'user/message',
          surfaceOp: 'append',
          data: {
            id: 'dsh-interval-memory:1:delivery',
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'RETRIEVED HISTORICAL MEMORY' }]
          }
        },
        {
          type: 'user/message',
          surfaceOp: 'append',
          data: {
            message: {
              id: 'dsh-interval-memory:v2:owner:delivery',
              source: { kind: 'user' },
              content: [{ type: 'text', text: 'nested memory' }]
            }
          }
        },
        {
          type: 'user/message',
          surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 },
          data: {
            id: 'dsh-window-pruned:1',
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'pruned window' }]
          }
        },
        {
          type: 'assistant/message',
          surfaceOp: { op: 'replace', startSeq: 4, endSeq: 5 },
          data: {
            turn: 1,
            step: 1,
            message: { content: [{ type: 'text', text: 'replaced reply' }] }
          }
        }
      ],
      hasMore: false
    })
    expect(projected).toEqual({
      events: [
        {
          type: 'user/message',
          data: {
            source: { kind: 'user' },
            content: [{ type: 'text', text: '你好' }]
          }
        }
      ],
      hasMore: false
    })
    const encoded = JSON.stringify(projected)
    expect(encoded).not.toContain('RETRIEVED HISTORICAL MEMORY')
    expect(encoded).not.toContain('nested memory')
    expect(encoded).not.toContain('pruned window')
    expect(encoded).not.toContain('replaced reply')
  })

  it('projects context rows and tool-list counts without their bodies', () => {
    const projected = projectTranscriptHistory({
      events: [
        {
          type: 'user/message',
          data: {
            source: { kind: 'skill-catalog' },
            content: [{ type: 'text', text: 'secret catalog' }]
          }
        },
        {
          type: 'developer/message',
          data: {
            turn: 1,
            message: {
              content: [
                { type: 'tool-addition', toolName: 'office_render' },
                { type: 'tool-addition', toolName: 'office_convert' },
                { type: 'tool-removal', toolName: 'old_tool' }
              ]
            }
          }
        },
        {
          type: 'developer/message',
          data: { message: { content: [{ type: 'text', text: 'secret note' }] } }
        }
      ],
      hasMore: false
    })
    expect(projected).toEqual({
      events: [
        { type: 'context/status', data: { kind: 'skill-catalog' } },
        { type: 'context/status', data: { kind: 'tools', added: 2, removed: 1, turn: 1 } }
      ],
      hasMore: false
    })
    const encoded = JSON.stringify(projected)
    expect(encoded).not.toContain('secret')
    expect(encoded).not.toContain('office_render')
  })

  it('keeps reasoning on the latest turns and drops it from earlier ones', () => {
    const turn = (index: number, thinking: string) => [
      { type: 'turn/start', time: index },
      {
        type: 'assistant/chunk',
        data: { turn: index, step: 1, chunk: { type: 'reasoning-delta', text: thinking, index: 0 } }
      },
      {
        type: 'assistant/message',
        time: index + 1,
        data: {
          turn: index,
          step: 1,
          message: {
            content: [
              { type: 'reasoning', text: thinking },
              { type: 'text', text: `答案${index}` }
            ]
          }
        }
      },
      { type: 'turn/end', time: index + 2, data: { reason: { kind: 'completed' } } }
    ]
    const events = [1, 2, 3, 4].flatMap((index) => turn(index, `思考${index}`))
    const projected = projectTranscriptHistory({ events, hasMore: false }) as {
      events: Array<{
        data?: {
          message?: { content?: Array<{ type: string; text: string }> }
          chunk?: { type: string; text?: string }
        }
      }>
    }
    const thinking = projected.events.flatMap((event) => {
      const chunk = event.data?.chunk
      if (chunk?.type === 'reasoning-delta') return [`chunk:${chunk.text}`]
      const blocks = event.data?.message?.content ?? []
      return blocks.filter((block) => block.type === 'reasoning').map((block) => `message:${block.text}`)
    })
    expect(thinking).toEqual([
      'chunk:思考2',
      'message:思考2',
      'chunk:思考3',
      'message:思考3',
      'chunk:思考4',
      'message:思考4'
    ])
    const answers = projected.events.flatMap((event) => {
      const blocks = event.data?.message?.content ?? []
      return blocks.filter((block) => block.type === 'text').map((block) => block.text)
    })
    expect(answers).toEqual(['答案1', '答案2', '答案3', '答案4'])
  })

  it('replays the in-progress assistant stream on a snapshot and forwards later deltas', () => {
    expect(projectTranscriptFrame({
      type: 'snapshot',
      records: [{ type: 'turn/start', time: 1 }],
      hasMore: false,
      assistantStream: {
        activeAttempt: {
          turn: 2,
          step: 1,
          stream: [
            { type: 'reasoning-chunks', index: 0, texts: ['先', '想'] },
            { type: 'text-chunks', index: 0, texts: ['正', '文'] },
            { type: 'tool-call-chunks', index: 1, args: ['{}'] }
          ]
        }
      }
    })).toEqual({
      type: 'snapshot',
      hasMore: false,
      records: [
        { type: 'turn/start', time: 1 },
        {
          type: 'assistant/chunk',
          data: { turn: 2, step: 1, chunk: { type: 'reasoning-delta', text: '先想', index: 0 } }
        },
        {
          type: 'assistant/chunk',
          data: { turn: 2, step: 1, chunk: { type: 'text-delta', text: '正文', index: 0 } }
        }
      ]
    })
    const turn: { turn?: number; step?: number } = {}
    expect(projectLiveAssistantFrame({ type: 'start', turn: 2, step: 1 }, turn)).toBeUndefined()
    expect(projectLiveAssistantFrame({
      type: 'chunk',
      time: 5,
      chunk: { type: 'reasoning-delta', index: 0, text: '下一步' }
    }, turn)).toEqual({
      type: 'event',
      event: {
        type: 'assistant/chunk',
        time: 5,
        data: { turn: 2, step: 1, chunk: { type: 'reasoning-delta', text: '下一步', index: 0 } }
      }
    })
    expect(projectLiveAssistantFrame({
      type: 'chunk',
      chunk: { type: 'tool-call-delta', index: 1, argumentsDelta: '{}' }
    }, turn)).toBeUndefined()
  })

  it('drops a snapshot header and a follow event the phone does not render', () => {
    expect(projectTranscriptFrame({
      type: 'snapshot',
      header: { title: 'secret' },
      projections: { turnOutline: 'secret' },
      assistantStream: { text: 'partial' },
      records: [{ event: { type: 'tool/result', data: { output: 'big' } } }],
      hasMore: false
    })).toEqual({ type: 'snapshot', records: [], hasMore: false })
    expect(projectTranscriptFrame({
      type: 'event',
      event: { type: 'tool/result', data: { output: 'big' } }
    })).toBeUndefined()
  })

  it('projects a compact tool row, presented files, and a change coordinate', () => {
    const history = projectTranscriptHistory({
      events: [
        {
          type: 'tool/call',
          data: {
            turn: 4,
            step: 2,
            callId: 'call-1',
            name: 'read',
            arguments: JSON.stringify({ path: 'notes/a.md', secret: 'do-not-copy' })
          }
        },
        {
          type: 'tool/result',
          data: {
            turn: 4,
            step: 2,
            message: { source: { kind: 'tool', callId: 'call-1' }, content: 'file body' },
            meta: { diff: 'secret' }
          }
        },
        {
          type: 'deliverables/presented',
          seq: 8,
          data: {
            turn: 4,
            callId: 'call-2',
            files: [{ path: 'out/纪要.docx', description: '会议纪要' }, { description: '缺路径' }, 'bad']
          }
        },
        { type: 'workspace/changes', seq: 9, data: { turn: 4, diff: 'secret' } },
        { type: 'workspace/changes', data: { turn: 4 } }
      ]
    }) as { events: Array<Record<string, unknown>> }
    expect(history.events).toEqual([
      {
        type: 'tool/status',
        data: {
          phase: 'calling',
          activity: 'read',
          name: 'read',
          callId: 'call-1',
          detail: 'notes/a.md',
          turn: 4,
          step: 2
        }
      },
      { type: 'tool/status', data: { phase: 'done', callId: 'call-1', turn: 4, step: 2 } },
      {
        type: 'deliverables/presented',
        seq: 8,
        data: {
          files: [{ path: 'out/纪要.docx', description: '会议纪要' }],
          turn: 4,
          callId: 'call-2'
        }
      },
      { type: 'workspace/changes', seq: 9, data: { turn: 4 } }
    ])
    expect(JSON.stringify(history)).not.toContain('do-not-copy')
    expect(JSON.stringify(history)).not.toContain('file body')
    const cursor: { turn?: number; step?: number } = { turn: 4, step: 2 }
    const first = projectLiveAssistantFrame({
      type: 'chunk',
      chunk: { type: 'tool-call-delta', index: 0, id: 'call-3', name: 'read', argumentsDelta: '{"path":"notes' }
    }, cursor)
    const second = projectLiveAssistantFrame({
      type: 'chunk',
      chunk: { type: 'tool-call-delta', index: 0, id: 'call-3', name: 'read', argumentsDelta: '/b.md"}' }
    }, cursor)
    expect(first).toMatchObject({ event: { type: 'tool/status', data: { phase: 'preparing', detail: 'notes' } } })
    expect(second).toMatchObject({ event: { data: { detail: 'notes/b.md', callId: 'call-3' } } })
    expect(projectLiveAssistantFrame({
      type: 'chunk',
      chunk: { type: 'tool-call-delta', index: 0, id: 'call-3', argumentsDelta: '' }
    }, cursor)).toBeUndefined()
    expect(projectChangesSummary({
      turn: 4,
      total: 1,
      files: [{ path: 'out/纪要.docx', display: '纪要.docx', added: 12, deleted: 3, hunks: ['secret'] }, { added: 1 }]
    })).toEqual({
      files: [{ path: 'out/纪要.docx', display: '纪要.docx', added: 12, deleted: 3 }],
      turn: 4,
      total: 1
    })
    expect(projectChangesSummary('bad')).toBeUndefined()
  })

  it('keeps a skill name and question answers, and drops the rest of the tool body', () => {
    const history = projectTranscriptHistory({
      events: [
        {
          type: 'tool/call',
          data: {
            turn: 4,
            callId: 'skill-1',
            name: 'skill',
            arguments: { name: 'bisheng-docx', instructions: 'secret instructions' }
          }
        },
        {
          type: 'tool/call',
          data: {
            turn: 4,
            callId: 'ask-1',
            name: 'ask_user_question',
            arguments: {
              timeout: 120,
              note: 'secret note',
              questions: [
                { id: 'city', question: '哪个城市？', header: '城市', options: [{ label: '北京', description: 'secret option' }] },
                { id: 'range', question: '哪个范围？' }
              ]
            }
          }
        },
        {
          type: 'tool/result',
          data: {
            turn: 4,
            message: {
              source: { kind: 'tool', callId: 'ask-1' },
              content: JSON.stringify({
                answers: [
                  { id: 'city', selected: ['北京'], note: 'secret result' },
                  { id: 'range', selected: [], custom: '' }
                ],
                message: 'secret pending notice'
              })
            }
          }
        }
      ]
    }) as { events: Array<Record<string, unknown>> }
    expect(history.events[0]).toMatchObject({
      type: 'tool/status',
      data: { name: 'skill', activity: 'tools', detail: 'bisheng-docx', callId: 'skill-1' }
    })
    expect(history.events[1]).toMatchObject({
      type: 'tool/status',
      data: {
        name: 'ask_user_question',
        activity: 'questions',
        asks: [
          { id: 'city', question: '哪个城市？', header: '城市' },
          { id: 'range', question: '哪个范围？' }
        ]
      }
    })
    expect(history.events[2]).toEqual({
      type: 'tool/status',
      data: {
        phase: 'done',
        callId: 'ask-1',
        turn: 4,
        asks: [
          { id: 'city', answer: '北京' },
          { id: 'range', answer: '' }
        ]
      }
    })
    const encoded = JSON.stringify(history)
    expect(encoded).not.toContain('secret')
    expect(encoded).toContain('哪个城市？')
    expect(encoded).toContain('北京')
  })

  it('keeps a turn failure message and drops the request id', () => {
    const history = projectTranscriptHistory({
      events: [
        {
          type: 'turn/end',
          time: 30,
          data: {
            reason: {
              kind: 'error',
              error: {
                message: 'Upstream model request failed',
                code: 'upstream_error',
                status: 200,
                requestId: 'secret-request'
              }
            }
          }
        }
      ]
    }) as { events: Array<Record<string, unknown>> }
    expect(history.events[0]).toEqual({
      type: 'turn/end',
      time: 30,
      data: {
        reason: {
          kind: 'error',
          message: 'Upstream model request failed',
          code: 'upstream_error'
        }
      }
    })
    expect(JSON.stringify(history)).not.toContain('secret-request')
  })
})

describe('mobile response frame cap', () => {
  it('rejects a frame whose UTF-8 size reaches the gateway margin', () => {
    const chinese = '中'.repeat(300_000)
    expect(chinese.length).toBeLessThan(MAX_MOBILE_FRAME_BYTES)
    const bounded = boundedMobileResponse({
      type: 'response',
      id: 'req-1',
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: chinese
    })
    expect(bounded.tooLarge).toBe(true)
    expect(bounded.bytes).toBeGreaterThanOrEqual(MAX_MOBILE_FRAME_BYTES)
    expect(bounded.frame).toEqual({
      type: 'response',
      id: 'req-1',
      status: 502,
      headers: { 'content-type': 'application/json' },
      body: '{"error":"response_too_large"}'
    })
    expect(Buffer.byteLength(JSON.stringify(bounded.frame), 'utf8')).toBeLessThan(MAX_MOBILE_FRAME_BYTES)
  })

  it('cuts a long chinese chunk by serialized bytes and keeps an emoji intact', () => {
    const text = `${'中'.repeat(200_000)}😀`
    const pieces = chunkFramePieces('req-1', text)
    expect(pieces.length).toBeGreaterThan(1)
    for (const piece of pieces) {
      expect(Buffer.byteLength(JSON.stringify(piece), 'utf8')).toBeLessThanOrEqual(MAX_CHUNK_FRAME_BYTES)
      const data = String(piece.data)
      const last = data.charCodeAt(data.length - 1)
      expect(last < 0xd800 || last > 0xdbff).toBe(true)
    }
    expect(pieces.map((piece) => piece.data).join('')).toBe(text)
  })
})

describe('phone office catalogue projection', () => {
  it('keeps the fields the template sheet renders', () => {
    expect(projectMobileOfficeCatalog({
      mode: null,
      templates: [{
        id: 'minutes',
        title: '会议纪要',
        revision: '9',
        mode: 'word',
        description: '不应下发',
        thumbnail: 'data:image/webp;base64,AAAA',
        pageAspectRatios: [1.4]
      }]
    })).toEqual({
      templates: [{ id: 'minutes', title: '会议纪要', revision: '9', mode: 'word' }]
    })
  })
})

describe('paged template covers', () => {
  function hasJpegCover(row: Record<string, unknown> | undefined): boolean {
    return typeof row?.cover === 'string' && row.cover.startsWith('data:image/jpeg;base64,')
  }
  it('puts a new personal ppt template ahead of built-ins', async () => {
    const page = await projectMobileTemplatePage({
      templates: [
        { id: 'built-a', title: 'Neo-Grid Bold' },
        { id: 'built-b', title: 'Playful' },
        { id: 'older', title: '旧模板', origin: 'personal', createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'newer', title: '流程图', origin: 'personal', createdAt: '2026-12-01T00:00:00.000Z' }
      ]
    }, { kind: 'ppt', offset: 0, limit: 10 })
    expect(page.templates.map((row) => row.id)).toEqual(['newer', 'older', 'built-a', 'built-b'])
    const next = await projectMobileTemplatePage({
      templates: [
        { id: 'built', title: '内置', mode: 'word' },
        { id: 'mine', title: '我的', mode: 'word', origin: 'personal', createdAt: '2026-12-01T00:00:00.000Z' }
      ]
    }, { kind: 'office', mode: 'word', offset: 0, limit: 10 })
    expect(next.templates.map((row) => row.id)).toEqual(['built', 'mine'])
  })

  it('filters one mode and omits a cover that cannot be decoded', async () => {
    const page = await projectMobileTemplatePage({
      templates: [
        { id: 'a', title: '甲', mode: 'excel', thumbnail: 'data:image/png;base64,aaaa' },
        {
          id: 'b',
          title: '乙',
          mode: 'word',
          thumbnail: 'data:image/png;base64,YmFk',
          previewImages: ['data:image/png;base64,cHJldmlldw==']
        }
      ]
    }, { kind: 'office', mode: 'word', offset: 0, limit: 10 })
    expect(page.hasMore).toBe(false)
    expect(page.templates).toHaveLength(1)
    expect(page.templates[0]).toMatchObject({ id: 'b', title: '乙', mode: 'word' })
    expect(page.templates[0]?.cover).toBeUndefined()
  })

  it('uses the first preview when the cover is missing and shrinks a full page under the frame', async () => {
    const sharp = (await import('sharp')).default
    const noisy = await sharp({
      create: {
        width: 800,
        height: 800,
        channels: 3,
        background: { r: 128, g: 128, b: 128 },
        noise: { type: 'gaussian', mean: 128, sigma: 40 }
      }
    }).jpeg({ quality: 95 }).toBuffer()
    const cover = `data:image/jpeg;base64,${noisy.toString('base64')}`
    const templates = Array.from({ length: 11 }, (_, index) => ({
      id: `row-${index}`,
      title: `模版${index}`,
      mode: 'word',
      previewImages: [cover]
    }))
    const page = await projectMobileTemplatePage({ templates }, {
      kind: 'office',
      mode: 'word',
      offset: 0,
      limit: 10
    })
    const encoded = Buffer.byteLength(JSON.stringify(page))
    expect(page.templates).toHaveLength(10)
    expect(page.hasMore).toBe(true)
    expect(encoded).toBeLessThan(TEMPLATE_PAGE_BYTE_BUDGET)
    for (const row of page.templates) {
      expect(hasJpegCover(row)).toBe(true)
    }
    const next = await projectMobileTemplatePage({ templates }, {
      kind: 'office',
      mode: 'word',
      offset: 10,
      limit: 10
    })
    expect(next.templates).toHaveLength(1)
    expect(next.hasMore).toBe(false)
  })

  it('reads the first curated ppt preview page from the installed references', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'ppt-cover-'))
    const slide = path.join(root, 'business/demo/pages')
    await mkdir(slide, { recursive: true })
    const sharp = (await import('sharp')).default
    const bytes = await sharp({
      create: { width: 32, height: 18, channels: 3, background: { r: 12, g: 80, b: 160 } }
    }).jpeg().toBuffer()
    await writeFile(path.join(slide, '04.jpg'), bytes)
    const page = await projectMobileTemplatePage({
      templates: [{
        id: 'blue',
        title: '蓝',
        referenceDirectory: 'business/demo',
        previewSlides: [4]
      }]
    }, { kind: 'ppt', offset: 0, limit: 10, pptReferenceRoot: root })
    expect(hasJpegCover(page.templates[0])).toBe(true)
    await rm(root, { recursive: true, force: true })
  })

  it('leaves a row without a cover when the catalogue has no image', async () => {
    const page = await projectMobileTemplatePage({
      templates: [{ id: 'plain', title: '无封面', revision: 3, mode: 'excel' }]
    }, {
      kind: 'office',
      mode: 'excel',
      offset: 0,
      limit: 10
    })
    expect(page.templates[0]?.cover).toBeUndefined()
  })

  it('reuses a shrunk cover until the revision changes', async () => {
    resetMobileTemplateCaches()
    const sharp = (await import('sharp')).default
    const bytes = await sharp({
      create: { width: 80, height: 48, channels: 3, background: { r: 10, g: 20, b: 30 } }
    }).png().toBuffer()
    const cover = `data:image/png;base64,${bytes.toString('base64')}`
    const catalog = {
      templates: [{ id: 'cached', title: '缓存', revision: '1', mode: 'word', thumbnail: cover }]
    }
    await projectMobileTemplatePage(catalog, { kind: 'office', mode: 'word', offset: 0, limit: 10 })
    const shrunk = mobileCoverShrinkCount()
    expect(shrunk).toBeGreaterThan(0)
    await projectMobileTemplatePage(catalog, { kind: 'office', mode: 'word', offset: 0, limit: 10 })
    expect(mobileCoverShrinkCount()).toBe(shrunk)
    await projectMobileTemplatePage({
      templates: [{ id: 'cached', title: '缓存', revision: '2', mode: 'word', thumbnail: cover }]
    }, { kind: 'office', mode: 'word', offset: 0, limit: 10 })
    expect(mobileCoverShrinkCount()).toBeGreaterThan(shrunk)
  })

  it('shrinks one large preview under the page budget', async () => {
    resetMobileTemplateCaches()
    const sharp = (await import('sharp')).default
    const bytes = await sharp({
      create: { width: 2400, height: 1600, channels: 3, background: { r: 40, g: 90, b: 140 } }
    }).png().toBuffer()
    const preview = await projectMobileTemplatePreview({
      image: `data:image/png;base64,${bytes.toString('base64')}`,
      item: { id: 'wide', revision: '1' }
    })
    expect(hasJpegCover({ cover: preview.image })).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(preview), 'utf8')).toBeLessThan(TEMPLATE_PAGE_BYTE_BUDGET)
  })

  it('accepts a sessionless cover preview for office and ppt', () => {
    expect(parseWorkDispatch('office.call', {
      endpoint: 'preview',
      templateId: 'minutes',
      revision: '1'
    })).toEqual({
      kind: 'office',
      payload: { endpoint: 'preview', templateId: 'minutes', revision: '1', page: 1 }
    })
    expect(parseWorkDispatch('ppt.call', {
      endpoint: 'template/preview',
      templateId: 'blue',
      revision: '4'
    })).toEqual({
      kind: 'ppt',
      endpoint: 'template/preview',
      payload: { templateId: 'blue', revision: '4' }
    })
    expect(parseWorkDispatch('ppt.call', {
      endpoint: 'template/preview',
      templateId: 'blue'
    })).toEqual({
      kind: 'ppt',
      endpoint: 'template/preview',
      payload: { templateId: 'blue' }
    })
    expect(parseWorkDispatch('office.call', {
      endpoint: 'preview',
      templateId: 'minutes'
    })).toEqual({ error: 'Choose an Office example.' })
  })

  it('copies paging fields onto the office and ppt catalog requests', () => {
    expect(parseWorkDispatch('office.call', {
      endpoint: 'catalog',
      offset: 10,
      limit: 10,
      mode: 'word'
    })).toEqual({
      kind: 'office',
      payload: { endpoint: 'catalog', offset: 10, limit: 10, mode: 'word' }
    })
    expect(parseWorkDispatch('ppt.call', {
      endpoint: 'template/catalog',
      offset: 0,
      limit: 10
    })).toEqual({
      kind: 'ppt',
      endpoint: 'template/catalog',
      payload: { offset: 0, limit: 10 }
    })
    expect(parseWorkDispatch('office.call', {
      endpoint: 'catalog'
    })).toEqual({ kind: 'office', payload: { endpoint: 'catalog' } })
    expect(parseWorkDispatch('office.call', {
      endpoint: 'catalog',
      offset: -1,
      limit: 10
    })).toEqual({ error: 'Invalid template page.' })
  })
})

describe('phone session queue', () => {
  it('keeps queued text rows and drops everything else', () => {
    expect(projectSessionState({
      running: true,
      queue: [
        { id: 'q1', placement: 'queued', rpcId: 'r1', content: [{ type: 'text', text: '排队一句' }] },
        { id: 's1', placement: 'steering', content: [{ type: 'text', text: '插话' }] },
        { placement: 'queued', content: [{ type: 'text', text: '没有 id' }] },
        { id: 'file', placement: 'queued', content: [{ type: 'text', text: '带文件' }, { type: 'file', name: 'a.pptx' }] },
        { id: 'bad' }
      ]
    })).toEqual({
      running: true,
      queue: [
        { id: 'q1', rpcId: 'r1', text: '排队一句', editable: true },
        { id: 'file', text: '带文件', editable: false, attachments: 1, files: [{ name: 'a.pptx' }] }
      ]
    })
    expect(projectSessionState({
      running: true,
      queue: [{
        id: 'pdf',
        placement: 'queued',
        content: [
          { type: 'text', text: '参考内容' },
          { type: 'file' },
          { type: 'file', attachment: { name: '意见.pdf', bytes: 281600 } },
          { type: 'image', attachment: { name: '  ', bytes: 12 } },
          { type: 'image', attachment: { name: '图.png', bytes: 1.5 } }
        ]
      }]
    })).toEqual({
      running: true,
      queue: [{
        id: 'pdf',
        text: '参考内容',
        editable: false,
        attachments: 4,
        files: [{ name: '意见.pdf', bytes: 281600 }, { name: '图.png' }]
      }]
    })
    expect(projectSessionState({ running: false, queue: null })).toEqual({ running: false, queue: null })
    expect(projectSessionState({ queue: [] })).toEqual({ queue: [] })
    expect(projectSessionState(null)).toBeUndefined()
  })

  it('keeps pending approval kinds and drops unknown ones', () => {
    expect(projectSessionState({
      running: true,
      pendingInput: ['approval', 'nope', 'approval', 'question']
    })).toEqual({
      running: true,
      pendingInput: ['approval', 'question']
    })
    expect(projectSessionState({ pendingInput: 'approval' })).toEqual({})
  })

  it('keeps a failed tool reason without the result body', () => {
    const history = projectTranscriptHistory({
      events: [{
        type: 'tool/result',
        data: {
          turn: 1,
          step: 1,
          message: {
            source: { kind: 'tool', callId: 'call-9' },
            isError: true,
            content: [{ type: 'text', text: 'the user rejected escalating this command to "danger-full-access"' }]
          },
          error: {
            message: 'the user rejected escalating this command to "danger-full-access"',
            info: { name: 'SandboxEscalationError', code: 'SANDBOX_ESCALATION_REJECTED' }
          }
        }
      }]
    }) as { events: Array<Record<string, unknown>> }
    expect(history.events).toEqual([{
      type: 'tool/status',
      data: {
        phase: 'error',
        callId: 'call-9',
        detail: 'the user rejected escalating this command to "danger-full-access"',
        turn: 1,
        step: 1
      }
    }])
    expect(JSON.stringify(history)).not.toContain('content')
  })

  it('forwards an inbox splice as a refetch signal without the message', () => {
    expect(projectTranscriptFrame({
      type: 'event',
      event: {
        type: 'agent/inbox/spliced',
        data: { target: 'next-turn', start: 0, inserted: [{ id: 'secret', content: [{ type: 'text', text: '正文' }] }] }
      }
    })).toEqual({
      type: 'event',
      event: { type: 'agent/inbox/spliced', data: { target: 'next-turn' } }
    })
  })
})
