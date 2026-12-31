import { describe, expect, it } from 'vitest'
import { parseEnterpriseNavigation } from '../packages/dsh-desktop-enterprise/desktop/shared/enterprise-chat-view'

const legacy = { entries: [{ id: 'apps', label: 'Apps', path: '/apps', primary: true, active: false }] }
const entry = { kind: 'builtin', id: 'square', label: '广场', group: 'sidebar', access: 'apply', icon: '', active: false }
const v2 = { version: 2, tenantId: '1', userId: '22', revision: '3', state: 'ready', homeAccess: 'hidden', entries: [entry] }
function parse(entries: unknown[]) {
  return parseEnterpriseNavigation({ ...legacy, navigationV2: { ...v2, entries } })
}
describe('enterprise sidebar v2', () => {
  it('keeps old clients and replaces legacy entries including on empty', () => {
    expect(parseEnterpriseNavigation(legacy).entries).toEqual(legacy.entries)
    expect(parse([]).entries).toEqual([])
    expect(parse([entry]).entries[0]).toMatchObject({ id: 'square', primary: true, path: '/menu-unavailable?plugin=square' })
  })
  it('only displays pending for requestable entries, never as a grant', () => {
    const navigation = parseEnterpriseNavigation({ ...legacy, navigationV2: { ...v2, homeAccess: 'apply', homePending: true, entries: [{ ...entry, pending: true }] } })
    expect(navigation.v2?.homePending).toBe(true)
    expect(navigation.entries[0]).toMatchObject({ apply: true, pending: true, path: '/menu-unavailable?plugin=square' })
    expect(parse([{ ...entry, access: 'granted', pending: true }]).entries[0]?.pending).toBeFalsy()
    expect(parse([{ ...entry, pending: 'false' }]).entries[0]?.pending).toBeFalsy()
  })
  it('separates application identities and ignores untrusted paths', () => {
    const app = { ...entry, access: 'granted', id: 'x', group: 'more', path: 'file:///tmp/not-used' }
    expect(parse([{ ...app, kind: 'hosted' }, { ...app, kind: 'external' }]).entries.map(e => [e.id, e.path])).toEqual([['hosted_x', ''], ['external_x', '']])
  })
  it('rejects duplicates, malformed groups, unknown actions, grants and application IDs', () => {
    for (const entries of [[entry, entry], [{ ...entry, group: 'hidden' }], [{ ...entry, id: 'admin' }], [{ ...entry, access: 'all' }], [{ ...entry, kind: 'hosted', access: 'granted', id: '../' }]]) {
      expect(() => parse(entries)).toThrow()
    }
  })
})
