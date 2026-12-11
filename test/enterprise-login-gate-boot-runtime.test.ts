import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, type Plugin } from 'esbuild'
import { expect, it } from 'vitest'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const profile = 'enterprise-gate-boot-dev'
const supported = process.platform === 'darwin' || process.platform === 'win32'

// Count real entry calls, including a no-op import offer with no source data.
// The assertions must fail even when a premature migration leaves no files.
const startupStages: Plugin = {
  name: 'observe-startup-stages',
  setup(builder) {
    builder.onLoad({ filter: /(?:web-import-offer|profile-rename)\.ts$/ }, async args => {
      const source = await readFile(args.path, 'utf8')
      const offer = args.path.endsWith('web-import-offer.ts')
      const signature = offer
        ? '}): Promise<WebImportOfferResult> {'
        : 'export async function migrateWebProfile(dshHome: string, options: MigrateWebProfileOptions = {}): Promise<ProfileRenameResult> {'
      if (!source.includes(signature)) throw new Error('Startup observation hook no longer matches')
      return { contents: source.replace(signature, signature + `\n  globalThis.__enterpriseBootProbe.${offer ? 'imports' : 'migrations'}++`), loader: 'ts' }
    })
  }
}

for (const safeMode of [false, true]) {
  it.skipIf(!supported)(`shows signed-out enterprise login ${safeMode ? 'in safe mode' : 'normally'} before import or migration and exits during access waiting`, async () => {
    const executable: unknown = createRequire(import.meta.url)('electron')
    if (typeof executable !== 'string') throw new Error('Run in ordinary Node with Electron installed')
    const root = await realpath(await mkdtemp(join(tmpdir(), 'enterprise-login-boot-')))
    let passed = false
    try {
      for (const directory of ['out/main', 'out/preload', 'app-data', 'logs', 'crashes', 'os-home']) {
        await mkdir(join(root, directory), { recursive: true })
      }
      for (const directory of ['node_modules', 'build', '.build']) {
        await symlink(join(projectRoot, directory), join(root, directory), process.platform === 'win32' ? 'junction' : 'dir')
      }
      // Host and preload remain the existing downstream build inputs.
      await symlink(join(projectRoot, 'out/main/host.js'), join(root, 'out/main/host.js'))
      for (const name of ['app.cjs', 'enterprise-chat.cjs']) {
        await symlink(join(projectRoot, 'out/preload', name), join(root, 'out/preload', name))
      }
      const metadata = JSON.parse(await readFile(join(projectRoot, 'package.json'), 'utf8')) as { version: string }
      await writeFile(join(root, 'package.json'), JSON.stringify({
        name: 'enterprise-login-boot-fixture', type: 'module', version: metadata.version, main: 'launcher.cjs',
        dshDesktopProductRequired: true,
        dshDesktopIdentity: { productName: 'Enterprise Login Boot Fixture', userDataDirectory: 'enterprise-gate-boot', developmentUserDataDirectory: profile },
        dshDesktopHostPlugins: ['dsh-desktop-enterprise', 'dsh-desktop-client-ui', 'dsh-desktop-workbenches']
      }))
      const dshHome = join(root, 'app-data', profile, 'harness')
      await mkdir(join(dshHome, 'profiles/web'), { recursive: true })
      await writeFile(join(dshHome, 'profiles/web/migration-sentinel.txt'), 'untouched before enterprise access')
      await writeFile(join(root, 'launcher.cjs'), launcher.join('\n'))
      await build({
        stdin: { contents: instrumentedEntry.join('\n'), resolveDir: projectRoot, loader: 'js' },
        bundle: true, packages: 'external', external: ['electron'], platform: 'node', target: 'node22', format: 'esm',
        outfile: join(root, 'out/main/index.js'), logLevel: 'silent', loader: { '.svg': 'text' }, plugins: [startupStages]
      })
      const env: NodeJS.ProcessEnv = {}
      for (const [key, value] of Object.entries(process.env)) {
        if (/^(PATH|SystemRoot|WINDIR|ComSpec|PATHEXT|TMP|TEMP|TMPDIR|LANG|LC_[A-Z_]+|DISPLAY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR)$/i.test(key)) env[key] = value
      }
      Object.assign(env, { HOME: join(root, 'os-home'), USERPROFILE: join(root, 'os-home'),
        APPDATA: join(root, 'app-data'), LOCALAPPDATA: join(root, 'app-data'),
        DSH_HOME: dshHome, DSH_DEV_PROFILE: profile, DSH_GATE_FIXTURE_ROOT: root,
        DSH_DESKTOP_PRIMARY_RUNTIME_DIR: join(root, '.build/office-runtime/primary-runtime') })
      const result = spawnSync(executable, [root, ...(safeMode ? ['--safe-mode'] : [])], {
        cwd: root, env, encoding: 'utf8', timeout: 45_000, killSignal: 'SIGKILL', maxBuffer: 2_000_000
      })
      const evidence = result.stdout + '\n' + result.stderr
      expect(result.error, evidence).toBeUndefined()
      expect(result.signal, evidence).toBeNull()
      expect(result.status, evidence).toBe(0)
      expect(evidence, evidence).not.toContain('BOOT-GATE-FAIL')
      expect(result.stdout, evidence).toContain('BOOT-GATE-PASS ')
      const marker = result.stdout.split('\n').find(line => line.startsWith('BOOT-GATE-PASS '))
      expect(marker, evidence).toBeDefined()
      const proof: unknown = JSON.parse((marker ?? '').slice('BOOT-GATE-PASS '.length))
      expect(proof).toMatchObject({ safeMode, hostStarts: 0, imports: 0, migrations: 0, splashBeforeGate: true, nativeGate: true, secure: true, attempts: 0, quitRequested: true })
      expect(existsSync(join(dshHome, '.web-import-decision.json'))).toBe(false)
      expect(existsSync(join(dshHome, 'profiles/desktop'))).toBe(false)
      expect(existsSync(join(dshHome, 'profiles/.dsh-profile-rename.json'))).toBe(false)
      expect(await readFile(join(dshHome, 'profiles/web/migration-sentinel.txt'), 'utf8')).toBe('untouched before enterprise access')
      console.log(marker)
      passed = true
    } finally {
      if (passed) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      else console.error('Enterprise full-app boot fixture retained:', root)
    }
  }, 60_000)
}

