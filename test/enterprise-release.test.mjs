import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, verify } from 'node:crypto'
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
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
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
      cwd: dir, stdio: 'pipe', env: {
        ...process.env, RELEASE_VERSION: version, BISHENG_UPDATE_EDITION: 'ignored-legacy-setting',
        BISHENG_UPDATE_SIGNING_KEY: privateKey.export({ format: 'pem', type: 'pkcs8' })
      }
    })
    build()
    const bundle = join(dir, 'enterprise-delivery', ['standard', version, platform, arch].join('-') + '.zip')
    const read = path => execFileSync('unzip', ['-p', bundle, path])
    const signed = read('release.json')
    expect(verify(null, signed, publicKey, read('release.sig'))).toBe(true)
    const identity = JSON.parse(signed)
    expect(identity).toMatchObject({ edition: 'standard', version, platform, arch })
    const manifest = mac ? 'latest-mac.yml' : 'latest.yml'
    expect(parse(read(manifest).toString())).toEqual(feed)
    for (const path of [installer, name, name + '.blockmap', manifest]) {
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
