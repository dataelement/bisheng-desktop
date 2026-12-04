import { EnterpriseAuthError } from './enterprise-auth-client.js'

const REFRESH_MARGIN_MS = 30_000
const MAX_ENTRIES = 256

function aborted() {
  return new EnterpriseAuthError('request_aborted', 'Enterprise application request was cancelled.', 499)
}

/** Host-owned memory only. Each entry owns its exchange; callers only own their wait.
 * @returns {import('./enterprise-apps-host.js').EnterpriseAppTokenCache}
 */
export function createEnterpriseAppTokenCache() {
  const cached = new Map()
  const pending = new Map()
  const remove = entry => {
    if (cached.get(entry.key) === entry) cached.delete(entry.key)
    if (pending.get(entry.pendingKey) === entry) pending.delete(entry.pendingKey)
    entry.controller.abort(aborted())
  }
  return {
    clear() {
      for (const entry of [...cached.values(), ...pending.values()]) remove(entry)
    },
    clearPlugin(plugin) {
      for (const entry of [...cached.values(), ...pending.values()]) {
        if (entry.pluginId === plugin.pluginId && entry.instanceId === plugin.instanceId) remove(entry)
      }
    },
    async resolve(key, plugin, load, signal, exchangeVersion) {
      signal?.throwIfAborted()
      for (const entry of cached.values()) {
        if (entry.value.expiresAt - REFRESH_MARGIN_MS <= Date.now()) remove(entry)
      }
      // A pending 401 belongs only to the platform credential actually exchanged.
      // Successful application tokens remain reusable across normal platform refresh.
      const pendingKey = JSON.stringify([key, exchangeVersion])
      let entry = cached.get(key) ?? pending.get(pendingKey)
      if (!entry) {
        if (cached.size + pending.size >= MAX_ENTRIES) {
          const idle = [...cached.values()].find(value => value.waiters === 0)
          if (idle) remove(idle)
          else throw new EnterpriseAuthError('too_many_requests', 'Too many enterprise application exchanges.', 429)
        }
        entry = { key, pendingKey, pluginId: plugin.pluginId, instanceId: plugin.instanceId, controller: new AbortController(), waiters: 0 }
        pending.set(pendingKey, entry)
        const current = entry
        entry.promise = Promise.resolve().then(() => load(current.controller.signal)).then(value => {
          current.controller.signal.throwIfAborted()
          current.value = value
          if (pending.get(pendingKey) === current) pending.delete(pendingKey)
          if (value.expiresAt - REFRESH_MARGIN_MS > Date.now()) cached.set(key, current)
          return value
        }).catch(error => {
          remove(current)
          throw error
        })
      }
      const current = entry
      current.waiters++
      try {
        const value = await new Promise((resolve, reject) => {
          const abort = () => reject(aborted())
          signal?.addEventListener('abort', abort, { once: true })
          current.promise.then(resolve, reject).finally(() => signal?.removeEventListener('abort', abort)).catch(() => undefined)
          if (signal?.aborted) abort()
        })
        signal?.throwIfAborted()
        current.controller.signal.throwIfAborted()
        return { ...value, invalidate: () => remove(current) }
      } finally {
        current.waiters--
        // Stop abandoned exchanges and never retain a token inside the refresh margin.
        if (current.waiters === 0 && (!current.value || current.value.expiresAt - REFRESH_MARGIN_MS <= Date.now())) remove(current)
      }
    }
  }
}
