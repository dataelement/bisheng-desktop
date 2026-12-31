import type { MobileProductExtension } from '../mobile/product-extension'
import type { BrowserWindow } from 'electron'

export interface DesktopProductContext {
  userDataPath: string
  dshHome: string
  safeMode: boolean
  version: string
  /** Product lifetime cancellation, including initialization before a runtime exists. */
  signal?: AbortSignal
}

export interface DesktopProductServices {
  checkForUpdates(): Promise<void>
  showAbout(): Promise<void>
  dismissDesktopDialog(): void
  restackDesktopDialog(): void
  setDesktopOverlayVisible(visible: boolean): void
  showLogs(): Promise<void>
  restartInSafeMode(): void
}

export interface DesktopProductRuntime {
  mobileExtension?(): MobileProductExtension

  /** Called before every Host launch; return only this product's environment overrides. */
  hostEnvironment(): NodeJS.ProcessEnv
  attachWindow(window: BrowserWindow, services: DesktopProductServices): void
  /** Called after window attachment and before every Host launch. */
  waitForAccess?(signal?: AbortSignal): Promise<void>
  /** Called after import/profile preparation and before Host creation. */
  prepareForHost?(signal?: AbortSignal): Promise<void>
  dispose(): Promise<void>
}

/** A rejected/aborted factory must release partial resources; late returned runtimes are disposed by the manager. */
export type DesktopProductFactory = (context: DesktopProductContext) => DesktopProductRuntime | Promise<DesktopProductRuntime>

let factory: DesktopProductFactory | undefined
let started = false
let closing = false
let runtime: DesktopProductRuntime | undefined
let starting: Promise<void> | undefined
let stopping: Promise<void> | undefined
let initializationAbort: AbortController | undefined
const pendingAccess = new Set<(error: Error) => void>()

export function isDesktopProductRegistered(): boolean {
  return factory !== undefined
}

/** Register once, before the first start attempt (including an unconfigured start). */
export function registerDesktopProduct(productFactory: DesktopProductFactory): void {
  if (factory || started || closing) {
    throw new Error('Desktop product must be registered once before startup')
  }
  factory = productFactory
}

/**
 * Concurrent calls and later Host restarts share one initialization. A failed
 * attempt may be retried with the registered factory and a new context.
 * Await this before launching Host or attaching a window. During shutdown this
 * may resolve without publishing a usable runtime; shutdown owns its disposal.
 */
export function startDesktopProduct(context: DesktopProductContext): Promise<void> {
  if (closing) return Promise.reject(new Error('Desktop product is shutting down'))
  started = true
  if (starting) return starting
  const cancellation = new AbortController()
  initializationAbort = cancellation
  const signal = context.signal ? AbortSignal.any([context.signal, cancellation.signal]) : cancellation.signal
  const snapshot = { ...context, signal }
  let onAbort = (): void => {}
  const cancelled = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new Error('Desktop product initialization was aborted', { cause: signal.reason }))
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
  })
  const initialized = Promise.resolve().then(() => {
    signal.throwIfAborted()
    return factory?.(snapshot)
  }).then(async product => {
    if (closing || signal.aborted) {
      // An uncooperative factory may finish after shutdown; never expose its runtime.
      try { await product?.dispose() }
      catch (error) { console.error('desktop product: late initialization cleanup failed', error) }
      signal.throwIfAborted()
      return
    }
    runtime = product
  })
  const pending = Promise.race([initialized, cancelled]).catch((error: unknown) => {
    if (starting === pending) starting = undefined
    throw error
  }).finally(() => { signal.removeEventListener('abort', onAbort) })
  starting = pending
  return starting
}

/** Read fresh overrides for each Host launch without changing process.env. */
export function readDesktopProductEnvironment(): NodeJS.ProcessEnv {
  return closing || !runtime ? {} : { ...runtime.hostEnvironment() }
}

/** Unready or closing products are skipped; calls are not queued for later. */
export function attachDesktopProductWindow(window: BrowserWindow, services: DesktopProductServices): void {
  if (!closing) runtime?.attachWindow(window, services)
}

/** Optional product access gate; failures remain startup failures for the caller. */
export async function waitForDesktopProductAccess(signal?: AbortSignal): Promise<void> {
  if (closing) throw new Error('Desktop product is shutting down')
  signal?.throwIfAborted()
  const product = runtime
  let cancel: (error: Error) => void = () => {}
  const cancelled = new Promise<never>((_resolve, reject) => { cancel = reject })
  const abort = () => { cancel(new Error('Desktop product access was aborted', { cause: signal?.reason })) }
  pendingAccess.add(cancel)
  signal?.addEventListener('abort', abort, { once: true })
  try {
    await Promise.race([product?.waitForAccess?.(signal), cancelled])
  } finally {
    pendingAccess.delete(cancel)
    signal?.removeEventListener('abort', abort)
  }
  if (closing) throw new Error('Desktop product is shutting down')
  signal?.throwIfAborted()
}

/**
 * Terminal, idempotent shutdown: cancel initialization and release the current
 * runtime once. Uncooperative factories cannot block exit; late results are isolated.
 */
export function disposeDesktopProduct(): Promise<void> {
  if (stopping) return stopping
  closing = true
  initializationAbort?.abort()
  for (const cancel of pendingAccess) cancel(new Error('Desktop product is shutting down'))
  pendingAccess.clear()
  stopping = Promise.resolve().then(async () => {
    // Await the cancellable attempt, not an uncooperative factory. Late results
    // own their cleanup and are never published.
    await starting?.then(() => undefined, () => undefined)
    const product = runtime
    runtime = undefined
    await product?.dispose()
  })
  return stopping
}

export async function prepareDesktopProductForHost(signal?: AbortSignal): Promise<void> {
  if (closing) throw new Error('Desktop product is shutting down')
  signal?.throwIfAborted()
  await runtime?.prepareForHost?.(signal)
  if (closing) throw new Error('Desktop product is shutting down')
  signal?.throwIfAborted()
}

/** Products configure only the main-process extension; transport authentication stays in the bridge. */
export function readDesktopProductMobileExtension(): MobileProductExtension | undefined {
  return closing ? undefined : runtime?.mobileExtension?.()
}
