import { citationMarkers } from './work-citation-markdown.js'

const NS = 'enterprise.workCitations'
const copy = {
  zh: {
    sources: '来源', cite: '查看引用 {n}', close: '关闭', retry: '重试', open: '打开原文', web: '打开网页',
    loading: '正在加载来源…', expired: '来源已失效', forbidden: '当前无权查看该来源', retryable: '来源加载失败',
    page: '第 {n} 页', chunk: '第 {n} 段', changed: '原文件已更新，以下为引用时的片段。',
    unknown: '无法确认原文件版本，以下为引用时的片段。', current: '查看当前版本', unavailable: '原文暂不可用'
  },
  en: {
    sources: 'Sources', cite: 'View citation {n}', close: 'Close', retry: 'Retry', open: 'Open document', web: 'Open website',
    loading: 'Loading source…', expired: 'Source expired', forbidden: 'You do not have access to this source', retryable: 'Source could not be loaded',
    page: 'Page {n}', chunk: 'Passage {n}', changed: 'This document has changed. The original passage is shown below.',
    unknown: 'The document version could not be verified. The original passage is shown below.', current: 'View current version', unavailable: 'Document unavailable'
  }
}

async function request(operation, owner, signal, refs) {
  const response = await fetch('/api/enterprise.work-citations', {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal,
    body: JSON.stringify({ operation, ...owner, refs })
  })
  if (!response.ok) throw new Error('Work citations unavailable')
  return response.json()
}

// Both actions and prose use this same message-wide order. Never number
// uncited candidates, even if the index arrives before the streaming text.
export function numberCitations(blocks, entries) {
  const byRef = new Map(entries.map(entry => [entry.ref, entry]))
  const sources = new Map(), groups = new Map(), ranges = {}
  for (const { blockIndex, markers } of blocks) {
    for (const { start, end, refs } of markers) {
      const parts = refs.map(raw => {
        const entry = byRef.get(raw.toUpperCase())
        if (!entry) return '[' + raw + ']'
        if (!sources.has(entry.sourceKey)) {
          const source = { ref: entry.ref, groupKey: entry.groupKey, number: sources.size + 1, kind: entry.kind }
          sources.set(entry.sourceKey, source)
          if (!groups.has(entry.groupKey)) groups.set(entry.groupKey, [])
          groups.get(entry.groupKey).push(source)
        }
        return sources.get(entry.sourceKey)
      })
      if (parts.every(part => typeof part === 'string')) continue
      const copyText = parts.map(part => typeof part === 'string' ? part : '[' + part.number + ']').join('')
      const block = ranges[blockIndex] ??= []
      block.push({ start, end, parts, copyText })
    }
  }
  return { groups: [...groups.values()], ranges }
}

function webAddress(raw) {
  if (typeof raw !== 'string' || !/^https?:\/\/[^/\\\s]/i.test(raw) || /[\\\s]/.test(raw)) return
  try {
    const url = new URL(raw)
    if (url.hostname && !url.username && !url.password && !raw.split('/')[2].includes('@')) return url
  } catch { /* An invalid search result is never an outbound link. */ }
}

function locationLabel({ page, chunkIndex, bbox }, t) {
  let layout
  try { layout = (typeof bbox === 'string' ? JSON.parse(bbox) : bbox)?.chunk_bboxes } catch { /* Missing layout */ }
  const offset = Array.isArray(layout) && layout.length > 0 ? 1 : 0
  if (Number.isInteger(page) && page >= 0 && page + offset > 0) return t('page', { n: page + offset })
  if (Number.isInteger(chunkIndex) && chunkIndex >= 0) return t('chunk', { n: chunkIndex + 1 })
}

function sourceView(item, t) {
  const payload = item.sourcePayload
  const chunk = payload?.items?.find(row => row.itemId === item.itemId)
  if (!chunk) return { reason: 'retryable' }
  if (item.kind === 'web') {
    const url = webAddress(payload.url)
    if (!url) return { reason: 'unavailable' }
    return { title: chunk.title || payload.title || url.hostname, content: chunk.snippet || payload.snippet,
      path: [url.hostname, payload.datePublished].filter(Boolean).join(' · '), url: url.href }
  }
  const path = [payload.knowledgeName, ...(payload.folderPath ?? []), locationLabel(chunk, t)]
  return { title: payload.documentName, content: chunk.content, path: path.filter(Boolean).join(' / '),
    version: item.versionState === 'same' ? null : item.versionState === 'changed' ? 'changed' : 'unknown',
    preview: item.canPreview === true }
}

