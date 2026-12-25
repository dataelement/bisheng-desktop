import { withinFeed, type ManagedFeed } from './managed-update'
import type { ClientRequest, IncomingMessage } from 'electron'
import type { EventEmitter } from 'node:events'
import type { RequestOptions } from 'node:http'
import { ElectronHttpExecutor, type CancellationToken, type DownloadCallOptions } from './upstream-api'

export const UPDATE_HTTP_IDLE_TIMEOUT_MS = 60_000

/** Bound silence before headers and between chunks; a progressing download has no total deadline. */
export class UpdateHttpExecutor extends ElectronHttpExecutor {
  private downloadCancellation: CancellationToken | undefined

  override doDownload(options: RequestOptions, call: DownloadCallOptions, redirects: number): void {
    // 9.7.0 doDownload does not wire its onCancel callback to the native request.
    const previous = this.downloadCancellation
    this.downloadCancellation = call.options.cancellationToken
    try { super.doDownload(options, call, redirects) }
    finally { this.downloadCancellation = previous }
  }

  constructor(
    private readonly idleTimeoutMs = UPDATE_HTTP_IDLE_TIMEOUT_MS,
    proxyLogin?: ConstructorParameters<typeof ElectronHttpExecutor>[0]
  ) {
    super(proxyLogin)
    if (!Number.isSafeInteger(idleTimeoutMs) || idleTimeoutMs < 1000 || idleTimeoutMs > 2_147_483_647) {
      throw new Error('Update HTTP idle timeout must be an integer from 1000 through 2147483647')
    }
  }

  override addErrorAndTimeoutHandlers(request: ClientRequest, reject: (error: Error) => void): void {
    // Do not install the upstream Node socket timer: Electron uses Chromium ClientRequest.
    // Electron emits response close, although its IncomingMessage overloads omit that event.
    let response: EventEmitter | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const cancellation = this.downloadCancellation
    const cancel = (): void => { stop(); request.abort() }
    const stop = (): void => {
      stopped = true
      cancellation?.off('cancel', cancel)
      clearTimeout(timer)
      request.off('response', onResponse)
      request.off('abort', stop)
      request.off('error', onError)
      response?.off('data', refresh)
      response?.off('end', stop)
      response?.off('error', onError)
      response?.off('aborted', onAborted)
      response?.off('close', onClose)
    }
    const onError = (error: Error): void => { stop(); reject(error) }
    const onAborted = (): void => onError(new Error('Update response aborted by the server'))
    const onClose = (): void => {
      if (!stopped) onError(new Error('Update response closed before completion'))
    }
    const refresh = (): void => {
      if (stopped) return
      clearTimeout(timer)
      timer = setTimeout(() => {
        stop()
        reject(Object.assign(new Error('Update connection idle timeout'), { code: 'ETIMEDOUT' }))
        request.abort()
      }, this.idleTimeoutMs)
    }
    const onResponse = (incoming: IncomingMessage): void => {
      response = incoming
      response.on('data', refresh)
      response.once('end', stop)
      response.once('error', onError)
      response.once('aborted', onAborted)
      response.once('close', onClose)
      refresh()
    }
    cancellation?.once('cancel', cancel)
    request.once('response', onResponse)
    request.once('abort', stop)
    request.once('error', onError)
    // Electron 44 emits writable request close after finish, before response headers.
    // The response close/end events own cleanup; request close must not disarm the deadline.
    refresh()
  }
}

// Keep the packaged updater's CDN support, but never follow a downgrade. The
// locked updater can reset redirectCount between hops, so bound each chain here.
export class PublicUpdateExecutor extends UpdateHttpExecutor {
  private readonly hops = new WeakMap<RequestOptions, number>()

  override createRequest(options: RequestOptions, callback: (response: IncomingMessage) => void): ClientRequest {
    if (options.protocol !== 'https:' || options.auth) throw new Error('Invalid public update URL')
    return super.createRequest({ ...options, redirect: 'manual', useSessionCookies: false }, callback)
  }

  protected override addRedirectHandlers(request: ClientRequest, options: RequestOptions, reject: (error: Error) => void,
    count: number, handler: (options: RequestOptions) => void): void {
    const hop = this.hops.get(options) ?? count
    super.addRedirectHandlers(request, options, reject, hop, next => {
      if (next.protocol !== 'https:' || next.auth || hop >= this.maxRedirects) {
        return reject(new Error('Invalid public update redirect'))
      }
      this.hops.set(next, hop + 1)
      handler(next)
    })
  }
}

/** Pin even requests created internally by the updater, including retries and blockmaps. */
export class ScopedUpdateExecutor extends UpdateHttpExecutor {
  constructor(private readonly feed: ManagedFeed, private readonly signal: AbortSignal) {
    super()
  }

  override createRequest(options: RequestOptions, callback: (response: IncomingMessage) => void): ClientRequest {
    this.signal.throwIfAborted()
    const base = new URL(this.feed.root)
    const url = new URL(options.path ?? '/', base)
    if (options.hostname !== base.hostname || String(options.port ?? '') !== base.port ||
      options.protocol !== 'https:' || !withinFeed(this.feed.root, url)) throw new Error('unmatched')
    const headers = { ...options.headers, ...(this.feed.authorization ? { Authorization: this.feed.authorization } : {}) }
    const request = super.createRequest({ ...options, headers, redirect: 'error', useSessionCookies: false }, callback)
    const abort = () => {
      request.emit('error', new Error('Cancelled update'))
      request.abort()
    }
    this.signal.addEventListener('abort', abort, { once: true })
    const clear = () => this.signal.removeEventListener('abort', abort)
    request.once('error', clear)
    request.once('abort', clear)
    // A truncated stream may only emit close. Release the scope listener
    // before a later account switch can surface a second request error.
    request.once('response', (response: EventEmitter) => {
      response.once('close', clear)
      response.once('end', clear)
      response.once('error', clear)
      response.once('aborted', clear)
    })
    return request
  }

  protected override addRedirectHandlers(request: ClientRequest, _options: RequestOptions, reject: (error: Error) => void): void {
    request.on('redirect', () => {
      request.abort()
      reject(new Error('Redirect forbidden'))
    })
  }
}
