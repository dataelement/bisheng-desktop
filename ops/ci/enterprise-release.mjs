// Executed on the macOS signing runners only, after native signing and blockmap creation.
import { execFileSync } from 'node:child_process'
import { createHash, createPrivateKey, sign } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { parse, stringify } from 'yaml'

const [directory, platform, arch] = process.argv.slice(2)
const edition = process.env.BISHENG_UPDATE_EDITION
const version = process.env.RELEASE_VERSION
const mac = platform === 'macos'
if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(edition ?? '') ||
    !/^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$/.test(version ?? '') ||
    !(mac ? ['x64', 'arm64'].includes(arch) : platform === 'windows' && arch === 'x64')) {
  throw new Error('Invalid release identity')
}
const key = createPrivateKey(process.env.BISHENG_UPDATE_SIGNING_KEY ?? '')
delete process.env.BISHENG_UPDATE_SIGNING_KEY
if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected Ed25519 key')
const installer = mac ? 'bisheng-mac-' + arch + '.dmg' : 'bisheng-windows-x64-setup.exe'
const upgrade = mac ? 'bisheng-mac-' + arch + '.zip' : installer
const manifest = mac ? 'latest-mac.yml' : 'latest.yml'
const original = mac ? 'latest-mac-' + arch + '.yml' : manifest
const metadata = parse(await readFile(join(directory, original), 'utf8'))
const work = await mkdtemp(join(tmpdir(), 'enterprise-release-'))
try {
  const payload = [...new Set([installer, upgrade, upgrade + '.blockmap'])].map(name => resolve(directory, name))
  const sha512 = {}
  for (const file of payload) {
    const info = await lstat(file)
    if (!info.isFile() || !info.size) throw new Error('Missing release file: ' + file)
    const digest = createHash('sha512')
    for await (const bytes of createReadStream(file)) digest.update(bytes)
    sha512[basename(file)] = digest.digest('base64')
  }
  const entry = metadata.files?.find(item => item.url === upgrade)
  if (metadata.version !== version || entry?.sha512 !== sha512[upgrade] ||
      entry.size !== (await lstat(join(directory, upgrade))).size ||
      metadata.path !== upgrade || metadata.sha512 !== entry.sha512) {
    throw new Error('Signed upgrade file does not match the expected target and update manifest')
  }
  // DMG may be notarized after builder wrote the original manifest. Its final
  // digest is covered separately. Only the ZIP is an in-app macOS update.
  const feed = stringify({
    version, path: upgrade, sha512: entry.sha512, files: [entry],
    releaseNotes: metadata.dshPopupNotes?.zh || metadata.releaseNotes || ''
  })
  sha512[manifest] = createHash('sha512').update(feed).digest('base64')
  const identity = Buffer.from(JSON.stringify({ edition, platform, arch, version, sha512 }))
  await writeFile(join(work, manifest), feed)
  await writeFile(join(work, 'release.json'), identity)
  await writeFile(join(work, 'release.sig'), sign(null, identity, key))
  const output = resolve('enterprise-delivery', [edition, version, platform, arch].join('-') + '.zip')
  await mkdir('enterprise-delivery', { recursive: true })
  await rm(output, { force: true })
  execFileSync('zip', ['-q', '-j', '-0', output, ...payload, manifest, 'release.json', 'release.sig'], { cwd: work })
  if ((await lstat(output)).size > 4 * 1024 ** 3) throw new Error('Delivery exceeds 4 GiB')
  execFileSync('unzip', ['-tq', output])
  console.log('Verified enterprise delivery:', output)
} finally {
  await rm(work, { recursive: true, force: true })
}
