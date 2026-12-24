import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'
import { DesktopQuitConfirmation } from '../../src/main/shell/quit-confirmation'
import { runQuitSteps } from '../../src/main/shell/quit-steps'

const source = readFileSync(new URL('../../src/main/shell/app.ts', import.meta.url), 'utf8')
const tree = ts.createSourceFile('app.ts', source, ts.ScriptTarget.Latest, true)

function selectNode(predicate: (node: ts.Node) => boolean): ts.Node {
  const matches: ts.Node[] = []
  const visit = (node: ts.Node): void => {
    if (predicate(node)) matches.push(node)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  const node = matches[0]
  if (matches.length !== 1 || node === undefined) throw new Error('Expected one production quit node, got ' + matches.length)
  return node
}

function declaration(name: string): string {
  const node = selectNode(node => ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name)
  if (!ts.isVariableDeclaration(node) || !ts.isVariableDeclarationList(node.parent)) throw new Error('Expected variable declaration')
  return (node.parent.flags & ts.NodeFlags.Const ? 'const ' : 'let ') + node.getText(tree)
}

function call(name: string, event?: string, callback?: (node: ts.Node) => boolean): string {
  return selectNode(node => {
    if (!ts.isCallExpression(node)) return false
    if (event === undefined) return ts.isIdentifier(node.expression) && node.expression.text === name
    return ts.isPropertyAccessExpression(node.expression) && node.expression.getText(tree) === name
      && node.arguments[0] !== undefined && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === event
      && (callback === undefined || (node.arguments[1] !== undefined && callback(node.arguments[1])))
  }).getText(tree)
}

function deferred<T>() {
  let resolve: (value: T) => void = () => { throw new Error('Deferred is not initialized') }
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

interface UpdateCallbacks {
  prepareToInstall(): Promise<void>
  installFailed(): Promise<void>
}

interface QuitControls {
  systemShutdown(): void
  state(): { quitting: boolean; complete: boolean; installing: boolean }
}

/** Execute the production callbacks rather than a second implementation of their event sequencing. */
function harness() {
  const emitter = new EventEmitter()
  let allowedQuits = 0
  const app = {
    getVersion: () => '1.7.0',
    on: emitter.on.bind(emitter),
    quit() {
      const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
      emitter.emit('before-quit', event)
      if (!event.defaultPrevented) allowedQuits++
      return event.defaultPrevented
    }
  }
  const cleanup = deferred<void>()
  const dialogs: ReturnType<typeof deferred<{ response: number }>>[] = []
  const inspect = vi.fn(async () => ({ activeTasks: true, scheduledTasks: false }))
  const close = vi.fn(() => cleanup.promise)
  const stop = vi.fn(async () => {})
  const restartDesktop = vi.fn(async () => true)
  const markCleanExit = vi.fn()
  const flush = vi.fn()
  let update: UpdateCallbacks | undefined
  const selected = [
    ...['quitting', 'skipQuitConfirmation', 'sessionEnding', 'createQuitConfirmation', 'quitConfirmation', 'quitCleanupComplete', 'installingUpdate', 'finishQuit'].map(declaration),
    // Startup owns a separate named handler until normal task confirmation takes over.
    // Execute the production inline callback here; keep all normal quit assertions intact.
    call('app.on', 'before-quit', ts.isArrowFunction),
    call('startUpdateManager'),
    '({ systemShutdown() { sessionEnding = true }, state() { return { quitting, complete: quitCleanupComplete, installing: installingUpdate } } })'
  ].join('\n;\n')
  const javascript = ts.transpileModule(selected, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText
  // The VM runs trusted repository code; its only native collaborators are these explicitly scoped test doubles.
  const controls = runInNewContext(javascript, {
    app, restartDesktop, DesktopQuitConfirmation, runQuitSteps, console, setTimeout, clearTimeout,
    menuLocale: 'en', desktopHost: { inspectQuit: inspect }, backend: { state: { phase: 'ready' }, close, stop },
    window: { isDestroyed: () => false }, showMainWindow: vi.fn(),
    dialog: { showMessageBox: (...args: { type?: string }[]) => {
      if (args.some(arg => arg.type === 'error')) return Promise.resolve({ response: 0 })
      const pending = deferred<{ response: number }>()
      dialogs.push(pending)
      return pending.promise
    } },
    crashUpload: { markCleanExit }, windowsTray: undefined, stability: { dispose: flush },
    desktopStorage: { flushSync: flush }, windowState: { flushSync: flush },
    disposeFileDrag: vi.fn(async () => {}), stopOperationReports: vi.fn(async () => {}),
    operationJournal: { drain: vi.fn(async () => {}) }, mobileBridge: undefined,
    disposeDesktopProduct: vi.fn(async () => {}),
    startUpdateManager: (callbacks: UpdateCallbacks) => { update = callbacks },
    hostReady: true, safeMode: false, appBundlePathFromExecutable: () => undefined,
    process: { execPath: '/fixture/electron' }, desktopDailyText: () => 'Installation failed', updateText: () => 'OK'
  }) as QuitControls
  if (update === undefined) throw new Error('Production update callbacks were not installed')
  return { app, restartDesktop, controls, dialogs, inspect, close, stop, cleanup, update, markCleanExit, flush, allowedQuits: () => allowedQuits }
}

it('cancels without cleanup, merges confirmation and blocks repeated quit until production cleanup finishes', async () => {
  const h = harness()
  expect(h.app.quit()).toBe(true)
  expect(h.app.quit()).toBe(true)
  await vi.waitFor(() => expect(h.dialogs).toHaveLength(1))
  h.dialogs[0]?.resolve({ response: 1 })
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(h.close).not.toHaveBeenCalled()
  expect(h.markCleanExit).not.toHaveBeenCalled()
  expect(h.flush).not.toHaveBeenCalled()
  expect(h.inspect).toHaveBeenCalledOnce()
  expect(h.app.quit()).toBe(true)
  await vi.waitFor(() => expect(h.dialogs).toHaveLength(2))
  h.dialogs[1]?.resolve({ response: 0 })
  await vi.waitFor(() => expect(h.close).toHaveBeenCalledOnce())
  expect(h.app.quit()).toBe(true)
  expect(h.app.quit()).toBe(true)
  expect(h.allowedQuits()).toBe(0)
  expect(h.controls.state()).toMatchObject({ quitting: true, complete: false })
  h.cleanup.resolve()
  await vi.waitFor(() => expect(h.allowedQuits()).toBe(1))
  expect(h.close).toHaveBeenCalledOnce()
  expect(h.controls.state().complete).toBe(true)
})

it('system shutdown bypasses an open confirmation and discards its late approval', async () => {
  const h = harness()
  h.app.quit()
  await vi.waitFor(() => expect(h.dialogs).toHaveLength(1))
  h.controls.systemShutdown()
  expect(h.app.quit()).toBe(true)
  await vi.waitFor(() => expect(h.close).toHaveBeenCalledOnce())
  h.dialogs[0]?.resolve({ response: 0 })
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(h.close).toHaveBeenCalledOnce()
  expect(h.allowedQuits()).toBe(0)
  h.cleanup.resolve()
  await vi.waitFor(() => expect(h.allowedQuits()).toBe(1))
})

it('blocks repeated quit while installation waits for Host stop and permits only the completed handoff', async () => {
  const h = harness()
  const stopped = deferred<void>()
  h.stop.mockImplementationOnce(() => stopped.promise)
  const preparation = h.update.prepareToInstall()
  expect(h.stop).toHaveBeenCalledOnce()
  expect(h.controls.state()).toMatchObject({ quitting: true, installing: false, complete: false })
  expect(h.app.quit()).toBe(true)
  expect(h.app.quit()).toBe(true)
  expect(h.allowedQuits()).toBe(0)
  expect(h.dialogs).toHaveLength(0)
  expect(h.close).not.toHaveBeenCalled()
  stopped.resolve()
  await preparation
  expect(h.controls.state().installing).toBe(true)
  expect(h.app.quit()).toBe(false)
  expect(h.allowedQuits()).toBe(1)
})

it('restores task confirmation after Host stop rejects during installation preparation', async () => {
  const h = harness()
  const stopped = deferred<void>()
  h.stop.mockImplementationOnce(() => stopped.promise.then(() => { throw new Error('Host teardown failed') }))
  const preparation = h.update.prepareToInstall()
  const failed = expect(preparation).rejects.toThrow('Host teardown failed')
  expect(h.app.quit()).toBe(true)
  stopped.resolve()
  await failed
  expect(h.controls.state()).toMatchObject({ quitting: true, installing: false })
  expect(h.app.quit()).toBe(true)
  expect(h.allowedQuits()).toBe(0)
  await h.update.installFailed()
  expect(h.restartDesktop).toHaveBeenCalledOnce()
  expect(h.controls.state()).toMatchObject({ quitting: false, installing: false })
  expect(h.app.quit()).toBe(true)
  await vi.waitFor(() => expect(h.dialogs).toHaveLength(1))
  h.dialogs[0]?.resolve({ response: 1 })
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(h.close).not.toHaveBeenCalled()
  expect(h.allowedQuits()).toBe(0)
})

it('update installation bypasses confirmation and failure restores a fresh decision without accepting old approval', async () => {
  const h = harness()
  h.app.quit()
  await vi.waitFor(() => expect(h.dialogs).toHaveLength(1))
  await h.update.prepareToInstall()
  expect(h.stop).toHaveBeenCalledOnce()
  expect(h.controls.state()).toMatchObject({ quitting: true, installing: true })
  await h.update.installFailed()
  expect(h.restartDesktop).toHaveBeenCalledOnce()
  expect(h.controls.state()).toMatchObject({ quitting: false, installing: false })
  h.dialogs[0]?.resolve({ response: 0 })
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(h.close).not.toHaveBeenCalled()
  expect(h.app.quit()).toBe(true)
  await vi.waitFor(() => expect(h.dialogs).toHaveLength(2))
  h.dialogs[1]?.resolve({ response: 1 })
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(h.close).not.toHaveBeenCalled()
  await h.update.prepareToInstall()
  expect(h.app.quit()).toBe(false)
  expect(h.allowedQuits()).toBe(1)
  expect(h.dialogs).toHaveLength(2)
})

it('presents the startup failure through the main window only after the app document loads', async () => {
  let url = 'file:///splash.html'
  const webContents = Object.assign(new EventEmitter(), { getURL: () => url })
  const owner = { webContents, isDestroyed: () => false }
  const confirmation = deferred<{ response: number }>()
  const showMessageBox = vi.fn(() => confirmation.promise)
  const ready = vi.fn((show: () => Promise<boolean>) => show())
  const script = call('window.webContents.on', 'did-finish-load', ts.isArrowFunction)
  const context = {
    window: owner, hostReady: false, quitting: false, SCHEME: 'dsh-app', menuLocale: 'en',
    updateApplicationReady: ready, dialog: { showMessageBox }, app: { getVersion: () => '1.7.0' },
    updateText: (_: string, key: string) => key
  }
  runInNewContext(ts.transpileModule(script, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context)
  webContents.emit('did-finish-load')
  context.hostReady = true
  webContents.emit('did-finish-load')
  expect(ready).not.toHaveBeenCalled()
  url = 'dsh-app://app/'
  webContents.emit('did-finish-load')
  expect(ready).toHaveBeenCalledOnce()
  expect(showMessageBox).toHaveBeenCalledWith(owner, expect.objectContaining({ type: 'error', message: 'installationFailed' }))
  confirmation.resolve({ response: 0 })
  await expect(ready.mock.results[0]?.value).resolves.toBe(true)
})
