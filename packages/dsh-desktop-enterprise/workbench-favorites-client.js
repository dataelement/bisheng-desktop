/** Favorites helpers shared by the enterprise collections (browser side, no host bridge). */

/** The enterprise catalog, tagged with its source so favorites can mix in public market entries. */
export async function readCombinedCatalog(request, accountKey, signal) {
  const result = await request('/api/enterprise.workbenches/catalog', undefined, signal)
  signal?.throwIfAborted()
  if (result.accountKey !== accountKey) throw Object.assign(new Error('Enterprise account changed.'), { status: 409 })
  if (!Array.isArray(result.data)) throw new Error('Invalid workbench catalog.')
  return { accountKey, data: result.data.map(item => ({ ...item, kind: 'enterprise' })), failedSources: [] }
}

/** The prototype stored only IDs; preserve unknown dates and remove it only after a durable write. */
export async function importLegacyFavorites(storage, saved, catalog, request, signal) {
  const key = `bisheng.enterprise-workbench-favorites:${saved.accountKey}`
  const raw = storage?.getItem(key)
  if (raw === null || raw === undefined) return saved
  let ids
  try { ids = JSON.parse(raw) } catch { throw new Error('Stored legacy favorites are invalid; the original value was preserved.') }
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id))) throw new Error('Stored legacy favorites are invalid; the original value was preserved.')
  const items = [...saved.items]
  for (const id of new Set(ids)) if (!items.some(item => item.kind === 'enterprise' && item.id === id)) {
    items.push({ kind: 'enterprise', id, title: catalog.find(item => item.id === id && item.kind !== 'cloud')?.displayName || id, at: 0 })
  }
  const result = items.length === saved.items.length ? saved : await request('/api/enterprise.workbenches/favorites/write', { accountKey: saved.accountKey, revision: saved.revision, items }, signal)
  signal?.throwIfAborted()
  if (result.accountKey !== saved.accountKey) throw Object.assign(new Error('Enterprise account changed.'), { status: 409 })
  if (storage.getItem(key) === raw) storage.removeItem(key)
  return result
}

/** Track changes made through the public favorites service without taking over its membership store. */
export function watchMarketFavoriteTimes(service, request, now = Date.now, changed = () => {}) {
  let previous = new Set(service.getSnapshot().state?.favorites || [])
  let initialized = service.getSnapshot().ready !== false
  let pending = Promise.resolve(), disposed = false
  const lifetime = new AbortController()
  const unsubscribe = service.subscribe(() => {
    const snapshot = service.getSnapshot()
    const current = new Set(snapshot.state?.favorites || [])
    if (!initialized) { previous = current; initialized = snapshot.ready === true; return }
    const added = [...current].filter(id => !previous.has(id)).map(id => ({ id, title: snapshot.catalog?.find(item => (item.catalogId || item.id) === id)?.title || id, at: now() }))
    const removed = [...previous].filter(id => !current.has(id))
    previous = current
    if (!added.length && !removed.length) return
    pending = pending.then(async () => {
      if (disposed) return
      for (let attempt = 0; attempt < 3; attempt++) {
        const saved = await request('/api/enterprise.workbenches/favorites', undefined, lifetime.signal)
        const market = { ...saved.market }
        for (const id of removed) delete market[id]
        for (const item of added) market[item.id] = { title: item.title, at: item.at }
        try {
          const result = await request('/api/enterprise.workbenches/favorites/write', { accountKey: saved.accountKey, revision: saved.revision, items: saved.items, market }, lifetime.signal)
          if (!disposed) changed(result)
          return
        } catch (error) { if (error.status !== 409 || attempt === 2) throw error }
      }
    }).catch(error => { if (!disposed) console.warn('[enterprise-favorites] Could not save favorite timestamps', error) })
  })
  return { dispose() { disposed = true; lifetime.abort(); unsubscribe() }, settled: () => pending }
}