const instrumentedEntry = [
  // Import the same root enterprise entry as npm run dev, without worktree overrides.
  "import { DesktopHostProcess } from './src/main/shell/backend/host-process'",
  "import { DesktopBackendController } from './src/main/shell/backend/backend-controller'",
  'export const probe = globalThis.__enterpriseBootProbe = { hostStarts: 0, imports: 0, migrations: 0, attempts: 0, backend: undefined, prepare: undefined }',
  'DesktopHostProcess.prototype.start = function () { probe.hostStarts++; throw new Error("Host must not start before enterprise login") }',
  'const originalStart = DesktopBackendController.prototype.start',
  'DesktopBackendController.prototype.start = function (prepare) { probe.backend = this; probe.prepare = prepare; probe.attempts++; return originalStart.call(this, prepare) }',
  "await import('./packages/dsh-desktop-enterprise/desktop/main.ts')"
]

const launcher = [
  "const assert = require('node:assert/strict')",
  "const { app, BrowserWindow, WebContentsView, dialog, net, session, shell, safeStorage } = require('electron')",
  "const { join } = require('node:path')",
  "const { pathToFileURL } = require('node:url')",
  'const root = process.env.DSH_GATE_FIXTURE_ROOT',
  'assert.ok(root)',
  "app.setPath('appData', join(root, 'app-data'))",
  "app.setPath('userData', join(root, 'app-data', 'enterprise-gate-boot-dev'))",
  "app.setPath('crashDumps', join(root, 'crashes'))",
  'const setLogs = app.setAppLogsPath.bind(app)',
  "app.setAppLogsPath = () => setLogs(join(root, 'logs'))",
  'app.setAppLogsPath()',
  'app.setAsDefaultProtocolClient = () => true',
  // OS keychains are outside appData and HOME isolation. Never consult them in this fixture.
  // Chromium's own cookie encryption also initializes a keychain independently of safeStorage.
  'app.commandLine.appendSwitch("use-mock-keychain")',
  'safeStorage.isEncryptionAvailable = () => false',
  'safeStorage.encryptString = () => { throw new Error("Fixture must not encrypt credentials") }',
  'safeStorage.decryptString = () => { throw new Error("Fixture must not decrypt credentials") }',
  'app.enableSandbox()',
  'const unexpected = label => { throw new Error(label) }',
  'dialog.showMessageBox = async (_owner, options) => { const box = options || _owner; console.log("BOOT-GATE-DIALOG " + JSON.stringify({ type: box.type, message: box.message })); if (box.type !== "warning") unexpected("Unexpected native dialog"); return { response: 0, checkboxChecked: false } }',
  'dialog.showMessageBoxSync = () => unexpected("Unexpected synchronous native dialog")',
  'dialog.showErrorBox = () => unexpected("Unexpected native error dialog")',
  'shell.openExternal = async () => unexpected("Unexpected external browser / SSO")',
  'net.fetch = async () => unexpected("Unexpected enterprise network request")',
  'const order = []',
  'let running = false',
  'let probe',
  'let proof',
  'function fail(error) { console.error("BOOT-GATE-FAIL", error); app.exit(1) }',
  'process.on("unhandledRejection", fail)',
  'process.on("uncaughtException", fail)',
  'const watchdog = setTimeout(() => fail(new Error("Full app boot / quit watchdog expired")), 35000)',
  'app.on("will-quit", () => {',
  '  clearTimeout(watchdog)',
  '  if (!proof) { console.error("BOOT-GATE-FAIL missing proof"); process.exitCode = 1; return }',
  '  assert.equal(probe.hostStarts, 0)',
  '  assert.equal(probe.imports, 0)',
  '  assert.equal(probe.migrations, 0)',
  '  console.log("BOOT-GATE-PASS " + JSON.stringify(proof))',
  '})',
  'app.on("web-contents-created", (_event, contents) => {',
  '  contents.on("did-finish-load", () => {',
  '    const url = contents.getURL()',
  '    if (/splash\.html/.test(url)) order.push("splash")',
  '    if (url.startsWith("data:text/html")) { order.push("gate"); void inspectGate(contents).catch(fail) }',
  '  })',
  '})',
  'async function inspectGate(contents) {',
  '  if (running) return',
  "  const state = await contents.executeJavaScript('({ gate: !!document.getElementById(\"server\"), login: !!document.getElementById(\"login\"), node: typeof require })')",
  '  if (!state.gate) return',
  '  running = true; console.log("BOOT-GATE-STAGE gate-loaded")',
  '  while (!probe) await new Promise(resolve => setTimeout(resolve, 10))',
  '  const owner = BrowserWindow.getAllWindows().find(window => window.contentView.children.some(child => child instanceof WebContentsView && child.webContents === contents))',
  '  assert.ok(owner)',
  '  assert.equal(owner.isVisible(), true)',
  '  assert.equal(state.login, true)',
  '  assert.equal(state.node, "undefined")',
  '  assert.ok(order.indexOf("splash") >= 0 && order.indexOf("splash") < order.indexOf("gate"))',
  '  for (const target of [owner.webContents, contents]) {',
  '    const p = target.getLastWebPreferences()',
  '    assert.ok(p.sandbox && p.contextIsolation && p.webSecurity && !p.nodeIntegration)',
  '  }',
   '  assert.equal(probe.hostStarts, 0)',
   '  assert.equal(probe.imports, 0)',
   '  assert.equal(probe.migrations, 0)',
   '  assert.equal(probe.attempts, 0)',
   '  assert.equal(probe.backend, undefined); console.log("BOOT-GATE-STAGE validated-before-import")',
   '  proof = { safeMode: process.argv.includes("--safe-mode"), hostStarts: probe.hostStarts, imports: probe.imports, migrations: probe.migrations, splashBeforeGate: true, nativeGate: true, secure: true, attempts: probe.attempts, quitRequested: true }',
  '  console.log("BOOT-GATE-STAGE quitting"); app.quit(); console.log("BOOT-GATE-STAGE quit-returned")',
  '}',
  'app.whenReady().then(() => { session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (details, callback) => { callback({ cancel: true }); fail(new Error("Unexpected renderer network request: " + new URL(details.url).origin)) }) }).catch(fail)',
  'import(pathToFileURL(join(root, "out/main/index.js")).href).then(module => { probe = module.probe }).catch(fail)'
]
