// The host supplies the signed-in account's effective policy. Only the platform
// can enforce retention. Login and audit_context alone do not imply auditing.
const NS = 'enterprise.auditIndicator'
const COPY = {
  zh: {
    alertContent: '已检测到正文审计，已发消息和历史对话可能被记录。',
    alertMetadata: '已检测到元数据审计，可能记录消息时间、模型和用量。',
    acknowledge: '我知道了',
    confirm: '审计范围已扩大。请先点击“我知道了”，再发送这条消息。',
    contentShort: '正文审计已开启', metadataShort: '仅记录元数据', unknownShort: '审计状态未知',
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
    alertContent: 'Content auditing detected. Sent messages and chat history may be recorded.',
    alertMetadata: 'Metadata auditing detected. Time, model and usage may be recorded.',
    acknowledge: 'Got it',
    confirm: 'Auditing has expanded. Select “Got it” before sending this message.',
    contentShort: 'Content auditing on', metadataShort: 'Metadata only', unknownShort: 'Audit status unknown',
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
  let identityChecks = 0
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
  let accountKey
  let accountEpoch = 0
  let unsubscribe
  // Only the desktop bridge can verify the signed-in account without contacting
  // the platform. Other hosts keep their broker-based admission path.
  const desktop = typeof host.dshEnterpriseChat?.state === 'function'
  const getNotice = () => desktop && baseline && lastKnown?.account === baseline.account &&
    SCOPE[lastKnown.mode] > SCOPE[baseline.mode] ? lastKnown : null
  const acknowledge = notice => {
    if (!notice || notice !== getNotice()) return
    baseline = notice
    for (const notify of [...listeners]) notify()
  }
  const publish = next => {
    // Clearing an icon for a profile refresh is not evidence of a sign-out.
    if (next?.account && (next.account !== lastKnown?.account || next.mode !== lastKnown?.mode)) lastKnown = next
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
    accountKey = undefined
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
    let order
    pending.set(key, request)
    return new Promise(resolve => {
      let retried = false
      const finish = (policy, state) => {
        if (pending.get(key) !== request) return
        pending.delete(key)
        host.clearTimeout(timeout)
        if (policy !== undefined) {
          const verifiedKey = state?.connected === true && state.connectionKey
          const unverified = retried && !verifiedKey
          const switched = verifiedKey && accountKey && verifiedKey !== accountKey
          if (order < applied) {
            // Another session cannot confirm this sender's identity. A late
            // escalation still protects this draft but must not change the UI
            // or acknowledge a policy newer than the response.
            scheduleRefresh()
            if (unverified || switched || brokerDisconnected) resolve(undefined)
            else if (policy?.account && lastKnown && SCOPE[policy.mode] > SCOPE[lastKnown.mode]) {
              resolve({ ...policy, superseded: true })
            } else resolve(lastKnown ?? UNKNOWN)
            return
          }
          // A temporary loss of the broker is not proof of logout. Keep
          // unacknowledged increases, but do not send without revalidation.
          if (unverified) {
            brokerDisconnected = true
            publish(null)
            scheduleRefresh()
            resolve(undefined)
            return
          }
          if (switched) {
            accountEpoch++
            clearAccount()
            cancelAll()
            publish(null)
            // A passive read can establish the new account. Never transfer
            // a draft that was checked on behalf of a different account.
            if (key !== background) {
              scheduleRefresh()
              resolve(undefined)
              return
            }
          }
          if (verifiedKey) {
            accountKey = verifiedKey
            brokerDisconnected = false
          }
          if (policy?.account) applied = order
          if (listeners.size) publish(policy)
          else if (policy?.account) {
            lastKnown = policy
            if (desktop && baseline && SCOPE[policy.mode] < SCOPE[baseline.mode]) baseline = policy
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
      // Both reads share the same cancellation signal and eight-second budget.
      // A Web host without a desktop account continues to use the legacy path.
      const attempt = () => {
        order = ++sequence
        try {
          Promise.resolve(readState(request.signal)).then(state => {
            if (pending.get(key) !== request) return
            if (!retried && state?.connected === false && (accountKey || host.dshEnterpriseChat || brokerDisconnected)) {
              retried = true
              attempt()
              return
            }
            finish(readAuditPolicy(state), state)
          }, () => finish(UNKNOWN))
        } catch {
          finish(UNKNOWN)
        }
      }
      attempt()
    })
  }
  // The IPC handler reads a local main-process snapshot. Remote policy latency
  // must never be on the desktop send path, even for the first message.
  const admitDesktop = async (signal, epoch) => {
    let identity, timer
    try {
      identity = await Promise.race([
        host.dshEnterpriseChat.state(),
        new Promise(resolve => { timer = host.setTimeout(resolve, 1500) })
      ])
    } catch {
      return 'changed'
    } finally {
      host.clearTimeout(timer)
    }
    const key = identity?.projectScope
    if (signal.aborted || epoch !== accountEpoch || switching || connected === false ||
        identity?.connected !== true || typeof key !== 'string' || !key || (accountKey && key !== accountKey)) return 'changed'
    accountKey = key
    brokerDisconnected = false
    if (getNotice()) return 'confirm'
    // When sending before the initial snapshot, no collection has been disclosed.
    baseline ??= { account: key, mode: 'OFF' }
    pending.get(background)?.abort()
    // A submitted message owns its refresh across composer remounts. Never
    // cancel an earlier send's observation just because another send started.
    void read(Symbol('sent')).finally(() => { if (!listeners.size) disconnect() })
  }
  // A hover or focus read may have started before the administrator's change.
  // Recheck on submission and never replay the draft automatically.
  const beforeSubmit = async (signal, sessionId = Symbol('submit')) => {
    if (signal.aborted || switching || connected === false) return 'changed'
    const epoch = accountEpoch
    if (desktop) {
      // The last slot can unmount before IPC returns. Keep native identity
      // notifications live until every in-flight admission has settled.
      identityChecks++
      try {
        return await admitDesktop(signal, epoch)
      } finally {
        identityChecks--
        if (!listeners.size) disconnect()
      }
    }
    const previous = baseline
    pending.get(background)?.abort()
    pending.get(sessionId)?.abort()
    const result = read(sessionId)
    const request = pending.get(sessionId)
    const abort = () => request?.abort()
    signal.addEventListener('abort', abort, { once: true })
    try {
      const policy = await result
      if (signal.aborted || epoch !== accountEpoch || policy === undefined || switching || connected === false) return 'changed'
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
      if (!policy.superseded) baseline = policy
      if (SCOPE[policy.mode] > SCOPE[previous?.mode ?? 'OFF']) {
        return policy.mode === 'CONTENT' ? 'moreContent' : 'moreMetadata'
      }
    } finally {
      signal.removeEventListener('abort', abort)
      if (!listeners.size) disconnect()
      else if (signal.aborted) scheduleRefresh()
    }
  }
  const invalidate = ({ actionStarted, actionFinished, signedOut, identityChanged, connectionKey } = {}) => {
    const switched = connectionKey && accountKey && accountKey !== connectionKey
    if (actionStarted) switching = true
    if (actionFinished) switching = false
    if (signedOut || switched || identityChanged) clearAccount()
    if (signedOut) brokerDisconnected = true
    else if (connectionKey) {
      accountKey = connectionKey
      brokerDisconnected = false
    }
    if (!actionStarted && !actionFinished && !signedOut && !identityChanged && !switched) {
      // The first chat snapshot, usage revisions and profile notifications
      // are not account changes. The broker validates the pending check's key.
      void refresh()
      return
    }
    accountEpoch++
    cancelAll()
    publish(null)
    if (!switching && !signedOut) void refresh()
  }
  // The send hook outlives individual composers. Keep the account action guard
  // across slot remounts, but poll only while a shield is subscribed.
  const accountChanged = event => invalidate(event.detail ?? undefined)
  host.addEventListener(accountEvent, accountChanged)
  const connect = () => {
    host.addEventListener('focus', refresh)
    page.addEventListener('visibilitychange', refresh)
    unsubscribe ??= host.dshEnterpriseChat?.subscribe?.(state => {
      const wasConnected = connected
      connected = state?.connected === true
      if (!connected) {
        accountEpoch++
        brokerDisconnected = true
        clearAccount()
        revision = undefined
        cancelAll()
        publish(null)
      } else if (!wasConnected || state.accountRevision !== revision || (state.projectScope && state.projectScope !== accountKey)) {
        brokerDisconnected = false
        revision = state.accountRevision
        invalidate({ connectionKey: state.projectScope })
      }
    })
    if (!pending.size) void refresh()
  }
  const disconnect = () => {
    host.clearTimeout(refreshTimer)
    pending.get(background)?.abort()
    host.removeEventListener('focus', refresh)
    page.removeEventListener('visibilitychange', refresh)
    snapshot = null
    // The input controller owns submissions. A slot remount only releases
    // presentation work. Keep listening for real sign-outs until sends settle.
    if (pending.size || identityChecks) return
    unsubscribe?.()
    unsubscribe = undefined
    connected = undefined
    revision = undefined
  }
  return {
    getSnapshot: () => snapshot,
    getNotice,
    acknowledge,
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
      accountEpoch++
      cancelAll()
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

  function AuditNotice() {
    const notice = React.useSyncExternalStore(store.subscribe, store.getNotice)
    if (!notice) return null
    return h('div', { 'data-enterprise-audit-notice': '', role: 'alert' },
      h('span', null, t(notice.mode === 'CONTENT' ? 'alertContent' : 'alertMetadata')),
      h('button', { type: 'button', onClick: () => store.acknowledge(notice) }, t('acknowledge')))
  }

  function Shield({ dock }) {
    const policy = React.useSyncExternalStore(store.subscribe, store.getSnapshot)
    if (!policy || policy.mode === 'OFF') return null
    const content = policy.mode === 'CONTENT'
    const unknown = policy.mode === 'UNKNOWN'
    const kind = content ? 'content' : unknown ? 'unknown' : 'metadata'
    const label = t(kind)
    const size = dock ? 14 : content ? 16 : 15
    return h(Tooltip, { label, side: 'top', portal: true, openOnClick: true, maxWidth: 240 },
      h('button', {
        type: 'button', 'aria-label': label, 'data-dsh-enterprise-audit': policy.mode,
        onPointerEnter: store.refresh, onFocus: store.refresh,
        [dock ? 'data-enterprise-audit-dock' : 'data-enterprise-audit-inline']: '',
        style: { border: 0, background: 'transparent', cursor: 'help', fontFamily: 'inherit' }
      }, h('svg', { width: size, height: size, style: { flex: 'none' }, viewBox: '0 0 24 24', 'aria-hidden': true },
        // Match Chat’s Lucide ShieldAlert (ISC; see LICENSE-lucide).
        content ? h('g', { stroke: 'currentColor', strokeWidth: 2, fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' },
          h('path', { d: 'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z' }),
          h('path', { d: 'M12 8v4' }),
          h('path', { d: 'M12 16h.01' })
        ) : h('path', { d: 'M12 22s7-3.5 7-10V6l-7-3-7 3v6c0 6.5 7 10 7 10Z',
          stroke: 'currentColor', strokeWidth: 1.7, fill: 'none' }),
        unknown && h('path', { d: 'M10 9a2 2 0 1 1 3 1.8c-.8.5-1 1-1 2m0 3v.1',
          fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeWidth: 1.8 })
      ), dock && h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, t(kind + 'Short'))))
  }

  function isEnterprise(directory) {
    const { current, routable, status } = directory.getSnapshot()
    // The selection persists during a catalog reload. A send during that gap
    // must still run the policy check, even when the indicator is remounting.
    return current?.provider === provider && Boolean(current.model) &&
      (routable === true || (routable === null && status === 'loading'))
  }

  function Indicator({ directory, sessionId, dock }) {
    const subscribe = React.useCallback(notify => directory.subscribe(notify), [directory])
    const { current, routable, status } = React.useSyncExternalStore(subscribe, () => directory.getSnapshot())
    // While the catalog reloads it retains the selected model but briefly sets
    // routable to null. Keep only the previously confirmed seat mounted.
    const confirmed = React.useRef(null)
    const model = current?.provider === provider && current.model
    const ready = !!model && routable === true
    const retained = !!model && routable === null && status === 'loading'
      && confirmed.current?.directory === directory && confirmed.current.sessionId === sessionId && confirmed.current.model === model
    const active = ready || retained
    React.useLayoutEffect(() => {
      if (!active) confirmed.current = null
      else if (ready) confirmed.current = { directory, sessionId, model }
    }, [active, ready, directory, sessionId, model])
    return active ? h(React.Fragment, { key: sessionId },
      dock && h(AuditNotice), h(Shield, { dock })) : null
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
    // The host checks its own signal and binding after this hook. Propagate
    // cancellation instead of misreporting a destroyed controller as logout.
    signal.throwIfAborted()
    if (notice) throw new Error(t(notice))
  })
  // An empty workspace may already have a session and mount both slots.
  const styleId = 'enterprise-audit-indicator-style'
  const style = document.getElementById(styleId) ?? document.createElement('style')
  style.id = styleId
  style.textContent = `
    [data-content-phase=hero] [data-enterprise-audit-dock] { display:none }
    [data-content-phase]:not([data-content-phase=hero]) [data-composer-seat]:has([data-enterprise-audit-dock]) [data-enterprise-audit-inline] { display:none }
    [data-content-phase]:not([data-content-phase=hero]) [data-composer-dock]:has([data-enterprise-audit-dock]) { flex-wrap:wrap; row-gap:0 }
    [data-enterprise-audit-inline] {
      display:inline-grid; place-items:center; flex:none; width:24px; height:28px; padding:0;
      color:var(--dsw-alias-label-secondary);
    }
    [data-content-phase=hero] [data-slot="conversation.composer.dock"]:has([data-enterprise-audit-notice]) {
      display:flex!important; flex-direction:column; width:100%;
    }
    [data-content-phase=hero] [data-slot="conversation.composer.dock"]:has([data-enterprise-audit-notice]) .bsw-dock-root {
      position:static; margin:0; width:100%;
    }
    [data-content-phase=hero] [data-enterprise-audit-notice] { order:-1; flex:auto; width:100% }
    [data-enterprise-audit-notice] { max-width:var(--dsh-composer-card-max-width,100%); margin-inline:auto }
    [data-content-phase]:not([data-content-phase=hero]) [data-enterprise-audit-notice] { order:2; margin-top:4px }
    [data-enterprise-audit-notice] {
      display:flex; align-items:center; gap:10px; flex:1 0 100%; min-width:0;
      box-sizing:border-box; padding:6px 8px; border-radius:8px; font-size:13px;
      color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-module-platform);
    }
    [data-enterprise-audit-notice] span { flex:1; overflow-wrap:anywhere }
    [data-enterprise-audit-notice] button {
      flex:none; font:inherit; font-weight:500; padding:4px 10px; border-radius:6px;
      border:1px solid currentColor; color:inherit; background:transparent; cursor:pointer;
    }
    [data-enterprise-audit-dock] {
      display:inline-flex; align-items:center; gap:6px; order:1; min-width:0; max-width:100%;
      padding:1px 8px; color:var(--dsw-alias-label-tertiary); font-weight:400;
      font-size:calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
      line-height:calc(20px + var(--dsh-content-font-delta-secondary, 0px)); white-space:nowrap;
    }
  `
  if (!style.isConnected) document.head.appendChild(style)

  const register = (name, dock) => ctx.slots.inject(name, () => ctx.slots.register({
    name, id: dock ? 'enterprise-audit-caption' : 'enterprise-audit-indicator', order: 100, locale: NS,
    inject: sessionId => ({ directory: directoryFor(sessionId), sessionId, dock })
  }, props => props.directory ? h(Indicator, props) : null))
  const unregisterSlot = register('conversation.input.right', false)
  const unregisterDock = register('conversation.composer.dock', true)
  return () => {
    unregisterRefresh?.()
    unregisterDock?.()
    unregisterSlot?.()
    style.remove()
    unregisterLocale?.()
    store.dispose()
  }
}
