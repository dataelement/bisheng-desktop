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
  const child = spawn(executable, [fixture], {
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
  }, 95_000)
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

it.skipIf(!supported)('opens account settings and keeps repair and phone in the real Electron launcher', async () => {
  const executable = createRequire(import.meta.url)('electron')
  if (typeof executable !== 'string') throw new Error('Run this suite in ordinary Node with the native Electron dependency installed')
  const fixture = await realpath(await mkdtemp(join(tmpdir(), 'dsh-enterprise-ui-')))
  let childFinished = false
  try {
    const directories = ['out/main', 'out/preload', 'app-data', 'logs', 'crashes', 'empty-web-home']
    for (const directory of directories) await mkdir(join(fixture, directory), { recursive: true })
    // These are inputs only. All generated code, profiles, credentials and logs remain in fixture.
    for (const directory of ['node_modules', 'build', '.build']) {
      await symlink(join(projectRoot, directory), join(fixture, directory), process.platform === 'win32' ? 'junction' : 'dir')
    }
    const sourceManifest = JSON.parse(await readFile(join(projectRoot, 'package.json'), 'utf8'))
    const version = sourceManifest.version
    await writeFile(join(fixture, 'package.json'), JSON.stringify({
      name: 'enterprise-desktop-ui-fixture', private: true, type: 'module', version, main: './launcher.cjs',
      dshDesktopIdentity: { productName: 'Enterprise UI Fixture', userDataDirectory: 'enterprise-ui-test', developmentUserDataDirectory: DEVELOPMENT_PROFILE },
      dshDesktopHostPlugins: ['dsh-desktop-enterprise', 'dsh-desktop-client-ui', 'dsh-desktop-workbenches']
    }))
    const dshHome = join(fixture, 'app-data', DEVELOPMENT_PROFILE, 'harness')
    await mkdir(dshHome, { recursive: true })
    await writeFile(join(dshHome, '.web-import-decision.json'), JSON.stringify({ decision: 'skipped', source: join(fixture, 'empty-web-home'), at: new Date().toISOString() }))
    await writeFile(join(fixture, 'launcher.cjs'), '(' + electronFixture.toString() + ')()')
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
    for (const line of evidence.split('\n')) {
      if (/ENTERPRISE_REPAIR_DIAGNOSTIC|could not load model catalog/.test(line)) console.log(line)
    }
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
      signedOut: true, bridge: true, securePreferences: true, hostEndpoint: 200, accountConnected: false,
      accountPhase: 'idle', desktopVersion: version, harnessVersion: expect.any(String), loginForm: true, workModeMounted: true,
      escapeClosed: true, accountRepairEntries: 0, accountPhoneEntries: 0, launcherRepairEntries: 1, launcherPhoneEntries: 1,
      wideLauncherAligned: true,
      repairDraftOpened: true
    })
    expect(proof.harnessVersion.length).toBeGreaterThan(0)
  } finally {
    // fixture is the realpath returned by our own mkdtemp, never a supplied/shared path.
    // runElectron waits for exit (or kills its owned process tree) before this cleanup.
    if (childFinished) await rm(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    else console.error('Enterprise UI fixture retained for diagnosis:', fixture)
  }
}, 120_000)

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