export function installWorkCitations(ctx, React, createPortal, navigation) {
  const { createElement: h, useState, useEffect, useLayoutEffect, useRef, useMemo, useSyncExternalStore } = React
  ctx.effect(() => ctx.locale.register(NS, copy))
  const t = ctx.locale.bind(NS)
  const indexes = new Map()
  const listeners = new Set()
  let generation = 0
  const subscribe = callback => { listeners.add(callback); return () => listeners.delete(callback) }
  const invalidate = () => {
    generation++
    for (const job of indexes.values()) job.controller.abort()
    indexes.clear()
    listeners.forEach(fn => fn())
  }
  ctx.effect(() => {
    const identity = () => {
      const { connected, projectScope, mode } = navigation.snapshot()
      const session = Object.values(ctx.sessions.list.getSnapshot().byId).find(row => row.retainedBy.mainView)?.id
      return JSON.stringify([connected, projectScope, mode, session])
    }
    let previous = identity()
    const onChange = () => {
      const next = identity()
      if (previous !== next) { previous = next; invalidate() }
    }
    const stop = navigation.subscribe(onChange)
    const stopSessions = ctx.sessions.list.subscribe(onChange)
    window.addEventListener('dsh-desktop:enterprise-account-changed', invalidate)
    const style = document.createElement('style')
    style.dataset.pluginCss = NS
    style.textContent = styles
    if (!document.querySelector('[data-plugin-css="' + NS + '"]')) document.head.appendChild(style)
    return () => {
      stop()
      stopSessions()
      window.removeEventListener('dsh-desktop:enterprise-account-changed', invalidate)
      style.remove()
      listeners.clear()
      invalidate()
    }
  })

  // One local index per mounted message, shared by the body, copy command
  // and turn tail. Details are deliberately never kept here.
  function useIndex(owner, active) {
    const [index, setIndex] = useState({ entries: [] })
    const list = ctx.sessions.list
    const seq = useSyncExternalStore(list.subscribe, () => {
      // A settled binding is immutable. Later tool results cannot add to it.
      if (owner.messageId && index.entries.length) return index.seq
      if (active) return list.getSnapshot().projectionsBySession[owner.sessionId]?.values.desktopWorkCitations?.seq
    })
    const key = JSON.stringify(owner)
    useEffect(() => {
      if (!active) return
      let job = indexes.get(key)
      if (!job) {
        const controller = new AbortController()
        job = { controller, consumers: 0, result: request('index', owner, controller.signal).then(result => result.entries).catch(() => []) }
        indexes.set(key, job)
      }
      job.consumers++
      let mounted = true
      job.result.then(rows => {
        if (!mounted || job.controller.signal.aborted) return
        if (!rows?.length && indexes.get(key) === job) indexes.delete(key)
        setIndex({ entries: rows ?? [], seq })
      })
      return () => {
        mounted = false
        if (--job.consumers === 0) {
          job.controller.abort()
          if (indexes.get(key) === job) indexes.delete(key)
        }
      }
    }, [key, active, seq])
    return index.entries
  }

  function useDetails(owner, sources) {
    const [rows, setRows] = useState({})
    const pending = useRef(new Map())
    function update(ref, row) {
      if (row.reason !== 'forbidden') {
        setRows(old => ({ ...old, [ref]: row }))
        return
      }
      // A file denial invalidates all its passages, including any older in-flight reads.
      const group = sources.find(source => source.ref === ref)?.groupKey
      const denied = {}, jobs = new Set()
      for (const source of sources) {
        if (source.groupKey !== group) continue
        denied[source.ref] = row
        const controller = pending.current.get(source.ref)
        if (controller) jobs.add(controller)
        pending.current.delete(source.ref)
      }
      for (const controller of pending.current.values()) jobs.delete(controller)
      for (const controller of jobs) controller.abort()
      setRows(old => ({ ...old, ...denied }))
    }
    function previewError(ref, reason) {
      if (reason === 'forbidden' || reason === 'expired') return update(ref, { reason })
      // Never restore a captured row over a newer permission check.
      setRows(old => !old[ref]?.preview ? old : {
        ...old, [ref]: { ...old[ref], preview: reason === 'retryable', error: reason }
      })
    }
    async function resolve(refs) {
      const controller = new AbortController()
      for (const ref of refs) pending.current.set(ref, controller)
      setRows(old => ({ ...old, ...Object.fromEntries(refs.map(ref => [ref, { reason: 'loading' }])) }))
      const response = await request('resolve', owner, controller.signal, refs).catch(() => ({}))
      for (const ref of refs) {
        if (pending.current.get(ref) !== controller) continue
        pending.current.delete(ref)
        const item = response.items?.find(item => item.ref === ref)
        const failure = response.unresolved?.find(item => item.ref === ref)
        update(ref, !failure && item ? sourceView(item, t) : { reason: failure?.reason ?? 'retryable' })
      }
    }
    useEffect(() => {
      const refresh = () => {
        for (const controller of pending.current.values()) controller.abort()
        void resolve(sources.map(source => source.ref))
      }
      refresh()
      window.addEventListener('focus', refresh)
      return () => {
        window.removeEventListener('focus', refresh)
        for (const controller of pending.current.values()) controller.abort()
        pending.current.clear()
      }
    }, [sources])
    return { rows, previewError, retry: ref => resolve([ref]) }
  }

  function Content({ row, retry, open }) {
    if (!row || row.reason) return h('div', { role: 'status' }, t(row?.reason ?? 'loading'),
      retry && row?.reason === 'retryable' && h('button', { onClick: retry }, t('retry')))
    return h(React.Fragment, null,
      h('strong', null, row.title),
      row.path && h('small', null, row.path),
      row.version && h('small', null, t(row.version)),
      row.content && h('p', null, row.content),
      open && row.url && h('a', { href: row.url, target: '_blank', rel: 'noopener noreferrer' }, t('web')),
      open && row.preview && h('button', { onClick: open }, t(row.error === 'retryable' ? 'retry' : row.version ? 'current' : 'open')),
      row.error && h('small', { role: 'alert' }, t(row.error)))
  }

  function Hover({ owner, source, anchor, id }) {
    const sources = useMemo(() => [source], [source])
    const { rows } = useDetails(owner, sources)
    const box = anchor.getBoundingClientRect()
    const style = { left: Math.max(10, Math.min(innerWidth - 330, box.left)),
      ...(box.bottom + 215 <= innerHeight ? { top: box.bottom + 6 } : { bottom: innerHeight - box.top + 6 }) }
    return h('div', { className: 'bsCitationTip', role: 'tooltip', id, style }, h(Content, { row: rows[source.ref] }))
  }

  function Group({ sources, selected, details, open, target }) {
    const initial = sources.find(source => source.ref === selected) ?? sources[0]
    const [source, select] = useState(initial)
    const active = initial.ref === selected
    return h('article', { ref: active ? target : null, 'data-target': active || undefined },
      h('div', { className: 'bsCitationNumbers' }, sources.map(item => h('button', {
        key: item.ref, 'aria-pressed': item.ref === source.ref, onClick: () => select(item)
      }, '[' + item.number + ']'))),
      h(Content, { row: details.rows[source.ref], retry: () => details.retry(source.ref), open: () => open(source.ref) }))
  }

  function Panel({ owner, groups, selected, close }) {
    const all = useMemo(() => groups.flat(), [groups])
    const details = useDetails(owner, all)
    const dialog = useRef(null), frame = useRef(null), preview = useRef(null)
    const target = useRef(null)
    const [ticket, show] = useState(null)
    const closePreview = () => {
      preview.current?.abort()
      preview.current = null
      window.dshEnterpriseChat?.closeCitationPreview?.().catch(() => {})
    }
    useLayoutEffect(() => {
      const element = dialog.current
      element.showModal()
      const onMessage = event => {
        if (frame.current && event.source === frame.current.contentWindow && event.origin === location.origin &&
          event.data?.type === 'work-citation:close') show(null)
      }
      window.addEventListener('message', onMessage)
      return () => {
        window.removeEventListener('message', onMessage)
        closePreview()
        element.close()
      }
    }, [])
    // Position after showModal and again once preceding cards have their real heights.
    const ready = all.every(source => details.rows[source.ref] && details.rows[source.ref].reason !== 'loading')
    useLayoutEffect(() => {
      target.current?.scrollIntoView?.({ block: 'nearest' })
    }, [selected, ready])
    useLayoutEffect(() => {
      const checked = details.rows[preview.current?.source]
      if (checked && checked.reason !== 'loading' && !checked.preview) {
        closePreview()
        show(null)
      }
    }, [details.rows])
    async function open(ref) {
      preview.current?.abort()
      const controller = new AbortController()
      preview.current = { abort: () => controller.abort(), source: ref }
      try {
        const result = await request('preview', owner, controller.signal, [ref])
        if (controller.signal.aborted) return
        if (!/^[A-Za-z0-9_-]{43}$/.test(result.ticket ?? '')) {
          details.previewError(ref, result.reason ?? 'unavailable')
          return
        }
        if (window.dshEnterpriseChat) await window.dshEnterpriseChat.openCitationPreview(result.ticket)
        else show(result.ticket)
      } catch {
        if (!controller.signal.aborted) details.previewError(ref, 'retryable')
      }
    }
    return h('dialog', { ref: dialog, className: 'bsCitationPanel', 'data-preview': ticket ? true : undefined,
      'aria-label': t('sources'), onCancel: event => { event.preventDefault(); ticket ? show(null) : close() } },
      h('header', null, h('strong', null, ticket ? t('open') : t('sources') + ' · ' + groups.length),
        h('button', { onClick: () => ticket ? show(null) : close() }, t('close'))),
      ticket && h('iframe', { ref: frame, title: t('open'), referrerPolicy: 'no-referrer',
        src: '/workspace/knowledge/work-citation#ticket=' + encodeURIComponent(ticket) }),
      h('section', { hidden: !!ticket }, groups.map(group =>
        h(Group, { key: group[0].ref, sources: group, selected, details, open, target }))))
  }

  function CitationRow({ role, owner, render, markers }) {
    const [hover, setHover] = useState(null)
    const [panel, setPanel] = useState(null)
    const tooltipId = React.useId()
    const entries = useIndex(owner, markers.length > 0)
    // Preserve the upstream frozen blocks across text deltas. Rebuild their
    // inline ranges only when complete markers or their bindings change.
    const signature = JSON.stringify(markers)
    const { ranges, groups } = useMemo(() => {
      const { ranges, groups } = numberCitations(markers, entries)
      for (const block of Object.values(ranges)) {
        for (const range of block) {
          range.content = range.parts.map((source, index) => {
            if (typeof source === 'string') return source
            const reveal = event => setHover({ source, anchor: event.currentTarget })
            const hide = () => setHover(null)
            return h('button', { className: 'bsCitationNumber', type: 'button', key: index,
              'aria-label': t('cite', { n: source.number }), 'aria-haspopup': 'dialog',
              'aria-describedby': tooltipId, onMouseEnter: reveal, onMouseLeave: hide, onFocus: reveal, onBlur: hide,
              onKeyDown: event => { if (event.key === 'Escape') hide() },
              onClick: event => {
                event.stopPropagation()
                hide()
                setPanel({ selected: source.ref, anchor: event.currentTarget })
              }
            }, '[' + source.number + ']')
          })
        }
      }
      return { ranges, groups }
    }, [entries, signature, tooltipId])
    const body = role === 'tail'
      ? groups.length > 0 && h('button', { type: 'button', className: 'bsCitationSources',
        onClick: event => setPanel({ anchor: event.currentTarget }), 'aria-haspopup': 'dialog' }, t('sources') + ' · ' + groups.length)
      : render(groups.length ? ranges : undefined)
    function close() {
      setPanel(null)
      panel.anchor.focus({ preventScroll: true })
      setHover(null)
    }
    return h(React.Fragment, null, body,
      !panel && hover && createPortal(h(Hover, { ...hover, owner, id: tooltipId }), document.body),
      panel && groups.length > 0 && createPortal(h(Panel, { groups, owner, close, selected: panel.selected }), document.body))
  }

  function Slot(props) {
    const { sessionId, messageId, turn, step, streaming, textBlocks, role, render } = props
    const epoch = useSyncExternalStore(subscribe, () => generation)
    if (!messageId && !streaming) return render?.() ?? null
    const owner = messageId ? { sessionId, messageId } : { sessionId, turn, step }
    const markers = []
    for (const { text, blockIndex } of textBlocks ?? []) {
      const found = citationMarkers(text)
      if (found.length) markers.push({ blockIndex, markers: found })
    }
    if (!markers.length && !streaming) return render?.() ?? null
    return h(CitationRow, { key: JSON.stringify([epoch, owner]), role, owner, render, markers })
  }

  for (const [role, name] of [
    ['inline', 'conversation.chat.markdown.inline'],
    ['copy', 'conversation.chat.markdown.copy'],
    ['tail', 'conversation.chat.turnTail']
  ]) {
    ctx.slots.inject(name, () => ctx.slots.register({
      name, id: NS, locale: NS, inject: sessionId => ({ sessionId, role })
    }, Slot))
  }
}

