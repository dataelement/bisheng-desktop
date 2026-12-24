// The host supplies the signed-in account's effective policy. Only the platform
// can enforce retention. Login and audit_context alone do not imply auditing.
const NS = 'enterprise.auditIndicator'
const COPY = {
  zh: {
    content: '正文审计：后台记录本轮输入和回复。',
    metadata: '仅元数据：模型审计记录时间、模型和用量等，不保存输入和回复正文。',
    moreContent: '已开启正文审计，可能记录历史对话。本次未发送，确认后请再次发送。',
    moreMetadata: '已开启元数据审计，将记录时间、模型和用量等。本次未发送，确认后请再次发送。',
    recentContent: '此前检测到已开启正文审计，当前状态未知。本次未发送，确认后请再次发送。',
    recentMetadata: '此前检测到已开启元数据审计，当前状态未知。本次未发送，确认后请再次发送。',
    changed: '账号或会话已变化，本次未发送。请检查后重试。',
    unknown: '暂时无法获取审计状态，请勿输入敏感内容。'
  },
  en: {
    content: 'Content auditing: your organization records this input and reply.',
    metadata: 'Metadata only: model auditing records time, model and usage, without saving the input or reply.',
    moreContent: 'Content auditing is now on and may include chat history. Message held. Send again to continue.',
    moreMetadata: 'Metadata auditing is now on, including time, model and usage. Message held. Send again to continue.',
    recentContent: 'Content auditing was enabled at the last check. Current status unknown. Message held. Send again to continue.',
    recentMetadata: 'Metadata auditing was enabled at the last check. Current status unknown. Message held. Send again to continue.',
    changed: 'Account or session changed. Message held. Review and try again.',
    unknown: 'Audit status unavailable. Avoid entering sensitive information.'
  }
}

const SCOPE = { OFF: 0, METADATA: 1, CONTENT: 2 }
const VISIBLE_REFRESH_MS = 30_000
const UNKNOWN = Object.freeze({ mode: 'UNKNOWN' })

/** The platform resolves inheritance. No department, version or protection inference. */
export function readAuditPolicy(state) {
  if (state?.connected === false || state?.unsupported === true) return null
  if (state?.connected !== true || typeof state.connectionKey !== 'string' || !state.connectionKey) return UNKNOWN
  const mode = state.effective_mode
  if (!['OFF', 'METADATA', 'CONTENT'].includes(mode)) return UNKNOWN
  return { account: state.connectionKey, mode }
}