function electronFixture() {
  const { app, ipcMain } = require('electron')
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
  const trace = (type, fields) => console.log('ENTERPRISE_REPAIR_DIAGNOSTIC ' + JSON.stringify({ type, ...fields }))
  const selectionKey = 'dsh.sessions.current'
  const markerKey = 'dsh.desktop.repair-navigation.v1'
  let repairRequested = false
  const originalOn = ipcMain.on.bind(ipcMain)
  ipcMain.on = (channel, listener) => {
    if (!['dsh:storage-sync', 'dsh:storage-load-sync'].includes(channel)) return originalOn(channel, listener)
    return originalOn(channel, (event, action) => {
      const result = listener(event, action)
      if (repairRequested && channel === 'dsh:storage-load-sync') {
        trace('snapshot', { current: event.returnValue?.[selectionKey], marker: event.returnValue?.[markerKey] })
      }
      if (repairRequested && channel === 'dsh:storage-sync' && [selectionKey, markerKey].includes(action?.key)) trace('write', action)
      return result
    })
  }
  const originalHandle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, listener) => {
    if (!channel.startsWith('dsh-desktop:repair-')) return originalHandle(channel, listener)
    return originalHandle(channel, async (event, ...args) => {
      try {
        if (channel === 'dsh-desktop:repair-open') repairRequested = true
        const result = await listener(event, ...args)
        trace('ipc', { channel, sessionId: args[0], ok: result?.ok, hasDraft: Boolean(result?.text && result?.token), error: result?.error })
        return result
      } catch (error) {
        trace('ipc error', { channel, error: String(error) })
        throw error
      }
    })
  }
  let finished = false
  let running = false
  const deadline = setTimeout(() => finish(new Error('Enterprise UI fixture deadline exceeded')), 80_000)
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
    window.webContents.on('console-message', details => {
      if (/desktop-repair|slot.*error|Uncaught/.test(details.message)) trace('renderer', { error: details.message.slice(0, 180) })
    })
    window.webContents.on('did-finish-load', async () => {
      if (finished || running || window.webContents.getURL() !== 'dsh-app://app/') return
      running = true
      try {
        const preferences = window.webContents.getLastWebPreferences()
        if (!preferences.sandbox || !preferences.contextIsolation || preferences.nodeIntegration || !preferences.webSecurity) throw new Error('Application security preferences changed')
        const result = await window.webContents.executeJavaScript('(' + async function () {
          const waitFor = (selector, absent = false, timeout = 30_000) => new Promise((resolve, reject) => {
            const check = () => absent ? !document.querySelector(selector) : document.querySelector(selector)
            if (check()) return resolve(check())
            const observer = new MutationObserver(() => { if (check()) { observer.disconnect(); clearTimeout(timer); resolve(check()) } })
            const timer = setTimeout(() => { observer.disconnect(); reject(new Error('Missing UI state: ' + selector)) }, timeout)
            observer.observe(document.documentElement, { childList: true, attributes: true, subtree: true })
          })
          await waitFor('#dsh-panel-work')
          const launcher = await waitFor('[data-dsh-account-launcher]')
          await waitFor('[data-dsh-account-launcher] button[aria-label*="Not signed in"], [data-dsh-account-launcher] button[aria-label*="未登录"]')
          if (typeof window.dshEnterpriseChat?.state !== 'function' || typeof window.dshDesktopEnterprise?.settingsInfo !== 'function') throw new Error('Enterprise preload bridge missing')
          const info = await window.dshDesktopEnterprise.settingsInfo()
          const response = await fetch('/api/enterprise.state')
          if (response.status !== 200) throw new Error('Enterprise Host state endpoint failed: ' + response.status)
          const account = await response.json()
          if (account.connected !== false || account.phase !== 'idle') {
            const phase = ['disabled', 'idle', 'authorizing', 'refreshing', 'connected', 'degraded', 'reauthRequired', 'error'].includes(account.phase) ? account.phase : 'invalid'
            throw new Error('Fixture must start with an empty signed-out account: ' + JSON.stringify({
              connected: typeof account.connected === 'boolean' ? account.connected : 'missing', phase,
              secureStorageAvailable: typeof account.secureStorageAvailable === 'boolean' ? account.secureStorageAvailable : 'missing'
            }))
          }
          const trigger = launcher.querySelector('button[aria-haspopup="menu"]')
          if (!trigger || trigger.disabled) throw new Error('Account launcher is unavailable')
          const utilitySelector = '[data-slot="settings.launcher.action"] [data-dsh-desktop-utilities]'
          const wideUtilities = utilitySelector + '[data-wide="true"]'
          const repairButton = await waitFor(wideUtilities + ' button[data-dsh-repair-entry]')
          const phoneButton = await waitFor(wideUtilities + ' button[data-dsh-mobile-entry]')
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          const triggerRect = trigger.getBoundingClientRect()
          const repairRect = repairButton.getBoundingClientRect()
          const phoneRect = phoneButton.getBoundingClientRect()
          const centerY = rect => rect.top + rect.height / 2
          const before = (left, right) => left.right <= right.left + 1
          const wideLauncherAligned = [triggerRect, repairRect, phoneRect].every(rect => rect.width > 0 && rect.height > 0) &&
            [repairRect, phoneRect].every(rect => Math.abs(centerY(rect) - centerY(triggerRect)) <= 2) &&
            before(triggerRect, repairRect) && before(repairRect, phoneRect)
          if (!wideLauncherAligned) {
            throw new Error('Wide launcher controls must share one row: ' + JSON.stringify({ account: triggerRect, repair: repairRect, phone: phoneRect }))
          }
          trigger.click()
          const menu = await waitFor('.dshAccountMenu[role="menu"]')
          const buttons = Array.from(menu.querySelectorAll('button'))
          const accountRepairEntries = buttons.filter(button => /^(维修 Agent|Repair Agent)$/.test(button.innerText.trim())).length
          const accountPhoneEntries = buttons.filter(button => /^(连接手机|Connect phone)$/.test(button.innerText.trim())).length
          const launcherRepair = Array.from(document.querySelectorAll('button[data-dsh-repair-entry]'))
          const launcherPhone = Array.from(document.querySelectorAll('button[data-dsh-mobile-entry]'))
          if ([...launcherRepair, ...launcherPhone].some(button => menu.contains(button) || !button.closest(utilitySelector))) {
            throw new Error('Repair and phone must be mounted in the launcher contribution outside the account menu')
          }
          const signIn = buttons.find(button => /登录企业账号|^Sign in$/.test(button.innerText.trim()))
          if (!signIn) throw new Error('Enterprise Sign in menu item missing')
          signIn.click()
          await waitFor('[data-shortcut-modal="settings"]')
          await waitFor('.dshEnterprise input[placeholder="https://bisheng.example.com"]')
          return { signedOut: true, bridge: true, hostEndpoint: response.status, accountConnected: account.connected, accountPhase: account.phase,
            desktopVersion: info.desktopVersion, harnessVersion: info.harnessVersion, loginForm: true, workModeMounted: true,
            accountRepairEntries, accountPhoneEntries, launcherRepairEntries: launcherRepair.length, launcherPhoneEntries: launcherPhone.length,
            wideLauncherAligned }
        }.toString() + ')()')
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
        const previousSelection = await window.webContents.executeJavaScript('(' + async function (cwd) {
          const existing = localStorage.getItem('dsh.sessions.current')
          if (existing) return existing
          const method = 'session/create'
          const response = await fetch('/api/' + method, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method, payload: { args: { request: { cwd } } } })
          })
          const { result } = await response.json()
          if (!response.ok || !result?.ok || typeof result.value?.sessionId !== 'string') {
            throw new Error('Could not create the original session for the storage-write replay')
          }
          return JSON.stringify({ sessionId: result.value.sessionId })
        }.toString() + ')(' + JSON.stringify(root) + ')')
        window.webContents.once('did-start-navigation', () => {
          trace('replay outgoing selection', { previousSelection })
          ipcMain.emit('dsh:storage-sync', { sender: window.webContents }, { type: 'set', key: selectionKey, val: previousSelection })
        })
        const repairPageLoaded = new Promise(resolve => window.webContents.once('did-finish-load', resolve))
        await window.webContents.executeJavaScript('(' + function () {
          const repair = document.querySelector('[data-slot="settings.launcher.action"] [data-dsh-desktop-utilities] button[data-dsh-repair-entry]')
          if (!repair || repair.disabled) throw new Error('Repair Agent launcher button is unavailable after closing settings')
          repair.click()
        }.toString() + ')()')
        await repairPageLoaded
        const state = ' (' + function () {
          const text = /请协助排查使用中的问题|Help diagnose a problem during use/
          return {
            current: localStorage.getItem('dsh.sessions.current'),
            repair: localStorage.getItem('dsh.desktop.repair-navigation.v1'),
            lang: [document.documentElement.lang, navigator.language],
            panel: Boolean(document.querySelector('#dsh-panel-work')),
            docks: Array.from(document.querySelectorAll('[data-slot="conversation.input.dock"]')).map(dock => dock.childElementCount),
            editors: Array.from(document.querySelectorAll('[contenteditable]'), editor => ({
              editable: editor.getAttribute('contenteditable'),
              panel: Boolean(editor.closest('#dsh-panel-work')),
              chars: editor.textContent.length,
              matches: text.test(editor.textContent),
              visible: editor.getBoundingClientRect().height > 0
            }))
          }
        }.toString() + ')()'
        trace('after load', await window.webContents.executeJavaScript(state))
        try { await window.webContents.executeJavaScript('(' + async function () {
          const hasRepairDraft = () => Array.from(document.querySelectorAll('#dsh-panel-work [contenteditable="true"]')).some(editor =>
            /请协助排查使用中的问题|Help diagnose a problem during use/.test(editor.textContent))
          if (hasRepairDraft()) return
          await new Promise((resolve, reject) => {
            const observer = new MutationObserver(() => {
              if (hasRepairDraft()) { observer.disconnect(); clearTimeout(timer); resolve() }
            })
            const timer = setTimeout(() => { observer.disconnect(); reject(new Error('Repair Agent draft did not appear in the work composer')) }, 15_000)
            observer.observe(document.documentElement, { childList: true, characterData: true, subtree: true })
          })
        }.toString() + ')()') } finally {
          trace('after observation', await window.webContents.executeJavaScript(state))
        }
        finish(null, { ...result, securePreferences: true, escapeClosed: true, repairDraftOpened: true })
      } catch (error) { finish(error) }
    })
  })
  // Keep native import out of Vitest's SSR rewrite when serializing this launcher function.
  const importModule = new Function('url', 'return import(url)')
  importModule(pathToFileURL(join(root, 'out/main/index.js')).href).catch(error => finish(error))
}
