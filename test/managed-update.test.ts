import { expect, it } from 'vitest'
import { releaseIdentity, withinFeed } from '../src/main/update/managed-update'

const root = 'https://example.invalid/site/feed/'
const directory = root + 'latest/'
const feed = { root, edition: 'custom', auto: false }
const info = { edition: 'custom', version: '1.7.1', files: [
  { url: '../archive/1.7.1/setup.exe', sha512: Buffer.alloc(64).toString('base64') }
] }

it('pins the archive path, edition, platform and checksum', () => {
  const id = releaseIdentity(feed, directory, info, 'win32')
  expect(id).toContain(root + 'archive/1.7.1/setup.exe')
  expect(() => releaseIdentity(feed, directory, { ...info, edition: 'standard' }, 'win32')).toThrow()
  expect(() => releaseIdentity(feed, directory, { ...info, version: '1.7.2' }, 'win32')).toThrow()
  expect(() => releaseIdentity(feed, directory, info, 'darwin')).toThrow()
  expect(() => releaseIdentity(feed, directory, { ...info, files: [{ url: 'setup.exe', sha512: '' }] }, 'win32')).toThrow()
})
it.each(['https://other.invalid/', '/other/', '%2F', '%252f', '../archive/', '//other.invalid/'])('rejects %s', path => {
  expect(withinFeed(root, new URL(path, root))).toBe(false)
})
