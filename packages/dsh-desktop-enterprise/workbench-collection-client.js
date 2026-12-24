import { createCollectionCounts } from './workbench-counts-client.js'
import { createWorkbenchCard, collectionStyles } from './workbench-card-client.js'
import { readCombinedCatalog, importLegacyFavorites, watchMarketFavoriteTimes } from './workbench-favorites-client.js'
/** Enterprise-owned UI; the host supplies React and its existing workbench service. */
export const copy = {
  zh: { reloadNow: '重新加载', reloadHint: '已安装，点「重新加载」后即可使用。', appliedReload: '安装完成，点「重新加载」后即可使用。', reenable: '打开', reenabled: '工作台已启用，点「打开」即可进入。', reenabledReload: '工作台已启用，点「重新加载」后即可使用。', reenableRestart: '工作台已启用，重启 Harness 后即可使用。', reenableFailed: '打开失败', accessUnknown: '暂时无法确认企业工作台授权，保留上次状态。', installed: '已安装', sourceFailed: '部分来源暂不可用，请刷新重试。', allFavorites: '我的收藏', market: '工作台市场', all: '全部来源', enterprise: '来自企业', cloudTag: '云端', favorites: '企业收藏', enterpriseLoading: '正在读取企业工作台…', loading: '读取中…', refresh: '刷新', empty: '企业还没有可展示的工作台', noFavorites: '还没有收藏工作台。', install: '安装', update: '更新', open: '打开', remove: '卸载', cancel: '取消', confirm: '确认卸载', removeTitle: '卸载「{name}」？', removeHint: '这会从当前 Profile 卸载工作台插件，并移除左侧固定入口。若插件无法立即卸载，重启 Harness 后生效。已有会话、项目文件、工作台笔记和收藏都会保留。', favorite: '收藏工作台', unfavorite: '取消收藏', unavailable: '已下架或你没有使用权限', failed: '操作失败，请重试。', pending: '处理中…', restart: '安装完成，重启 Harness 后生效。', reload: '安装完成，重新加载页面后生效。', applied: '安装完成。', login: '请先登录企业账号。', preview: '界面预览（模拟）', close: '关闭', details: '查看详情', chat: '会话', search: '搜索工作台', noResults: '没有找到匹配的工作台', updated: '更新时间', emptyHint: '试试其他关键词或分类。', recent: '收藏时间', name: '名称', source: '企业', unknown: '操作结果未确认，请刷新检查后再操作。' },
  en: { reloadNow: 'Reload', reloadHint: 'Installed. Click Reload to use it.', appliedReload: 'Installed. Click Reload to use it.', reenable: 'Open', reenabled: 'Workbench enabled. Click Open to enter.', reenabledReload: 'Workbench enabled. Click Reload to use it.', reenableRestart: 'Workbench enabled. Restart the Harness to use it.', reenableFailed: 'Could not open', accessUnknown: 'Enterprise access could not be checked. The previous state is retained.', installed: 'Installed', sourceFailed: 'Some sources are unavailable. Refresh to retry.', allFavorites: 'My favorites', market: 'Workbench market', all: 'All sources', enterprise: 'From enterprise', cloudTag: 'Cloud', favorites: 'Enterprise favorites', enterpriseLoading: 'Loading enterprise workbenches…', loading: 'Loading…', refresh: 'Refresh', empty: 'Your enterprise has not published workbenches.', noFavorites: 'No favorites yet.', install: 'Install', update: 'Update', open: 'Open', remove: 'Uninstall', cancel: 'Cancel', confirm: 'Confirm uninstall', removeTitle: 'Uninstall “{name}”?', removeHint: 'This uninstalls the workbench plugin from the current Profile and removes its pinned sidebar entry. If it cannot be unloaded immediately, the change takes effect after restarting Harness. Existing sessions, project files, notes and favorites are retained.', favorite: 'Favorite workbench', unfavorite: 'Remove favorite', unavailable: 'Removed, or you no longer have access', failed: 'Operation failed. Please retry.', pending: 'Working…', restart: 'Installed. Restart Harness to apply.', reload: 'Installed. Reload the page to apply.', applied: 'Installed.', login: 'Sign in to your enterprise account first.', preview: 'Simulated preview', close: 'Close', details: 'View details', chat: 'Chat', search: 'Search workbenches', noResults: 'No matching workbenches', updated: 'Updated', emptyHint: 'Try other keywords or categories.', recent: 'Recently favorited', name: 'Name', source: 'Enterprise', unknown: 'The outcome is unknown. Refresh to inspect before retrying.' }
}
const ROOT = '/api/enterprise.workbenches'
const COUNTS_CHANGED = 'bisheng:workbench-counts-changed'
const updateCounts = () => window.dispatchEvent(new window.Event(COUNTS_CHANGED))
export async function request(path, body, signal, fetcher = fetch) {
  const response = await fetcher(path, { credentials: 'same-origin', cache: 'no-store', signal, ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) })
  const value = await response.json()
  if (!response.ok) throw Object.assign(new Error(value.error || `HTTP ${response.status}`), { status: response.status })
  return value
}

