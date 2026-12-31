import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { parse } from 'yaml'

// Both native release signing jobs finish on macOS runners with zip and unzip.
it.skipIf(process.platform === 'win32').each([
  ['windows', 'x64'], ['macos', 'arm64'], ['macos', 'x64']
])('binds final %s/%s bytes to the standard delivery ZIP', async (platform, arch) => {
  const dir = await mkdtemp(join(tmpdir(), 'enterprise-ci-'))
  try {
    const mac = platform === 'macos'
    const name = mac ? 'bisheng-mac-' + arch + '.zip' : 'bisheng-windows-x64-setup.exe'
    const installer = mac ? name.replace('.zip', '.dmg') : name
    const version = '1.7.1'
    const sha512 = bytes => createHash('sha512').update(bytes).digest('base64')
    if (mac) await writeFile(join(dir, installer), 'final-dmg')
    await writeFile(join(dir, name), 'test')
    await writeFile(join(dir, name + '.blockmap'), 'map')
    const feed = { version, path: name, sha512: sha512('test'), releaseNotes: '测试说明',
      files: [{ url: name, size: 4, sha512: sha512('test') }] }
    await writeFile(join(dir, mac ? 'latest-mac-' + arch + '.yml' : 'latest.yml'), JSON.stringify(feed))
    const build = () => execFileSync(process.execPath, [
      resolve('ops/ci/enterprise-release.mjs'), dir, platform, arch
    ], {
      cwd: dir, stdio: 'pipe', env: { PATH: process.env.PATH, RELEASE_VERSION: version, BISHENG_UPDATE_EDITION: 'ignored-legacy-setting' }
    })
    build()
    const bundle = join(dir, 'enterprise-delivery', ['standard', version, platform, arch].join('-') + '.zip')
    const read = path => execFileSync('unzip', ['-p', bundle, path])
    const identity = JSON.parse(read('release.json'))
    expect(identity).toMatchObject({ edition: 'standard', version, platform, arch })
    const manifest = mac ? 'latest-mac.yml' : 'latest.yml'
    expect(parse(read(manifest).toString())).toEqual(feed)
    const payload = [...new Set([installer, name, name + '.blockmap', manifest])]
    const entries = execFileSync('unzip', ['-Z1', bundle], { encoding: 'utf8' }).trim().split('\n')
    expect(entries.sort()).toEqual([...payload, 'release.json'].sort())
    expect(Object.keys(identity.sha512).sort()).toEqual([...payload].sort())
    for (const path of payload) {
      expect(sha512(read(path))).toBe(identity.sha512[path])
    }
    await writeFile(join(dir, name), 'edit')
    expect(build).toThrow()
    await rm(join(dir, name + '.blockmap'))
    expect(build).toThrow()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
