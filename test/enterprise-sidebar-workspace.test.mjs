import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { build } from 'esbuild'
import { expect, it } from 'vitest'

it.skipIf(!['darwin', 'win32'].includes(process.platform))('enforces app identity and isolates real Electron application surfaces', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'enterprise-sidebar-'))
  try {
    await build({ entryPoints: ['packages/dsh-desktop-enterprise/desktop/sidebar-workspace.ts'], bundle: true,
      platform: 'node', external: ['electron'], outfile: join(directory, 'sidebar.cjs') })
    await build({ entryPoints: ['packages/dsh-desktop-enterprise/desktop/preload/enterprise-chat.ts'], bundle: true,
      platform: 'node', external: ['electron'], outfile: join(directory, 'preload.cjs') })
    const entry = join(directory, 'main.cjs')
    await writeFile(entry, '(' + verify.toString() + ')()')
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const { stdout, stderr } = await promisify(execFile)(createRequire(import.meta.url)('electron'), [entry], { env, timeout: 30000 })
    expect(stdout, stderr).toContain('SIDEBAR_OK')
  } finally { await rm(directory, { recursive: true, force: true }) }
}, 40000)

function verify() {
  const assert = require('node:assert/strict')
  const { app, BrowserWindow, WebContentsView, session } = require('electron')
  const { createServer } = require('node:http')
  const { SidebarWorkspace, sidebarLayout, webTarget } = require('./sidebar.cjs')
  assert.throws(() => webTarget('https://demo@example.test/portal'))
  assert.throws(() => webTarget('https://:sample@example.test/portal'))
  const address = 'https://example.test/@team?q=a@b#@item'
  assert.equal(webTarget(address).href, address)
  const { join } = require('node:path')
  if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
  app.setPath('userData', join(__dirname, 'profile'))
  let stage = 'Electron startup'
  const deadline = setTimeout(() => {
    require('node:fs').writeSync(2, 'Sidebar fixture timed out during ' + stage)
    app.exit(1)
  }, 24000)
  app.whenReady().then(async () => {
    stage = 'start loopback server'
    const owner = new BrowserWindow({ show: false })
    const account = session.fromPartition('fixture')
    let target, base, entries = []
    const requests = []
    const server = createServer((req, res) => {
      requests.push([req.method, req.url, req.headers.cookie])
      if (req.url === '/team/api/v1/workstation/navigation') {
        res.end(JSON.stringify({ status_code: 200, data: { tenant_id: 7, user_id: 3, entries } }))
      } else if (req.url === '/team/api/v1/workstation/external-apps/abc/open') {
        res.end(JSON.stringify({ status_code: 200, data: { url: target } }))
      } else {
        res.setHeader('content-type', 'text/html')
        res.end('<p>App content</p>')
      }
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    base = 'http://127.0.0.1:' + server.address().port + '/team'
    target = base + '/third-party'
    await account.cookies.set({ url: base, name: 'fixture', value: 'account', path: '/' })
    const scope = 'sidebar:7:3:desktop'
    const connect = async () => {
      const workspace = new WebContentsView({ webPreferences: {
        session: session.fromPartition('workspace-' + Math.random()), preload: join(__dirname, 'preload.cjs'),
        additionalArguments: ['--dsh-enterprise-base-path=/team'], sandbox: true, contextIsolation: true, nodeIntegration: false
      } })
      owner.contentView.addChildView(workspace)
      const contents = workspace.webContents
      contents.ipc.handle('enterprise-chat:sidebar-layout', (_, key, value) => {
        assert.equal(key, scope)
        return sidebarLayout(base, key, value)
      })
      stage = 'load workspace page'
      await contents.loadURL(base + '/workspace/')
      return contents
    }
    stage = 'layout round trip'
    const first = await connect()
    const layout = '[{"key":"builtin:apps","group":"more","index":1}]'
    stage = 'write sidebar via preload'
    await first.executeJavaScript('window.dshChatPresentation.writeSidebarLayout(' + JSON.stringify(scope) + ',' + JSON.stringify(layout) + ')')
    first.close()
    const second = await connect()
    stage = 'read sidebar via preload'
    assert.equal(await second.executeJavaScript('window.dshChatPresentation.readSidebarLayout(' + JSON.stringify(scope) + ')'), layout)
    second.close()
    stage = 'check persistent layout scope'
    assert.equal(await sidebarLayout(base, 'sidebar:7:4:desktop'), null)
    assert.equal(await sidebarLayout(base + '/other', scope), null)
    await sidebarLayout(base, scope, null)
    assert.equal(await sidebarLayout(base, scope), null)
    for (const kind of ['external', 'hosted']) {
      const entry = { applicationId: 'abc', kind }
      entries = [{ id: 'abc', kind, slug: 'published', access: 'granted' }]
      const surface = new SidebarWorkspace(entry, scope, account, base, owner, () => {}, false)
      const wc = surface.view.webContents
      stage = kind + ' load'
      await surface.load()
      assert.equal(wc.getURL(), kind === 'external' ? target : base + '/apps/published/')
      assert.equal(requests.at(-1)[2], kind === 'external' ? undefined : 'fixture=account')
      assert.equal(wc.session === account, kind === 'hosted')
      assert.equal(await wc.executeJavaScript('typeof require + typeof dshChatPresentation + typeof dshEnterpriseChat'), 'undefinedundefinedundefined')
      assert.equal(await wc.executeJavaScript('window.open("about:blank") === null'), true)
      if (kind === 'external') {
        stage = 'simulate failed load'
        const good = target
        target = 'http://127.0.0.1:1/unreachable'
        await surface.load()
        assert.match(await wc.executeJavaScript('document.body.innerText'), /浏览器打开/)
        target = good
        stage = 'click retry'
        const loaded = new Promise(resolve => wc.once('did-finish-load', resolve))
        await wc.executeJavaScript('document.links[1].click()')
        stage = 'wait for retry navigation'
        await loaded
        assert.equal(wc.getURL(), good)
      }
      stage = kind + ' revoke access'
      entries = []
      await surface.load()
      assert.match(await wc.executeJavaScript('document.body.innerText'), /没有访问权限/)
      assert.equal(await wc.executeJavaScript('document.links.length'), 2)
      stage = kind + ' close'
      const destroyed = new Promise(resolve => wc.once('destroyed', resolve))
      surface.dispose()
      await destroyed
      assert.equal(wc.isDestroyed(), true)
    }
    const posts = requests.filter(row => row[0] === 'POST')
    assert.equal(posts.length, 3)
    for (const row of posts) assert.deepEqual(row, ['POST', '/team/api/v1/workstation/external-apps/abc/open', 'fixture=account'])
    server.close()
    owner.destroy()
    clearTimeout(deadline)
    require('node:fs').writeSync(1, 'SIDEBAR_OK')
    app.exit(0)
  }).catch(error => { console.error(error); app.exit(1) })
}
