import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { expect, it } from 'vitest'

it('runs the enterprise login gate in an isolated real Electron renderer', async () => {
  const electron: unknown = createRequire(import.meta.url)('electron')
  if (typeof electron !== 'string') throw new Error('Electron executable required')
  const temporary = await mkdtemp(join(tmpdir(), 'enterprise-login-gate-'))
  try {
    const entry = join(temporary, 'fixture.cjs')
    await build({
      stdin: {
        contents: 'import { EnterpriseLoginGateView } from ' + JSON.stringify(resolve('packages/dsh-desktop-enterprise/desktop/login-gate-view.ts')) + '\nimport { LoginGateController } from ' + JSON.stringify(resolve('packages/dsh-desktop-enterprise/desktop/login-gate-controller.ts')) + '\n' + fixture,
        resolveDir: process.cwd(), loader: 'js'
      },
      outfile: entry, bundle: true, platform: 'node', format: 'cjs', external: ['electron'], logLevel: 'silent'
    })
    const env: NodeJS.ProcessEnv = {
      DSH_LOGIN_GATE_TEMP: temporary, DSH_HOME: join(temporary, 'home')
    }
    // Inherit only OS launch essentials, never account or application credentials.
    const systemVariables = new Set([
      'PATH', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'SYSTEMROOT',
      'WINDIR', 'COMSPEC', 'PATHEXT', 'TMP', 'TEMP', 'TMPDIR', 'LANG'
    ])
    for (const [name, value] of Object.entries(process.env)) {
      if (systemVariables.has(name.toUpperCase()) || name.startsWith('LC_')) env[name] = value
    }
    const result = spawnSync(electron, [entry], {
      cwd: temporary, env, encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL', maxBuffer: 2_000_000
    })
    const evidence = 'Command: ' + JSON.stringify([electron, entry]) + '\n' + result.stdout + '\n' + result.stderr
    expect(result.error, evidence).toBeUndefined()
    expect(result.status, evidence).toBe(0)
    expect(result.stdout, evidence).toContain('ENTERPRISE-LOGIN-GATE-RUNTIME-PASS')
    console.log(result.stdout.trim())
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}, 30_000)

const fixture = [
  "import assert from 'node:assert/strict'",
  "import { once, EventEmitter } from 'node:events'",
  "import { mkdirSync } from 'node:fs'",
  "import { join } from 'node:path'",
  "import { app, BrowserWindow, WebContentsView } from 'electron'",
  'const root = process.env.DSH_LOGIN_GATE_TEMP',
  'assert.ok(root)',
  "for (const name of ['userData', 'sessionData', 'logs', 'crashDumps']) {",
  '  const directory = join(root, name)',
  '  mkdirSync(directory, { recursive: true })',
  '  app.setPath(name, directory)',
  '}',
  'app.enableSandbox()',
  'async function run() {',
  '  await app.whenReady()',
  '  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })',
  '  const originalResize = window.listenerCount("resize")',
  '  const originalClosed = window.listenerCount("closed")',
  '  const events = new EventEmitter()',
  '  const actions = []',
  '  const gate = new EnterpriseLoginGateView(window, (action, payload) => { actions.push({ action, payload }); events.emit("action") })',
  '  try {',
  '    const view = window.contentView.children.find(child => child instanceof WebContentsView)',
  '    assert.ok(view)',
  '    const contents = view.webContents',
  '    await once(contents, "did-finish-load")',
  '    const evaluate = source => contents.executeJavaScript(source)',
  '    assert.equal(window.isVisible(), false)',
  '    const prefs = contents.getLastWebPreferences()',
  '    assert.equal(prefs.sandbox, true)',
  '    assert.equal(prefs.contextIsolation, true)',
  '    assert.equal(prefs.nodeIntegration, false)',
  '    assert.deepEqual(await evaluate("({ serverDisabled: document.getElementById(\\"server\\").disabled, loginDisabled: document.getElementById(\\"login\\").disabled, node: typeof require })"), { serverDisabled: false, loginDisabled: false, node: "undefined" })',
  '    const login = once(events, "action")',
  '    await evaluate("const server = document.getElementById(\\"server\\"); server.value = \\"https://enterprise.example\\"; server.dispatchEvent(new Event(\\"input\\", { bubbles: true })); document.getElementById(\\"login\\").click()")',
  '    await login',
  '    assert.deepEqual(actions, [{ action: "login", payload: { base: "https://enterprise.example" } }])',
  '    console.log("PASS initial-server-login")',
  "    assert.deepEqual(await evaluate(\"({ hidden: document.getElementById(\\\"retry\\\").hidden, disabled: document.getElementById(\\\"retry\\\").disabled })\"), { hidden: true, disabled: true })",
  "    gate.update({ gateState: \"locked\", phase: \"degraded\", canRetry: true, error: \"login_verification_failed\" })",
  "    assert.deepEqual(await evaluate(\"({ hidden: document.getElementById(\\\"retry\\\").hidden, disabled: document.getElementById(\\\"retry\\\").disabled })\"), { hidden: false, disabled: false })",
  "    assert.match(await evaluate(\"document.getElementById(\\\"error\\\").textContent\"), /Session verification failed/)",
  "    gate.update({ gateState: \"locked\", phase: \"idle\", canRetry: false, error: \"login_required\" })",
  "    assert.equal(await evaluate(\"document.getElementById(\\\"retry\\\").hidden\"), true)",
  "    assert.match(await evaluate(\"document.getElementById(\\\"error\\\").textContent\"), /Sign in in your browser/)",
  '    gate.update({ gateState: "checking" })',
  '    assert.deepEqual(await evaluate("[\\"server\\", \\"login\\", \\"retry\\"].map(id => document.getElementById(id).disabled)"), [true, true, true])',
  '    await evaluate("document.getElementById(\\"login\\").click(); document.getElementById(\\"retry\\").click()")',
  '    assert.equal(actions.length, 1)',
  '    console.log("PASS checking-disabled")',
  '    gate.update({ gateState: "locked", phase: "authorizing" })',
  '    assert.deepEqual(await evaluate("[\\"cancel\\", \\"reopen\\", \\"manualGroup\\"].map(id => document.getElementById(id).hidden)"), [false, false, false])',
  '    const reopen = once(events, "action")',
  '    await evaluate("document.getElementById(\\"reopen\\").click()")',
  '    await reopen',
  '    assert.deepEqual(actions.at(-1), { action: "reopen", payload: undefined })',
  '    const manual = once(events, "action")',
  '    await evaluate("document.getElementById(\\"code\\").value = \\"synthetic-one-time-code\\"; document.getElementById(\\"manual\\").click()")',
  '    await manual',
  '    assert.deepEqual(actions.at(-1), { action: "manual", payload: { identityTicket: "synthetic-one-time-code" } })',
  '    assert.equal(await evaluate("document.getElementById(\\"code\\").value"), "")',
  '    console.log("PASS authorizing-reopen-manual")',
  '    gate.update({ gateState: "open" })',
  '    assert.equal(window.contentView.children.includes(view), false)',
  '    gate.update({ gateState: "locked" })',
  '    assert.equal(window.contentView.children.filter(child => child === view).length, 1)',
  '    assert.equal(await evaluate("document.getElementById(\\"server\\").disabled"), false)',
  '    console.log("PASS open-detach-locked-reattach")',
  '    gate.dispose()',
  '    if (!contents.isDestroyed()) await once(contents, "destroyed")',
  '    gate.dispose()',
  '    gate.update({ gateState: "locked" })',
  '    assert.equal(contents.isDestroyed(), true)',
  '    assert.equal(window.contentView.children.includes(view), false)',
  '    assert.equal(window.listenerCount("resize"), originalResize)',
  '    assert.equal(window.listenerCount("closed"), originalClosed)',
  '    console.log("PASS dispose-cleanup")',
  "    const logoutGate = new EnterpriseLoginGateView(window, () => {})",
  "    const logoutView = window.contentView.children.find(child => child instanceof WebContentsView)",
  "    assert.ok(logoutView)",
  "    await once(logoutView.webContents, \"did-finish-load\")",
  "    const evaluateLogout = source => logoutView.webContents.executeJavaScript(source)",
  "    let state = { connected: true, phase: \"degraded\", base: \"https://enterprise.example\" }",
  "    let gateState = \"locked\"",
  "    const stateListeners = new Set()",
  "    const gateListeners = new Set()",
  "    const desktop = { snapshot: () => state, authGateState: () => gateState, retryAuthGate: async () => \"locked\", subscribe: listener => { stateListeners.add(listener); return () => stateListeners.delete(listener) }, subscribeAuthGateState: listener => { gateListeners.add(listener); return () => gateListeners.delete(listener) } }",
  "    const controller = new LoginGateController(desktop, presentation => logoutGate.update(presentation), async () => {})",
  "    try {",
  "      await controller.action(\"retry\")",
  "      assert.match(await evaluateLogout(\"document.getElementById(\\\"error\\\").textContent\"), /Session verification failed/)",
  "      state = { ...state, connected: true, phase: \"connected\" }; gateState = \"open\"",
  "      for (const listener of gateListeners) listener(gateState)",
  "      state = { ...state, connected: false, phase: \"idle\" }; gateState = \"locked\"",
  "      for (const listener of gateListeners) listener(gateState)",
  "      for (const listener of stateListeners) listener(state)",
  "      assert.equal(await evaluateLogout(\"document.getElementById(\\\"error\\\").textContent\"), \"\")",
  "      assert.equal(await evaluateLogout(\"document.getElementById(\\\"retry\\\").hidden\"), true)",
  "      console.log(\"PASS controller-logout-clean-login\")",
  "    } finally { controller.dispose(); logoutGate.dispose() }",
  '    console.log("ENTERPRISE-LOGIN-GATE-RUNTIME-PASS")',
  '  } finally { gate.dispose(); window.destroy() }',
  '}',
  'run().then(() => app.exit(0), error => { console.error(error); app.exit(1) })'
].join('\n')
