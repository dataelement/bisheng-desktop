/** Account-owned counts are separate from the host's native installation/favorite counts. */
export function createCollectionCounts(request) {
  let snapshot = { favorites: null, installed: null }, generation = 0, controller, disposed = false
  const listeners = new Set()
  const publish = value => { snapshot = value; for (const listener of listeners) listener() }
  const refresh = async ({ reset = false } = {}) => {
    const ticket = ++generation
    controller?.abort()
    controller = new AbortController()
    if (reset) publish({ favorites: null, installed: null })
    try {
      const favorites = await request('/api/enterprise.workbenches/favorites', undefined, controller.signal)
      if (disposed || ticket !== generation) return
      if (typeof favorites.accountKey !== 'string' || !favorites.accountKey || !Array.isArray(favorites.items)) throw Object.assign(new Error('Workbench count identity mismatch.'), { status: 409 })
      // F009: cloud workbenches install like any enterprise workbench, so the host's native count already includes them.
      publish({ favorites: favorites.items.length, installed: 0 })
    } catch (error) {
      if (disposed || ticket !== generation || controller.signal.aborted) return
      if (error.status === 401) { publish({ favorites: 0, installed: 0 }); return }
      if (error.status === 409) publish({ favorites: null, installed: null })
      console.warn('[enterprise-workbench] Counts unavailable', error)
    }
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) },
    refresh,
    dispose() { disposed = true; generation++; controller?.abort(); listeners.clear() }
  }
}