/** Only refresh while at least one composer uses the enterprise model route. */
export function createAuditStore({ readState, accountEvent, host, page }) {
  const listeners = new Set()
  let snapshot = null
  const background = Symbol('background')
  const pending = new Map()
  let sequence = 0
  let applied = 0
  let refreshTimer
  // Keep the last acknowledged scope across passive refreshes, even if the
  // shield updates while the user is typing. A reduction takes effect at once.
  let baseline
  // A failed read must not erase a confirmed increase that has not been shown.
  let lastKnown
  let connected
  // A broker can report sign-out before the native account event. A Web host
  // without a broker, on the other hand, has never supplied an account.
  let brokerDisconnected = false
  let switching = false
  let revision
  let unsubscribe
  const publish = next => {
    // Clearing an icon for a profile refresh is not evidence of a sign-out.
    if (next?.account) lastKnown = next
    if (next === snapshot) return
    if (next && snapshot && next.account === snapshot.account && next.mode === snapshot.mode) return
    // A composer can remount between turns. Never restore the old icon, but
    // retain the comparison only for the same signed-in enterprise account.
    if (next?.account && (next.account !== baseline?.account || SCOPE[next.mode] < SCOPE[baseline.mode])) {
      baseline = next
    }
    snapshot = next
    for (const notify of [...listeners]) notify()
  }
  const cancelAll = () => {
    host.clearTimeout(refreshTimer)
    for (const request of pending.values()) request.abort()
  }
  const clearAccount = () => {
    baseline = undefined
    lastKnown = undefined
  }
  const refresh = () => {
    if (listeners.size && !switching && connected !== false && page.visibilityState !== 'hidden' && !pending.size) {
      return read(background)
    }
  }
  const scheduleRefresh = () => {
    host.clearTimeout(refreshTimer)
    if (listeners.size && !pending.size && !switching && connected !== false) {
      refreshTimer = host.setTimeout(refresh, VISIBLE_REFRESH_MS)
    }
  }
  const read = key => {
    host.clearTimeout(refreshTimer)
    const request = new AbortController()
    const order = ++sequence
    pending.set(key, request)
    return new Promise(resolve => {
      const finish = (policy, state) => {
        if (pending.get(key) !== request) return
        pending.delete(key)
        host.clearTimeout(timeout)
        if (policy !== undefined) {
          // An older session's late reply must not roll back a newer confirmed policy.
          if (order < applied) {
            policy = lastKnown ?? UNKNOWN
          } else {
            // Even a 404/405 response carries the broker's current account.
            const switched = state?.unsupported === true && state.connectionKey && state.connectionKey !== baseline?.account
            if (baseline?.account && (state?.connected === false || switched)) {
              brokerDisconnected = state.connected === false
              clearAccount()
              cancelAll()
              publish(null)
              resolve(undefined)
              return
            }
            if (policy?.account) {
              brokerDisconnected = false
              applied = order
            }
            if (listeners.size) publish(policy)
            else if (policy?.account) lastKnown = policy
          }
          if (policy || baseline) scheduleRefresh()
        }
        resolve(brokerDisconnected ? undefined : policy)
      }
      const timeout = host.setTimeout(() => {
        finish(UNKNOWN)
        request.abort()
      }, 8000)
      request.signal.addEventListener('abort', () => finish(undefined), { once: true })
      try {
        Promise.resolve(readState(request.signal)).then(
          state => finish(readAuditPolicy(state), state),
          () => finish(UNKNOWN)
        )
      } catch {
        finish(UNKNOWN)
      }
    })
  }
  // A hover or focus read may have started before the administrator's change.
  // Recheck on submission and never replay the draft automatically.
  const beforeSubmit = async (signal, sessionId = Symbol('submit')) => {
    if (signal.aborted || switching || connected === false) return 'changed'
    const previous = baseline
    pending.get(background)?.abort()
    pending.get(sessionId)?.abort()
    const result = read(sessionId)
    const request = pending.get(sessionId)
    const abort = () => request?.abort()
    signal.addEventListener('abort', abort, { once: true })
    try {
      const policy = await result
      if (signal.aborted || policy === undefined || switching || connected === false) return 'changed'
      if (previous?.account && policy?.account && previous.account !== policy.account) {
        baseline = policy
        return 'changed'
      }
      // An unsupported endpoint cannot revoke a confirmed, unacknowledged increase.
      // Legacy platforms have no baseline and continue to send without a notice.
      if (!policy || policy === UNKNOWN) {
        if (previous && lastKnown?.account === previous.account && SCOPE[lastKnown.mode] > SCOPE[previous.mode]) {
          baseline = lastKnown
          return lastKnown.mode === 'CONTENT' ? 'recentContent' : 'recentMetadata'
        }
        return
      }
      baseline = policy
      if (SCOPE[policy.mode] > SCOPE[previous?.mode ?? 'OFF']) {
        return policy.mode === 'CONTENT' ? 'moreContent' : 'moreMetadata'
      }
    } finally {
      signal.removeEventListener('abort', abort)
      if (signal.aborted) scheduleRefresh()
    }
  }
  const invalidate = ({ actionStarted, actionFinished, signedOut, connectionKey } = {}) => {
    if (actionStarted) switching = true
    if (actionFinished) switching = false
    if (signedOut) {
      brokerDisconnected = true
      clearAccount()
    } else if (connectionKey) {
      brokerDisconnected = false
      if (connectionKey !== baseline?.account) clearAccount()
      else if (!actionStarted && !actionFinished) {
        // Usage and profile updates also advance accountRevision. Keep the shield
        // until the policy resolves. refresh() coalesces with a read or send in flight.
        void refresh()
        return
      }
    }
    cancelAll()
    publish(null)
    if (!switching) void refresh()
  }
  // The send hook outlives individual composers. Keep the account action guard
  // across slot remounts, but poll only while a shield is subscribed.
  const accountChanged = event => invalidate(event.detail ?? undefined)
  host.addEventListener(accountEvent, accountChanged)
  const connect = () => {
    host.addEventListener('focus', refresh)
    page.addEventListener('visibilitychange', refresh)
    unsubscribe = host.dshEnterpriseChat?.subscribe?.(state => {
      const wasConnected = connected
      connected = state?.connected === true
      if (!connected) {
        brokerDisconnected = true
        clearAccount()
        revision = undefined
        cancelAll()
        publish(null)
      } else if (!wasConnected || state.accountRevision !== revision || (state.projectScope && baseline && state.projectScope !== baseline.account)) {
        brokerDisconnected = false
        revision = state.accountRevision
        invalidate({ connectionKey: state.projectScope })
      }
    })
    if (!pending.size) void refresh()
  }
  const disconnect = () => {
    cancelAll()
    unsubscribe?.()
    unsubscribe = undefined
    connected = undefined
    revision = undefined
    host.removeEventListener('focus', refresh)
    page.removeEventListener('visibilitychange', refresh)
    snapshot = null
  }
  return {
    getSnapshot: () => snapshot,
    refresh,
    beforeSubmit,
    subscribe(notify) {
      listeners.add(notify)
      if (listeners.size === 1) connect()
      return () => {
        listeners.delete(notify)
        if (!listeners.size) disconnect()
      }
    },
    dispose() {
      host.removeEventListener(accountEvent, accountChanged)
      listeners.clear()
      clearAccount()
      disconnect()
    }
  }
}

