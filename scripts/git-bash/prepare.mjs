/** Opt-in native preparation: execute only the SHA-256-verified official self-extractor. */
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, readFile, writeFile, rename, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { payloadFiles, verifyPayload } from './payload.cjs'

const project = resolve(import.meta.dirname, '../..')
export const lock = JSON.parse(await readFile(new URL('./lock.json', import.meta.url), 'utf8'))

export async function prepareGitBash({ root = project } = {}) {
  if (process.platform !== lock.platform || process.arch !== lock.arch) throw new Error('Git Bash preparation requires native win32/x64; do not bypass verify-target')
  const output = join(root, '.build', 'git-bash')
  try { verifyPayload(output, lock); return output } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const cache = join(root, '.build', 'git-bash-downloads')
  await mkdir(cache, { recursive: true })
  const archive = join(cache, lock.sha256 + '.exe')
  let bytes
  try { bytes = await readFile(archive) } catch (error) {
    if (error.code !== 'ENOENT') throw error
    const response = await fetch(lock.url, { signal: AbortSignal.timeout(180_000) })
    if (!response.ok) throw new Error('Git Bash download failed: HTTP ' + response.status)
    bytes = Buffer.from(await response.arrayBuffer())
  }
  if (createHash('sha256').update(bytes).digest('hex') !== lock.sha256) throw new Error('Git Bash archive checksum mismatch')
  const temporaryArchive = archive + '.' + process.pid + '.tmp'
  await writeFile(temporaryArchive, bytes)
  await rename(temporaryArchive, archive)
  const staging = await mkdtemp(join(root, '.build', '.git-bash-'))
  try {
    await promisify(execFile)(archive, ['-y', '-o' + staging], { windowsHide: true, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 })
    // PortableGit's self-extractor normally runs this itself. Refuse incomplete setup.
    try {
      await readFile(join(staging, 'post-install.bat'))
      throw new Error('PortableGit post-install did not complete; refusing to package an uninitialized runtime')
    } catch (error) { if (error.code !== 'ENOENT') throw error }
    const metadata = { schema: 1, version: lock.version, platform: lock.platform, arch: lock.arch, archiveSha256: lock.sha256, files: payloadFiles(staging) }
    await writeFile(join(staging, 'runtime.json'), JSON.stringify(metadata, null, 2) + '\n')
    verifyPayload(staging, lock)
    await rename(staging, output)
    return output
  } finally { await rm(staging, { recursive: true, force: true }) }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(await prepareGitBash())
