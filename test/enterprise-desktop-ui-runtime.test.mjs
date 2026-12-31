import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const supported = process.platform === 'darwin' || process.platform === 'win32'
const SUCCESS = 'ENTERPRISE_DESKTOP_UI_SUCCESS '
const FAILURE = 'ENTERPRISE_DESKTOP_UI_FAILURE '
const DEVELOPMENT_PROFILE = 'enterprise-ui-test-dev'

function electronFixtureEnvironment() {
  // Pass process essentials without importing the developer's account configuration.
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|SystemRoot|WINDIR|ComSpec|PATHEXT|TMP|TEMP|TMPDIR|LANG|LC_[A-Z_]+|DISPLAY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR)$/i.test(key)))
}

async function availablePort() {
  const server = createServer()
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No temporary mobile port available')
  const port = address.port
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  return port
}

function terminateOwnedTree(child) {
  if (!child.pid) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5_000 })
  } else {
    try { process.kill(-child.pid, 'SIGKILL') } catch (error) { if (error.code !== 'ESRCH') throw error }
  }
}

async function runElectron(executable, fixture, environment) {
  // Use Electron's isolated test keychain for this macOS UI fixture. The
  // developer's login keychain may be locked or inaccessible in CI.
  const args = process.platform === 'darwin' ? [fixture, '--use-mock-keychain'] : [fixture]
  const child = spawn(executable, args, {
    cwd: fixture, env: environment, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe']
  })
  let output = ''
  let spawnError
  let timedOut = false
  let exited = false
  let stoppedAfterSuccess = false
  let shutdownTimer
  const append = chunk => {
    output = (output + chunk.toString()).slice(-256_000)
    if (shutdownTimer !== undefined || exited) return
    const markerAt = output.lastIndexOf(SUCCESS)
    if (markerAt < 0 || output.indexOf('\n', markerAt) < 0) return
    // app.quit() can block the main thread inside before-quit, so the fixture's
    // own exit timers never run. The UI marker is already complete; stop the tree.
    shutdownTimer = setTimeout(() => {
      if (exited) return
      stoppedAfterSuccess = true
      terminateOwnedTree(child)
    }, 3_000)
  }
  child.stdout.on('data', append)
  child.stderr.on('data', append)
  child.stdout.on('error', () => {})
  child.stderr.on('error', () => {})
  child.once('error', error => { spawnError = error })
  const deadline = setTimeout(() => {
    if (exited) return
    timedOut = true
    terminateOwnedTree(child)
  }, 140_000)
  try {
    const result = await new Promise(resolve => {
      let settled = false
      const finish = (code, signal) => {
        if (settled) return
        settled = true
        resolve({ code, signal })
      }
      // A Host or plugin child can inherit these pipes and keep `close` from
      // firing after Electron has already exited. Lifetime ends at `exit`.
      child.once('exit', (code, signal) => {
        exited = true
        const linger = setTimeout(() => {
          child.stdout.destroy()
          child.stderr.destroy()
          terminateOwnedTree(child)
          finish(code, signal)
        }, 1_000)
        child.once('close', () => {
          clearTimeout(linger)
          finish(code, signal)
        })
      })
    })
    return { ...result, output, timedOut, spawnError, stoppedAfterSuccess }
  } finally {
    clearTimeout(deadline)
    clearTimeout(shutdownTimer)
    if (!exited) terminateOwnedTree(child)
  }
}

