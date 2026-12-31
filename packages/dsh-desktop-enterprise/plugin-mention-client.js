import { formatMention, nextMention } from './plugin-mention-grammar.js'

const SOURCE = 'enterprise-plugin'
const ENDPOINT = '/api/enterprise.market.references'
const NS = 'enterprise.pluginMention'
const copy = {
  zh: {
    section: '企业插件', expired: '请重新登录企业账号后再发送。',
    unavailable: '企业插件已不可用，请移除引用或重新选择。',
    offline: '暂时无法确认企业插件权限，请稍后重试。',
    upgrade: '当前宿主不支持企业插件引用，请升级后重试。'
  },
  en: {
    section: 'Enterprise plugins', expired: 'Sign in to your enterprise account again before sending.',
    unavailable: 'Enterprise plugin unavailable. Remove the reference or select it again.',
    offline: 'Unable to check enterprise plugin access. Try again later.',
    upgrade: 'Update the host to use enterprise plugin references.'
  }
}

function exact(text) {
  const hit = nextMention(text)
  if (hit?.start === 0 && hit.end === text.length) return hit
}

// The composer serializes all chips in one attempt concurrently with one signal.
// Check them together without sharing results between sends.
function createValidator(api, t, generation) {
  const attempts = new WeakMap()
  return async (text, signal) => {
    const hit = exact(text)
    if (!hit) throw new Error(t('unavailable'))
    signal.throwIfAborted()
    let batch = attempts.get(signal)
    if (!batch) {
      const epoch = generation()
      const ids = new Set()
      const result = Promise.resolve().then(async () => {
        attempts.delete(signal)
        signal.throwIfAborted()
        const refs = [...ids]
        const response = await api(ENDPOINT + '/resolve', { refs }, signal)
        signal.throwIfAborted()
        if (epoch !== generation()) throw new Error(t('unavailable'))
        return new Map(response.items.map(item => [item.ref, item]))
      })
      batch = { ids, result }
      attempts.set(signal, batch)
    }
    batch.ids.add(hit.ref)
    let items
    try { items = await batch.result } catch (error) {
      signal.throwIfAborted()
      const code = error?.errorCode
      throw new Error(t(code === 'session_expired' ? 'expired' : code === 'market_endpoint_unavailable' ? 'upgrade' : 'offline'))
    }
    const item = items.get(hit.ref)
    if (!item || item.unavailable || !item.name) throw new Error(t('unavailable'))
    return item
  }
}

export function mountPluginMentions(ctx, { React, primitives, api, accountEvent, events = globalThis.window }) {
  const disposeLocale = ctx.locale.register(NS, copy)
  const t = ctx.locale.bind(NS)
  let revision = 0, pending, active = new WeakSet(), switchingAccount = false
  const refreshers = new Set()
  const validate = createValidator(api, t, () => revision)
  const source = {
    trigger: '@', name: SOURCE, order: 2, showGroupTitle: false,
    // Use the controller's per-session invalidation channel, without treating
    // arbitrary @text as a reference or changing other groups' registration.
    lexicon: () => undefined,
    subscribeLexicon(_session, refresh) {
      refreshers.add(refresh)
      return () => refreshers.delete(refresh)
    },
    async candidates(_session, { query, signal }) {
      if (switchingAccount || signal.aborted) return []
      const epoch = revision
      // Share only overlapping menu reads. An individual cancelled search
      // must not abort the next keystroke's read of the same inventory.
      if (!pending) {
        const controller = new AbortController()
        const request = api(ENDPOINT, undefined, controller.signal)
        pending = { controller, request }
      }
      const { request } = pending
      let items
      try { items = (await request).items } catch { return [] }
      finally { if (pending?.request === request) pending = undefined }
      if (signal.aborted || epoch !== revision) return []
      const needle = query.trim().toLowerCase()
      return items.filter(item => [item.title, item.name, item.description].some(value => value?.toLowerCase().includes(needle)))
        .sort((a, b) => Number(b.title.toLowerCase().startsWith(needle)) - Number(a.title.toLowerCase().startsWith(needle))
          || a.name.localeCompare(b.name))
        .map(item => {
          const candidate = {
            name: item.name, label: item.title, description: item.description, section: t('section'),
            icon: primitives.PluginArtworkDefault, value: formatMention(item)
          }
          active.add(candidate)
          return candidate
        })
    },
    onPick({ candidate }) {
      if (!active.has(candidate)) return undefined
      return { insert: { source: SOURCE, ref: candidate.value, label: candidate.label, clipboardText: candidate.value } }
    },
    codec: {
      clipboardText: ref => ref,
      async serialize(ref, signal) { return formatMention(await validate(ref, signal)) }
    },
    openReference(_session, { ref }) {
      const navigation = ctx.get('pluginNavigation')
      if (!navigation || !exact(ref)) return false
      const epoch = revision
      void validate(ref, new AbortController().signal).then(item => {
        if (epoch === revision && item.bundle) navigation.openBundle(item.bundle)
      }).catch(() => { /* Never navigate by label or stale identity. */ })
      return true
    }
  }
  const disposeRule = ctx.uiConversation.userText.register({
    id: SOURCE, order: 20,
    match(text, from) {
      const hit = nextMention(text, from)
      if (hit) return { id: SOURCE, start: hit.start, end: hit.end, data: { label: hit.label } }
    }
  })
  const disposeSlot = ctx.slots.inject('conversation.user.text.node', () => ctx.slots.register({
    name: 'conversation.user.text.node', key: SOURCE, priority: 100, inject: () => ({})
  }, ({ node }) => {
    const h = React.createElement
    return h('span', { title: t('section') }, h(primitives.Tag || 'span', { tone: 'neutral' },
      primitives.PluginArtworkDefault && h(primitives.PluginArtworkDefault, { size: 14 }), node.data.label))
  }))
  const unregister = ctx.inputTriggers.registerSource(source)
  const clear = () => {
    revision++
    pending?.controller.abort()
    pending = undefined
    active = new WeakSet()
  }
  const reset = () => {
    clear()
    for (const refresh of refreshers) refresh()
  }
  const accountChanged = event => {
    switchingAccount = event.detail?.actionStarted === true
    reset()
  }
  const offMarket = ctx.remote.$on('plugin-manager/changed', reset)
  const offConnection = ctx.on('connection/reset', reset)
  events?.addEventListener(accountEvent, accountChanged)
  return () => {
    events?.removeEventListener(accountEvent, accountChanged)
    offConnection()
    offMarket()
    clear()
    unregister()
    refreshers.clear()
    disposeSlot?.()
    disposeRule()
    disposeLocale()
  }
}
