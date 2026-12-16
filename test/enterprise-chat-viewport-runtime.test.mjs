import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { chatDialogViewportScript } from '../packages/dsh-desktop-enterprise/desktop/chat-dialog-viewport'
import { chatLayoutCss } from '../packages/dsh-desktop-enterprise/desktop/chat-layout'

it.skipIf(!['darwin', 'win32'].includes(process.platform))('fits Chat controls during a native resize before the updated presentation arrives', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'enterprise-chat-viewport-'))
  try {
    const viewport = chatDialogViewportScript({
      x: 180, y: 48, width: 720, height: 602, windowWidth: 900, windowHeight: 650,
      background: '#ffffff', landingComposerWidth: 660, landingComposerCenter: 370
    })
    const entry = join(directory, 'main.cjs')
    await writeFile(entry, `(${verifyNativeViewport})(${JSON.stringify(viewport)}, ${JSON.stringify(chatLayoutCss(process.platform))})`)
    const executable = createRequire(import.meta.url)('electron')
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const { stdout } = await promisify(execFile)(executable, [entry], { env, timeout: 25_000 })
    expect(stdout).toContain('CHAT_VIEWPORT_SUCCESS')
  } finally { await rm(directory, { recursive: true, force: true }) }
}, 30_000)

function verifyNativeViewport(viewport, layoutCss) {
  const assert = require('node:assert/strict')
  const { app, BrowserWindow, WebContentsView } = require('electron')
  const { join } = require('node:path')
  app.setPath('userData', join(__dirname, 'profile'))
  app.whenReady().then(async () => {
    const owner = new BrowserWindow({ width: 900, height: 650, useContentSize: true, show: false })
    const view = new WebContentsView({ webPreferences: { backgroundThrottling: false } })
    owner.contentView.addChildView(view)
    owner.showInactive()
    const html = `<!doctype html><html data-bisheng-surface="desktop"><style>
      body { margin: 0 }
      .dsh-chat-landing { --dsh-hero-stack-gap: 8px; --dsh-hero-controls-height: 32px }
      .dsh-chat-welcome-grid { display: grid; grid-template-columns: minmax(0, 1fr); height: 100vh; align-items: center }
      .dsh-chat-welcome-hero {
        box-sizing: border-box; width: 100%; padding-inline: 16px; margin-inline: auto;
        display: flex; flex-direction: column;
        gap: calc(12px + var(--dsh-hero-stack-gap) * 2 + var(--dsh-hero-controls-height));
      }
      .dsh-chat-headline { height: 34px }
      #composer { height: 116px }
      button { float: right }
      .nav-mask.active { opacity: 0 }
      @media (max-width: 767px) {
        .nav-mask { position: fixed; inset: 0; background: rgb(7 7 7 / 40%); opacity: 0; transition: all .5s }
        .nav-mask.active { opacity: 1 }
      }
      </style><div id="root"><div class="dsh-web-chat"><div class="dsh-chat-surface"><div class="dsh-chat-landing">
      <div class="dsh-chat-welcome-grid"><div class="dsh-chat-welcome-hero">
        <div class="dsh-chat-headline">Welcome</div><div id="composer"><button>Send</button></div>
      </div></div>
      </div></div><button class="nav-mask active"></button></div></div><div id="portal" role="dialog">Dialog</div></html>`
    const content = view.webContents
    await content.loadURL('data:text/html;charset=UTF-8,' + encodeURIComponent(html))
    await content.insertCSS(layoutCss)
    const sample = async (width, height) => {
      const deadline = Date.now() + 5000
      let result
      do {
        result = await content.executeJavaScript(`(() => {
          const box = selector => document.querySelector(selector).getBoundingClientRect()
          const { x, y, width, height } = box('#root')
          return { viewport: [innerWidth, innerHeight], root: [x, y, width, height],
            composer: [box('#composer').left, box('#composer').right],
            anchors: [box('.dsh-chat-headline').top, box('#composer').top],
            send: box('button').right, portal: getComputedStyle(document.querySelector('#portal')).opacity }
        })()`)
        if (result.viewport[0] === width && result.viewport[1] === height) return result
        await new Promise(resolve => setTimeout(resolve, 20))
      } while (Date.now() < deadline)
      assert.fail(`Native viewport failed to reach ${width}×${height}: ${JSON.stringify(result)}`)
    }
    const resize = (x, y, width, height) => {
      view.setBounds({ x, y, width, height })
      return sample(width, height)
    }
    const maskDisplay = () => content.executeJavaScript('getComputedStyle(document.querySelector(".nav-mask")).display')
    await resize(100, 48, 800, 602)
    await resize(180, 48, 720, 602)
    assert.equal(await maskDisplay(), 'none', 'entering a mobile breakpoint must not paint the web panel mask')
    await content.executeJavaScript('delete document.documentElement.dataset.bishengSurface')
    assert.notEqual(await maskDisplay(), 'none', 'the mobile web mask remains available')
    await content.executeJavaScript('document.documentElement.dataset.bishengSurface = "desktop"')
    await content.executeJavaScript(viewport)
    // Work reserves a 12px shell gap, two 8px gaps and a 28px row with a 4px top margin.
    const workAnchors = height => {
      const gap = 12 + 8 + 4 + 28 + 8
      const titleTop = (height - 34 - gap - 116) / 2
      return [titleTop, titleTop + 34 + gap]
    }
    const regular = await sample(720, 602)
    assert.deepEqual(regular.composer, [40, 700])
    assert.deepEqual(regular.anchors, workAnchors(602))

    const narrowed = await resize(180, 48, 520, 480)
    assert.deepEqual(narrowed.root, [0, 0, 520, 480])
    assert.deepEqual(narrowed.composer, [16, 504])
    assert.deepEqual(narrowed.anchors, workAnchors(480))
    assert.ok(narrowed.send <= 520)

    await content.executeJavaScript('document.documentElement.dataset.dshModalOpen = ""')
    assert.equal((await sample(520, 480)).portal, '0')
    const expanded = await resize(0, 0, 900, 650)
    assert.deepEqual(expanded.root, [180, 48, 720, 602])
    assert.equal(expanded.portal, '1')
    await content.executeJavaScript('delete document.documentElement.dataset.dshModalOpen')
    assert.deepEqual((await sample(900, 650)).root, expanded.root)
    assert.deepEqual((await resize(180, 48, 720, 602)).root, [0, 0, 720, 602])
    console.log('CHAT_VIEWPORT_SUCCESS')
    owner.destroy()
    app.exit(0)
  }).catch(error => { console.error(error); app.exit(1) })
}