const styles = `
.bsCitationNumber,.bsCitationSources,.bsCitationPanel button,.bsCitationPanel a {
  border:0;border-radius:7px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-state-business-primary);
  font:inherit;font-size:13px;font-weight:500;line-height:1.55;padding:4px 10px;cursor:pointer;text-decoration:none;
}
.bsCitationNumber { display:inline-block;vertical-align:super;line-height:1.4;font-size:.78em;padding:0 4px;margin-inline:1px;user-select:text }
.bsCitationSources { display:inline-flex;margin-block:6px;padding:5px 12px;color:var(--dsw-alias-label-primary);border-radius:18px }
.bsCitationNumber:hover,.bsCitationSources:hover,.bsCitationPanel button:hover,.bsCitationPanel a:hover { background:var(--dsw-alias-interactive-bg-hover) }
.bsCitationNumber:focus-visible,.bsCitationSources:focus-visible,.bsCitationPanel :focus-visible { outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px }
.bsCitationPanel,.bsCitationTip {
  color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);
  box-shadow:0 8px 36px var(--dsw-alias-border-l4);font-size:14px;line-height:1.6;overflow-wrap:anywhere;box-sizing:border-box;
}
.bsCitationTip { position:fixed;z-index:10000;width:min(320px,calc(100vw - 20px));padding:12px 16px;border-radius:14px;max-height:min(205px,50vh);overflow:hidden;pointer-events:none;user-select:none }
.bsCitationPanel small,.bsCitationTip small { display:block;margin:4px 0;color:var(--dsw-alias-label-secondary);font-size:12px }
.bsCitationPanel p,.bsCitationTip p { margin:8px 0;white-space:pre-wrap }
.bsCitationPanel { position:fixed;inset:0 0 0 auto;margin:0;padding:0;width:min(440px,100vw);height:100dvh;max-height:none;max-width:none }
.bsCitationPanel[open] { display:flex;flex-direction:column }
.bsCitationPanel::backdrop { background:var(--dsw-alias-border-l2) }
.bsCitationPanel header { display:flex;align-items:center;justify-content:space-between;padding:16px 20px;border-bottom:1px solid var(--dsw-alias-border-l2) }
.bsCitationPanel section { overflow:auto;padding:16px;overscroll-behavior:contain }
.bsCitationPanel article { border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:14px 16px;margin-bottom:12px }
.bsCitationPanel article[data-target] { border-color:var(--dsw-alias-state-business-primary) }
.bsCitationNumbers { display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px }
.bsCitationNumbers button[aria-pressed=true] { background:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-bg-base) }
.bsCitationPanel[data-preview] { width:100vw }
.bsCitationPanel iframe { border:0;width:100%;flex:1 }
@media(max-width:600px) {
  .bsCitationPanel:not([data-preview]) { inset:auto 0 0;width:100vw;height:82dvh;border-radius:16px 16px 0 0 }
}
`
