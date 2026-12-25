import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

const source = readFileSync(new URL('../../src/main/shell/app.ts', import.meta.url), 'utf8')
const tree = ts.createSourceFile('app.ts', source, ts.ScriptTarget.Latest, true)
const main = tree.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'main')
if (!main?.body) throw new Error('Expected production main')
const statements = main.body.statements
const start = statements.findIndex(node => ts.isIfStatement(node) && node.expression.getText(tree).includes('continueAfterHostStartup(startup'))
const end = statements.findIndex((node, index) => index > start && ts.isExpressionStatement(node)
  && ts.isCallExpression(node.expression) && node.expression.expression.getText(tree) === 'window.show')
if (start < 0 || end < start) throw new Error('Expected Host-to-window production continuation')
const script = ['(async () => {', ...statements.slice(start, end + 1).map(node => node.getText(tree)), 'completed()', '})()'].join('\n')
const javascript = ts.transpileModule(script, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function harness(startup: Promise<void>, load: Promise<boolean> = Promise.resolve(true)) {
  const window = { isDestroyed: vi.fn(() => false), show: vi.fn() }
  const mobileBridge = { start: vi.fn(async () => {}) }
  const loadDesktopPage = vi.fn(async () => load)
  const restoreMaximized = vi.fn()
  const completed = vi.fn()
  const context = {
    quitting: false, startup, hostReady: false, backendReady: false,
    continueAfterHostStartup: async (pending: Promise<void>) => { await pending; return true },
    updateHostReady: vi.fn(),
    hostFailures: {}, backend: { state: { phase: 'ready' } }, bootSession: { ready: {} },
    app: { isPackaged: true }, safeMode: false, startAutomaticUpdateChecks: vi.fn(),
    hostUrl: () => 'http://127.0.0.1:12345/',
    mobileBridge, loadDesktopPage, window, windowState: { restoreMaximized },
    SCHEME: 'dsh-app',
    stability: { blocksNavigation: () => false, processRecovery: { start: vi.fn() } },
    completed
  }
  const running = runInNewContext(javascript, context) as Promise<void>
  return { context, running, window, mobileBridge, loadDesktopPage, restoreMaximized, completed }
}

it('does not restart services or load the page when startup settles after quit', async () => {
  const startup = deferred<void>()
  const f = harness(startup.promise)
  f.context.quitting = true
  startup.resolve()
  await f.running
  expect(f.context.hostReady).toBe(false)
  expect(f.context.backendReady).toBe(false)
  expect(f.context.updateHostReady).not.toHaveBeenCalled()
  expect(f.context.startAutomaticUpdateChecks).not.toHaveBeenCalled()
  expect(f.mobileBridge.start).not.toHaveBeenCalled()
  expect(f.loadDesktopPage).not.toHaveBeenCalled()
  expect(f.window.show).not.toHaveBeenCalled()
})

it('does not show the window when quit begins while the page is loading', async () => {
  const load = deferred<boolean>()
  const f = harness(Promise.resolve(), load.promise)
  await vi.waitFor(() => expect(f.loadDesktopPage).toHaveBeenCalledOnce())
  f.context.quitting = true
  load.resolve(true)
  await f.running
  expect(f.restoreMaximized).not.toHaveBeenCalled()
  expect(f.window.show).not.toHaveBeenCalled()
})

it('continues normal startup and shows the loaded window', async () => {
  const f = harness(Promise.resolve())
  await f.running
  expect(f.context.startAutomaticUpdateChecks).toHaveBeenCalledOnce()
  expect(f.context.updateHostReady).toHaveBeenCalledOnce()
  expect(f.mobileBridge.start).toHaveBeenCalledOnce()
  expect(f.loadDesktopPage).toHaveBeenCalledOnce()
  expect(f.restoreMaximized).toHaveBeenCalledOnce()
  expect(f.window.show).toHaveBeenCalledOnce()
  expect(f.completed).toHaveBeenCalledOnce()
})
