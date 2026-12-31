// Main-process product slot. Register before the shell loads, even when signed out.
export interface ManagedFeed {
  root: string
  auto: boolean
  edition?: string
  authorization?: string
}
export type ManagedPolicy = ManagedFeed | 'unconfigured' | 'unmatched'
export interface UpdateSession {
  scope: string
  resolve(signal: AbortSignal): Promise<ManagedPolicy>
}
export interface UpdateProvider {
  current(): UpdateSession | undefined
  subscribe(listener: () => void): () => void
}

export let updateProvider: UpdateProvider | undefined

export function registerUpdateProvider(provider: UpdateProvider): void {
  if (updateProvider) throw new Error('Update provider already registered')
  updateProvider = provider
}

export function withinFeed(root: string, url: URL): boolean {
  const base = new URL(root)
  return base.protocol === 'https:' && base.pathname.endsWith('/') &&
    url.origin === base.origin && !url.username && !url.password &&
    url.pathname.startsWith(base.pathname) && !/%(?:2e|2f|5c|25)/i.test(url.pathname)
}

export interface ManagedRelease {
  version: string
  files: { url: string; sha512: string; size?: number }[]
  edition?: unknown
  packages?: unknown
}

// Bind consent to the files that can actually be selected by the native updater.
export function releaseIdentity(feed: ManagedFeed, directory: string, info: ManagedRelease,
  platform = process.platform, arch = process.arch): string {
  if ((feed.edition && info.edition !== feed.edition) || info.packages || !Array.isArray(info.files)) {
    throw new Error('unmatched')
  }
  if (feed.edition && info.files.length !== 1) throw new Error('unmatched')
  const files = info.files.map(file => {
    const url = new URL(file.url, directory)
    if (!withinFeed(feed.root, url) || !/^[a-zA-Z0-9+/]{86}==$/.test(file.sha512) ||
      (feed.edition && !url.pathname.startsWith(new URL('archive/' + info.version + '/', feed.root).pathname))) {
      throw new Error('unmatched')
    }
    return [url.href, file.sha512, file.size]
  })
  const digest = targetDigest(info, platform, arch)
  return JSON.stringify([feed.root, feed.edition, info.version, files, digest])
}

export function targetDigest(info: ManagedRelease, platform = process.platform, arch = process.arch): string {
  const extension = platform === 'darwin' ? '.zip' : '.exe'
  const matches = info.files.filter(file => file.url.endsWith(extension) &&
    (platform !== 'darwin' || (file.url.includes('arm64') ? arch === 'arm64' : arch === 'x64')))
  if (matches.length !== 1 || !matches[0]) throw new Error('unmatched')
  return matches[0].sha512
}
