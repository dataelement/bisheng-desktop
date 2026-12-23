import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

const source = readFileSync(new URL('../../src/main/shell/app.ts', import.meta.url), 'utf8')
const tree = ts.createSourceFile('app.ts', source, ts.ScriptTarget.Latest, true)
const registrations: ts.CallExpression[] = []
function visit(node: ts.Node): void {
  if (ts.isCallExpression(node) && node.expression.getText(tree) === 'ipcMain.handle'
    && node.arguments[0]?.getText(tree) === 'DESKTOP_IPC.bootFailed') registrations.push(node)
  ts.forEachChild(node, visit)
}
visit(tree)
if (registrations.length !== 1 || !registrations[0]) throw new Error('Expected one renderer boot failure handler')
const javascript = ts.transpileModule(registrations[0].getText(tree), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 }
}).outputText

function harness() {
  let handle: ((event: unknown, message: unknown) => void) | undefined
  const reportFatal = vi.fn(async () => {})
  const discardPendingPluginFailure = vi.fn()
  const assertMain = vi.fn()
  const context = {
    quitting: false, reportFatal, assertMain,
    crashUpload: { discardPendingPluginFailure },
    DESKTOP_IPC: { bootFailed: 'boot-failed' },
    ipcMain: { handle: (_channel: string, handler: typeof handle) => { handle = handler } }
  }
  runInNewContext(javascript, context)
  return { context, reportFatal, discardPendingPluginFailure, assertMain,
    invoke(message: unknown) {
      if (!handle) throw new Error('Renderer boot handler was not registered')
      handle({}, message)
    }
  }
}

it('reports genuine renderer startup failure while the application is running', () => {
  const f = harness()
  f.invoke('required client modules failed to activate')
  expect(f.assertMain).toHaveBeenCalledOnce()
  expect(f.discardPendingPluginFailure).toHaveBeenCalledOnce()
  expect(f.reportFatal).toHaveBeenCalledWith(expect.objectContaining({ message: 'required client modules failed to activate' }), 'web-boot')
})

it('ignores late renderer failure after Host shutdown begins', () => {
  const f = harness()
  f.context.quitting = true
  f.invoke('required client modules failed to activate')
  expect(f.assertMain).toHaveBeenCalledOnce()
  expect(f.discardPendingPluginFailure).not.toHaveBeenCalled()
  expect(f.reportFatal).not.toHaveBeenCalled()
})

it('retains sender and message validation during shutdown', () => {
  const f = harness()
  f.context.quitting = true
  expect(() => f.invoke(null)).toThrow('startup failure must be text')
  f.assertMain.mockImplementation(() => { throw new Error('untrusted sender') })
  expect(() => f.invoke('late failure')).toThrow('untrusted sender')
  expect(f.reportFatal).not.toHaveBeenCalled()
})
