import { expect, it, vi } from 'vitest'
import { importLegacyFavorites, readCombinedCatalog } from '../packages/dsh-desktop-enterprise/workbench-favorites-client.js'

const id = 'a'.repeat(32)

it('tags the enterprise catalog as one source and fails closed on identity changes', async () => {
  const request = vi.fn(async path => {
    if (path.endsWith('/catalog')) return { accountKey: 'account', data: [{ id, displayName: 'Board', source: 'cloud' }] }
    throw new Error(path)
  })
  expect(await readCombinedCatalog(request, 'account')).toEqual({ accountKey: 'account', data: [{ id, displayName: 'Board', source: 'cloud', kind: 'enterprise' }], failedSources: [] })
  await expect(readCombinedCatalog(request, 'other')).rejects.toThrow('account changed')
  await expect(readCombinedCatalog(async () => ({ accountKey: 'account', data: null }), 'account')).rejects.toThrow('Invalid workbench catalog')
})

it('imports prototype favorites without overwriting durable records or removing the source on failure', async () => {
  const values = new Map([['bisheng.enterprise-workbench-favorites:account', JSON.stringify([id])]])
  const storage = { getItem: key => values.get(key) ?? null, removeItem: key => values.delete(key) }
  const saved = { accountKey: 'account', revision: 4, items: [] }
  const request = vi.fn(async (_path, body) => ({ ...body, revision: 5 }))
  const failed = vi.fn(async () => { throw new Error('conflict') })
  await expect(importLegacyFavorites(storage, saved, [], failed)).rejects.toThrow('conflict')
  expect(values.size).toBe(1)
  const result = await importLegacyFavorites(storage, saved, [{ id, displayName: 'Board' }], request)
  expect(result.items).toEqual([{ kind: 'enterprise', id, title: 'Board', at: 0 }])
  expect(values.size).toBe(0)
})
