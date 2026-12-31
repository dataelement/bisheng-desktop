import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

it.skipIf(!['darwin', 'win32'].includes(process.platform))('checks native Chat visibility, Work toolbar clicks and Library drag regions in Electron', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'enterprise-overlay-'))
  try {
    const source = await readFile('packages/dsh-desktop-enterprise/work-ui-client.js', 'utf8')
    const enterprise = await readFile('packages/dsh-desktop-enterprise/client.js', 'utf8')
    const modalCss = await readFile('node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css', 'utf8')
    const approvalsCss = enterprise.match(/\.dshApprovalsDialog[^{}]*\{[^}]+\}/)[0]
    const modesCss = /style\.dataset\.plugin = 'bisheng-work-ui'\s+style\.textContent = `([^`]*)`/.exec(source)[1]
    const helpers = source.slice(source.indexOf('function observeHostOverlays('), source.indexOf('const NAV_ICON_PATHS ='))
    await writeFile(join(directory, 'client.cjs'), helpers + '\ntry { (' + renderer.toString() + ')() } catch (error) { require("electron").ipcRenderer.send("overlay:result", error.stack) }')
    await writeFile(join(directory, 'main.cjs'), '(' + main.toString() + ')()')
    await writeFile(join(directory, 'page.html'), `<head><style id="enterprise-width">${approvalsCss}</style><style>${modalCss}</style></head><aside id="workspace-sidebar"></aside><div id="root"></div><style>
      html,body{margin:0;width:100%;height:100%}
      #root{margin-left:268px;height:100%}
      #workspace-sidebar{position:fixed;left:8px;top:100px;width:260px}
      #workspace-row{display:block;width:100%;height:32px}
      ${modesCss}
      [hidden]{display:none!important}
    </style>`)
    const executable = createRequire(import.meta.url)('electron')
    const environment = { ...process.env, OVERLAY_WORKSPACE_PACKAGE: fileURLToPath(new URL('../package.json', import.meta.url)) }
    delete environment.ELECTRON_RUN_AS_NODE
    const child = spawn(executable, [join(directory, 'main.cjs')], { env: environment, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', value => { output += value })
    child.stderr.on('data', value => { output += value })
    let timedOut = false
    // Windows CI previously finished in ~24s; keep enough margin for slower runners.
    const timeout = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 55000)
    const { code, signal } = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (code, signal) => resolve({ code, signal }))
    }).finally(() => clearTimeout(timeout))
    output += `\nElectron exit: code=${code}; signal=${signal}; timedOut=${timedOut}`
    expect(timedOut, output).toBe(false)
    expect(code, output).toBe(0)
    expect(output, output).toContain('NATIVE_OVERLAY_SUCCESS')
  } finally { await rm(directory, { recursive: true, force: true }) }
}, 60000)

function main() {
  const { app, BrowserWindow, WebContentsView, ipcMain } = require('electron')
  const { join } = require('node:path')
  if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
  app.setPath('userData', join(__dirname, 'profile'))
  const stage = value => console.log('NATIVE_OVERLAY_STAGE ' + value)
  let finished = false
  const finish = error => {
    if (finished) return
    finished = true
    // stdout is a pipe in Vitest. app.exit() can discard a queued console.log,
    // so flush the result before terminating Electron and its native child views.
    process.stdout.write((error ? 'NATIVE_OVERLAY_FAILURE ' + error : 'NATIVE_OVERLAY_SUCCESS') + '\n', () => app.exit(error ? 1 : 0))
  }
  ipcMain.on('overlay:stage', (_event, value) => stage(value))
  ipcMain.on('overlay:result', (_event, error) => finish(error))
  stage('app ready pending')
  app.whenReady().then(async () => {
    // Render real Chromium surfaces without competing for desktop focus or hover.
    const host = new BrowserWindow({
      width: 1000, height: 700, show: false, focusable: false, skipTaskbar: true,
      paintWhenInitiallyHidden: true,
      webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false }
    })
    const failVisible = () => { console.error('Overlay test window was shown or focused'); app.exit(1) }
    host.on('show', failVisible)
    host.on('focus', failVisible)
    if (host.isVisible() || host.isFocused()) return failVisible()
    const native = new WebContentsView({ webPreferences: { backgroundThrottling: false } })
    native.setVisible(false)
    host.contentView.addChildView(native)
    for (const [name, contents] of [['host', host.webContents], ['native', native.webContents]]) {
      contents.on('render-process-gone', (_event, details) => finish(`${name} renderer gone: ${JSON.stringify(details)}`))
    }
    stage('native page loading')
    await native.webContents.loadURL('data:text/html,<body style="background:green">Native Chat</body>')
    ipcMain.handle('overlay:present', (_event, value) => { native.setBounds(value.bounds); native.setVisible(value.visible); return {} })
    // Visibility changes precede the compositor surface. A static page may
    // already have painted by the time a frame subscription would be installed.
    ipcMain.handle('overlay:ready', async () => {
      const { width, height } = native.getBounds()
      if (!native.getVisible() || width < 2 || height < 2) return false
      try {
        const image = await native.webContents.capturePage({
          x: Math.floor(width / 2), y: Math.floor(height / 2), width: 1, height: 1
        })
        if (image.isEmpty()) return false
        // A blank frame is not the green native Chat fixture.
        const [blue, green, red] = image.toBitmap()
        return green > red && green > blue
      } catch (error) {
        if (error.message === 'UnknownVizError') return false
        throw error
      }
    })
    ipcMain.handle('overlay:capture', async () => ({ dataURL: (await native.webContents.capturePage()).toDataURL(), bounds: native.getBounds() }))
    ipcMain.handle('overlay:visible', () => native.getVisible())
    ipcMain.handle('overlay:bounds', () => native.getBounds())
    ipcMain.handle('overlay:pointer', async (_event, { x, y, click }) => {
      host.webContents.debugger.attach('1.3')
      try {
        const send = event => host.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { x, y, ...event })
        await send({ type: 'mouseMoved' })
        if (click) {
          await send({ type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 })
          await send({ type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 })
        }
      } finally { host.webContents.debugger.detach() }
    })
    stage('host page loading')
    await host.loadFile(join(__dirname, 'page.html'))
    stage('renderer starting')
    await host.webContents.executeJavaScript(require('node:fs').readFileSync(join(__dirname, 'client.cjs'), 'utf8'))
  }).catch(error => finish(error.stack))
}
function renderer() {
  const { ipcRenderer } = require('electron')
  const { readFileSync } = require('node:fs')
  const workspaceRequire = require('node:module').createRequire(process.env.OVERLAY_WORKSPACE_PACKAGE)
  window.React = workspaceRequire('react')
  window.hostPalette = () => undefined
  window.dshEnterpriseChat = { present: value => ipcRenderer.invoke('overlay:present', value), capture: () => ipcRenderer.invoke('overlay:capture') }
  const { createRoot } = workspaceRequire('react-dom/client')
  // The primitives exercised here do not use the client store.
  const modules = new Map([['@deepseek-ai/dsh-client-store', {}]])
  let primitives
  // Include the production portal styles and Chromium's anchor positioning.
  window.__ModuleLoader__ = { load({ chunk, factory, meta }) {
    const exports = factory(name => modules.get(name) ?? workspaceRequire(name))
    if (chunk) { modules.set(`./${chunk}`, exports); return }
    primitives = exports
    const styles = document.createElement('style')
    const { stylesheets } = meta()
    styles.textContent = ['HoverCard', 'MenuSurface', 'Menu', 'Modal', 'Button', 'Checkbox']
      .map(name => stylesheets[`src/client/${name}.module.css`].text({})).join('\n')
    document.head.append(styles)
  } }
  const bundle = workspaceRequire.resolve('@deepseek-ai/dsh-client-ui-primitives/client')
  window.eval(readFileSync(bundle, 'utf8'))
  if (typeof primitives.SegmentedTabs !== 'function') throw new Error('Production primitives bundle did not export SegmentedTabs')
  const { HoverCard, HoverCardGroup } = primitives
  const empty = { subscribe: () => () => {}, getSnapshot: () => null }
  document.documentElement.dataset.platform = process.platform
  let state = { mode: 'chat', phase: 'ready', connected: true, epoch: 1, conversationId: 'existing' }
  const project = { editor: null }
  const listeners = new Set()
  const navigation = { snapshot: () => state, subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) }, start: () => () => {}, projects: { snapshot: () => project, subscribe: () => () => {} }, deletion: empty, renaming: empty }
  const locale = { getSnapshot: () => ({ active: 'zh' }), subscribe: () => () => {} }
  const root = createRoot(document.getElementById('root'))
  root.render(React.createElement(DesktopModes, { work: null, navigation, t: key => key, locale }))
  const workspace = createRoot(document.getElementById('workspace-sidebar'))
  let trustedPointer = false
  workspace.render(React.createElement(HoverCardGroup, null, React.createElement(HoverCard, {
    anchor: React.createElement('button', { id: 'workspace-row', onPointerEnter: event => { trustedPointer = event.isTrusted } }, 'Workspace session'),
    content: React.createElement('div', { id: 'workspace-preview-content' }, 'Workspace session preview'),
    openDelayMs: 800, grouped: true
  })))
  const waitFor = async (stage, predicate) => {
    ipcRenderer.send('overlay:stage', stage)
    let timeout, expired = false
    try {
      await Promise.race([
        (async () => {
          while (!expired && !await predicate()) await new Promise(resolve => setTimeout(resolve, 20))
        })(),
        new Promise((_resolve, reject) => {
          timeout = setTimeout(() => {
            expired = true
            reject(new Error(`Native visibility did not converge: ${stage}; document.visibilityState=${document.visibilityState}`))
          }, 5000)
        })
      ])
    } finally { expired = true; clearTimeout(timeout) }
  }
  const visible = value => async () => await ipcRenderer.invoke('overlay:visible') === value
  ;(async () => {
    const container = document.createElement('div')
    container.style.display = 'flex'
    container.innerHTML = '<div role="dialog" class="dialog dshApprovalsDialog"></div>'
    document.body.append(container)
    for (const width of [1240, 720]) {
      container.style.width = width + 'px'
      for (const position of ['prepend', 'append']) {
        document.head[position](document.getElementById('enterprise-width'))
        const actual = container.firstElementChild.getBoundingClientRect().width
        if (actual !== Math.min(1080, width)) throw new Error(`Approvals width ${actual} at ${width} (${position})`)
      }
    }
    container.remove()
    await waitFor('initial Chat', visible(true))
    await waitFor('initial native Chat pixels', () => ipcRenderer.invoke('overlay:ready'))
    const modal = document.createElement('div'); modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.textContent = 'Confirmation'
    document.body.append(modal); await waitFor('modal opens', visible(false))
    modal.remove(); await waitFor('modal closes', visible(true))
    await waitFor('native Chat pixels before menu', () => ipcRenderer.invoke('overlay:ready'))
    const menu = document.createElement('div'); menu.setAttribute('role', 'menu'); menu.style.cssText = 'position:fixed;inset:100px auto auto 320px;width:200px;height:100px;background:white'; menu.textContent = 'Menu'
    document.body.append(menu); await waitFor('menu opens', visible(false))
    await waitFor('menu paint gate releases', () => !menu.hasAttribute('data-dsh-native-overlay-pending'))
    if (!document.querySelector('[data-dsh-native-frame]')) throw new Error('Native screenshot backing missing')
    menu.remove(); await waitFor('menu closes', visible(true))
    await waitFor('native Chat pixels before preview', () => ipcRenderer.invoke('overlay:ready'))
    await waitFor('workspace row mounts', () => document.getElementById('workspace-row'))
    await ipcRenderer.invoke('overlay:pointer', { x: 100, y: 116 })
    await waitFor('trusted workspace hover', () => trustedPointer)
    const preview = () => document.getElementById('workspace-preview-content')?.parentElement
    await waitFor('workspace preview opens', preview)
    const card = preview()
    const chatBounds = await ipcRenderer.invoke('overlay:bounds')
    const cardBounds = card.getBoundingClientRect()
    if (cardBounds.right <= chatBounds.x || cardBounds.left >= chatBounds.x + chatBounds.width ||
      cardBounds.bottom <= chatBounds.y || cardBounds.top >= chatBounds.y + chatBounds.height) {
      throw new Error('Workspace preview does not overlap the Chat view')
    }
    await waitFor('workspace preview yields native Chat', visible(false))
    await waitFor('workspace preview paint gate releases', () => card.checkVisibility({ opacityProperty: true }))
    if (!document.querySelector('[data-dsh-native-frame]')) throw new Error('Native screenshot backing missing for workspace preview')
    await ipcRenderer.invoke('overlay:pointer', { x: 80, y: 52 })
    await waitFor('workspace preview closes', () => !preview())
    await waitFor('workspace preview restores native Chat', visible(true))
    document.querySelector('.dshModes').hidden = true; await waitFor('host seat hides', visible(false))
    document.querySelector('.dshModes').hidden = false; await waitFor('host seat restores', visible(true))
    if (process.platform === 'darwin') {
      state = { ...state, phase: 'loading', connected: false }
      for (const notify of listeners) notify()
      await waitFor('loading hides native Chat below host drag strip', async () => (await ipcRenderer.invoke('overlay:visible')) === false && (await ipcRenderer.invoke('overlay:bounds')).y === 48)
      state = { ...state, phase: 'ready', connected: true }
      for (const notify of listeners) notify()
      await waitFor('ready restores native Chat after loading', visible(true))
      state = { ...state, path: '/knowledge' }
      for (const notify of listeners) notify()
      await waitFor('module below macOS drag strip', async () => (await ipcRenderer.invoke('overlay:bounds')).y === 48)
      const strip = () => getComputedStyle(document.getElementById('dsh-panel-chat'), '::after')
      if (strip().webkitAppRegion !== 'drag' || strip().height !== '48px' || parseFloat(strip().width) !== innerWidth - 268) {
        throw new Error('Module drag strip does not cover the reserved title bar')
      }
      document.body.append(modal)
      await waitFor('modal disables module drag strip', () => strip().width === '0px')
      modal.remove()
      await waitFor('module drag strip restored', () => parseFloat(strip().width) > 0)
    }
    workspace.unmount()
    const showWork = (work, activePanelId) => {
      state = { ...state, mode: 'work', path: undefined, workLanding: false, activePanelId, panelOpen: activePanelId !== null }
      root.render(React.createElement(DesktopModes, { work, navigation, t: key => key, locale }))
    }
    const click = async button => {
      const box = button.getBoundingClientRect()
      const x = box.x + box.width / 2, y = box.y + box.height / 2
      const hit = document.elementFromPoint(x, y)
      if (!button.contains(hit)) throw new Error(`${button.textContent} blocked at ${x},${y} by ${hit?.className}`)
      await ipcRenderer.invoke('overlay:pointer', { x, y, click: true })
    }
    const actions = ['Refresh', 'Filter', 'Back']
    const clicked = []
    const toolbar = React.createElement('div', { role: 'toolbar' }, ...actions.map(action =>
      React.createElement('button', { key: action, style: { WebkitAppRegion: 'no-drag' },
        onClick: event => { if (event.isTrusted) clicked.push(action) } }, action)))
    showWork(toolbar, null)
    await waitFor('non-landing Workbench', () => document.querySelector('[role=toolbar]'))
    await waitFor('Work hides native Chat', visible(false))
    for (const platform of ['darwin', 'win32', 'linux']) {
      document.documentElement.dataset.platform = platform
      clicked.length = 0
      for (const button of document.querySelectorAll('[role=toolbar] button')) await click(button)
      if (clicked.join() !== actions.join()) throw new Error(`${platform} toolbar received ${clicked}`)
    }
    const { installWorkFiles } = workspaceRequire('./packages/dsh-desktop-enterprise/work-files-client.js')
    const sessions = { projectionsBySession: {} }
    const slots = {}, cleanup = []
    const local = [{ sessionId: 'session', sourceId: 'local', filename: 'Local.docx', seq: 1, index: 0 }]
    const cloud = { items: [{ source_id: 'cloud', file_id: 'file', version_id: 'version', filename: 'Cloud.xlsx' }] }
    const uploadPreview = Promise.withResolvers()
    let respondToList
    window.fetch = async (_url, { body }) => {
      const { operation } = JSON.parse(body)
      if (operation === 'chatList') return Response.json({ items: [], next_cursor: null, history_state: 'complete' })
      if (operation === 'list') return new Promise(resolve => {
        respondToList = status => {
          respondToList = undefined
          resolve(Response.json({ local, cloud }, { status }))
        }
      })
      if (operation === 'prepare') return uploadPreview.promise
      if (operation === 'destinations') return Response.json({ items: [{ id: 1, name: 'Space' }] })
      throw new Error(`Unexpected Library operation: ${operation}`)
    }
    installWorkFiles({
      slots: { inject: (_, fn) => fn(), register: ({ name }, view) => { slots[name] = view } },
      sessions: { list: { subscribe: empty.subscribe, getSnapshot: () => sessions } },
      effect: fn => cleanup.push(fn()), locale: { register: () => {}, bind: () => key => ({ title: '资料库', private: '仅本人可见' })[key] ?? key }
    }, React, primitives, navigation)
    document.documentElement.dataset.platform = 'darwin'
    showWork(React.createElement(React.Fragment, null,
      React.createElement(slots.main), React.createElement(slots['shell.overlay'])), 'enterprise-work-files')
    const gap = () => document.querySelector('.bsFilesDrag')
    const draggable = () => gap()?.offsetWidth > 0 && getComputedStyle(gap()).webkitAppRegion === 'drag'
    const loadingWithDrag = () => respondToList && document.querySelector('.bsFiles[aria-busy=true]') && draggable()
    await waitFor('Library drag during initial load', loadingWithDrag)
    respondToList(503)
    const header = document.querySelector('.bsLibrary > header')
    const library = document.querySelector('.bsFiles')
    for (const clearance of [0, 160]) {
      library.style.width = clearance ? '360px' : '100%'
      library.style.setProperty('--dsh-frame-leading-clearance', clearance + 'px')
      document.body.toggleAttribute('data-ds-dark-theme', Boolean(clearance))
      const rect = gap().getBoundingClientRect()
      const title = header.querySelector('h1').getBoundingClientRect()
      const span = header.querySelector('span').getBoundingClientRect()
      const libraryRect = library.getBoundingClientRect()
      const headerRect = header.getBoundingClientRect()
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
      // Windows layout can land on fractional CSS pixels; keep a 1px slack so
      // subpixel rounding does not look like the drag gap covering the title.
      const slack = 1
      if (!draggable() || title.left + slack < libraryRect.left + clearance || rect.left + slack < title.right ||
          rect.right > span.left + slack ||
          rect.bottom > headerRect.bottom + slack ||
          hit !== gap()) {
        throw new Error(`Drag area exceeds the Library header gap with ${clearance}px leading clearance`)
      }
    }
    library.style.removeProperty('width')
    library.style.removeProperty('--dsh-frame-leading-clearance')
    document.body.removeAttribute('data-ds-dark-theme')
    await waitFor('Library retry', () => document.querySelector('.bsLibrary [role=alert] button'))
    await click(document.querySelector('.bsLibrary [role=alert] button'))
    await waitFor('Library drag during retry', loadingWithDrag)
    respondToList(200)
    await waitFor('Library refresh succeeds', () => !library.querySelector('[role=alert]') &&
      library.querySelector('.bsUpload') && library.getAttribute('aria-busy') === 'false')
    window.dispatchEvent(new Event('focus'))
    await waitFor('Library refresh with existing rows starts', () => respondToList)
    // Let React commit the refresh state before checking the still-pending request.
    await new Promise(resolve => requestAnimationFrame(resolve))
    if (!draggable()) throw new Error('Library drag disabled during background refresh')
    respondToList(200)
    for (const platform of ['win32', 'linux']) {
      document.documentElement.dataset.platform = platform
      if (draggable()) throw new Error(`Unexpected Library drag on ${platform}`)
    }
    document.documentElement.dataset.platform = 'darwin'
    document.documentElement.dataset.fullscreen = 'true'
    if (draggable()) throw new Error('Unexpected Library drag in fullscreen')
    delete document.documentElement.dataset.fullscreen
    await waitFor('Library exits fullscreen', draggable)
    library.inert = true
    if (draggable()) throw new Error('Inert Library must yield to the sidebar drawer')
    library.inert = false
    await waitFor('drawer restores Library drag', draggable)
    document.body.append(modal)
    await waitFor('modal disables Library drag', () => !draggable())
    modal.remove()
    await waitFor('modal restores Library drag', draggable)
    const fileDialog = title => document.querySelector(`.bsFileModal[role=dialog][aria-modal=true][aria-label="${title}"]`)
    const closeDialog = async title => {
      const cancel = () => fileDialog(title)?.querySelector('[data-modal-autofocus]:enabled')
      // The menu also suppresses drag. Check the dialog after the menu has gone.
      await waitFor(`${title} disables Library drag`, () => cancel() && !document.querySelector('.bsFileMenu') && !draggable())
      if (fileDialog(title).querySelector('[role=alert]')) throw new Error(`Failed to load ${title}`)
      await click(cancel())
      await waitFor(`${title} restores Library drag`, () => !fileDialog(title) && draggable())
    }
    await click(library.querySelector('.bsUpload'))
    await waitFor('upload preview pending disables Library drag', () => fileDialog('uploadTitle')?.querySelector('[role=status]') && !draggable())
    uploadPreview.resolve(Response.json({ ticket: 'preview', size: 1024, modified: 1 }))
    await closeDialog('uploadTitle')
    for (const [action, title] of [['remove', 'removeTitle'], ['add', 'add']]) {
      await click(library.querySelector('[aria-haspopup=menu][aria-label="more Cloud.xlsx"]'))
      const item = () => [...document.querySelectorAll('.bsFileMenu [role=menuitem]')].find(node => node.textContent === action)
      await waitFor(`Library menu offers ${action}`, item)
      await click(item())
      await closeDialog(title)
    }
    root.unmount(); await waitFor('unmount', visible(false))
    cleanup.forEach(dispose => dispose?.())
    ipcRenderer.send('overlay:result')
  })().catch(error => ipcRenderer.send('overlay:result', error.stack))
}
