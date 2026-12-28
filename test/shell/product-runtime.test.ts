import type { BrowserWindow } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesktopProductRuntime, DesktopProductServices } from '../../src/main/shell/product-runtime'

const context = { userDataPath: '/temporary/desktop', dshHome: '/temporary/desktop/harness', safeMode: false, version: '1.0.0' }
// The manager only forwards window identity; these tests never call Electron APIs.
const window = {} as BrowserWindow
const services: DesktopProductServices = {
  checkForUpdates: async () => {},
  showAbout: async () => {},
  dismissDesktopDialog: () => {},
  restackDesktopDialog: () => {},
  setDesktopOverlayVisible: () => {},
  showLogs: async () => {},
  restartInSafeMode: () => {}
}

beforeEach(() => { vi.resetModules() })

function product() {
  return {
    hostEnvironment: vi.fn((): NodeJS.ProcessEnv => ({ PRODUCT_ENDPOINT: 'http://127.0.0.1:4000' })),
    attachWindow: vi.fn<DesktopProductRuntime['attachWindow']>(),
    dispose: vi.fn(async () => {})
  }
}

function deferred<T>() {
  let resolve = (_value: T): void => { throw new Error('Deferred is not ready') }
  let reject = (_error: unknown): void => { throw new Error('Deferred is not ready') }
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

const load = () => import('../../src/main/shell/product-runtime')

describe('desktop product lifecycle', () => {
  it('cancels a cooperative factory that only settles on its owned abort signal', async () => {
    const manager = await load()
    const entered = deferred<void>()
    let signal: AbortSignal | undefined
    manager.registerDesktopProduct(input => {
      signal = input.signal
      entered.resolve()
      return new Promise((_resolve, reject) => {
        input.signal?.addEventListener('abort', () => reject(input.signal?.reason), { once: true })
      })
    })
    const starting = manager.startDesktopProduct(context)
    const failed = expect(starting).rejects.toThrow('aborted')
    await entered.promise
    await manager.disposeDesktopProduct()
    await failed
    expect(signal?.aborted).toBe(true)
    expect(manager.readDesktopProductEnvironment()).toEqual({})
  })

  it('finishes shutdown even when a factory never settles', async () => {
    const manager = await load()
    const entered = deferred<void>()
    manager.registerDesktopProduct(() => { entered.resolve(); return new Promise(() => {}) })
    const starting = manager.startDesktopProduct(context)
    const failed = expect(starting).rejects.toThrow('aborted')
    await entered.promise
    await manager.disposeDesktopProduct()
    await failed
  })

  it('runs post-import preparation only when explicitly requested', async () => {
    const manager = await load()
    const prepareForHost = vi.fn(async () => {})
    manager.registerDesktopProduct(() => ({ ...product(), prepareForHost }))
    await manager.startDesktopProduct(context)
    expect(prepareForHost).not.toHaveBeenCalled()
    const abort = new AbortController()
    await manager.prepareDesktopProductForHost(abort.signal)
    expect(prepareForHost).toHaveBeenCalledExactlyOnceWith(abort.signal)
    abort.abort()
    await expect(manager.prepareDesktopProductForHost(abort.signal)).rejects.toThrow()
    expect(prepareForHost).toHaveBeenCalledOnce()
    await manager.disposeDesktopProduct()
  })

  it('aborts access preparation and removes its signal listener', async () => {
    const manager = await load()
    const access = deferred<void>()
    const waitForAccess = vi.fn(() => access.promise)
    manager.registerDesktopProduct(() => ({ ...product(), waitForAccess }))
    await manager.startDesktopProduct(context)
    const controller = new AbortController()
    const removed = vi.spyOn(controller.signal, 'removeEventListener')
    const waiting = manager.waitForDesktopProductAccess(controller.signal)
    expect(waitForAccess).toHaveBeenCalledExactlyOnceWith(controller.signal)
    const rejected = expect(waiting).rejects.toThrow('aborted')
    controller.abort()
    await rejected
    expect(removed).toHaveBeenCalledWith('abort', expect.any(Function))
    await expect(manager.waitForDesktopProductAccess(controller.signal)).rejects.toThrow()
    expect(waitForAccess).toHaveBeenCalledOnce()
    const allowed = new AbortController()
    const cleared = vi.spyOn(allowed.signal, 'removeEventListener')
    access.resolve()
    await manager.waitForDesktopProductAccess(allowed.signal)
    expect(waitForAccess).toHaveBeenLastCalledWith(allowed.signal)
    expect(cleared).toHaveBeenCalledWith('abort', expect.any(Function))
    await manager.disposeDesktopProduct()
  })

  it('allows access without registration or an optional access gate', async () => {
    const manager = await load()
    await expect(manager.waitForDesktopProductAccess()).resolves.toBeUndefined()
    manager.registerDesktopProduct(() => product())
    await manager.startDesktopProduct(context)
    await expect(manager.waitForDesktopProductAccess()).resolves.toBeUndefined()
    await manager.disposeDesktopProduct()
  })

  it('waits for product access after attachment and checks again on later launches', async () => {
    const manager = await load()
    const access = deferred<void>()
    const waitForAccess = vi.fn(() => access.promise)
    const instance = { ...product(), waitForAccess }
    manager.registerDesktopProduct(() => instance)
    await manager.startDesktopProduct(context)
    manager.attachDesktopProductWindow(window, services)
    let allowed = false
    const waiting = manager.waitForDesktopProductAccess().then(() => { allowed = true })
    await Promise.resolve()
    expect(allowed).toBe(false)
    expect(instance.attachWindow).toHaveBeenCalledOnce()
    expect(waitForAccess).toHaveBeenCalledOnce()
    access.resolve()
    await waiting
    expect(allowed).toBe(true)
    await manager.waitForDesktopProductAccess()
    expect(waitForAccess).toHaveBeenCalledTimes(2)
    await manager.disposeDesktopProduct()
  })

  it('preserves access rejection for the startup caller', async () => {
    const manager = await load()
    const failure = new Error('product access denied')
    manager.registerDesktopProduct(() => ({ ...product(), waitForAccess: async () => { throw failure } }))
    await manager.startDesktopProduct(context)
    await expect(manager.waitForDesktopProductAccess()).rejects.toBe(failure)
    await manager.disposeDesktopProduct()
  })

  it('cancels all pending access waits on shutdown without requiring the product gate to settle', async () => {
    const manager = await load()
    const access = deferred<void>()
    const waitForAccess = vi.fn(() => access.promise)
    manager.registerDesktopProduct(() => ({ ...product(), waitForAccess }))
    await manager.startDesktopProduct(context)
    const waiting = manager.waitForDesktopProductAccess()
    const second = manager.waitForDesktopProductAccess()
    const rejected = Promise.all([
      expect(waiting).rejects.toThrow('shutting down'),
      expect(second).rejects.toThrow('shutting down')
    ])
    await manager.disposeDesktopProduct()
    await rejected
    await expect(manager.waitForDesktopProductAccess()).rejects.toThrow('shutting down')
    expect(waitForAccess).toHaveBeenCalledTimes(2)
  })

  it('defaults to no behavior without registration', async () => {
    const manager = await load()
    expect(manager.readDesktopProductEnvironment()).toEqual({})
    manager.attachDesktopProductWindow(window, services)
    await manager.startDesktopProduct(context)
    expect(manager.readDesktopProductEnvironment()).toEqual({})
    await manager.disposeDesktopProduct()
    await manager.disposeDesktopProduct()
  })

  it('allows registration once and locks it before the first attempt finishes', async () => {
    const manager = await load()
    const instance = product()
    const pending = deferred<DesktopProductRuntime>()
    manager.registerDesktopProduct(() => pending.promise)
    expect(() => manager.registerDesktopProduct(() => instance)).toThrow('registered once')
    const starting = manager.startDesktopProduct(context)
    expect(() => manager.registerDesktopProduct(() => instance)).toThrow('before startup')
    pending.resolve(instance)
    await starting
    expect(() => manager.registerDesktopProduct(() => instance)).toThrow('before startup')
    await manager.disposeDesktopProduct()
  })

  it('locks out late registration even after an unconfigured start', async () => {
    const manager = await load()
    await manager.startDesktopProduct(context)
    expect(() => manager.registerDesktopProduct(() => product())).toThrow('before startup')
    await manager.disposeDesktopProduct()
  })

  it('deduplicates initialization and snapshots the first context', async () => {
    const manager = await load()
    const instance = product()
    const pending = deferred<DesktopProductRuntime>()
    const factory = vi.fn(() => pending.promise)
    manager.registerDesktopProduct(factory)
    const input = { ...context }
    const first = manager.startDesktopProduct(input)
    input.version = 'changed'
    const second = manager.startDesktopProduct({ ...context, safeMode: true })
    expect(second).toBe(first)
    expect(manager.readDesktopProductEnvironment()).toEqual({})
    manager.attachDesktopProductWindow(window, services)
    await Promise.resolve()
    expect(factory).toHaveBeenCalledExactlyOnceWith({ ...context, signal: expect.any(AbortSignal) })
    pending.resolve(instance)
    await first
    expect(instance.attachWindow).not.toHaveBeenCalled()
    expect(manager.startDesktopProduct(context)).toBe(first)
    expect(factory).toHaveBeenCalledTimes(1)
    manager.attachDesktopProductWindow(window, services)
    expect(instance.attachWindow).toHaveBeenCalledExactlyOnceWith(window, services)
    await manager.disposeDesktopProduct()
  })

  it.each(['throw', 'reject'])('retries a factory after a %s without replacing registration', async failure => {
    const manager = await load()
    const instance = product()
    const error = new Error('initialization failed')
    const factory = vi.fn((): DesktopProductRuntime | Promise<DesktopProductRuntime> => {
      if (factory.mock.calls.length === 1) {
        if (failure === 'throw') throw error
        return Promise.reject(error)
      }
      return instance
    })
    manager.registerDesktopProduct(factory)
    await expect(manager.startDesktopProduct(context)).rejects.toBe(error)
    expect(manager.readDesktopProductEnvironment()).toEqual({})
    manager.attachDesktopProductWindow(window, services)
    expect(instance.attachWindow).not.toHaveBeenCalled()
    expect(() => manager.registerDesktopProduct(() => instance)).toThrow('before startup')
    await manager.startDesktopProduct({ ...context, safeMode: true })
    expect(factory).toHaveBeenLastCalledWith({ ...context, safeMode: true, signal: expect.any(AbortSignal) })
    expect(factory).toHaveBeenCalledTimes(2)
    expect(manager.readDesktopProductEnvironment()).toEqual(instance.hostEnvironment())
    await manager.disposeDesktopProduct()
  })

  it('reads current environment on every Host launch and returns an isolated copy', async () => {
    const manager = await load()
    const instance = product()
    const environment: NodeJS.ProcessEnv = { PRODUCT_ENDPOINT: 'first', PRODUCT_TOKEN: 'private-fixture' }
    instance.hostEnvironment.mockImplementation(() => environment)
    const inherited = { ...process.env }
    manager.registerDesktopProduct(() => instance)
    await manager.startDesktopProduct(context)
    const first = manager.readDesktopProductEnvironment()
    first.PRODUCT_ENDPOINT = 'caller change'
    expect(environment.PRODUCT_ENDPOINT).toBe('first')
    environment.PRODUCT_ENDPOINT = 'second'
    expect(manager.readDesktopProductEnvironment()).toEqual({ PRODUCT_ENDPOINT: 'second', PRODUCT_TOKEN: 'private-fixture' })
    expect(instance.hostEnvironment).toHaveBeenCalledTimes(2)
    expect(process.env).toEqual(inherited)
    await manager.disposeDesktopProduct()
  })

  it('finishes shutdown before an uncooperative factory returns and disposes its late runtime', async () => {
    const manager = await load()
    const instance = product()
    const pending = deferred<DesktopProductRuntime>()
    const cleanup = deferred<void>()
    instance.dispose.mockImplementation(() => cleanup.promise)
    manager.registerDesktopProduct(() => pending.promise)
    const starting = manager.startDesktopProduct(context)
    const aborted = expect(starting).rejects.toThrow('aborted')
    await Promise.resolve()
    const stopping = manager.disposeDesktopProduct()
    expect(manager.disposeDesktopProduct()).toBe(stopping)
    await stopping
    await aborted
    pending.resolve(instance)
    await vi.waitFor(() => expect(instance.dispose).toHaveBeenCalledOnce())
    expect(manager.readDesktopProductEnvironment()).toEqual({})
    manager.attachDesktopProductWindow(window, services)
    expect(instance.attachWindow).not.toHaveBeenCalled()
    await expect(manager.startDesktopProduct(context)).rejects.toThrow('shutting down')
    cleanup.resolve()
    expect(instance.dispose).toHaveBeenCalledTimes(1)
    expect(instance.hostEnvironment).not.toHaveBeenCalled()
    expect(manager.readDesktopProductEnvironment()).toEqual({})
  })

  it('releases an already initialized instance exactly once and blocks use immediately', async () => {
    const manager = await load()
    const instance = product()
    manager.registerDesktopProduct(() => instance)
    await manager.startDesktopProduct(context)
    const stopping = manager.disposeDesktopProduct()
    expect(manager.readDesktopProductEnvironment()).toEqual({})
    manager.attachDesktopProductWindow(window, services)
    expect(instance.attachWindow).not.toHaveBeenCalled()
    await stopping
    await manager.disposeDesktopProduct()
    expect(instance.dispose).toHaveBeenCalledTimes(1)
  })

  it('finishes shutdown when an aborted factory later rejects without an unhandled rejection', async () => {
    const manager = await load()
    const pending = deferred<DesktopProductRuntime>()
    manager.registerDesktopProduct(() => pending.promise)
    const starting = manager.startDesktopProduct(context)
    const failed = expect(starting).rejects.toThrow('aborted')
    await Promise.resolve()
    const stopping = manager.disposeDesktopProduct()
    pending.reject(new Error('initialization failed'))
    await failed
    await stopping
    await expect(manager.startDesktopProduct(context)).rejects.toThrow('shutting down')
  })

  it('treats disposal before startup as terminal', async () => {
    const manager = await load()
    await manager.disposeDesktopProduct()
    expect(() => manager.registerDesktopProduct(() => product())).toThrow('before startup')
    await expect(manager.startDesktopProduct(context)).rejects.toThrow('shutting down')
  })

  it('propagates runtime errors without retaining a disposed instance', async () => {
    const manager = await load()
    const instance = product()
    const error = new Error('product failed')
    instance.hostEnvironment.mockImplementation(() => { throw error })
    instance.attachWindow.mockImplementation(() => { throw error })
    instance.dispose.mockRejectedValue(error)
    manager.registerDesktopProduct(() => instance)
    await manager.startDesktopProduct(context)
    expect(() => manager.readDesktopProductEnvironment()).toThrow(error)
    expect(() => manager.attachDesktopProductWindow(window, services)).toThrow(error)
    const stopping = manager.disposeDesktopProduct()
    await expect(stopping).rejects.toBe(error)
    expect(manager.disposeDesktopProduct()).toBe(stopping)
    expect(manager.readDesktopProductEnvironment()).toEqual({})
    manager.attachDesktopProductWindow(window, services)
    expect(instance.attachWindow).toHaveBeenCalledTimes(1)
    expect(instance.dispose).toHaveBeenCalledTimes(1)
  })
})

it('exposes the optional mobile product extension only during the runtime lifetime', async () => {
  const api = await import('../../src/main/shell/product-runtime')
  const extension = { authorizeRemote: () => false }
  api.registerDesktopProduct(() => ({ ...product(), mobileExtension: () => extension }))
  expect(api.readDesktopProductMobileExtension()).toBeUndefined()
  await api.startDesktopProduct(context)
  expect(api.readDesktopProductMobileExtension()).toBe(extension)
  await api.disposeDesktopProduct()
  expect(api.readDesktopProductMobileExtension()).toBeUndefined()
})
