import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, cp, mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, type Plugin } from 'esbuild'
import { expect, it } from 'vitest'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const profile = 'enterprise-login-import-success-dev'
const supported = process.platform === 'darwin' || process.platform === 'win32'
const sentinel = 'isolated enterprise login before import proof'

async function unusedDevelopmentMobilePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Fixture did not receive a mobile port')
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  return address.port
}

// Observe production calls without replacing authentication, import, migration, or Host startup.
const startupStages: Plugin = {
  name: 'observe-login-import-success-stages',
  setup(builder) {
    builder.onLoad({ filter: /(?:web-import-offer|profile-rename)\.ts$/ }, async args => {
      const source = await readFile(args.path, 'utf8')
      const offer = args.path.endsWith('web-import-offer.ts')
      const signature = offer ? '}): Promise<WebImportOfferResult> {'
        : 'export async function migrateWebProfile(dshHome: string, options: MigrateWebProfileOptions = {}): Promise<ProfileRenameResult> {'
      if (!source.includes(signature)) throw new Error('Startup observation hook no longer matches')
      return { contents: source.replace(signature, signature + '\n  globalThis.__enterpriseSuccessProbe.' + (offer ? 'imports' : 'migrations') + '++'), loader: 'ts' }
    })
  }
}

for (const scenario of ['import-and-start', 'quit-at-import'] as const) {
  it.skipIf(!supported)(`uses real enterprise authentication before the import page, then ${scenario}`, async () => {
    const executable: unknown = createRequire(import.meta.url)('electron')
    if (typeof executable !== 'string') throw new Error('Run in ordinary Node with Electron installed')
    const root = await realpath(await mkdtemp(join(tmpdir(), 'enterprise-login-import-success-')))
    let passed = false
    try {
      for (const directory of ['out/main', 'out/preload', 'app-data', 'logs', 'crashes', 'os-home/.dsh/profiles/web', 'os-home/.dsh/attachments']) {
        await mkdir(join(root, directory), { recursive: true })
      }
      for (const directory of ['node_modules', 'build', '.build']) {
        await symlink(join(projectRoot, directory), join(root, directory), process.platform === 'win32' ? 'junction' : 'dir')
      }
      // Host checks argv against import.meta.url; resolving a symlink would skip main().
      // Copy current build artifacts unchanged, including their relative chunk imports.
      await copyFile(join(projectRoot, 'out/main/host.js'), join(root, 'out/main/host.js'))
      await cp(join(projectRoot, 'out/main/chunks'), join(root, 'out/main/chunks'), { recursive: true })
      for (const name of ['app.cjs', 'enterprise-chat.cjs']) {
        await symlink(join(projectRoot, 'out/preload', name), join(root, 'out/preload', name))
      }
      const metadata = JSON.parse(await readFile(join(projectRoot, 'package.json'), 'utf8')) as { version: string }
      await writeFile(join(root, 'package.json'), JSON.stringify({
        name: 'enterprise-login-import-success-fixture', type: 'module', version: metadata.version, main: 'launcher.cjs',
        dshDesktopProductRequired: true,
        dshDesktopIdentity: { productName: 'Enterprise Login Import Fixture', userDataDirectory: 'enterprise-login-import-success', developmentUserDataDirectory: profile },
        dshDesktopHostPlugins: ['dsh-desktop-enterprise', 'dsh-desktop-client-ui', 'dsh-desktop-workbenches']
      }))
      await writeFile(join(root, 'os-home/.dsh/profiles/web/package.json'), JSON.stringify({
        name: 'isolated-import-source', private: true, dependencies: {},
        dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } }
      }))
      await writeFile(join(root, 'os-home/.dsh/profiles/web/cordis.patch.yml'), '[]\n')
      await writeFile(join(root, 'os-home/.dsh/attachments/import-proof.txt'), sentinel)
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
      Object.assign(env, {
        HOME: join(root, 'os-home'), USERPROFILE: join(root, 'os-home'), APPDATA: join(root, 'app-data'), LOCALAPPDATA: join(root, 'app-data'),
        DSH_HOME: join(root, 'app-data', profile, 'harness'), DSH_DEV_PROFILE: profile,
        DSH_DEV_MOBILE_PORT: String(await unusedDevelopmentMobilePort()),
        DSH_LOGIN_IMPORT_ROOT: root, DSH_LOGIN_IMPORT_PROJECT: projectRoot, DSH_LOGIN_IMPORT_SCENARIO: scenario,
        DSH_DESKTOP_PRIMARY_RUNTIME_DIR: join(root, '.build/office-runtime/primary-runtime'), DSH_DESKTOP_LOGIN_SHELL_TIMEOUT_MS: '1000'
      })
      const result = spawnSync(executable, [root], { cwd: root, env, encoding: 'utf8', timeout: 110_000, killSignal: 'SIGKILL', maxBuffer: 4_000_000 })
      const evidence = result.stdout + '\n' + result.stderr
      expect(result.error, evidence).toBeUndefined()
      expect(result.signal, evidence).toBeNull()
      expect(result.status, evidence).toBe(0)
      expect(evidence).not.toContain('LOGIN-IMPORT-FAIL')
      const marker = result.stdout.split('\n').find(line => line.startsWith('LOGIN-IMPORT-PASS '))
      expect(marker, evidence).toBeDefined()
      const proof: unknown = JSON.parse((marker ?? '').slice('LOGIN-IMPORT-PASS '.length))
      expect(proof).toMatchObject({ scenario, credentialStored: true, importPageVisible: true, secure: true, quitRequested: true })
      const home = join(root, 'app-data', profile, 'harness')
      if (scenario === 'import-and-start') {
        expect(proof).toMatchObject({ hostStarts: 1, hostReady: true, hostStops: 1, imported: true, authenticatedHtml: true })
        expect(JSON.parse(await readFile(join(home, '.web-import-decision.json'), 'utf8'))).toMatchObject({ decision: 'imported' })
        expect(await readFile(join(home, 'attachments/import-proof.txt'), 'utf8')).toBe(sentinel)
        expect(existsSync(join(home, 'profiles/desktop/package.json'))).toBe(true)
        expect(existsSync(join(home, 'profiles/.dsh-profile-rename.json'))).toBe(true)
      } else {
        expect(proof).toMatchObject({ hostStarts: 0, hostReady: false, hostStops: 0, imported: false })
        expect(existsSync(join(home, '.web-import-decision.json'))).toBe(false)
        expect(existsSync(join(home, 'profiles/desktop'))).toBe(false)
      }
      expect(await readFile(join(root, 'os-home/.dsh/attachments/import-proof.txt'), 'utf8')).toBe(sentinel)
      expect(existsSync(join(root, 'app-data', profile, 'enterprise-credentials.v2'))).toBe(true)
      console.log(marker)
      passed = true
    } finally {
      if (passed) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      else console.error('Enterprise login/import fixture retained:', root)
    }
  }, 120_000)
}

