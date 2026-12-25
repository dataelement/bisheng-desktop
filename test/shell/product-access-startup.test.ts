import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

const source = readFileSync(new URL('../../src/main/shell/app.ts', import.meta.url), 'utf8')
const tree = ts.createSourceFile('app.ts', source, ts.ScriptTarget.Latest, true)
const main = tree.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'main')
if (!main?.body) throw new Error('Expected production main body')
const statements = main.body.statements

function deferred() {
  let resolve: () => void = () => { throw new Error('Deferred is not initialized') }
  let reject: (error: Error) => void = () => { throw new Error('Deferred is not initialized') }
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function containsCall(node: ts.Node, name: string): boolean {
  if (ts.isCallExpression(node) && node.expression.getText(tree) === name) return true
  let found = false
  ts.forEachChild(node, child => { if (containsCall(child, name)) found = true })
  return found
}

/** Run the contiguous production prefix; tailReached marks entry to later Host setup. */
async function harness(initialization?: Promise<void>, stage?: 'choice' | 'copy' | 'migration') {
  vi.resetModules()
  const product = await import('../../src/main/shell/product-runtime')
  const access = deferred()
  const entered = deferred()
  const initializing = deferred()
  const dataEntered = deferred()
  const data = deferred()
  const dispose = vi.fn(async () => {})
  const attachWindow = vi.fn()
  const waitForAccess = vi.fn((_signal?: AbortSignal) => { entered.resolve(); return access.promise })
  product.registerDesktopProduct(async () => {
    initializing.resolve()
    await initialization
    return { hostEnvironment: () => ({}), attachWindow, waitForAccess, dispose }
  })
  const emitter = new EventEmitter()
  let allowedQuits = 0
  const app = {
    on: emitter.on.bind(emitter),
    once: emitter.once.bind(emitter),
    removeListener: emitter.removeListener.bind(emitter),
    getPath: () => '/fixture/user-data', getVersion: () => '1',
    quit() {
      const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
      emitter.emit('before-quit', event)
      if (!event.defaultPrevented) allowedQuits++
    }
  }
  const offer = vi.fn(async (options: { choose(): Promise<unknown> }) => {
    if (stage === 'choice') { dataEntered.resolve(); await options.choose(); return 'cancelled' }
    if (stage === 'copy') { dataEntered.resolve(); await data.promise }
    return 'skipped'
  })
  const migrate = vi.fn(async () => {
    if (stage === 'migration') { dataEntered.resolve(); await data.promise }
  })
  const normalQuit = vi.fn()
  let completeHandoff = (): void => {}
  const tailReached = vi.fn()
  const window = { isDestroyed: vi.fn(() => false) }
  const start = statements.findIndex(statement => containsCall(statement, 'showSplash'))
  const end = statements.findIndex(statement => containsCall(statement, 'migrateWebProfile'))
  if (start < 0 || end < start) throw new Error('Expected splash through migration production prefix')
  const prefix = statements.slice(start, end + 2)
  if (!prefix.some(statement => containsCall(statement, 'prepareProductAccess'))) {
    throw new Error('Expected product access preparation before import and migration')
  }
  const supporting = statements.filter(statement => !prefix.includes(statement) && (
    (ts.isFunctionDeclaration(statement) && statement.name?.text === 'prepareProductAccess')
    || (ts.isVariableStatement(statement) && statement.declarationList.declarations.some(declaration => declaration.name.getText(tree) === 'productWindowAttached'))
  ))
  const handoff = statements.find(statement => statement.getText(tree) === "app.removeListener('before-quit', quitBeforeAccess)")
  if (!handoff) throw new Error('Expected startup-to-normal quit handoff')
  const selected = ['(async () => {', ...supporting.map(node => node.getText(tree)), ...prefix.map(node => node.getText(tree)), 'tailReached()', 'captureHandoff(() => {', "app.on('before-quit', normalQuit)", handoff.getText(tree), '});', '})()'].join('\n')
  const javascript = ts.transpileModule(selected, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText
  const running = runInNewContext(javascript, {
    ...product, app, AbortController, console, join,
    safeMode: false, dshHome: '/fixture/harness', window,
    mainWindow: undefined, shortcuts: undefined, quitting: false, splashPage: 'splash.html', importPage: 'import.html',
    adapter: { clientPlatform: 'mac' }, refreshApplicationMenu: vi.fn(),
    installDesktopShortcuts: () => ({ attach: vi.fn(), dispose: vi.fn() }),
    shouldStartDesktopProduct: () => true, readDesktopPackageMetadata: () => ({}),
    checkForUpdates: vi.fn(async () => {}), restartInSafeMode: vi.fn(),
    showMainWindow: vi.fn(), focusExistingInstance: () => {},
    presentUpdateCheck: vi.fn(async () => {}), presentAbout: vi.fn(async () => {}),
    desktopDialog: { dismiss: vi.fn(), restack: vi.fn() }, menuLocale: 'en',
    shell: { showItemInFolder: vi.fn() }, showSplash: vi.fn(async () => {}),
    defaultWebHome: () => '/fixture/web',
    askWebImport: vi.fn((_window, _page, _preview, _notice, signal: AbortSignal) => new Promise(resolve => {
      signal.addEventListener('abort', () => resolve(undefined), { once: true })
      if (signal.aborted) resolve(undefined)
    })),
    normalQuit, captureHandoff: (handoff: () => void) => { completeHandoff = handoff },
    offerWebHomeImport: offer, migrateWebProfile: migrate, tailReached
  }) as Promise<void>
  return { product, access, entered, initializing, dispose, attachWindow, waitForAccess, emitter, app, window, offer, migrate, tailReached, running, dataEntered, data, normalQuit, handoff: () => completeHandoff(), allowedQuits: () => allowedQuits }
}

it('keeps import, profile migration and later Host setup behind product login', async () => {
  const h = await harness()
  await h.entered.promise
  expect(h.attachWindow).toHaveBeenCalledOnce()
  expect(h.offer).not.toHaveBeenCalled()
  expect(h.migrate).not.toHaveBeenCalled()
  expect(h.tailReached).not.toHaveBeenCalled()
  h.access.resolve()
  await h.running
  expect(h.offer).toHaveBeenCalledOnce()
  expect(h.migrate).toHaveBeenCalledOnce()
  expect(h.tailReached).toHaveBeenCalledOnce()
  expect(h.offer.mock.invocationCallOrder[0]).toBeLessThan(h.migrate.mock.invocationCallOrder[0] ?? 0)
  expect(h.emitter.listenerCount('before-quit')).toBe(1)
  h.handoff()
  expect(h.emitter.listenerCount('before-quit')).toBe(1)
  h.app.quit()
  expect(h.normalQuit).toHaveBeenCalledOnce()
  expect(h.dispose).not.toHaveBeenCalled()
  await h.product.disposeDesktopProduct()
})

it('does not import or migrate after login fails', async () => {
  const h = await harness()
  const failed = expect(h.running).rejects.toThrow('login failed')
  await h.entered.promise
  h.access.reject(new Error('login failed'))
  await failed
  expect(h.offer).not.toHaveBeenCalled()
  expect(h.migrate).not.toHaveBeenCalled()
  expect(h.tailReached).not.toHaveBeenCalled()
  expect(h.emitter.listenerCount('before-quit')).toBe(0)
  await h.product.disposeDesktopProduct()
})

it('early quit aborts pending login and disposes product without entering import or Host setup', async () => {
  const h = await harness()
  const settled = h.running.then(() => undefined, () => undefined)
  await h.entered.promise
  const signal = h.waitForAccess.mock.calls[0]?.[0]
  expect(signal).toBeInstanceOf(AbortSignal)
  h.app.quit()
  await vi.waitFor(() => expect(h.allowedQuits()).toBe(1))
  await settled
  expect(signal?.aborted).toBe(true)
  expect(h.dispose).toHaveBeenCalledOnce()
  expect(h.offer).not.toHaveBeenCalled()
  expect(h.migrate).not.toHaveBeenCalled()
  expect(h.tailReached).not.toHaveBeenCalled()
  expect(h.emitter.listenerCount('before-quit')).toBe(0)
})

it('disposes late product initialization on early quit without attaching or importing', async () => {
  const initialization = deferred()
  const h = await harness(initialization.promise)
  const settled = h.running.then(() => undefined, () => undefined)
  await h.initializing.promise
  h.app.quit()
  h.app.quit()
  expect(h.allowedQuits()).toBe(0)
  await vi.waitFor(() => expect(h.allowedQuits()).toBe(1))
  await settled
  expect(h.dispose).not.toHaveBeenCalled()
  initialization.resolve()
  await vi.waitFor(() => expect(h.dispose).toHaveBeenCalledOnce())
  expect(h.attachWindow).not.toHaveBeenCalled()
  expect(h.waitForAccess).not.toHaveBeenCalled()
  expect(h.offer).not.toHaveBeenCalled()
  expect(h.migrate).not.toHaveBeenCalled()
  expect(h.tailReached).not.toHaveBeenCalled()
  expect(h.emitter.listenerCount('before-quit')).toBe(0)
})

it('exits while import choice is pending without migrating or reaching Host setup', async () => {
  const h = await harness(undefined, 'choice')
  await h.entered.promise
  h.access.resolve()
  await h.dataEntered.promise
  h.app.quit()
  await h.running
  await vi.waitFor(() => expect(h.allowedQuits()).toBe(1))
  expect(h.migrate).not.toHaveBeenCalled()
  expect(h.tailReached).not.toHaveBeenCalled()
  expect(h.dispose).toHaveBeenCalledOnce()
})

it.each(['copy', 'migration'] as const)('waits for active %s writes to finish before exiting and never starts Host', async stage => {
  const h = await harness(undefined, stage)
  await h.entered.promise
  h.access.resolve()
  await h.dataEntered.promise
  h.app.quit()
  await vi.waitFor(() => expect(h.dispose).toHaveBeenCalledOnce())
  expect(h.allowedQuits()).toBe(0)
  expect(h.tailReached).not.toHaveBeenCalled()
  h.data.resolve()
  await h.running
  await vi.waitFor(() => expect(h.allowedQuits()).toBe(1))
  if (stage === 'copy') expect(h.migrate).not.toHaveBeenCalled()
  expect(h.tailReached).not.toHaveBeenCalled()
})

it('cancels an import choice while its page load is still pending and never shows it later', async () => {
  const ask = tree.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'askWebImport')
  if (!ask) throw new Error('Expected production import choice function')
  const loaded = deferred()
  const window = Object.assign(new EventEmitter(), { show: vi.fn(), isDestroyed: () => false, webContents: {} })
  const signal = new AbortController()
  const removeHandler = vi.fn()
  const loadDesktopPage = vi.fn(() => loaded.promise.then(() => true))
  const code = ask.getText(tree) + ";askWebImport(window, 'import.html', {}, undefined, signal)"
  const javascript = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText
  const running = runInNewContext(javascript, {
    window, signal: signal.signal, app: { getLocale: () => 'en', getName: () => 'Fixture' },
    buildWebImportViewModel: () => ({}), nativeTheme: { shouldUseDarkColors: false },
    ipcMain: { removeHandler, handle: vi.fn() }, DESKTOP_IPC: { webImportAction: 'import' },
    loadDesktopPage, desktopFileUrl: () => 'file:///import.html'
  }) as Promise<undefined>
  expect(loadDesktopPage).toHaveBeenCalledOnce()
  signal.abort()
  await expect(running).resolves.toBeUndefined()
  expect(window.listenerCount('closed')).toBe(0)
  expect(removeHandler).toHaveBeenCalledTimes(2)
  loaded.resolve()
  await vi.waitFor(() => expect(loadDesktopPage).toHaveResolved())
  expect(window.show).not.toHaveBeenCalled()
})

it('does not attach a product to a window destroyed during initialization', async () => {
  const initialization = deferred()
  const h = await harness(initialization.promise)
  const failed = expect(h.running).rejects.toThrow('Desktop product window closed during startup')
  await h.initializing.promise
  h.window.isDestroyed.mockReturnValue(true)
  initialization.resolve()
  await failed
  expect(h.dispose).toHaveBeenCalledOnce()
  expect(h.attachWindow).not.toHaveBeenCalled()
  expect(h.offer).not.toHaveBeenCalled()
  expect(h.migrate).not.toHaveBeenCalled()
  expect(h.emitter.listenerCount('before-quit')).toBe(0)
})