// renderDefault owns filtering, pagination, and the switch/uninstall callbacks. Compose
// its keyed cards before mount and keep the original if the host layout is unfamiliar.
function installedContent(React, Card, content, native, snapshot) {
  if (content?.type !== React.Fragment || !snapshot.cloudInstalls?.length) return content
  const byCard = new Map()
  for (const receipt of snapshot.cloudInstalls) {
    const item = snapshot.items.find(row => row.id === receipt.id && row.source === 'cloud' && row.packageName === receipt.pluginName)
    const bundle = native.native?.bundles?.[receipt.pluginName]
    if (!item || !bundle || bundle.installed === false || (bundle.version && bundle.version !== receipt.version)) continue
    const entry = native.catalog?.find(row => row.sourcePackage === receipt.pluginName)
    if (!entry || entry.loadFailure) continue
    byCard.set(entry.catalogId || entry.id, { ...item, currentVersion: { ...item.currentVersion, version: bundle.version || receipt.version } })
  }
  if (!byCard.size) return content
  const child = (node, name) => React.Children.toArray(node?.props.children).find(el => el.props?.className?.split(' ').includes(name))
  return React.cloneElement(content, {}, React.Children.map(content.props.children, grid => {
    if (grid?.props?.['data-tab'] !== 'mine') return grid
    return React.cloneElement(grid, {}, React.Children.map(grid.props.children, card => {
      const item = byCard.get(card?.key)
      if (!item) return card
      const body = child(card, 'dshWbCardBody')
      const toggle = child(child(body, 'dshWbCardTitle'), 'dshWbSwitchHint')
      const actions = child(body, 'dshWbActions')
      if (!toggle || !actions) return card
      return React.createElement(Card, {
        key: card.key, item, kind: 'enterprise', accountKey: snapshot.accountKey, installedOnly: true,
        description: item.description, installedControls: { toggle, actions }
      })
    }))
  }))
}