const instrumentedEntry = [
  "import { DesktopHostProcess } from './src/main/shell/backend/host-process'",
  "import { EnterpriseService } from './packages/dsh-desktop-enterprise/desktop/enterprise-service'",
  "export const probe = globalThis.__enterpriseSuccessProbe",
  "const originalLogin = EnterpriseService.prototype.startLogin",
  "EnterpriseService.prototype.startLogin = function (...args) { probe.service = this; return originalLogin.apply(this, args) }",
  "const originalStart = DesktopHostProcess.prototype.start",
  "DesktopHostProcess.prototype.start = async function () {",
  "  probe.hostStarts++; probe.host = this",
  "  console.log(\"LOGIN-IMPORT-STAGE host-start\")",
  "  const ready = await originalStart.call(this)",
  "  probe.hostReady = true; probe.ready = ready",
  "  console.log(\"LOGIN-IMPORT-STAGE host-ready\")",
  "  setImmediate(() => { void probe.onReady().catch(probe.fail) })",
  "  return ready",
  "}",
  "const originalStop = DesktopHostProcess.prototype.stop",
  "DesktopHostProcess.prototype.stop = async function (...args) { await originalStop.apply(this, args); probe.hostStops++ }",
  "await import('./packages/dsh-desktop-enterprise/desktop/main.ts')",
]

