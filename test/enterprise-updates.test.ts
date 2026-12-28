import { expect, it, vi } from 'vitest'
import { enterprisePolicy } from '../packages/dsh-desktop-enterprise/desktop/enterprise-updates'

const base = 'https://example.invalid/site'
const path = 'api/v1/dsh/updates/feed/windows/x64/'
const resolvePolicy = (data: object, origin = base, edition = 'standard') => {
  const request = vi.fn(async () => Response.json({ status_code: 200, data: {
    source: 'local', auto_check: false, edition, revision: '1', feed_path: path, ...data
  } }))
  const result = enterprisePolicy(request, origin, 'fixture', new AbortController().signal, edition, '1.7.0', 'win32', 'x64')
  return { request, result }
}

it('retains the login prefix and sends credentials only to authenticated local paths', async () => {
  const { request, result } = resolvePolicy({})
  expect(await result).toEqual({ root: base + '/' + path, authorization: 'Bearer fixture', auto: false, edition: 'standard' })
  expect(request).toHaveBeenCalledWith(base + '/api/v1/dsh/update-settings?edition=standard&version=1.7.0&platform=windows&arch=x64',
    expect.objectContaining({ headers: { authorization: 'Bearer fixture' }, redirect: 'error', credentials: 'omit' }))
})
it('never inherits credentials or a custom source for official downloads', async () => {
  expect(await resolvePolicy({ source: 'official' }).result).toEqual({ root: 'https://dshdesktop.com/work/updates/', auto: false })
  expect(await resolvePolicy({ source: 'official' }, base, 'custom').result).toBe('unmatched')
  expect(await resolvePolicy({ source: null }).result).toBe('unconfigured')
  expect(await resolvePolicy({ edition: 'other' }).result).toBe('unmatched')
})
it('rejects alternate paths and insecure origins before sending credentials', async () => {
  await expect(resolvePolicy({ feed_path: '//other.invalid' }).result).rejects.toThrow()
  const { request, result } = resolvePolicy({}, 'http://example.invalid')
  await expect(result).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
})
