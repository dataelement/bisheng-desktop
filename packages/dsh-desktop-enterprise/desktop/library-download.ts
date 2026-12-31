import { createHash, randomUUID } from 'node:crypto'
import { open, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { resolveEnterpriseEndpoint } from './enterprise-request'
import { createEnterpriseFetch, type EnterpriseFetch } from './platform-fetch'

type Download = { work?: true, url: string, filename: string, size?: number | null, sha256?: string }
type Options = {
  base: string
  check: () => void
  signal: AbortSignal
  fetchImpl: EnterpriseFetch
  pick: (name: string) => Promise<string | undefined>
  allowInsecureLoopback: boolean
  allowInsecurePrivateHttp?: boolean
}

function invalid(status = 502): never {
  throw Object.assign(new Error('Library download unavailable.'), { status })
}

// The platform returns a signed /object/{bucket}/{key} path. Neither this
// capability nor the destination selected in the native dialog crosses IPC.
export async function saveLibraryFile(item: Download, options: Options) {
  const { check, signal } = options
  const { base, endpoint } = await resolveEnterpriseEndpoint(options.base, item.url,
    options.allowInsecureLoopback, options.allowInsecurePrivateHttp)
  if (!endpoint.href.startsWith(base.replace(/\/+$/u, '') + '/object/') || endpoint.hash ||
      !endpoint.searchParams.get('X-Amz-Signature')) invalid()
  const unsafeDots = item.work ? /^[. ]{2,}|[. ]+$/gu : /^[. ]+|[. ]+$/gu
  const name = item.filename.replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, '_').trim().replace(unsafeDots, '')
  check()
  const destination = await options.pick(name || 'download')
  check()
  if (!destination) return { ok: false, cancelled: true }

  // No platform cookie is needed on the signed GET. Reject redirects and
  // leave an existing destination untouched if the transfer is interrupted.
  const response = await createEnterpriseFetch(options.fetchImpl)(endpoint.href, {
    credentials: 'omit', cache: 'no-store', signal
  })
  const reader = response.body?.getReader()
  const temporary = join(dirname(destination), '.library-' + randomUUID() + '.part')
  let staged = false
  try {
    check()
    if (!reader || response.status !== 200) invalid(response.status === 404 ? 404 : 502)
    const output = await open(temporary, 'wx', 0o600)
    staged = true
    try {
      const hash = item.sha256 ? createHash('sha256') : undefined
      let received = 0
      for (;;) {
        const chunk = await reader.read()
        check()
        if (chunk.done) break
        received += chunk.value.byteLength
        if (item.size != null && received > item.size) invalid()
        hash?.update(chunk.value)
        await output.writeFile(chunk.value)
      }
      if (item.size != null && received !== item.size) invalid()
      if (hash && hash.digest('hex') !== item.sha256) invalid()
    } finally {
      await output.close()
    }
    check()
    await rename(temporary, destination)
    staged = false
    return { ok: true }
  } finally {
    await reader?.cancel().catch(() => undefined)
    if (staged) await rm(temporary, { force: true })
  }
}
