import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { drawTide } from '../packages/dsh-desktop-enterprise/desktop/login-controls/tidal-geometry'
const { JSDOM } = createRequire(import.meta.url)('jsdom') as { JSDOM: new (html: string) => { window: Window & typeof globalThis } }
const tidalBundle = createRequire(import.meta.url)('../.build/login-controls/markup.json').tidalLines as string
class FakeCanvasContext { clearRect = vi.fn(); fillRect = vi.fn(); setTransform = vi.fn(); fillStyle = '' }
function tideFixture(win: Window & typeof globalThis) {
  const canvas = win.document.querySelector('canvas.side-wave')
  if (!canvas) throw new Error('Missing login canvas')
  const ctx = new FakeCanvasContext()
  Object.defineProperties(canvas, {
    clientWidth: { value: 160 }, clientHeight: { value: 520 },
    getContext: { value: () => ctx }
  })
  let hidden = false
  Object.defineProperty(win.document, 'hidden', { get: () => hidden })
  const reduced = Object.assign(new win.EventTarget(), { matches: false })
  const theme = Object.assign(new win.EventTarget(), { matches: false })
  let resize: () => void = () => { throw new Error('ResizeObserver not registered') }
  const observe = vi.fn((_target: Element, options?: ResizeObserverOptions) => {
    if (options?.box === 'device-pixel-content-box') throw new TypeError('unsupported box')
  })
  const disconnect = vi.fn()
  const frames = new Map<number, FrameRequestCallback>()
  let nextId = 0
  const cancelAnimationFrame = vi.fn((id: number) => frames.delete(id))
  const globals = {
    // JSDOM event targets require an AbortSignal from their own realm.
    AbortController: win.AbortController, MutationObserver: win.MutationObserver,
    matchMedia: (query: string) => query.includes('reduced-motion') ? reduced : theme,
    ResizeObserver: class {
      constructor(callback: () => void) { resize = callback }
      observe = observe
      disconnect = disconnect
    },
    requestAnimationFrame(callback: FrameRequestCallback) {
      frames.set(++nextId, callback)
      return nextId
    },
    cancelAnimationFrame, devicePixelRatio: 2, performance: win.performance,
    // JSDOM returns the unresolved CSS variable for inherited theme tokens.
    getComputedStyle: () => ({ color: win.document.body.hasAttribute('data-ds-dark-theme') ? 'white' : 'black' })
  }
  return {
    globals, canvas, ctx, observe, disconnect, frames, cancelAnimationFrame,
    resize: () => resize(),
    visibility(value: boolean) {
      hidden = !value
      win.document.dispatchEvent(new win.Event('visibilitychange'))
    },
    motion(value: boolean) {
      reduced.matches = value
      reduced.dispatchEvent(new win.Event('change'))
    },
    pagehide: () => win.dispatchEvent(new win.Event('pagehide'))
  }
}
class FakeWebContents extends EventEmitter {
  urls: string[] = []; document!: Document; window!: Window; closed = false; destroyed = false
  tide!: ReturnType<typeof tideFixture>
  async loadURL(url: string) {
    this.urls.push(url); const html = decodeURIComponent(url.slice(url.indexOf(',') + 1)); const dom = new JSDOM(html)
    const scripts = Array.from(dom.window.document.scripts, script => script.textContent)
    const owner = this
    const location = { set href(value: string) { owner.emit('will-navigate', { preventDefault() {} }, value) } }
    this.tide = tideFixture(dom.window)
    const context = vm.createContext({ window: dom.window, document: dom.window.document, location, URLSearchParams, URL, console, ...this.tide.globals })
    for (const script of scripts) vm.runInContext(script, context)
    this.document = dom.window.document; this.window = dom.window
  }
  setWindowOpenHandler() { return { action: 'deny' } }; focus = vi.fn(); close() { this.closed = true }; isDestroyed() { return this.destroyed }
  executeJavaScript(source: string) { return Promise.resolve(vm.runInNewContext(source, { window: this.window })) }
}
const createdViews: FakeWebContentsView[] = []
class FakeWebContentsView { webContents = new FakeWebContents(); bounds: unknown = undefined; setBackgroundColor() {}; setBounds(v: unknown) { this.bounds = v }; constructor() { createdViews.push(this) } }
class FakeWindow extends EventEmitter { contentView = { addChildView: vi.fn(), removeChildView: vi.fn() }; size = [800, 600]; destroyed = false; isDestroyed() { return this.destroyed }; getContentSize() { return this.size } }
vi.mock('electron', () => ({ BrowserWindow: FakeWindow, WebContentsView: FakeWebContentsView }))
const { EnterpriseLoginGateView } = await import('../packages/dsh-desktop-enterprise/desktop/login-gate-view')
const { loginGatePage } = await import('../packages/dsh-desktop-enterprise/desktop/login-gate-page')
const flush = () => new Promise(resolve => setTimeout(resolve, 0))
function setup(chinese = false) {
  const window = new FakeWindow()
  const actions: unknown[] = []
  const gate = new EnterpriseLoginGateView(window as unknown as BrowserWindow, (action, payload) => actions.push({ action, payload }), { chinese })
  const view = createdViews.at(-1)
  if (!view) throw new Error('Login view was not created')
  return { window, gate, actions, view, get document() { return view.webContents.document } }
}
describe('EnterpriseLoginGateView', () => {
  it('keeps six staggered strokes on a fixed pitch as the tide moves and the window grows', () => {
    const sample = (height: number, phase: number) => {
      const fillRect = vi.fn<CanvasRenderingContext2D['fillRect']>()
      drawTide({ fillRect }, 240, height, phase)
      return fillRect.mock.calls
    }
    const short = sample(480, 0)
    const tall = sample(800, 0)
    const later = sample(480, 1)
    expect(short).toHaveLength(6 * 60)
    expect(tall).toHaveLength(6 * 100)
    expect(new Set(short.map(row => row[3])).size).toBeGreaterThan(1)
    expect(new Set(short.filter(row => row[1] < 8).map(row => row[1])).size).toBe(6)
    const strokes = (rows: typeof short) => rows.map(([, y, , thickness]) => [y, thickness])
    expect(strokes(tall.filter(row => row[1] < 480))).toEqual(strokes(short))
    expect(strokes(later)).toEqual(strokes(short))
    expect(later).not.toEqual(short)
  })
  const gates: { dispose(): void }[] = []; afterEach(() => { for (const gate of gates.splice(0)) gate.dispose() })
  it('shows a frameless brand instead of the portal and skips the intro on input', async () => {
    const f = setup()
    gates.push(f.gate)
    await flush()
    const brand = f.document.querySelector('#panel.intro .brand svg')
    expect(f.document.querySelector('#portal')).toBeNull()
    expect(brand?.getAttribute('aria-hidden')).toBe('true')
    expect(brand?.querySelectorAll('.mark path')).toHaveLength(8)
    expect(brand?.querySelector('.letters path')).not.toBeNull()
    expect(brand?.querySelector('rect, a, [tabindex], script')).toBeNull()
    f.document.dispatchEvent(new f.document.defaultView!.Event('pointerdown'))
    expect(f.document.querySelector('#panel.intro')).toBeNull()
    expect(f.document.activeElement?.id).toBe('server')
  })

  it('keeps the decorative wave independent of login mode and outside keyboard navigation', async () => {
    const f = setup()
    gates.push(f.gate)
    await flush()
    const wave = f.document.querySelector('.side-wave[aria-hidden="true"][inert]')
    expect(wave?.tagName).toBe('CANVAS')
    f.gate.update({ gateState: 'locked', mode: 'browser' })
    await flush()
    expect(f.document.querySelector('.side-wave')).toBe(wave)
    expect(f.document.activeElement?.id).toBe('server')
  })

  it('executes the tidal bundle, falls back from device-pixel observation and cleans up on pagehide', async () => {
    const f = setup()
    gates.push(f.gate)
    await flush()
    const tide = f.view.webContents.tide
    expect(f.document.scripts[1]?.textContent).toBe(tidalBundle)
    expect(tide.observe.mock.calls).toEqual([[tide.canvas, { box: 'device-pixel-content-box' }], [tide.canvas]])
    tide.resize()
    expect(tide.ctx.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0)
    expect(tide.ctx.fillRect).toHaveBeenCalled()
    expect(tide.frames.size).toBe(1)
    const [pending] = tide.frames.keys()
    expect(tide.disconnect).not.toHaveBeenCalled()
    tide.pagehide()
    expect(tide.disconnect).toHaveBeenCalledOnce()
    expect(tide.cancelAnimationFrame).toHaveBeenLastCalledWith(pending)
    expect(tide.frames.size).toBe(0)
    tide.visibility(true)
    tide.motion(false)
    f.document.documentElement.classList.add('theme-change')
    await flush()
    expect(tide.frames.size).toBe(0)
  })

  it('pauses hidden pages and redraws a static tide when motion is reduced', async () => {
    const f = setup()
    gates.push(f.gate)
    await flush()
    const tide = f.view.webContents.tide
    tide.resize()
    tide.visibility(false)
    expect(tide.frames.size).toBe(0)
    tide.visibility(true)
    expect(tide.frames.size).toBe(1)
    tide.ctx.clearRect.mockClear()
    tide.motion(true)
    expect(tide.ctx.clearRect).toHaveBeenCalledOnce()
    expect(tide.frames.size).toBe(0)
    const light = tide.ctx.fillStyle
    f.document.body.toggleAttribute('data-ds-dark-theme', true)
    await flush()
    expect(tide.ctx.fillStyle).not.toBe(light)
    f.document.body.toggleAttribute('data-ds-dark-theme', false)
    await flush()
    expect(tide.ctx.fillStyle).toBe(light)
    expect(tide.frames.size).toBe(0)
    tide.motion(false)
    expect(tide.frames.size).toBe(1)
  })

  it('keeps labels and keyboard focus on the native inputs inside the DSH wrappers', async () => {
    const f = setup()
    gates.push(f.gate)
    await flush()
    const d = f.document
    const server = d.querySelector('.field > input[type="url"]')
    expect(server).toBeInstanceOf(d.defaultView!.HTMLInputElement)
    expect(d.querySelector<HTMLLabelElement>('#serverLabel')?.control).toBe(server)
    expect(d.activeElement).toBe(server)
    f.gate.update({ gateState: 'locked', phase: 'authorizing' })
    const code = d.querySelector<HTMLInputElement>('#manualGroup .field > input[type="password"]')
    expect(d.querySelector<HTMLLabelElement>('#codeLabel')?.control).toBe(code)
    code?.focus()
    expect(d.activeElement).toBe(code)
    d.dispatchEvent(new d.defaultView!.KeyboardEvent('keydown', { key: 'Tab' }))
    expect(d.activeElement?.id).toBe('manual')
  })

  it('switches the shared panel from the keyboard and locks tabs during authorization', async () => {
    const f = setup(true)
    gates.push(f.gate)
    await flush()
    const d = f.document
    const browser = d.querySelector<HTMLButtonElement>('#modeBrowser')!
    const password = d.querySelector<HTMLButtonElement>('#modePassword')!
    expect(d.querySelector('#modeSwitch + #loginForm #server')).not.toBeNull()
    expect(d.querySelector('[role=tab]')).toBe(password)
    expect(password.getAttribute('aria-selected')).toBe('true')
    expect(d.querySelector<HTMLInputElement>('#account')?.placeholder).toBe('请输入账号')
    expect(d.querySelector<HTMLInputElement>('#password')?.placeholder).toBe('请输入密码')
    expect(d.querySelector<HTMLInputElement>('#captcha')?.placeholder).toBe('请输入右侧验证码')
    expect(d.querySelector<HTMLInputElement>('#code')?.placeholder).toBe('可在授权成功页面中复制')
    expect(d.getElementById('codeLabel')?.textContent).toBe('一次性授权码')
    expect(d.getElementById('manual')?.textContent).toBe('提交授权码')
    expect(password.textContent).toBe('账号密码')
    password.dispatchEvent(new d.defaultView!.KeyboardEvent('keydown', { key: 'ArrowRight' }))
    expect(d.activeElement).toBe(browser)
    expect(f.actions.pop()).toEqual({ action: 'mode', payload: { mode: 'browser' } })
    f.gate.update({ gateState: 'locked', mode: 'browser' })
    browser.dispatchEvent(new d.defaultView!.KeyboardEvent('keydown', { key: 'ArrowLeft' }))
    expect(d.activeElement).toBe(password)
    expect(f.actions).toEqual([{ action: 'mode', payload: { mode: 'password' } }])
    f.gate.update({ gateState: 'locked', mode: 'password' })
    expect(browser.tabIndex).toBe(-1)
    expect(password.getAttribute('aria-selected')).toBe('true')
    expect(d.querySelector('#loginForm')?.getAttribute('aria-labelledby')).toBe(password.id)
    expect(d.querySelector('#passwordFields:not([inert]) .field > #password')).not.toBeNull()
    expect(d.querySelector('#captchaRow[inert]')).not.toBeNull()
    d.getElementById('password')?.focus()
    d.dispatchEvent(new d.defaultView!.KeyboardEvent('keydown', { key: 'Tab' }))
    expect(d.activeElement?.id).toBe('passwordLogin')
    f.gate.update({ gateState: 'locked', mode: 'password', captchaImage: 'data:image/png;base64,AAAA' })
    expect(d.querySelector('#captchaRow:not([inert])')).not.toBeNull()
    expect(d.getElementById('login')?.hidden).toBe(true)
    expect(d.getElementById('passwordLogin')?.hidden).toBe(false)
    browser.click()
    expect(f.actions.at(-1)).toEqual({ action: 'mode', payload: { mode: 'browser' } })
    f.gate.update({ gateState: 'locked', mode: 'browser', phase: 'authorizing' })
    expect(password.disabled).toBe(true)
    expect(d.querySelector('#passwordFields[inert]')).not.toBeNull()
  })

  it.each([
    { chinese: false, expected: 'Cannot reach the server', fallback: 'action could not' },
    { chinese: true, expected: '暂时无法连接服务器', fallback: '操作未完成' }
  ])('maps network_error to the network copy instead of the generic failure text', async ({ chinese, expected, fallback }) => {
    const f = setup(chinese)
    gates.push(f.gate)
    await flush()
    f.gate.update({ gateState: 'locked', phase: 'degraded', canRetry: true, error: 'network_error' })
    expect(f.document.getElementById('error')?.textContent).toContain(expected)
    expect(f.document.getElementById('error')?.textContent).not.toContain(fallback)
  })

  it.each([
    { error: 'authorization_expired', zh: '登录授权已过期，请重新登录。', en: 'This sign-in authorization has expired. Sign in again.' },
    { error: 'access_denied', zh: '本次登录授权被拒绝。', en: 'Sign-in authorization was denied.' },
    { error: 'authorization_failed', zh: '本次登录授权失败，请重新发起登录。', en: 'This sign-in authorization failed. Start sign-in again.' },
    { error: 'login_action_failed', zh: '登录操作执行失败。', en: 'The sign-in action failed.' }
  ])('shows the specific Chinese and English messages for $error', async ({ error, zh, en }) => {
    for (const chinese of [true, false]) {
      const f = setup(chinese)
      gates.push(f.gate)
      await flush()
      f.gate.update({ gateState: 'locked', phase: 'idle', mode: 'browser', error })
      const message = f.document.getElementById('error')?.textContent
      expect(message).toBe(chinese ? zh : en)
      expect(message).not.toContain(chinese ? '操作未完成' : 'action could not')
    }
  })

  it('hides retry without a saved session and renders verification feedback', async () => {
    const f = setup(); gates.push(f.gate); await flush()
    const retry = f.document.getElementById('retry') as HTMLButtonElement
    expect(retry.hidden).toBe(true)
    expect(retry.disabled).toBe(true)
    f.gate.update({ gateState: 'locked', phase: 'degraded', canRetry: true })
    expect(retry.hidden).toBe(false)
    expect(retry.disabled).toBe(false)
    f.gate.update({ gateState: 'checking', phase: 'refreshing', canRetry: true })
    expect(retry.disabled).toBe(true)
    f.gate.update({ gateState: 'locked', phase: 'degraded', canRetry: true, error: 'login_verification_failed' })
    expect(f.document.getElementById('error')?.textContent).toContain('Session verification failed')
    f.gate.update({ gateState: 'locked', phase: 'idle', canRetry: false, error: 'login_required' })
    expect(retry.hidden).toBe(true)
    expect(retry.disabled).toBe(true)
    expect(f.document.getElementById('error')?.textContent).toContain('Sign in in your browser')
    f.gate.update({ gateState: 'locked', phase: 'idle', error: 'password_invalid' })
    expect(f.document.getElementById('error')?.textContent).toContain('account or password')
    retry.click()
    expect(f.actions).toEqual([])
    f.gate.update({ gateState: 'locked', phase: 'authorizing', canRetry: true })
    expect(retry.hidden).toBe(true)
    expect(retry.disabled).toBe(true)
  })

  it('replaces login with reopen before cancel only while awaiting authorization', async () => {
    const f = setup()
    gates.push(f.gate)
    await flush()
    const actions = () => Array.from(f.document.querySelectorAll('#loginForm > .actions button:not([hidden])'), button => button.id)
    expect(actions()).toEqual(['passwordLogin'])
    f.gate.update({ gateState: 'locked', phase: 'authorizing', canRetry: true })
    expect(actions()).toEqual(['reopen', 'cancel'])
    const status = f.document.getElementById('status')
    expect(status?.previousElementSibling?.id).toBe('loginFields')
    expect(status?.nextElementSibling?.id).toBe('error')
    expect(status?.nextElementSibling?.nextElementSibling?.querySelector('#reopen')).toBeTruthy()
    expect(status?.textContent).toContain('Complete authorization')
    const outline = f.document.getElementById('dismissHttp')!.className
    for (const id of ['reopen', 'cancel', 'manual']) {
      expect(f.document.getElementById(id)?.className).toBe(outline)
    }
    f.gate.update({ gateState: 'locked', phase: 'idle', mode: 'browser' })
    expect(actions()).toEqual(['login'])
    expect(f.document.querySelector('.content > #status.quiet')).toBe(status)
  })

  it('allows cancelling the initial authorization request while other controls are busy', async () => {
    const f = setup()
    gates.push(f.gate)
    await flush()
    f.gate.update({ gateState: 'checking', phase: 'starting', canRetry: true })
    expect(f.document.getElementById('verification')?.hidden).toBe(true)
    expect(f.document.getElementById('retry')?.hidden).toBe(true)
    expect((f.document.getElementById('login') as HTMLButtonElement).disabled).toBe(true)
    const cancel = f.document.getElementById('cancel') as HTMLButtonElement
    expect(cancel.hidden).toBe(false)
    expect(cancel.closest('[hidden],[inert]')).toBeNull()
    expect(f.document.activeElement).toBe(cancel)
    expect(cancel.disabled).toBe(false)
    cancel.click()
    expect(f.actions).toEqual([{ action: 'cancel', payload: undefined }])
  })

  it.each([
    { chinese: true, warning: 'RSA 加密不能替代 HTTPS', confirm: '确认风险并继续' },
    { chinese: false, warning: 'cleartext', confirm: 'Confirm as a trusted source' }
  ])('shows the destination and supports keyboard cancellation for $confirm', async ({ chinese, warning, confirm }) => {
    const f = setup(chinese)
    gates.push(f.gate)
    await flush()
    const d = f.document
    const server = d.querySelector<HTMLInputElement>('#server')
    const win = d.defaultView
    if (!server || !win) throw new Error('Missing login field')
    const base = 'http://enterprise.example:8080/team'
    server.value = base + '/'
    server.dispatchEvent(new win.Event('input'))
    const confirmationId = 'a'.repeat(32)
    const prompt = { gateState: 'locked', base, confirmationId } as const
    f.gate.update(prompt)
    expect(d.getElementById('status')?.textContent).toContain(warning)
    expect(d.querySelector('#status.quiet')).not.toBeNull()
    expect(d.querySelector('#title:not(.quiet)')?.textContent).toContain('HTTP')
    expect(d.querySelector('#modeSwitch[inert]')).not.toBeNull()
    expect(d.querySelector('label[for="httpBase"]')?.textContent).toBe(d.getElementById('serverLabel')?.textContent)
    expect(d.getElementById('confirmHttp')?.textContent).toBe(confirm)
    const address = d.getElementById('httpBase') as HTMLInputElement
    expect(address.value).toBe(base)
    expect(address.readOnly).toBe(true)
    expect(address.parentElement?.className).toBe(server.parentElement?.className)
    expect(d.getElementById('loginForm')?.hidden).toBe(true)
    expect(d.activeElement?.id).toBe('dismissHttp')
    d.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true }))
    expect(d.activeElement?.id).toBe('confirmHttp')
    d.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' }))
    expect(f.actions).toEqual([{ action: 'dismissHttp', payload: { confirmationId } }])
    f.gate.update({ gateState: 'locked', base })
    expect(d.activeElement).toBe(server)
    expect(d.querySelector('#modeSwitch[inert]')).toBeNull()
    expect(server.value).toBe(base + '/')
    expect(d.getElementById('httpConfirmation')?.hidden).toBe(true)
    f.gate.update(prompt)
    d.getElementById('confirmHttp')?.click()
    expect(f.actions.at(-1)).toEqual({ action: 'confirmHttp', payload: { confirmationId } })
  })

  it.each([
    'https://example.com/',
    'login-gate://user@action?action=retry',
    'login-gate://action:123?action=retry',
    'login-gate://action?action=retry#fragment',
    'login-gate://action?action=retry&action=login',
    'login-gate://action?action=retry&base=https://example.com',
    'login-gate://action?action=login&base=javascript%3Aalert(1)',
    'login-gate://action?action=login&base=http://example.com&confirmInsecurePrivateHttp=true',
    'login-gate://action?action=confirmHttp',
    'login-gate://action?action=confirmHttp&confirmationId=invalid',
    'login-gate://action?action=confirmHttp&confirmationId=' + 'a'.repeat(32) + '&base=http://other.example',
    'login-gate://action?action=manual&identityTicket=one&identityTicket=two'
  ])('prevents navigation and rejects unexpected authority or parameters: %s', async url => {
    const f = setup()
    gates.push(f.gate)
    await flush()
    const preventDefault = vi.fn()
    f.view.webContents.emit('will-navigate', { preventDefault }, url)
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(f.actions).toEqual([])
  })

  it('replaces all login controls with the GIF and status until verification ends', async () => {
    const f = setup(true)
    gates.push(f.gate)
    await flush()
    const d = f.document
    f.gate.update({ gateState: 'locked', phase: 'authorizing' })
    for (const canRetry of [false, true]) {
      f.gate.update({ gateState: 'locked', phase: 'refreshing', mode: 'browser', canRetry })
      expect(d.getElementById('panel')?.hidden).toBe(true)
      expect(d.getElementById('verification')?.hidden).toBe(false)
    }
    f.gate.update({ gateState: 'checking', mode: 'browser' })
    const verification = d.getElementById('verification')
    expect(d.getElementById('panel')?.hidden).toBe(true)
    expect(verification?.hidden).toBe(false)
    expect(verification?.querySelector('img')?.src).toMatch(/^data:image\/gif;base64,R0lGOD/)
    expect(verification?.textContent).toBe('正在验证登录状态…')
    expect(d.activeElement).toBe(verification)
    f.gate.update({ gateState: 'locked', error: 'verify_network', mode: 'browser' })
    expect(verification?.hidden).toBe(true)
    expect(d.getElementById('panel')?.hidden).toBe(false)
    expect(d.activeElement?.id).toBe('server')
    expect(d.getElementById('error')?.textContent).toContain('网络')
    f.gate.update({ gateState: 'checking', mode: 'browser' })
    f.gate.update({ gateState: 'open', phase: 'connected', mode: 'browser', canRetry: true })
    expect(d.getElementById('panel')?.hidden).toBe(true)
    expect(verification?.hidden).toBe(true)
  })

  it('renders data URL and covers input, prefill, checking and tab behavior', async () => {
    const f = setup(); gates.push(f.gate); await flush(); const d = f.document; expect(f.view.webContents.urls[0]).toMatch(/^data:text\/html/); const server = d.getElementById('server') as HTMLInputElement; const login = d.getElementById('login') as HTMLButtonElement;
    server.value = 'https://edited.example'; server.dispatchEvent(new d.defaultView!.Event('input')); f.gate.update({ gateState: 'locked', base: 'https://configured.example' }); await flush(); expect(server.value).toBe('https://edited.example'); f.gate.update({ gateState: 'checking' }); expect(server.disabled).toBe(true); expect(login.disabled).toBe(true); f.gate.update({ gateState: 'locked' }); server.value = 'https://login.example'; login.click(); expect(f.actions).toContainEqual({ action: 'login', payload: { base: 'https://login.example' } }); server.focus(); d.dispatchEvent(new d.defaultView!.KeyboardEvent('keydown', { key: 'Tab' })); expect(d.activeElement).not.toBe(server)
  })
  it('covers authorizing actions, retry error, and unknown action rejection', async () => {
    const f = setup(); gates.push(f.gate); await flush(); const d = f.document; f.gate.update({ gateState: 'locked', phase: 'authorizing', error: 'failed' }); await flush(); expect((d.getElementById('reopen') as HTMLButtonElement).hidden).toBe(false); expect((d.getElementById('manualGroup') as HTMLElement).hidden).toBe(false); expect(d.getElementById('error')!.textContent).toContain('action could not'); (d.getElementById('reopen') as HTMLButtonElement).click(); (d.getElementById('cancel') as HTMLButtonElement).click(); const code = d.getElementById('code') as HTMLInputElement; code.value = 'ticket-1'; (d.getElementById('manual') as HTMLButtonElement).click(); f.gate.update({ gateState: 'locked', phase: 'degraded', canRetry: true, error: 'failed' }); await flush(); (d.getElementById('retry') as HTMLButtonElement).click(); expect(f.actions).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'reopen' }), expect.objectContaining({ action: 'cancel' }), { action: 'manual', payload: { identityTicket: 'ticket-1' } }, expect.objectContaining({ action: 'retry' })])); f.view.webContents.emit('will-navigate', { preventDefault() {} }, 'login-gate://action?action=wat'); expect(f.actions).toHaveLength(4)
  })
  it('adds a Windows caption with About and Check for Updates only when requested', () => {
    const caption = loginGatePage('nonce', true, true)
    expect(caption).toContain('login-caption')
    expect(caption).toContain('right: calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, calc(100vw - 140px)))')
    expect(caption).toContain('id="about"')
    expect(caption).toContain('id="checkForUpdates"')
    expect(caption).toContain('关于')
    expect(caption).toContain('检查更新')
    expect(caption).not.toContain('login-caption[hidden]')
    expect(loginGatePage('nonce', true, false)).not.toContain('id="loginCaption"')
    const macosCaption = loginGatePage('nonce', true, false, true)
    expect(macosCaption).toContain('login-caption macos-caption')
    expect(macosCaption).toContain('-webkit-app-region: drag')
  })

  it('accepts About and update actions and does not restack on ordinary locked refreshes', async () => {
    const f = setup()
    gates.push(f.gate)
    await flush()
    f.view.webContents.emit('will-navigate', { preventDefault() {} }, 'login-gate://action?action=about')
    f.view.webContents.emit('will-navigate', { preventDefault() {} }, 'login-gate://action?action=checkForUpdates')
    expect(f.actions).toEqual([{ action: 'about' }, { action: 'checkForUpdates' }])
    const attaches = f.window.contentView.addChildView.mock.calls.length
    const focuses = f.view.webContents.focus.mock.calls.length
    f.gate.update({ gateState: 'locked', phase: 'refreshing' })
    f.gate.update({ gateState: 'checking' })
    expect(f.window.contentView.addChildView.mock.calls.length).toBe(attaches)
    expect(f.view.webContents.focus.mock.calls.length).toBe(focuses)
  })

  it('covers attachment, resize, dispose and renderer crash recovery', async () => {
    const f = setup(); gates.push(f.gate); await flush(); expect(f.window.contentView.addChildView).toHaveBeenCalled(); expect(f.view.bounds).toEqual({ x: 0, y: 0, width: 800, height: 600 }); f.gate.update({ gateState: 'open' }); expect(f.window.contentView.removeChildView).toHaveBeenCalled(); f.gate.update({ gateState: 'locked' }); f.window.size = [1024, 768]; f.window.emit('resize'); expect(f.view.bounds).toEqual({ x: 0, y: 0, width: 1024, height: 768 }); const focuses = f.view.webContents.focus.mock.calls.length; f.view.webContents.emit('render-process-gone'); await flush(); expect(f.view.webContents.focus.mock.calls.length).toBeGreaterThan(focuses); expect((f.document.getElementById('status') as HTMLElement).textContent).toContain('Sign in'); f.view.webContents.destroyed = true; expect(() => f.gate.dispose()).not.toThrow(); expect(f.view.webContents.closed).toBe(false)
  })
})
