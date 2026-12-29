// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { citationRefs, citationMarkers } from '../packages/dsh-desktop-enterprise/work-citation-markdown.js'

import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createPortal } from 'react-dom'
import { installWorkCitations, numberCitations } from '../packages/dsh-desktop-enterprise/work-citations-client.js'

describe('Work citation Markdown', () => {
  it('keeps message order and offsets across adjacent, combined and split markers', () => {
    const text = 'A [s12, S2、S3，S9][S1] [4] [S1] [S8'
    expect(citationRefs(text)).toEqual(['S12', 'S2', 'S3', 'S9', 'S1'])
    expect(citationMarkers(text).map(({ start, end }) => text.slice(start, end)))
      .toEqual(['[s12, S2、S3，S9]', '[S1]', '[S1]'])
    expect(citationRefs(text + ']')).toEqual(['S12', 'S2', 'S3', 'S9', 'S1', 'S8'])
  })
  it('keeps list continuations and excludes nested code and comments', () => {
    const text = ['1. Parent', '    - Nested [S1]', '      body [S2]', '', '          [S3]', '',
      '    - ```js', '      [S4]', '      ```', '    - End [S5]', '',
      'Text <!-- [S6]', ' [S7] --> [S8]', '', '    [S9]'].join('\r\n')
    const markers = citationMarkers(text)
    expect(markers.map(({ start, end }) => text.slice(start, end))).toEqual(['[S1]', '[S2]', '[S5]', '[S8]'])
    expect(citationRefs('- item\n    body [S1]')).toEqual(['S1'])
  })

  it('skips code, links and definitions including forward references and escaped brackets', () => {
    const text = ['`[S1]` ``a ``` [S1]`` [S2](https://a) [[S3]](x) [S4][id] \\[S5] [S6]',
      '```lang', '[S7]', '```', '~~~', '[S8]', '~~~', '    [S9]', '[id]: /x', '[S10]: /x', 'ok [S11]'].join('\n')
    expect(citationRefs(text)).toEqual(['S6', 'S11'])
  })
})

const entries = [
  { ref: 'S1', kind: 'rag', sourceKey: 'a', groupKey: 'file' },
  { ref: 'S2', kind: 'rag', sourceKey: 'b', groupKey: 'file' },
  { ref: 'S3', kind: 'web', sourceKey: 'c', groupKey: 'site' },
  { ref: 'S4', kind: 'web', sourceKey: 'c', groupKey: 'site' },
  { ref: 'S5', kind: 'rag', sourceKey: 'd', groupKey: 'unused' }
]

it('numbers only cited passages across blocks and groups a file and duplicate URLs', () => {
  const blocks = ['[s2,S59、s3][S4]', '[S1][S2]'].map((text, blockIndex) => ({ blockIndex, markers: citationMarkers(text) }))
  const { groups, ranges } = numberCitations(blocks, entries)
  expect(groups.map(group => group.map(item => item.ref))).toEqual([['S2', 'S1'], ['S3']])
  expect(Object.values(ranges).flat().map(range => range.copyText)).toEqual(['[1][S59][2]', '[2]', '[3]', '[1]'])
})

const h = React.createElement
const query = selector => document.querySelector(selector)
const click = target => act(async () => target.click())
const description = () => query('dialog').textContent
const source = (ref, extra = {}) => ({
  ref, kind: 'rag', itemId: ref, versionState: 'same', canPreview: true, ...extra,
  sourcePayload: {
    documentName: 'Guide.pdf', knowledgeName: 'Team', folderPath: ['Manuals'],
    items: [{ itemId: 'other', content: 'wrong' }, { itemId: ref, content: 'Passage ' + ref, page: 0, chunkIndex: 5,
      bbox: ref === 'S1' ? '{"chunk_bboxes":[{}]}' : null }]
  }
})
const site = url => ({ ref: 'S3', kind: 'web', itemId: 'web',
  sourcePayload: { url, datePublished: '2025-12-01', items: [{ itemId: 'web', snippet: '<b>Browser</b>' }] } })