/** Use the same session-scoped directory and routability as ModelSelect. */
export function mountAuditIndicator(ctx, { React, Tooltip, provider, readState, accountEvent }) {
  const h = React.createElement
  const store = createAuditStore({ readState, accountEvent, host: window, page: document })
  const unregisterLocale = ctx.locale.register(NS, COPY)
  const t = ctx.locale.bind(NS)

  function Shield() {
    const policy = React.useSyncExternalStore(store.subscribe, store.getSnapshot)
    if (!policy || policy.mode === 'OFF') return null
    const content = policy.mode === 'CONTENT'
    const unknown = policy.mode === 'UNKNOWN'
    const label = t(content ? 'content' : unknown ? 'unknown' : 'metadata')
    const color = content ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-label-secondary)'
    return h(Tooltip, { label, side: 'top', portal: true, openOnClick: true, maxWidth: 240 },
      h('button', {
        type: 'button', 'aria-label': label, 'data-dsh-enterprise-audit': policy.mode,
        onPointerEnter: store.refresh, onFocus: store.refresh,
        style: { display: 'inline-grid', placeItems: 'center', flex: 'none', width: 24, height: 28,
          padding: 0, border: 0, background: 'transparent', cursor: 'help', color }
      }, h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', 'aria-hidden': true },
        h('path', { d: 'M12 22s7-3.5 7-10V6l-7-3-7 3v6c0 6.5 7 10 7 10Z',
          stroke: 'currentColor', strokeWidth: 1.7, fill: content ? 'currentColor' : 'none' }),
        content && h('path', { d: 'M12 8v5m0 3.5v.1', strokeLinecap: 'round', strokeWidth: 2.2,
          stroke: 'var(--dsw-alias-bg-module-platform)' }),
        unknown && h('path', { d: 'M10 9a2 2 0 1 1 3 1.8c-.8.5-1 1-1 2m0 3v.1',
          fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeWidth: 1.8 })
      )))
  }

  function isEnterprise(directory) {
    const { current, routable } = directory.getSnapshot()
    return routable === true && current?.provider === provider && Boolean(current.model)
  }

  function Indicator({ directory, sessionId }) {
    const subscribe = React.useCallback(notify => directory.subscribe(notify), [directory])
    const active = React.useSyncExternalStore(subscribe, () => isEnterprise(directory))
    return active ? h(Shield, { key: sessionId }) : null
  }

  const directoryFor = sessionId => {
    const address = ctx.sessions.subagentAddress(sessionId)
    if (address && address.mode !== 'continuable') return null
    return ctx.modelDirectories.directoryFor(sessionId).store
  }
  const unregisterRefresh = ctx.on('conversation/input-before-submit', async ({ sessionId, signal }) => {
    const directory = directoryFor(sessionId)
    if (!directory || !isEnterprise(directory)) return
    const notice = await store.beforeSubmit(signal, sessionId)
    if (notice) throw new Error(t(notice))
  })
  const unregisterSlot = ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
    name: 'conversation.input.right', id: 'enterprise-audit-indicator', order: 100, locale: NS,
    inject: sessionId => ({ directory: directoryFor(sessionId), sessionId })
  }, props => props.directory ? h(Indicator, props) : null))
  return () => {
    unregisterRefresh?.()
    unregisterSlot?.()
    unregisterLocale?.()
    store.dispose()
  }
}