export function createCollection(React, ctx, service) {
  const h = React.createElement
  const t = ctx.locale.bind('enterprise.workbenchCollections')
  const Card = createWorkbenchCard(React, t)
  return function Collection({ favoritesOnly = false, kind = 'enterprise', installedOnly = false, publicMarket = true, defaultContent, search }) {
    const [snapshot, setSnapshot] = React.useState({ loading: true, items: [], favorites: [], revision: 0, accountKey: '', error: '' })
    const [busy, setBusy] = React.useState(false)
    const [access, setAccess] = React.useState({ revoked: [], restored: [], status: '' })
    const [notice, setNotice] = React.useState('')
    const [query, setQuery] = React.useState('')
    const [sort, setSort] = React.useState('recent')
    const [source, setSource] = React.useState('all')
    const [removing, setRemoving] = React.useState(null)
    const dialog = React.useRef(null)
    const lifetime = React.useRef(null)
    const generation = React.useRef(0)
    const operation = React.useRef(null)
    // The host reuses this component across tabs. Invalidate the old operation on commit,
    // even if the employee switches back before the request completes.
    React.useLayoutEffect(() => {
      setBusy(false)
      setNotice('')
      setRemoving(null)
      return () => { operation.current = null }
    }, [kind, installedOnly, favoritesOnly])
    const native = React.useSyncExternalStore(service.subscribe, service.getSnapshot)
    const reload = React.useCallback(async (reset = false) => {
      const ticket = ++generation.current
      lifetime.current?.abort()
      const controller = new AbortController()
      lifetime.current = controller
      // Ordinary refresh keeps the rendered collection; account changes clear it immediately.
      setSnapshot(previous => reset ? { loading: true, items: [], favorites: [], revision: 0, accountKey: '', error: '' } : { ...previous, loading: true, error: '' })
      try {
        let saved = await request(`${ROOT}/favorites`, undefined, controller.signal)
        if (ticket !== generation.current || controller.signal.aborted) return
        setSnapshot(previous => previous.accountKey && previous.accountKey !== saved.accountKey ? { loading: true, items: [], favorites: [], revision: 0, accountKey: '', error: '' } : previous)
        let cloudInstalls = []
        try {
          const checked = await request('/api/desktop-workbenches/enterprise-access-check', {}, controller.signal)
          if (ticket !== generation.current || controller.signal.aborted) return
          if (checked.status === 'checked' && checked.accountKey === saved.accountKey && Array.isArray(checked.cloudInstalls)) cloudInstalls = checked.cloudInstalls
          setAccess({ revoked: Array.isArray(checked.revoked) ? checked.revoked : [], restored: Array.isArray(checked.restored) ? checked.restored : [], status: checked.status })
          // A bundle switched off, or one waiting to be switched back on, needs the host's current
          // installation state before the cards render.
          if (checked.revoked?.length || checked.restored?.length) await service.refreshNative()
        } catch (error) {
          if (ticket !== generation.current || controller.signal.aborted) return
          setAccess(previous => ({ ...previous, status: 'unknown' }))
        }
        const catalog = kind === 'all' ? await readCombinedCatalog(request, saved.accountKey, controller.signal) : await request(`${ROOT}/catalog`, undefined, controller.signal)
        if (catalog.accountKey !== saved.accountKey) throw Object.assign(new Error(t('failed')), { status: 409 })
        const savedRevision = saved.revision
        saved = await importLegacyFavorites(window.localStorage, saved, catalog.data, request, controller.signal)
        if (ticket !== generation.current || controller.signal.aborted) return
        if (!Array.isArray(catalog.data) || !Array.isArray(saved.items) || catalog.accountKey !== saved.accountKey) throw Object.assign(new Error(t('failed')), { status: 409 })
        if (saved.revision !== savedRevision) updateCounts()
        setSnapshot({ loading: false, cloudInstalls, items: catalog.data, favorites: saved.items, market: saved.market || {}, failedSources: catalog.failedSources || [], revision: saved.revision, accountKey: saved.accountKey, error: '' })
      } catch (error) {
        if (controller.signal.aborted || ticket !== generation.current) return
        setSnapshot(previous => ({ ...([401, 409].includes(error.status) ? { items: [], favorites: [], revision: 0, accountKey: '' } : previous), loading: false, error: error.status === 401 ? t('login') : error.message }))
      }
    }, [kind])
    React.useEffect(() => {
      void reload(true)
      const changed = () => {
        operation.current = null
        setAccess({ revoked: [], restored: [], status: '' })
        setRemoving(null); setNotice(''); setBusy(false)
        void reload(true)
      }
      window.addEventListener('dsh-desktop:enterprise-account-changed', changed)
      const timestamps = event => { const saved = event.detail; setSnapshot(previous => previous.accountKey === saved.accountKey ? { ...previous, market: saved.market || {}, revision: saved.revision } : previous) }
      window.addEventListener('bisheng:favorite-times', timestamps)
      let accountIdentity
      const unsubscribe = window.dshEnterpriseChat?.subscribe?.(next => {
        // View focus/navigation notifications are not account changes.
        const identity = `${Boolean(next.connected)}:${next.projectScope || ''}`
        if (identity === accountIdentity) return
        accountIdentity = identity
        changed()
      })
      return () => { generation.current++; lifetime.current?.abort(); unsubscribe?.(); window.removeEventListener('bisheng:favorite-times', timestamps); window.removeEventListener('dsh-desktop:enterprise-account-changed', changed) }
    }, [reload])
    React.useEffect(() => {
      if (removing && dialog.current && !dialog.current.open) dialog.current.showModal()
    }, [removing])
    const run = async fn => {
      if (operation.current) return
      const ticket = generation.current
      const owner = {}
      operation.current = owner
      const current = () => operation.current === owner && generation.current === ticket
      setBusy(true); setNotice('')
      try { await fn(current) }
      catch (error) { if (current()) setNotice(error.message || t('failed')) }
      finally {
        // A failed write can refresh its own data. Only a change of owner prevents unlocking.
        if (operation.current === owner) { operation.current = null; setBusy(false) }
      }
    }
    const toggle = item => run(async current => {
      const rowKind = item.kind || kind
      if (rowKind === 'market') { await service.toggleFavorite(item.id); return }
      const exists = snapshot.favorites.some(record => record.kind === rowKind && record.id === item.id)
      const items = exists ? snapshot.favorites.filter(record => record.kind !== rowKind || record.id !== item.id)
        : [...snapshot.favorites, { kind: rowKind, id: item.id, title: item.displayName, at: Date.now() }]
      try {
        const saved = await request(`${ROOT}/favorites/write`, { accountKey: snapshot.accountKey, revision: snapshot.revision, items })
        if (current()) { setSnapshot(previous => ({ ...previous, favorites: saved.items, revision: saved.revision })); updateCounts() }
      } catch (error) {
        if (!current()) return
        setNotice(error.message || t('failed'))
        await reload()
      }
    })
    // Reinstalled after an uninstall in this session: installed and on, its workbench registered again,
    // but the host keeps it hidden (its own removedWorkbenchIds) until a page reload. The card then
    // offers 「重新加载」. Read from the host alone, so it holds however the page was left and entered.
    // Not for a workbench whose client failed to load (nothing registered), nor for one whose latest
    // operation was an uninstall still pending a restart (Callum 12-16).
    const needsReload = (host, name) => {
      const bundle = host.native?.bundles?.[name]
      const outcome = service.applicationOutcomes?.get?.(name)
      if (outcome?.stage === 'remove' && outcome.changed !== false &&
          ['applied', 'restart-required', 'reload-required'].includes(outcome.application)) return false
      return !!bundle && bundle.installed !== false && bundle.enabled !== false && typeof service.reloadPage === 'function' &&
        !host.catalog?.some(entry => entry.sourcePackage === name) &&
        service.catalog instanceof Map && (host.removedWorkbenchIds || []).some(id => service.catalog.get(id)?.sourcePackage === name)
    }
    // What an enterprise card offers to get into its workbench: 「打开」 that switches it back on
    // ('reenable'), the usual 「打开」 ('open'), 「重新加载」 ('reload'), or nothing to click.
    const actionOf = name => {
      const bundle = native.native?.bundles?.[name]
      if (access.restored.includes(name) && (bundle ? bundle.installed !== false && bundle.enabled === false : native.native?.status !== 'ready')) return 'reenable'
      if (bundle && bundle.installed !== false && bundle.enabled !== false && native.catalog?.some(entry => entry.sourcePackage === name)) return 'open'
      if (needsReload(native, name)) return 'reload'
      return undefined
    }
    const install = item => run(async current => {
      const result = await request('/api/desktop-workbenches/enterprise-install', { id: item.id })
      if (!current()) return
      if (!['applied', 'restart-required', 'reload-required'].includes(result.application)) throw new Error(result.error || t('unknown'))
      service.recordApplication(item.packageName, result.result, item.workbenchKey || undefined, 'install')
      if (item.source === 'cloud' && result.install?.id === item.id && result.install.pluginName === item.packageName) {
        setSnapshot(previous => ({ ...previous, cloudInstalls: [...(previous.cloudInstalls || []).filter(record => record.pluginName !== item.packageName), result.install] }))
      }
      await service.refreshNative()
      if (current()) setNotice(result.application === 'applied' ? { name: item.packageName, installed: true }
        : t(result.application === 'restart-required' ? 'restart' : 'reload'))
    })
    // V1.6.0: access changes are no longer announced at the top of the page. A workbench switched
    // off while an account without access was signed in offers 「打开」 on its own card instead: the
    // former 「重新启用」, which also opens the workbench when the host has already registered it.
    // There is no waiting for a registration: when it is not there yet (or the page or account
    // changed meanwhile), the card simply offers the usual 「打开」 next.
    const reenable = name => run(async current => {
      // Any navigation the employee starts meanwhile is theirs: the workbench service's own (another
      // workbench, a new one) and the layout's (a new session, another workspace), which replaces its
      // navigation controller for every navigation. Without that controller, nothing opens by itself.
      const navigation = service.navigation
      const layout = ctx.layout
      const layoutNavigation = layout?.navigation
      try {
        const answer = await request('/api/desktop-workbenches/enterprise-enable', { pluginName: name })
        if (!current()) return
        const settled = () => setAccess(previous => ({ ...previous, restored: previous.restored.filter(item => item !== name) }))
        if (answer.restartRequired) { settled(); setNotice(t('reenableRestart')) }
        await service.refreshNative()
        if (answer.restartRequired || !current()) return
        // Opened only when the host itself already says it can: a live provider, the bundle on in the
        // host's own (possibly still refreshing) state, and the workbench shown and added.
        const host = service.getSnapshot()
        const provider = service.catalog instanceof Map
          ? [...service.catalog.values()].find(entry => entry?.sourcePackage === name)
          : undefined
        // Only when the host would let the employee open it themselves: ready, nothing pending or
        // unsaved, no workbench being created, and no navigation started since the click.
        const openable = provider && host.ready === true && !(host.pending > 0) && !service.blocked && !service.disposed &&
          !service.workbenchCreation && service.navigation === navigation &&
          layoutNavigation !== undefined && layout.navigation === layoutNavigation &&
          host.native?.bundles?.[name]?.enabled === true && host.state?.added?.includes(provider.id) &&
          host.catalog?.some(entry => entry.id === provider.id && entry.installed !== false && !entry.loadFailure)
        // While the host still reports it off, the card keeps its 「打开」 (switch on again and enter).
        if (host.native?.bundles?.[name]?.enabled === true) settled()
        if (openable) { await service.open(provider.id); return }
        setNotice({ name })
      } catch (error) { if (current()) setNotice(`${t('reenableFailed')}: ${error.message}`) }
    })
    const entries = favoritesOnly ? snapshot.favorites.filter(item => kind === 'all' || item.kind === kind).map(saved => ({ ...saved, ...(snapshot.items.find(item => item.id === saved.id && (!item.kind || item.kind === saved.kind)) || { displayName: saved.title, unavailable: true, temporarilyUnavailable: snapshot.failedSources?.includes(saved.kind) }) })) : snapshot.items
    if (kind === 'all' && publicMarket) for (const id of native.state?.favorites || []) {
      const item = native.catalog?.find(entry => (entry.catalogId || entry.id) === id)
      entries.push({ ...item, id, kind: 'market', displayName: item?.title || snapshot.market?.[id]?.title || id, at: snapshot.market?.[id]?.at || 0, unavailable: !item || item.unavailable, installed: item?.installed })
    }
    const searchText = search ?? query
    const rows = entries.filter(item => !installedOnly || item.added).filter(item => (source === 'all' || (item.kind || kind) === source)).filter(item => `${item.displayName} ${item.description || ''} ${typeof item.author === 'string' ? item.author : ''} ${item.category || ''}`.toLowerCase().includes(searchText.trim().toLowerCase())).sort((a, b) => sort === 'name' ? a.displayName.localeCompare(b.displayName) : favoritesOnly ? (b.at || 0) - (a.at || 0) : (Date.parse(b.updatedAt || b.updated_at || b.currentVersion?.publishedAt || '') || 0) - (Date.parse(a.updatedAt || a.updated_at || a.currentVersion?.publishedAt || '') || 0))
    // Host registration and search may change after the request. Never point at a hidden or stale action.
    const noticeText = () => {
      if (typeof notice === 'string') return notice
      if (busy || snapshot.loading || !rows.some(item => (item.kind || kind) === 'enterprise' && !item.unavailable && item.packageName === notice.name)) return ''
      const action = actionOf(notice.name)
      if (notice.installed) return t(action === 'reload' ? 'appliedReload' : 'applied')
      return t(action === 'reload' ? 'reenabledReload' : action ? 'reenabled' : 'reenableRestart')
    }
    const message = noticeText()
    return h('section', { className: 'bishengWorkbenchCollection', 'data-inline-tools': !installedOnly && search !== undefined ? '' : undefined, 'aria-label': t(favoritesOnly ? kind === 'all' ? 'allFavorites' : 'favorites' : 'enterprise') },
      !installedOnly && h('div', { className: 'bishengWorkbenchTools' }, h('button', { className: 'bishengWorkbenchRefresh', title: t(snapshot.loading ? 'loading' : 'refresh'), 'aria-label': t(snapshot.loading ? 'loading' : 'refresh'), 'aria-busy': snapshot.loading, disabled: busy || snapshot.loading, onClick: () => { void reload() } }, h('svg', { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, 'aria-hidden': true }, h('path', { d: 'M20 7v5h-5M4 17v-5h5M6.1 7a7 7 0 0 1 11.6-1L20 9M4 15l2.3 3A7 7 0 0 0 17.9 17' }))),  kind === 'all' && h('select', { value: source, 'aria-label': t('all'), onChange: event => setSource(event.target.value) }, ['all', 'enterprise', ...(publicMarket ? ['market'] : [])].map(value => h('option', { key: value, value }, t(value)))), search === undefined && h('input', { value: query, onChange: event => setQuery(event.target.value), placeholder: t('search'), 'aria-label': t('search') }), h('select', { value: sort, 'aria-label': t(favoritesOnly ? 'recent' : 'updated'), onChange: event => setSort(event.target.value) }, h('option', { value: 'recent' }, t(favoritesOnly ? 'recent' : 'updated')), h('option', { value: 'name' }, t('name')))),
      h('div', { className: 'bishengWorkbenchContent' },
      // The installed tab shows the host's own cards and ours in ONE grid, so a partial host row
      // does not leave a hole before our first card (V1.3.1 bug: staircase layout until refresh).
      h(installedOnly ? 'div' : React.Fragment, installedOnly ? { className: 'bishengWorkbenchInstalledGrid' } : null,
      installedOnly ? installedContent(React, Card, defaultContent, native, snapshot) : defaultContent,
      snapshot.failedSources?.length > 0 && h('p', { role: 'status' }, t('sourceFailed')),
      snapshot.error && (installedOnly || rows.length > 0) && h('p', { role: 'alert' }, snapshot.error), message && h('p', { role: 'status' }, message),
      !installedOnly && !rows.length && h('div', { className: 'bishengWorkbenchEmpty', role: snapshot.error ? 'alert' : undefined }, h('div', null, h('strong', null, snapshot.error || t(snapshot.loading ? kind === 'enterprise' ? 'enterpriseLoading' : 'loading' : searchText.trim() ? 'noResults' : favoritesOnly ? 'noFavorites' : 'empty')), h('p', null, t('emptyHint')))),
      h('div', { className: 'bishengWorkbenchGrid' }, rows.map(item => {
        const rowKind = item.kind || kind
        const bundle = native.native?.bundles?.[item.packageName]
        const installed = bundle && bundle.installed !== false
        const provider = native.catalog?.find(entry => entry.sourcePackage === item.packageName)
        // Installed and off, and this account may use it (the access check read the Manager itself),
        // even while the host has not read its own installation state yet.
        const action = actionOf(item.packageName)
        const waiting = action === 'reenable'
        const reloadable = rowKind === 'enterprise' && !item.unavailable && action === 'reload'
        const favorite = snapshot.favorites.some(record => record.kind === rowKind && record.id === item.id) || rowKind === 'market'
        return h(Card, { key: `${rowKind}:${item.id}`, item, kind: rowKind, accountKey: snapshot.accountKey, busy, favorite, installedOnly, onFavorite: () => { void toggle(item) }, description: item.temporarilyUnavailable ? t('sourceFailed') : item.unavailable ? t('unavailable') : item.description },
          rowKind === 'market' && !item.unavailable && h('button', { disabled: busy, onClick: () => { void run(() => item.installed ? service.open(item.id) : service.installFromMarket(item.id)) } }, t(item.installed ? 'open' : 'install')),
          rowKind === 'enterprise' && !item.unavailable && h(React.Fragment, null,
            waiting
              // Not while the cards refresh: the refresh may find another account signed in.
              ? h('button', { className: 'bishengWorkbenchPrimary', disabled: busy || snapshot.loading, onClick: () => { void reenable(item.packageName) } }, t('reenable'))
              : installed && provider && h('button', { disabled: busy || bundle.enabled === false, onClick: () => { void run(() => service.open(provider.id)) } }, t('open')),
            // Above the button, in the label colour: the description's grey was too easy to miss (Callum 12-16).
            reloadable && h('p', { className: 'bishengWorkbenchActionHint' }, t('reloadHint')),
            reloadable && h('button', { disabled: busy, title: t('reload'), onClick: () => service.reloadPage() }, t('reloadNow')),
            (installed ? bundle.version !== item.currentVersion?.version : !waiting) && h('button', { className: 'bishengWorkbenchPrimary', disabled: busy, onClick: () => { void install(item) } }, t(installed ? 'update' : 'install')),
            installed && bundle.removable === true && h('button', { className: 'bishengWorkbenchUninstall', disabled: busy, onClick: () => setRemoving({ item, provider }) }, t('remove'))))
      }))
      ),
      removing && h('dialog', { className: 'bishengWorkbenchConfirm', ref: dialog, onCancel: event => { if (busy) event.preventDefault(); else setRemoving(null) }, onClick: event => {
        if (busy || event.target !== dialog.current) return
        const bounds = dialog.current.getBoundingClientRect()
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) setRemoving(null)
      }, 'aria-labelledby': 'bisheng-workbench-remove-title', 'aria-describedby': 'bisheng-workbench-remove-description' },
      h('div', { className: 'bishengWorkbenchConfirmIcon', 'aria-hidden': true }, h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round' }, h('path', { d: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7' }))),
      h('h2', { id: 'bisheng-workbench-remove-title' }, t('removeTitle').replace('{name}', removing.item.displayName)),
      h('p', { id: 'bisheng-workbench-remove-description' }, t('removeHint')),
      h('div', { className: 'bishengWorkbenchConfirmActions' }, h('button', { autoFocus: true, disabled: busy, onClick: () => setRemoving(null) }, t('cancel')), h('button', { className: 'bishengWorkbenchDanger', disabled: busy, onClick: () => { const selected = removing; setRemoving(null); void run(async current => {
        if (selected.provider) {
          if (service.state.active === selected.provider.id) await service.leave()
          if (!current()) return
          await service.removeWorkbench(selected.provider.id)
        } else {
          const response = await service.ctx.remote.pluginManager.removeBundle(selected.item.packageName)
          if (!current()) return
          if (!response.ok || !['applied', 'restart-required', 'reload-required'].includes(response.value?.application) || response.value.changed === false) throw new Error(response.error?.message || t('failed'))
          service.recordApplication(selected.item.packageName, response.value)
        }
        if (!current()) return
        await service.refreshNative()
        if (current()) setAccess(previous => ({ ...previous, restored: previous.restored.filter(name => name !== selected.item.packageName) }))
      }) } }, t('confirm'))))))
  }
}