describe('Work citation slots', () => {
  let root, disposers, requests, render, resolve, index, project, preview
  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    const dialog = window.HTMLDialogElement.prototype
    dialog.showModal = function () { this.open = true }
    dialog.close = function () { this.open = false }
    document.body.innerHTML = '<div id="app"></div>'
    root = createRoot(query('#app'))
    disposers = []
    requests = []
    const slots = new Map(), listeners = new Set()
    const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn) }
    const snapshot = { byId: {}, projectionsBySession: { test: { values: {} } } }
    project = seq => act(async () => {
      snapshot.projectionsBySession.test.values.desktopWorkCitations = { seq }
      listeners.forEach(fn => fn())
    })
    let translations
    installWorkCitations({
      effect: start => disposers.push(start()),
      locale: { register: (_name, value) => { translations = value.zh },
        bind: () => (key, values) => translations[key]?.replace('{n}', values?.n) },
      sessions: { list: { subscribe, getSnapshot: () => snapshot } },
      slots: { inject: (_name, register) => register(), register: (spec, Component) => {
        const key = spec.inject('test').role
        slots.set(key, props => h(Component, { ...props, ...spec.inject('test') }))
      } }
    }, React, createPortal, { subscribe, snapshot: () => ({}) })
    preview = () => ({ ticket: 'a'.repeat(43) })
    index = () => entries
    resolve = refs => ({ items: refs.map(ref => ref === 'S3' ? site('https://example.org/') : source(ref)) })
    vi.stubGlobal('fetch', async (path, options) => {
      const request = JSON.parse(options.body)
      requests.push({ path, ...request, signal: options.signal })
      return { ok: true, json: async () => request.operation === 'index' ? { entries: index() }
        : request.operation === 'resolve' ? resolve(request.refs) : preview() }
    })
    render = (text, streaming = false, sessionId = 'test') => act(async () => {
      const context = { sessionId, streaming, turn: 2, step: 3, messageId: streaming ? undefined : 'answer',
        textBlocks: [{ blockIndex: 0, text }] }
      root.render(h(React.Fragment, null, ['inline', ...(streaming ? [] : ['copy', 'tail'])].map(role => h(slots.get(role), {
        ...context, key: role, render: ranges => h('div', { id: role }, ...(ranges?.[0]?.map(range =>
          role === 'copy' ? range.copyText : range.content) ?? [text]))
      }))))
    })
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    for (const stop of disposers) stop?.()
    delete globalThis.IS_REACT_ACT_ENVIRONMENT
    delete window.dshEnterpriseChat
    vi.unstubAllGlobals()
  })

  it('resolves only on interaction, scrolls to the right passage, and opens same-origin Web previews', async () => {
    await render('[S1][S3][S2][S4]')
    expect(query('#inline').textContent).toBe('[1][2][3][2]')
    expect(query('#copy').textContent).toBe('[1][2][3][2]')
    expect(query('.bsCitationSources').textContent).toBe('来源 · 2')
    expect(requests.map(req => req.operation)).toEqual(['index'])
    const button = document.querySelectorAll('#inline button')[2]
    await act(async () => button.focus())
    expect(query('[role=tooltip]').textContent).toContain('第 6 段')
    expect(requests.at(-1).refs).toEqual(['S2'])
    await click(button)
    expect(description()).toContain('Team / Manuals / 第 6 段')
    expect(description()).toContain('Passage S2')
    expect(description()).not.toContain('wrong')
    expect(description()).toContain('example.org')
    expect(query('dialog b')).toBeNull()
    expect(query('dialog a').rel).toBe('noopener noreferrer')
    await click(query('.bsCitationNumbers button'))
    expect(description()).toContain('Passage S1')
    expect(description()).toContain('第 1 页')
    await click(query('article > button'))
    expect(requests.at(-1).refs).toEqual(['S1'])
    expect(query('iframe').src).toContain('/workspace/knowledge/work-citation#ticket=')
    await click(query('dialog header button'))
    expect(query('iframe')).toBeNull()
    await act(async () => query('dialog').dispatchEvent(new Event('cancel', { cancelable: true })))
    expect(query('dialog')).toBeNull()
    expect(document.activeElement).toBe(button)
  })

  it('keeps plain text for missing or split markers and refreshes a late streaming projection once', async () => {
    await render('foo [S', true)
    expect(requests).toHaveLength(0)
    index = () => []
    await render('foo [S1]', true)
    expect(query('button')).toBeNull()
    index = () => entries
    await project(2)
    expect(query('button').textContent).toBe('[1]')
    await render('foo [S1] / [S2]', true)
    expect(query('#inline').textContent).toBe('[1][2]')
    expect(requests.every(req => req.turn === 2 && req.step === 3 && !req.messageId)).toBe(true)
    await render('unknown [S59]')
    expect(query('.bsCitationSources')).toBeNull()
    expect(query('#inline').textContent).toBe('unknown [S59]')
  })

  it('rechecks access on focus, retries one failed reference and closes Electron preview on logout', async () => {
    const bridge = window.dshEnterpriseChat = { openCitationPreview: vi.fn(async () => {}), closeCitationPreview: vi.fn(async () => {}) }
    resolve = () => ({ items: [source('S1', { versionState: 'changed' })], unresolved: [{ ref: 'S3', reason: 'retryable' }] })
    await render('[S1][S3]')
    await click(query('.bsCitationSources'))
    expect(description()).toContain('原文件已更新')
    await click(query('article > button'))
    expect(bridge.openCitationPreview).toHaveBeenCalledWith('a'.repeat(43))
    resolve = () => ({ items: [site('https://user:secret@foo.example/')] })
    await click(query('article [role=status] button'))
    expect(requests.at(-1).refs).toEqual(['S3'])
    expect(query('dialog a')).toBeNull()
    expect(description()).toContain('Guide.pdf')
    resolve = () => ({ unresolved: [{ ref: 'S1', reason: 'forbidden' }, { ref: 'S3', reason: 'expired' }] })
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(description()).toContain('当前无权查看该来源')
    expect(description()).toContain('来源已失效')
    expect(description()).not.toContain('Guide.pdf')
    await act(async () => window.dispatchEvent(new Event('dsh-desktop:enterprise-account-changed')))
    expect(query('dialog')).toBeNull()
    expect(bridge.closeCitationPreview).toHaveBeenCalled()
  })

  it('closes the previous preview and removes data when access is revoked on return', async () => {
    await render('[S1]')
    await click(query('.bsCitationSources'))
    await click(query('article > button'))
    expect(query('iframe')).toBeTruthy()
    resolve = () => ({ unresolved: [{ ref: 'S1', reason: 'forbidden' }] })
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(query('iframe')).toBeNull()
    expect(description()).toContain('当前无权查看该来源')
    expect(description()).not.toContain('Guide.pdf')
  })

  it('denies the whole file and ignores a stale focus refresh without losing the web result', async () => {
    let finishPreview, finishRefresh
    preview = () => new Promise(done => { finishPreview = done })
    await render('[S1][S2][S3]')
    await click(query('.bsCitationSources'))
    await click(query('article > button'))
    resolve = () => new Promise(done => { finishRefresh = done })
    await act(async () => window.dispatchEvent(new Event('focus')))
    await act(async () => finishPreview({ reason: 'forbidden' }))
    expect(description()).toContain('当前无权查看该来源')
    await act(async () => finishRefresh({ items: [source('S1'), source('S2'), site('https://example.org/')] }))
    expect(description()).not.toContain('Guide.pdf')
    await click(document.querySelectorAll('.bsCitationNumbers button')[1])
    expect(description()).toContain('当前无权查看该来源')
    expect(description()).not.toMatch(/Guide|Manuals|Passage|打开原文/)
    expect(description()).toContain('example.org')
  })

  it('clears sibling passages on a single forbidden detail and aborts file-only jobs', async () => {
    await render('[S1][S2]')
    resolve = () => ({ items: [source('S1')], unresolved: [{ ref: 'S2', reason: 'forbidden' }] })
    await click(query('.bsCitationSources'))
    expect(description()).not.toContain('Guide.pdf')
    expect(description()).toContain('当前无权查看该来源')
    resolve = () => ({ items: [source('S1'), source('S2')] })
    await act(async () => window.dispatchEvent(new Event('focus')))
    let done
    preview = () => new Promise(finish => { done = finish })
    await click(query('article > button'))
    resolve = () => new Promise(() => {})
    await act(async () => window.dispatchEvent(new Event('focus')))
    const { signal } = requests.at(-1)
    await act(async () => done({ reason: 'forbidden' }))
    expect(signal.aborted).toBe(true)
    expect(description()).not.toContain('Guide.pdf')
  })

  it('retries a temporary preview failure, then hides a confirmed missing file', async () => {
    await render('[S1]')
    await click(query('.bsCitationSources'))
    preview = () => ({ reason: 'retryable' })
    await click(query('article > button'))
    expect(description()).toContain('重试')
    preview = () => ({ reason: 'unavailable' })
    await click(query('article > button'))
    expect(description()).toContain('原文暂不可用')
    expect(description()).toContain('Passage S1')
    expect(query('article > button')).toBeNull()
    expect(requests.map(req => req.operation)).toEqual(['index', 'resolve', 'preview', 'preview'])
  })

  it('rejects late details from a previous account', async () => {
    await render('[S1]')
    let done
    resolve = () => new Promise(finish => { done = finish })
    await click(query('.bsCitationSources'))
    const { signal } = requests.at(-1)
    await act(async () => window.dispatchEvent(new Event('dsh-desktop:enterprise-account-changed')))
    expect(signal.aborted).toBe(true)
    await act(async () => done({ items: [source('S1')] }))
    expect(document.body.textContent).not.toContain('Guide.pdf')
  })
})