it.skipIf(!supported).each([false, true])('opens authenticated settings and preserves Electron launcher actions (mobile download configured: %s)', async mobileConfigured => {
  const executable = createRequire(import.meta.url)('electron')
  if (typeof executable !== 'string') throw new Error('Run this suite in ordinary Node with the native Electron dependency installed')
  const fixture = await realpath(await mkdtemp(join(tmpdir(), 'dsh-enterprise-ui-')))
  let childFinished = false
  try {
    const directories = ['out/main', 'out/preload', 'app-data', 'logs', 'crashes', 'empty-web-home', 'os-home']
    for (const directory of directories) await mkdir(join(fixture, directory), { recursive: true })
    // These are inputs only. All generated code, profiles, credentials and logs remain in fixture.
    for (const directory of ['node_modules', 'build', '.build']) {
      await symlink(join(projectRoot, directory), join(fixture, directory), process.platform === 'win32' ? 'junction' : 'dir')
    }
    const sourceManifest = JSON.parse(await readFile(join(projectRoot, 'package.json'), 'utf8'))
    const version = sourceManifest.version
    await writeFile(join(fixture, 'package.json'), JSON.stringify({
      name: 'enterprise-desktop-ui-fixture', private: true, type: 'module', version, main: './launcher.cjs',
      dshDesktopProductRequired: true,
      dshDesktopIdentity: { productName: 'Enterprise UI Fixture', userDataDirectory: 'enterprise-ui-test', developmentUserDataDirectory: DEVELOPMENT_PROFILE },
      dshDesktopHostPlugins: ['dsh-desktop-enterprise', 'dsh-desktop-client-ui', 'dsh-desktop-workbenches']
    }))
    const dshHome = join(fixture, 'app-data', DEVELOPMENT_PROFILE, 'harness')
    await mkdir(dshHome, { recursive: true })
    await writeFile(join(dshHome, '.web-import-decision.json'), JSON.stringify({ decision: 'skipped', source: join(fixture, 'empty-web-home'), at: new Date().toISOString() }))
    await writeFile(join(fixture, 'launcher.cjs'), '(' + electronFixture.toString() + ')(' + JSON.stringify(mobileConfigured) + ')')
    const common = { absWorkingDir: projectRoot, bundle: true, packages: 'external', external: ['electron'], platform: 'node', target: 'node22', logLevel: 'silent', loader: { '.svg': 'text' } }
    await build({ ...common, format: 'esm', entryPoints: {
      index: join(projectRoot, 'packages/dsh-desktop-enterprise/desktop/main.ts'),
      host: join(projectRoot, 'src/host/index.ts')
    }, outdir: join(fixture, 'out/main') })
    await build({ ...common, format: 'cjs', entryPoints: {
      app: join(projectRoot, 'packages/dsh-desktop-enterprise/desktop/preload.ts'),
      'enterprise-chat': join(projectRoot, 'packages/dsh-desktop-enterprise/desktop/preload/enterprise-chat.ts')
    }, outdir: join(fixture, 'out/preload'), outExtension: { '.js': '.cjs' } })
    const environment = electronFixtureEnvironment()
    Object.assign(environment, {
      HOME: join(fixture, 'os-home'), USERPROFILE: join(fixture, 'os-home'),
      DSH_ENTERPRISE_UI_PROJECT: projectRoot,
      APPDATA: join(fixture, 'app-data'), LOCALAPPDATA: join(fixture, 'app-data'),
      DSH_HOME: dshHome, DSH_DEV_PROFILE: DEVELOPMENT_PROFILE,
      DSH_DEV_MOBILE_PORT: String(await availablePort()),
      DSH_DESKTOP_PRIMARY_RUNTIME_DIR: join(fixture, '.build/office-runtime/primary-runtime')
    })
    delete environment.ELECTRON_RUN_AS_NODE
    delete environment.NODE_OPTIONS
    const result = await runElectron(executable, fixture, environment)
    childFinished = true
    const evidence = result.output
    expect(result.spawnError, evidence).toBeUndefined()
    expect(result.timedOut, evidence).toBe(false)
    expect(evidence, evidence).not.toContain(FAILURE)
    // A clean exit is still checked. After the UI marker, a quit that never
    // returns is stopped by this test and is not a failed scenario.
    if (!result.stoppedAfterSuccess) {
      expect(result.signal, evidence).toBeNull()
      expect(result.code, evidence).toBe(0)
    }
    // app.quit() can turn a failed main process into exit 0: require UI proof as well.
    const marker = evidence.split(String.fromCharCode(10)).find(line => line.startsWith(SUCCESS))
    expect(marker, evidence).toBeDefined()
    const proof = JSON.parse(marker.slice(SUCCESS.length))
    expect(proof).toEqual({
      signedIn: true, bridge: true, securePreferences: true, hostEndpoint: 200, accountConnected: true,
      accountPhase: 'connected', desktopVersion: version, harnessVersion: expect.any(String), loginForm: false, workModeMounted: true,
      escapeClosed: true, accountRepairEntries: 0, accountPhoneEntries: 0, launcherRepairEntries: 1, launcherPhoneEntries: 1,
      wideLauncherAligned: true, mobileGuideVerified: mobileConfigured,
      repairDraftOpened: true
    })
    expect(proof.harnessVersion.length).toBeGreaterThan(0)
  } finally {
    // fixture is the realpath returned by our own mkdtemp, never a supplied/shared path.
    // runElectron waits for exit (or kills its owned process tree) before this cleanup.
    if (childFinished) await rm(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    else console.error('Enterprise UI fixture retained for diagnosis:', fixture)
  }
}, 160_000)

it.skipIf(!supported)('stacks Work welcome cases above native templates through the installed dock wrappers', async () => {
  const executable = createRequire(import.meta.url)('electron')
  if (typeof executable !== 'string') throw new Error('Run this suite in ordinary Node with the native Electron dependency installed')
  const [welcome, office, ppt] = await Promise.all([
    'packages/dsh-desktop-enterprise/welcome-cases-client.js',
    'packages/dsh-desktop-office/client.js',
    'packages/ppt-runtime/adapter/lib/client.js'
  ].map(path => readFile(join(projectRoot, path), 'utf8')))
  // Use the current native picker styles and class names when checking their composed layout.
  const officeCss = office.match(/\bconst css = `([^`]+)`/u)?.[1]
  const pptCss = ppt.match(/^\s*const css = ("(?:[^"\\]|\\.)+");$/m)?.[1]
  const pptClasses = ppt.match(/\bOfficePptHero_module_css_default = (\{[^}]+\});/u)?.[1]
  if (!officeCss || !pptCss || !pptClasses) throw new Error('Cannot load the shipped Office dock styles')
  const config = {
    welcome: 'data:text/javascript;base64,' + Buffer.from(welcome).toString('base64'),
    nativeStyles: officeCss + '\n' + JSON.parse(pptCss),
    ppt: JSON.parse(pptClasses)
  }
  const fixture = await realpath(await mkdtemp(join(tmpdir(), 'dsh-enterprise-welcome-')))
  try {
    await writeFile(join(fixture, 'package.json'), JSON.stringify({ name: 'enterprise-welcome-fixture', main: 'launcher.cjs' }))
    await writeFile(join(fixture, 'launcher.cjs'), '(' + welcomeDockElectronFixture.toString() + ')()')
    await writeFile(join(fixture, 'layout.js'), '(' + measureWelcomeDock.toString() + ')(' + JSON.stringify(config) + ')')
    const { output, code, spawnError, timedOut } = await runElectron(executable, fixture, electronFixtureEnvironment())
    expect(spawnError, output).toBeUndefined()
    expect(timedOut, output).toBe(false)
    expect(code, output).toBe(0)
    const marker = output.split('\n').find(line => line.startsWith(SUCCESS))
    expect(marker, output).toBeDefined()
    const measurements = JSON.parse(marker.slice(SUCCESS.length))
    expect(measurements).toHaveLength(6)
    for (const { seat, mode, combined, manual } of measurements) {
      const scenario = `${seat} / ${mode}`
      expect(combined, scenario).toEqual({ outlet: 'block', aligned: true, stacked: true, scroll: 'visible', clickable: true })
      expect(manual, scenario).toEqual({ outlet: 'contents', panel: 'absolute', scroll: 'auto' })
    }
  } finally {
    await rm(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}, 110_000)

function welcomeDockElectronFixture() {
  const { app, BrowserWindow } = require('electron')
  const { readFileSync } = require('node:fs')
  const { join } = require('node:path')
  app.setPath('userData', __dirname)
  app.whenReady().then(async () => {
    const window = new BrowserWindow({ show: false, width: 960, height: 720 })
    await window.loadURL('data:text/html,<meta charset=utf-8>')
    const result = await window.webContents.executeJavaScript(readFileSync(join(__dirname, 'layout.js'), 'utf8'))
    console.log('ENTERPRISE_DESKTOP_UI_SUCCESS ' + JSON.stringify(result))
    app.exit(0)
  }).catch(error => {
    console.error(error)
    app.exit(1)
  })
}

async function measureWelcomeDock({ welcome, nativeStyles, ppt }) {
  const setup = document.createElement('style')
  setup.textContent = nativeStyles + `
    .dshWorkContent{--dsh-composer-card-max-width:520px;--dsh-composer-side-clearance:18px}
    [data-composer-seat]{width:620px;margin:36px auto;min-height:120px}
    [data-composer-card]{width:520px;height:100px;margin:auto}
    [data-composer-dock]{display:flex;justify-content:center}
  `
  document.head.append(setup)
  // This browser fixture is serialized before execution, outside Vitest's module loader.
  const importModule = new Function('url', 'return import(url)')
  const { mountWelcomeCases } = await importModule(welcome)
  mountWelcomeCases({}, { locale: { register() {}, bind() {} }, slots: { inject() {} } }, {})
  const box = element => element.getBoundingClientRect()
  const measurements = []
  for (const seat of ['hero', 'composer']) {
    for (const mode of ['word', 'excel', 'ppt']) {
      const cases = '<div class="bsw-dock-root" data-bsw-case-templates><div class="bsw-dock" style="height:64px">Cases and reference heading</div></div>'
      const nativeButton = '<button type="button">Choose template</button>'
      const picker = mode === 'ppt'
        ? `<section class="${ppt.modeRoot}" data-placement="fixed"><div class="${ppt.templatePanel}" data-office-ppt-template-panel><div class="${ppt.templateViewport}" data-office-ppt-template-viewport>${nativeButton}</div></div></section>`
        : `<div class="dso-dock-root"><section class="dso-dock" data-office-dock="${mode}"><div class="dso-viewport">${nativeButton}</div></section></div>`
      // The installed list renderer places a display:contents wrapper around every contribution.
      const item = (plugin, markup) => `<div data-plugin="${plugin}" data-slot-item style="display:contents">${markup}</div>`
      const outlet = `<div data-slot="conversation.${seat}.dock" style="display:contents">${item('dsh-desktop-enterprise', cases)}${item(mode === 'ppt' ? 'dsh-ppt' : 'dsh-desktop-office', picker)}</div>`
      document.body.innerHTML = `<main class="dshWorkContent"><section data-content-phase="hero"><div data-conversation-scroll><div data-composer-seat><div data-composer-card></div>${seat === 'hero' ? outlet : `<div data-composer-dock>${outlet}</div>`}</div></div></section></main>`
      const slot = document.querySelector('[data-slot]')
      const casesRoot = slot.querySelector('.bsw-dock-root')
      const panel = slot.querySelector('[data-office-dock], [data-office-ppt-template-panel]')
      const viewport = panel.querySelector('.dso-viewport, [data-office-ppt-template-viewport]')
      const action = viewport.querySelector('button')
      const cardBounds = box(document.querySelector('[data-composer-card]'))
      const panelBounds = box(panel)
      const bounds = box(action)
      let clickable = false
      action.addEventListener('click', () => { clickable = true })
      document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)?.click()
      const combined = {
        outlet: getComputedStyle(slot).display,
        aligned: Math.abs(panelBounds.x - cardBounds.x) <= 1 && Math.abs(panelBounds.width - cardBounds.width) <= 1,
        stacked: panelBounds.top >= box(casesRoot).bottom,
        scroll: getComputedStyle(viewport).overflowY,
        clickable
      }
      casesRoot.closest('[data-slot-item]').remove()
      const manual = { outlet: getComputedStyle(slot).display, panel: getComputedStyle(panel).position, scroll: getComputedStyle(viewport).overflowY }
      measurements.push({ seat, mode, combined, manual })
    }
  }
  return measurements
}

function electronFixture(mobileConfigured) {
  const { app, shell, safeStorage, net } = require('electron')
  const { join } = require('node:path')
  const { pathToFileURL } = require('node:url')
  const root = __dirname
  app.setPath('appData', join(root, 'app-data'))
  app.setPath('userData', join(root, 'app-data', 'enterprise-ui-test-dev'))
  app.setPath('crashDumps', join(root, 'crashes'))
  const setLogs = app.setAppLogsPath.bind(app)
  app.setAppLogsPath = () => setLogs(join(root, 'logs'))
  app.setAppLogsPath()
  // Native OS protocol registration is unrelated to this UI regression and must not change the desktop.
  app.setAsDefaultProtocolClient = () => true
  // Exercise the real enterprise gate using only synthetic credentials and loopback SSO.
  app.commandLine.appendSwitch('use-mock-keychain')
  safeStorage.isEncryptionAvailable = () => true
  safeStorage.encryptString = text => Buffer.from('fixture-only:' + Buffer.from(text).toString('base64'))
  safeStorage.decryptString = bytes => {
    const value = Buffer.from(bytes).toString()
    if (!value.startsWith('fixture-only:')) throw new Error('Unexpected non-fixture credential')
    return Buffer.from(value.slice(13), 'base64').toString()
  }
  app.enableSandbox()
  let mock
  let origin
  let loginStarted = false
  shell.openExternal = async value => {
    const authorization = new URL(value)
    if (authorization.origin !== origin || authorization.pathname !== '/desktop-login') throw new Error('Unexpected external login URL')
    const response = await fetch(new URL('/__mock/authorize', origin), { method: 'POST', body: new URLSearchParams({ auth_id: authorization.searchParams.get('auth_id'), email: 'alice@demo.bisheng.local', password: 'WorkBuddy123!', decision: 'allow' }) })
    if (response.status !== 200) throw new Error('Fixture authorization failed')
    const html = await response.text()
    const callback = html.match(/location\.replace\(("[^"\n]+")\)/)
    if (!callback) throw new Error('Fixture login callback missing')
    const callbackUrl = new URL(JSON.parse(callback[1]))
    if (callbackUrl.hostname !== '127.0.0.1') throw new Error('Unexpected login callback host')
    if ((await fetch(callbackUrl)).status !== 200) throw new Error('Fixture callback failed')
  }
  app.on('web-contents-created', (_event, contents) => {
    contents.on('did-finish-load', () => {
      if (loginStarted || !contents.getURL().startsWith('data:text/html')) return
      void (async () => {
        await mockReady
        if (!await contents.executeJavaScript('!!document.getElementById("server") && !!document.getElementById("login")')) return
        loginStarted = true
        await contents.executeJavaScript('document.getElementById("server").value = ' + JSON.stringify(origin) + '; document.getElementById("server").dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("login").click()')
      })().catch(error => finish(error))
    })
  })
  let finished = false
  let running = false
  const deadline = setTimeout(() => finish(new Error('Enterprise UI fixture deadline exceeded')), 120_000)
  function finish(error, result) {
    if (finished) return
    finished = true
    clearTimeout(deadline)
    if (error) console.error('ENTERPRISE_DESKTOP_UI_FAILURE ' + JSON.stringify({ message: error.message }))
    else console.log('ENTERPRISE_DESKTOP_UI_SUCCESS ' + JSON.stringify(result))
    const code = error ? 1 : 0
    process.exitCode = code
    // Arm the force-exit before app.quit(). before-quit can block the main
    // thread, and a timer scheduled after that call never runs.
    setTimeout(() => { app.exit(code); process.exit(code) }, 1_000)
    app.quit()
  }
  app.on('browser-window-created', (_event, window) => {
    window.webContents.on('did-finish-load', async () => {
      if (finished || running || window.webContents.getURL() !== 'dsh-app://app/') return
      running = true
      try {
        const preferences = window.webContents.getLastWebPreferences()
        if (!preferences.sandbox || !preferences.contextIsolation || preferences.nodeIntegration || !preferences.webSecurity) throw new Error('Application security preferences changed')
        const result = await window.webContents.executeJavaScript('(' + async function (hasDownload) {
          const waitFor = (selector, absent = false, timeout = 30_000) => new Promise((resolve, reject) => {
            const check = () => absent ? !document.querySelector(selector) : document.querySelector(selector)
            if (check()) return resolve(check())
            const observer = new MutationObserver(() => { if (check()) { observer.disconnect(); clearTimeout(timer); resolve(check()) } })
            const timer = setTimeout(() => { observer.disconnect(); reject(new Error('Missing UI state: ' + selector)) }, timeout)
            observer.observe(document.documentElement, { childList: true, attributes: true, subtree: true })
          })
          await waitFor('#dsh-panel-work')
          await waitFor('[data-dsh-account-launcher]')
          await waitFor('[data-dsh-account-launcher] button[aria-label*="Alice"]')
          if (typeof window.dshEnterpriseChat?.state !== 'function' || typeof window.dshDesktopEnterprise?.settingsInfo !== 'function') throw new Error('Enterprise preload bridge missing')
          const info = await window.dshDesktopEnterprise.settingsInfo()
          const response = await fetch('/api/enterprise.state')
          if (response.status !== 200) throw new Error('Enterprise Host state endpoint failed: ' + response.status)
          const account = await response.json()
          if (account.connected !== true || account.phase !== 'connected') {
            const phase = ['disabled', 'idle', 'authorizing', 'refreshing', 'connected', 'degraded', 'reauthRequired', 'error'].includes(account.phase) ? account.phase : 'invalid'
            throw new Error('Fixture must reach the UI with its authenticated account: ' + JSON.stringify({
              connected: typeof account.connected === 'boolean' ? account.connected : 'missing', phase,
              secureStorageAvailable: typeof account.secureStorageAvailable === 'boolean' ? account.secureStorageAvailable : 'missing'
            }))
          }
          if (hasDownload) {
            // The loopback platform does not serve Chat. Select its empty native Work session.
            const work = await waitFor('[data-row-key^="session:"]', false, 6_000)
            work.click()
            await waitFor('#dsh-panel-work:not([hidden])', false, 5_000)
            await waitFor('[data-dsh-mobile-guide]', false, 12_000)
            await waitFor('[data-dsh-mobile-settings-ready]', false, 5_000)
          } else if (document.querySelector('[data-dsh-mobile-guide]')) throw new Error('Legacy profile unexpectedly shows a promotion')
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          const trigger = await waitFor('[data-dsh-account-launcher] button[aria-haspopup="menu"]')
          if (!trigger || trigger.disabled) throw new Error('Account launcher is unavailable')
          const utilitySelector = '[data-slot="settings.launcher.action"] [data-dsh-desktop-utilities]'
          const wideUtilities = utilitySelector + '[data-wide="true"]'
          const repairButton = await waitFor(wideUtilities + ' button[data-dsh-repair-entry]')
          const phoneButton = await waitFor(wideUtilities + ' button[data-dsh-mobile-entry]')
          const triggerRect = trigger.getBoundingClientRect()
          const repairRect = repairButton.getBoundingClientRect()
          const phoneRect = phoneButton.getBoundingClientRect()
          const centerY = rect => rect.top + rect.height / 2
          const before = (left, right) => left.right <= right.left + 1
          const visibleActions = hasDownload ? [repairRect] : [repairRect, phoneRect]
          const wideLauncherAligned = [triggerRect, ...visibleActions].every(rect => rect.width > 0 && rect.height > 0) &&
            visibleActions.every(rect => Math.abs(centerY(rect) - centerY(triggerRect)) <= 2) &&
            before(triggerRect, repairRect) && (hasDownload ? phoneRect.width === 0 : before(repairRect, phoneRect))
          if (!wideLauncherAligned) {
            throw new Error('Wide launcher controls must share one row: ' + JSON.stringify({ account: triggerRect, repair: repairRect, phone: phoneRect }))
          }
          trigger.click()
          const menu = await waitFor('.dshAccountMenu[role="menu"]')
          if (Boolean(menu.querySelector('[data-dsh-mobile-menu]')) !== hasDownload) throw new Error('Unexpected mobile menu visibility')
          const buttons = Array.from(menu.querySelectorAll('button'))
          // MenuItemButton renders shortcut keycaps inside the button, outside its label.
          const menuLabel = button => {
            const copy = button.cloneNode(true)
            copy.querySelectorAll('[aria-hidden="true"]').forEach(node => node.remove())
            return copy.textContent.trim()
          }
          const accountRepairEntries = buttons.filter(button => /^(维修 Agent|Repair Agent)$/.test(menuLabel(button))).length
          const accountPhoneEntries = buttons.filter(button => /^(连接手机|Connect phone)$/.test(menuLabel(button))).length
          const launcherRepair = Array.from(document.querySelectorAll('button[data-dsh-repair-entry]'))
          const launcherPhone = Array.from(document.querySelectorAll('button[data-dsh-mobile-entry]'))
          if ([...launcherRepair, ...launcherPhone].some(button => menu.contains(button) || !button.closest(utilitySelector))) {
            throw new Error('Repair and phone must be mounted in the launcher contribution outside the account menu')
          }
          const accountSettings = buttons.find(button => /^(账号设置|Account settings)$/.test(menuLabel(button)))
          if (accountSettings) throw new Error('Duplicate account settings menu item should be removed')
          const settings = buttons.find(button => /^(设置|Settings)$/.test(menuLabel(button)))
          if (!settings) throw new Error('General settings menu item missing')
          // The settings shell closes an already-open dialog when the launch
          // onboarding step first appears. That step can land after this menu is
          // used, including on installs that skip the notice itself.
          const dismissOnboarding = async () => {
            const dialog = document.querySelector('.dshDeskOnbDialog')
            if (!dialog) return
            const later = Array.from(dialog.querySelectorAll('button')).find(button => /^(稍后再说|Maybe later)$/.test(button.textContent.trim()))
            if (!later) throw new Error('Onboarding notice is missing the later action')
            later.click()
            await waitFor('.dshDeskOnbDialog', true)
          }
          const openGeneralSettings = async () => {
            if (document.querySelector('[data-shortcut-modal="settings"]')) return
            let currentMenu = document.querySelector('.dshAccountMenu[role="menu"]')
            if (!currentMenu) {
              const currentLauncher = document.querySelector('[data-dsh-account-launcher]')
              const currentTrigger = currentLauncher?.querySelector('button[aria-haspopup="menu"]')
              if (!currentTrigger || currentTrigger.disabled) throw new Error('Account launcher is unavailable')
              currentTrigger.click()
              currentMenu = await waitFor('.dshAccountMenu[role="menu"]', false, 2_000)
            }
            const currentSettings = Array.from(currentMenu.querySelectorAll('button')).find(button => /^(设置|Settings)$/.test(menuLabel(button)))
            if (!currentSettings) throw new Error('General settings menu item missing')
            currentSettings.click()
            await waitFor('[data-shortcut-modal="settings"]', false, 2_000)
          }
          await dismissOnboarding()
          settings.click()
          const identityDeadline = Date.now() + 30_000
          while (!document.querySelector('.dshEnterprise .dshEnterpriseIdentity')) {
            if (Date.now() >= identityDeadline) throw new Error('Missing UI state: .dshEnterprise .dshEnterpriseIdentity')
            await dismissOnboarding()
            if (!document.querySelector('[data-shortcut-modal="settings"]')) {
              try { await openGeneralSettings() } catch { /* The launch onboarding step can close Settings again before it paints. */ }
            }
            await new Promise(resolve => setTimeout(resolve, 50))
          }
          const loginForm = Boolean(document.querySelector('.dshEnterprise input[placeholder="https://bisheng.example.com"]'))
          if (loginForm) throw new Error('Authenticated settings unexpectedly show a login form')
          let mobileGuideVerified = false
          if (hasDownload) {
            const nav = Array.from(document.querySelectorAll('[data-shortcut-modal="settings"] nav button'))
            const access = nav.find(button => /^(手机访问|Mobile access)$/i.test(button.textContent.trim()))
            if (!access) throw new Error('Mobile access section missing')
            access.click()
            const page = await waitFor('[data-dsh-mobile-access]')
            const pair = page.querySelector('[data-dsh-mobile-pair]')
            const redownload = page.querySelector('[data-dsh-mobile-redownload]')
            if (!pair?.getClientRects().length || !redownload?.getClientRects().length || pair.disabled || redownload.disabled) {
              throw new Error('Settings must keep both mobile download and browser pairing available')
            }
            redownload.click()
            const qr = await waitFor('[data-dsh-mobile-qr]')
            const close = qr.closest('.dshMobileAccess')?.querySelector('button.dshMobileBack')
            if (!close || !qr.getClientRects().length) throw new Error('Download dialog is not visible or dismissible')
            close.click()
            await waitFor('[data-dsh-mobile-qr]', true)
            await waitFor('[data-dsh-mobile-access]')
            mobileGuideVerified = true
          }
          return { signedIn: true, bridge: true, hostEndpoint: response.status, accountConnected: account.connected, accountPhase: account.phase,
            desktopVersion: info.desktopVersion, harnessVersion: info.harnessVersion, loginForm, workModeMounted: true,
            accountRepairEntries, accountPhoneEntries, launcherRepairEntries: launcherRepair.length, launcherPhoneEntries: launcherPhone.length,
            wideLauncherAligned, mobileGuideVerified }
        }.toString() + ')(' + JSON.stringify(mobileConfigured) + ')')
        await window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
        window.webContents.focus()
        window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
        window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
        await window.webContents.executeJavaScript('(' + async function () {
          if (!document.querySelector('[data-shortcut-modal="settings"]')) return
          await new Promise((resolve, reject) => {
            const observer = new MutationObserver(() => {
              if (!document.querySelector('[data-shortcut-modal="settings"]')) { observer.disconnect(); clearTimeout(timer); resolve() }
            })
            const timer = setTimeout(() => { observer.disconnect(); reject(new Error('Settings did not close on native Escape')) }, 5_000)
            observer.observe(document.documentElement, { childList: true, subtree: true })
          })
        }.toString() + ')()')
        if (mobileConfigured) {
          await window.webContents.executeJavaScript('(' + async function () {
            const until = async (selector, absent = false) => {
              const end = Date.now() + 5_000
              while (Date.now() < end) {
                const element = document.querySelector(selector)
                if (absent ? !element : element?.getClientRects().length) return element
                await new Promise(resolve => setTimeout(resolve, 25))
              }
              throw new Error((absent ? 'Unexpected ' : 'Missing ') + selector)
            }
            const verifyDownload = async (source, expectedQr) => {
              source.click()
              const qr = await until('[data-dsh-mobile-qr]')
              const image = qr.matches('img') ? qr : qr.querySelector('img')
              if (!image) throw new Error('Download modal is missing a QR image')
              await image.decode()
              if (image.src !== expectedQr || !image.naturalWidth || !image.src.startsWith('data:image/')) throw new Error('Download QR is not locally rendered')
              qr.closest('[role="dialog"]').querySelector('button[aria-label]').click()
              await until('[data-dsh-mobile-qr]', true)
            }
            const guide = await until('[data-dsh-mobile-guide]')
            const download = guide.querySelector('[data-dsh-mobile-download]')
            const dismiss = guide.querySelector('[data-dsh-mobile-dismiss]')
            if (!download || !dismiss) throw new Error('Missing mobile guide actions')
            for (const action of [download, dismiss]) {
              const box = action.getBoundingClientRect()
              if (!action.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))) {
                throw new Error('Mobile guide action is obscured')
              }
            }
            const smallQr = download.querySelector('img')
            await smallQr.decode()
            await verifyDownload(download, smallQr.src)
            const card = await until('[data-dsh-mobile-guide]')
            card.querySelector('[data-dsh-mobile-dismiss]').click()
            await until('[data-dsh-mobile-guide]', true)
            const hint = await until('[data-dsh-mobile-hint]')
            const trigger = await until('[data-dsh-account-launcher] button[aria-haspopup="menu"]')
            if (hint.getBoundingClientRect().bottom > trigger.getBoundingClientRect().top + 1) throw new Error('Mobile hint covers the account trigger')
            trigger.click()
            await until('[data-dsh-mobile-hint]', true)
            const entry = await until('.dshAccountMenu [data-dsh-mobile-menu]')
            await verifyDownload(entry.closest('button'), smallQr.src)
            await until('[data-dsh-mobile-guide]', true)
          }.toString() + ')()')
        }
        const openRepairFromLauncher = async () => {
          const repairPageLoaded = new Promise(resolve => window.webContents.once('did-finish-load', resolve))
          await window.webContents.executeJavaScript('(' + function () {
            const repair = document.querySelector('[data-slot="settings.launcher.action"] [data-dsh-desktop-utilities] button[data-dsh-repair-entry]')
            if (!repair || repair.disabled) throw new Error('Repair Agent launcher button is unavailable after closing settings')
            repair.click()
          }.toString() + ')()')
          await repairPageLoaded
        }
        const waitForRepairDraft = () => window.webContents.executeJavaScript('(' + async function () {
          const hasRepairDraft = () => Array.from(document.querySelectorAll('#dsh-panel-work [contenteditable="true"]')).some(editor =>
            /请协助排查使用中的问题|Help diagnose a problem during use/.test(editor.textContent))
          if (hasRepairDraft()) return
          await new Promise((resolve, reject) => {
            const observer = new MutationObserver(() => {
              if (hasRepairDraft()) { observer.disconnect(); clearTimeout(timer); resolve() }
            })
            // A busy release runner can finish session restore after the first paint.
            const timer = setTimeout(() => { observer.disconnect(); reject(new Error('Repair Agent draft did not appear in the work composer')) }, 40_000)
            observer.observe(document.documentElement, { childList: true, characterData: true, subtree: true })
          })
        }.toString() + ')()')
        await openRepairFromLauncher()
        try {
          await waitForRepairDraft()
        } catch (error) {
          if (!String(error && error.message || error).includes('Repair Agent draft did not appear')) throw error
          // The first navigation can consume the draft before the composer accepts it.
          await openRepairFromLauncher()
          await waitForRepairDraft()
        }
        finish(null, { ...result, securePreferences: true, escapeClosed: true, repairDraftOpened: true })
      } catch (error) { finish(error) }
    })
  })
  // Keep native import out of Vitest's SSR rewrite when serializing this launcher function.
  const importModule = new Function('url', 'return import(url)')
  const mockReady = importModule(pathToFileURL(join(process.env.DSH_ENTERPRISE_UI_PROJECT, 'scripts/mock-bisheng-enterprise.mjs')).href).then(async ({ createMockEnterpriseServer }) => {
    mock = createMockEnterpriseServer({ port: 0 })
    origin = await mock.listen()
    // The shared loopback mock models a legacy deployment without /profile.
    // Only supply this one optional response in the configured scenario.
    if (mobileConfigured) {
      const originalFetch = net.fetch.bind(net)
      net.fetch = async (input, init) => {
        if (input !== origin + '/api/v1/dsh/profile') return originalFetch(input, init)
        if (init?.method !== 'GET' || !new Headers(init.headers).has('authorization')) return new Response(null, { status: 401 })
        const user = mock.state.users.get('user-alice')
        return Response.json({
          user: { id: user.id, username: user.username, display_name: user.displayName },
          tenant: user.tenant,
          mobile_app: { used: false, download_url: 'https://example.com/mobile' }
        })
      }
    }
  })
  app.on('will-quit', () => { void mock?.close() })
  mockReady.then(() => importModule(pathToFileURL(join(root, 'out/main/index.js')).href)).catch(error => finish(error))
}