export function mountCollections(React, ctx, service) {
  const h = React.createElement
  const disposeLocale = ctx.locale.register('enterprise.workbenchCollections', copy)
  const t = ctx.locale.bind('enterprise.workbenchCollections')
  const Collection = createCollection(React, ctx, service)
  const counts = createCollectionCounts(request)
  function CollectionLabel({ id, count = 0, publicMarket = true }) {
    const owned = React.useSyncExternalStore(counts.subscribe, counts.getSnapshot)
    const extra = id === 'favorites' ? owned.favorites : owned.installed
    const nativeCount = id === 'favorites' && !publicMarket ? 0 : count
    return `${t(id === 'favorites' ? 'allFavorites' : 'installed')} (${extra === null ? '…' : nativeCount + extra})`
  }
  const labelRenderers = allowed => service.collectionLabels ? {
    favorites: ({ count }) => h(CollectionLabel, { id: 'favorites', count, publicMarket: allowed }),
    mine: ({ count }) => h(CollectionLabel, { id: 'mine', count })
  } : {}
  const refreshCounts = () => { void counts.refresh() }
  const resetCounts = () => { void counts.refresh({ reset: true }) }
  window.addEventListener(COUNTS_CHANGED, refreshCounts)
  window.addEventListener('dsh-desktop:enterprise-account-changed', resetCounts)
  let countIdentity
  const stopCountIdentity = window.dshEnterpriseChat?.subscribe?.(next => {
    const identity = `${Boolean(next.connected)}:${next.projectScope || ''}`
    if (identity !== countIdentity) { countIdentity = identity; resetCounts() }
  })
  refreshCounts()
  const style = document.createElement('style')
  style.dataset.pluginCss = 'bisheng-workbench-collections'
  style.textContent = collectionStyles
  document.head.appendChild(style)
  const favoriteTimes = watchMarketFavoriteTimes(service, request, Date.now, saved => window.dispatchEvent(new window.CustomEvent('bisheng:favorite-times', { detail: saved })))
  let disposers = registerCollectionTabs(service, t, props => h(Collection, props), false, labelRenderers(false))
  let disposed = false, policyRequest, publicMarket = false
  const refreshPolicy = async () => {
    policyRequest?.abort()
    const controller = new AbortController()
    policyRequest = controller
    try {
      const state = await request('/api/enterprise.state', undefined, controller.signal)
      if (disposed || controller.signal.aborted) return
      const allowed = state.allowThirdPartyWorkbenches === true
      if (allowed === publicMarket) return
      for (const dispose of disposers.reverse()) dispose()
      publicMarket = allowed
      disposers = registerCollectionTabs(service, t, props => h(Collection, props), allowed, labelRenderers(allowed))
    } catch (error) { if (!disposed && !controller.signal.aborted) console.warn('[enterprise-workbench] Could not refresh market policy', error) }
  }
  void refreshPolicy()
  window.addEventListener('dsh-desktop:enterprise-account-changed', refreshPolicy)
  return () => { disposed = true; counts.dispose(); stopCountIdentity?.(); window.removeEventListener(COUNTS_CHANGED, refreshCounts); window.removeEventListener('dsh-desktop:enterprise-account-changed', resetCounts); favoriteTimes.dispose(); policyRequest?.abort(); window.removeEventListener('dsh-desktop:enterprise-account-changed', refreshPolicy); for (const dispose of disposers.reverse()) dispose(); style.remove(); if (typeof disposeLocale === 'function') disposeLocale() }
}