// This launcher contains only synthetic fixture credentials and loopback traffic.
const launcher = [
  "(function () {",
  "    const assert = require(\"node:assert/strict\");",
  "    const { readFileSync, existsSync } = require(\"node:fs\");",
  "    const { join } = require(\"node:path\");",
  "    const { pathToFileURL } = require(\"node:url\");",
  "    const { app, BrowserWindow, WebContentsView, dialog, net, session, shell, safeStorage } = require(\"electron\");",
  "    const root = process.env.DSH_LOGIN_IMPORT_ROOT;",
  "    const project = process.env.DSH_LOGIN_IMPORT_PROJECT;",
  "    const scenario = process.env.DSH_LOGIN_IMPORT_SCENARIO;",
  "    assert.ok(root && project);",
  "    app.setPath(\"appData\", join(root, \"app-data\"));",
  "    app.setPath(\"userData\", join(root, \"app-data\", \"enterprise-login-import-success-dev\"));",
  "    app.setPath(\"crashDumps\", join(root, \"crashes\"));",
  "    const setLogs = app.setAppLogsPath.bind(app);",
  "    app.setAppLogsPath = () => setLogs(join(root, \"logs\"));",
  "    app.setAppLogsPath();",
  "    app.setAsDefaultProtocolClient = () => true;",
  "    app.commandLine.appendSwitch(\"use-mock-keychain\");",
  "    safeStorage.isEncryptionAvailable = () => true;",
  "    safeStorage.encryptString = text => Buffer.from(\"fixture-only:\" + Buffer.from(text).toString(\"base64\"));",
  "    safeStorage.decryptString = bytes => {",
  "        const value = Buffer.from(bytes).toString();",
  "        assert.ok(value.startsWith(\"fixture-only:\"));",
  "        return Buffer.from(value.slice(13), \"base64\").toString();",
  "    };",
  "    app.enableSandbox();",
  "    let mock;",
  "    let origin;",
  "    let loopback;",
  "    const requireConfirmation = scenario === 'import-and-start';",
  "    let loginSeen = false;",
  "    let importSeen = false;",
  "    let quitRequested = false;",
  "    let proof;",
  "    const order = [];",
  "    const home = join(root, \"app-data\", \"enterprise-login-import-success-dev\", \"harness\");",
  "    const vaultPath = join(root, \"app-data\", \"enterprise-login-import-success-dev\", \"enterprise-credentials.v2\");",
  "    function fail(error) {",
  "        console.error(\"LOGIN-IMPORT-FAIL\", error);",
  "        app.exit(1);",
  "    }",
  "    process.on(\"uncaughtException\", fail);",
  "    process.on(\"unhandledRejection\", fail);",
  "    const probe = globalThis.__enterpriseSuccessProbe = { hostStarts: 0, hostStops: 0, hostReady: false, imports: 0, migrations: 0, fail, onReady: inspectReady };",
  "    const watchdog = setTimeout(() => fail(new Error(\"Login/import/Host watchdog expired\")), 95000);",
  "    function readVault() {",
  "        const saved = JSON.parse(safeStorage.decryptString(readFileSync(vaultPath)));",
  "        assert.equal(saved.version, 2);",
  "        assert.ok(saved.generation >= 2);",
  "        assert.equal(saved.session.user.id, \"user-alice\");",
  "        assert.ok(saved.session.access_token && saved.session.refresh_token);",
  "        return saved;",
  "    }",
  "    function requestQuit(next) {",
  "        proof = next;",
  "        quitRequested = true;",
  "        app.quit();",
  "    }",
  "    app.on(\"will-quit\", () => {",
  "        clearTimeout(watchdog);",
  "        assert.ok(proof && quitRequested);",
  "        assert.equal(probe.hostStarts, scenario === \"import-and-start\" ? 1 : 0);",
  "        if (scenario === \"import-and-start\")",
  "            assert.equal(probe.hostStops, 1);",
  "        console.log(\"LOGIN-IMPORT-PASS \" + JSON.stringify({ ...proof, hostStarts: probe.hostStarts, hostReady: probe.hostReady, hostStops: probe.hostStops, quitRequested }));",
  "        void mock?.close();",
  "    });",
  "    dialog.showMessageBox = async (_owner, options) => {",
  "        const box = options || _owner;",
  "        if (box.type !== \"warning\")",
  "            fail(new Error(\"Unexpected dialog: \" + box.type));",
  "        return { response: 0, checkboxChecked: false };",
  "    };",
  "    dialog.showMessageBoxSync = () => {",
  "        throw new Error(\"Unexpected synchronous native dialog\");",
  "    };",
  "    dialog.showErrorBox = () => {",
  "        fail(new Error(\"Unexpected native error dialog\"));",
  "    };",
  "    const realNetFetch = net.fetch.bind(net);",
  "    net.fetch = (url, options) => {",
  "        const parsed = new URL(typeof url === \"string\" ? url : url.url);",
  "        if (requireConfirmation && parsed.origin === origin) {",
  "            assert.equal(probe.confirmed, true, 'No platform requests before user consent');",
  "            parsed.host = new URL(loopback).host;",
  "        }",
  "        assert.ok(parsed.hostname === \"127.0.0.1\" || parsed.hostname === \"localhost\", \"Fixture cannot fetch external services\");",
  "        return realNetFetch(parsed.href, options);",
  "    };",
  "    shell.openExternal = async (url) => {",
  "        const authorization = new URL(url);",
  "        assert.equal(authorization.origin, origin);",
  "        assert.equal(authorization.pathname, \"/desktop-login\");",
  "        const form = new URLSearchParams({ auth_id: authorization.searchParams.get(\"auth_id\"), email: \"alice@demo.bisheng.local\", password: \"WorkBuddy123!\", decision: \"allow\" });",
  "        const response = await fetch(new URL(\"/__mock/authorize\", loopback), { method: \"POST\", body: form });",
  "        assert.equal(response.status, 200);",
  "        const html = await response.text();",
  "        const callback = html.match(/location\\.replace\\((\"[^\"\\n]+\")\\)/);",
  "        assert.ok(callback);",
  "        const callbackUrl = new URL(JSON.parse(callback[1]));",
  "        assert.equal(callbackUrl.hostname, \"127.0.0.1\");",
  "        const accepted = await fetch(callbackUrl);",
  "        assert.equal(accepted.status, 200);",
  "    };",
  "    app.on(\"web-contents-created\", (_event, contents) => {",
  "        contents.on(\"did-finish-load\", () => {",
  "            const url = contents.getURL();",
  "            if (/splash\\.html/.test(url))",
  "                order.push(\"splash\");",
  "            if (url.startsWith(\"data:text/html\"))",
  "                void inspectLogin(contents).catch(fail);",
  "            if (url.startsWith(\"file:\") && new URL(url).pathname.endsWith(\"/web-import.html\"))",
  "                void inspectImport(contents).catch(fail);",
  "        });",
  "    });",
  "    async function inspectLogin(contents) {",
  "        if (loginSeen)",
  "            return;",
  "        await mockReady;",
  "        const state = await contents.executeJavaScript(\"({ gate: !!document.getElementById('server'), login: !!document.getElementById('login') })\");",
  "        if (!state.gate)",
  "            return;",
  "        loginSeen = true;",
  "        order.push(\"login\");",
  "        assert.ok(order.includes(\"splash\"));",
  "        assert.equal(probe.imports, 0);",
  "        assert.equal(probe.migrations, 0);",
  "        assert.equal(probe.hostStarts, 0);",
  "        const preferences = contents.getLastWebPreferences();",
  "        assert.ok(preferences.sandbox && preferences.contextIsolation && preferences.webSecurity && !preferences.nodeIntegration);",
  "        await contents.executeJavaScript(\"document.getElementById('server').value = \" + JSON.stringify(origin) + \"; document.getElementById('server').dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('login').click()\");",
  "        if (requireConfirmation) {",
  "            const waitForStep = async id => {",
  "                for (let i = 0; i < 100; i++) {",
  "                    if (await contents.executeJavaScript('!document.getElementById(' + JSON.stringify(id) + ').hidden')) return;",
  "                    await new Promise(resolve => setTimeout(resolve, 20));",
  "                }",
  "                throw new Error('Missing login step ' + id);",
  "            };",
  "            await waitForStep('httpConfirmation');",
  "            assert.equal(await contents.executeJavaScript(\"document.getElementById('httpBase').value\"), origin);",
  "            const addressHeight = await contents.executeJavaScript(\"document.querySelector('#httpConfirmation .field').getBoundingClientRect().height\");",
  "            assert.ok(addressHeight > 0);",
  "            const [fieldLeft, confirmLeft, cancelLeft] = await contents.executeJavaScript(\"['#httpConfirmation .field', '#confirmHttp', '#dismissHttp'].map(selector => document.querySelector(selector).getBoundingClientRect().left)\");",
  "            assert.equal(confirmLeft, fieldLeft);",
  "            assert.ok(cancelLeft > confirmLeft);",
  "            await contents.executeJavaScript(\"document.getElementById('dismissHttp').click()\");",
  "            await waitForStep('loginForm');",
  "            assert.equal(await contents.executeJavaScript(\"document.querySelector('#loginForm .field').getBoundingClientRect().height\"), addressHeight);",
  "            assert.equal(await contents.executeJavaScript(\"document.getElementById('server').value\"), origin);",
  "            await contents.executeJavaScript(\"document.getElementById('login').click()\");",
  "            await waitForStep('httpConfirmation');",
  "            assert.equal(probe.service, undefined);",
  "            assert.equal(mock.state.configRequests, 0);",
  "            probe.confirmed = true;",
  "            await contents.executeJavaScript(\"document.getElementById('confirmHttp').click()\");",
  "        }",
  "    }",
  "    async function inspectImport(contents) {",
  "        if (importSeen)",
  "            return;",
  "        importSeen = true;",
  "        order.push(\"import\");",
  "        assert.ok(loginSeen && order.indexOf(\"login\") < order.indexOf(\"import\"));",
  "        assert.equal(probe.service.snapshot().phase, \"connected\");",
  "        assert.equal(probe.service.authState().connected, true);",
  "        readVault();",
  "        assert.equal(probe.hostStarts, 0);",
  "        assert.equal(probe.migrations, 0);",
  "        const preferences = contents.getLastWebPreferences();",
  "        assert.ok(preferences.sandbox && preferences.contextIsolation && preferences.webSecurity && !preferences.nodeIntegration);",
  "        const ui = await contents.executeJavaScript(\"({ import: !!document.getElementById('import'), skip: !!document.getElementById('skip') })\");",
  "        assert.ok(ui.import && ui.skip);",
  "        if (scenario === \"quit-at-import\") {",
  "            requestQuit({ scenario, credentialStored: true, importPageVisible: true, secure: true, imported: false });",
  "            return;",
  "        }",
  "        await contents.executeJavaScript(\"document.getElementById('import').click()\");",
  "    }",
  "    async function inspectReady() {",
  "        console.log(\"LOGIN-IMPORT-STAGE inspect-ready\");",
  "        assert.equal(scenario, \"import-and-start\");",
  "        assert.ok(importSeen);",
  "        assert.equal(JSON.parse(readFileSync(join(home, \".web-import-decision.json\"), \"utf8\")).decision, \"imported\");",
  "        assert.equal(readFileSync(join(home, \"attachments/import-proof.txt\"), \"utf8\"), \"isolated enterprise login before import proof\");",
  "        assert.ok(existsSync(join(home, \"profiles/desktop/package.json\")));",
  "        assert.ok(existsSync(join(home, \"profiles/.dsh-profile-rename.json\")));",
  "        readVault();",
  "        const cookie = await probe.host.readyCookie();",
  "        console.log(\"LOGIN-IMPORT-STAGE private-cookie\");",
  "        const anonymous = await fetch(probe.ready.url, { redirect: \"manual\", signal: AbortSignal.timeout(15000) });",
  "        console.log(\"LOGIN-IMPORT-STAGE anonymous \" + anonymous.status);",
  "        assert.equal(anonymous.status, 401);",
  "        const admitted = await fetch(probe.ready.url, { headers: { cookie }, redirect: \"manual\", signal: AbortSignal.timeout(15000) });",
  "        console.log(\"LOGIN-IMPORT-STAGE authenticated \" + admitted.status);",
  "        assert.equal(admitted.status, 200);",
  "        assert.match(await admitted.text(), /<html/i);",
  "        console.log(\"LOGIN-IMPORT-STAGE normal-quit\");",
  "        requestQuit({ scenario, credentialStored: true, importPageVisible: true, secure: true, imported: true, authenticatedHtml: true });",
  "    }",
  "    const mockReady = import(pathToFileURL(join(project, \"scripts/mock-bisheng-enterprise.mjs\")).href).then(async ({ createMockEnterpriseServer }) => {",
  "        mock = createMockEnterpriseServer({ port: 0 });",
  "        loopback = await mock.listen();",
  "        // The mock advertises a LAN address but all traffic stays on its loopback socket.",
  "        origin = requireConfirmation ? 'http://192.168.1.20:3006' : loopback;",
  "        mock.state.origin = origin;",
  "    });",
  "    import(pathToFileURL(join(root, \"out/main/index.js\")).href).catch(fail);",
  "    app.whenReady().then(() => {",
  "        session.defaultSession.webRequest.onBeforeRequest({ urls: [\"http://*/*\", \"https://*/*\"] }, (details, callback) => {",
  "            const url = new URL(details.url);",
  "            const local = url.hostname === \"127.0.0.1\" || url.hostname === \"localhost\";",
  "            callback({ cancel: !local });",
  "            if (!local)",
  "                console.warn(\"LOGIN-IMPORT-BLOCKED-EXTERNAL \" + url.origin);",
  "        });",
  "    }).catch(fail);",
  "})();",
]
