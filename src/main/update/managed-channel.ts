import { createReadStream } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { app, net } from 'electron'
import electronUpdater from 'electron-updater'
import { isPrereleaseVersion, isVersion } from '../desktop-service/service'
import { ScopedUpdateExecutor, PublicUpdateExecutor } from './http-executor'
import { releaseIdentity, targetDigest, updateProvider, type ManagedFeed, type UpdateSession } from './managed-update'
import { setUpdateHttpExecutor, type CancellationToken } from './upstream-api'
import { archiveFeedUrl, fetchAvailableReleases } from './version-catalog'
import { stableFeedUrl } from './update-config'

const { autoUpdater } = electronUpdater
// The standard feed uses HTTPS redirects to its public artifact host. Only
// credential-free public feeds may use the original updater transport.
function publicFeed(feed: ManagedFeed) {
  return feed.edition === undefined && feed.authorization === undefined
}

function publicIndexUrl(input: string) {
  const url = URL.parse(input)
  if (!url || url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid public update URL')
  return url.href
}

// Electron cancels a manual net.fetch redirect before it exposes the Location header.
// ClientRequest lets us validate each target synchronously before Chromium follows it.
async function publicIndex(input: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const request = net.request({ url: publicIndexUrl(input), redirect: 'manual', credentials: 'omit', cache: 'no-store' })
  let hops = 0
  let cancel: () => void
  const result = new Promise<Response>((resolve, reject) => {
    const fail = (error: unknown) => {
      reject(error)
      request.abort()
    }
    cancel = () => fail(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    request.once('error', reject)
    request.on('redirect', (status, _method, target) => {
      try {
        if (++hops > 10) throw new Error('Too many public update redirects')
        if (![301, 302, 303, 307, 308].includes(status)) throw new Error('Invalid public update redirect')
        publicIndexUrl(target)
        request.followRedirect()
      } catch (error) {
        fail(error)
      }
    })
    request.once('response', response => {
      response.once('error', reject)
      response.once('aborted', () => reject(new Error('Version index response aborted')))
      if (response.statusCode < 200 || response.statusCode >= 300) {
        return fail(new Error(`Version index request failed: ${response.statusCode}`))
      }
      const chunks: Buffer[] = []
      response.once('end', () => resolve(new Response(Buffer.concat(chunks))))
      response.on('data', chunk => chunks.push(chunk))
    })
    request.end()
  })
  return result.finally(() => signal.removeEventListener('abort', cancel))
}

function config(feed: ManagedFeed) {
  return { strategy: 'feed' as const, policyUrl: '', updatesBaseUrl: feed.root }
}

export function managedError(error: unknown): string {
  if (error instanceof Error) {
    if (['unconfigured', 'unmatched', 'signedOut', 'changed'].includes(error.message)) return error.message
    if ('code' in error && error.code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND') return 'unmatched'
  }
  return 'Desktop update service is unavailable'
}

/** A session or source change invalidates every in-flight operation and consent. */
export class ManagedChannel {
  private session?: UpdateSession
  private controller = new AbortController()
  private feed?: ManagedFeed
  private token?: CancellationToken
  private resolving?: Promise<ManagedFeed>
  private offer?: { id: string; archive?: string; sha512: string }
  private staged?: string
  private listing?: { id: string; versions: Set<string> }

  constructor(private reset: () => void) {}

  invalidate(): void {
    const controller = this.controller
    this.controller = new AbortController()
    this.session = updateProvider?.current()
    this.listing = undefined
    this.feed = undefined
    this.resolving = undefined
    this.offer = undefined
    this.staged = undefined
    this.token?.cancel()
    this.token = undefined
    controller.abort()
    this.reset()
  }

  get signal() { return this.controller.signal }

  get scope() {
    return createHash('sha256').update(JSON.stringify([this.session?.scope, this.feed?.root])).digest('hex')
  }

  async refresh(): Promise<ManagedFeed> {
    const session = updateProvider?.current()
    if (session !== this.session) this.invalidate()
    if (!session) throw new Error('signedOut')
    if (this.resolving) return this.resolving
    const signal = this.signal
    this.resolving = session.resolve(signal).then(policy => {
      signal.throwIfAborted()
      if (typeof policy === 'string') {
        if (this.feed) this.invalidate()
        throw new Error(policy)
      }
      if (this.feed && (this.feed.root !== policy.root || this.feed.edition !== policy.edition)) this.invalidate()
      this.feed = policy
      return policy
    }).finally(() => {
      if (!signal.aborted) this.resolving = undefined
    })
    return this.resolving
  }

  async listForSelection() {
    const feed = await this.refresh()
    const signal = this.signal
    const releases = await this.releases(feed)
    signal.throwIfAborted()
    const id = randomUUID()
    this.listing = { id, versions: new Set(releases.map(release => release.version)) }
    return releases.map(release => ({ ...release, selectionId: id }))
  }

  consumeSelection(id: unknown, version: unknown): AbortSignal {
    if (!this.listing || this.listing.id !== id || typeof version !== 'string' ||
      !this.listing.versions.has(version)) throw new Error('changed')
    this.listing = undefined
    return this.signal
  }

  async releases(feed: ManagedFeed) {
    if (this.feed !== feed) throw new Error('changed')
    const signal = this.signal
    const releases = await fetchAvailableReleases(app.getVersion(), (url, init) => {
      const requestSignal = init?.signal ? AbortSignal.any([signal, init.signal]) : signal
      if (publicFeed(feed)) return publicIndex(url, requestSignal)
      return net.fetch(url, {
        signal: requestSignal, redirect: 'error', credentials: 'omit', cache: 'no-store',
        headers: feed.authorization ? { authorization: feed.authorization } : {}
      })
    }, config(feed))
    signal.throwIfAborted()
    return releases
  }

  async inspect(feed: ManagedFeed, archive?: string, expected?: string) {
    const signal = this.signal
    if (feed !== this.feed) throw new Error('changed')
    const directory = archive ? archiveFeedUrl(archive, config(feed)) : stableFeedUrl(config(feed))
    const executor = publicFeed(feed)
      ? new PublicUpdateExecutor(undefined, (authInfo, callback) => autoUpdater.emit('login', authInfo, callback))
      : new ScopedUpdateExecutor(feed, signal)
    setUpdateHttpExecutor(autoUpdater, executor)
    autoUpdater.setFeedURL({ provider: 'generic', url: directory })
    autoUpdater.allowPrerelease = isPrereleaseVersion(archive ?? app.getVersion())
    autoUpdater.allowDowngrade = Boolean(archive)
    const result = await autoUpdater.checkForUpdates()
    signal.throwIfAborted()
    if (!result || !isVersion(result.updateInfo.version)) throw new Error('unmatched')
    const info = result.updateInfo
    // MacUpdater 6.8.9 prefers a native ARM ZIP under Rosetta if present.
    // A scoped feed is already bound to the architecture sent to the service.
    const arch = !feed.edition && process.platform === 'darwin' && app.runningUnderARM64Translation &&
      Array.isArray(info.files) && info.files.some(file => file.url.includes('arm64') && file.url.endsWith('.zip'))
      ? 'arm64' : process.arch
    const id = releaseIdentity(feed, directory, info, process.platform, arch)
    if ((archive && archive !== info.version) || (expected && (expected !== id || !result.isUpdateAvailable))) {
      throw new Error('changed')
    }
    if (!result.isUpdateAvailable) return
    this.offer = { id, archive, sha512: targetDigest(info, process.platform, arch) }
    this.token = result.cancellationToken
    return info
  }

  async verify() {
    const offer = this.offer
    if (!offer) throw new Error('changed')
    const feed = await this.refresh()
    if (offer !== this.offer) throw new Error('changed')
    await this.inspect(feed, offer.archive, offer.id)
  }

  private async verifyFile(signal: AbortSignal) {
    const file = this.staged
    if (!file || !this.offer) throw new Error('changed')
    const hash = createHash('sha512')
    for await (const chunk of createReadStream(file, { signal })) hash.update(chunk)
    signal.throwIfAborted()
    if (hash.digest('base64') !== this.offer.sha512) {
      this.staged = undefined
      await unlink(file)
      throw new Error('changed')
    }
  }

  async verifyInstall() {
    const signal = this.signal
    await this.verify()
    signal.throwIfAborted()
    // A pending feed request can outlive the staged file. Check the bytes last.
    await this.verifyFile(signal)
    signal.throwIfAborted()
  }

  async download() {
    const signal = this.signal
    await this.verify()
    signal.throwIfAborted()
    this.staged = undefined
    const staged = (event: { downloadedFile: string }) => {
      if (!signal.aborted) this.staged = event.downloadedFile
    }
    autoUpdater.once('update-downloaded', staged)
    try {
      await autoUpdater.downloadUpdate(this.token)
      signal.throwIfAborted()
      await this.verifyFile(signal)
    } finally {
      autoUpdater.removeListener('update-downloaded', staged)
    }
  }
}