/** F009: one enterprise source (hosted workbenches tagged), optional public market, one combined favorites tab, installed. */
export function registerCollectionTabs(service, t, render, publicMarket = true, labels = {}) {
  const disposers = []
  try {
    disposers.push(service.registerMarketCollection({ id: 'enterprise', label: t('enterprise'), renderLabel: () => t('enterprise'), order: -20, controls: false, search: true, render: ({ search } = {}) => render({ search: service.collectionSearch ? search : undefined }) }))
    if (typeof service.getMarketTabs === 'function') {
      disposers.push(service.registerMarketCollection({ id: 'market', replace: true, label: t('market'), renderLabel: () => t('market'), order: 0, visible: publicMarket }))
      disposers.push(service.registerMarketCollection({ id: 'favorites', replace: true, label: t('allFavorites'), renderLabel: labels.favorites, order: 10, controls: false, search: true, render: ({ search } = {}) => render({ kind: 'all', favoritesOnly: true, publicMarket, search: service.collectionSearch ? search : undefined }) }))
      disposers.push(service.registerMarketCollection({ id: 'mine', replace: true, label: t('installed'), renderLabel: labels.mine, order: 20, render: ({ renderDefault, search }) => render({ kind: 'enterprise', installedOnly: true, defaultContent: renderDefault(), search: service.collectionSearch ? search : undefined }) }))
    } else {
      // Older upstreams cannot replace a built-in collection; keep combined favorites reachable until upgraded.
      disposers.push(service.registerMarketCollection({ id: 'enterprise-all-favorites', label: t('allFavorites'), order: 5, render: () => render({ kind: 'all', favoritesOnly: true }) }))
    }
    return disposers
  } catch (error) {
    for (const dispose of disposers.reverse()) dispose()
    throw error
  }
}
