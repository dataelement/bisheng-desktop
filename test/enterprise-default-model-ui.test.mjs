import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import React, { act } from 'react'
import * as jsx from 'react/jsx-runtime'
import { Context, Service } from '@deepseek-ai/cordis'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { afterEach, expect, it, vi } from 'vitest'

// Spec 4.2 / 4.5: the settings dropdown, an untouched Work model picker and the one-time notice.
const source = await readFile(new URL('../packages/dsh-desktop-enterprise/client.js', import.meta.url), 'utf8')
const localeSource = await readFile(new URL('../node_modules/@deepseek-ai/dsh-client-locale/lib/client.js', import.meta.url), 'utf8')
const directorySource = await readFile(new URL('../node_modules/@deepseek-ai/dsh-client-ui-model-selection/lib/client.js', import.meta.url), 'utf8')
const route = id => ({ provider: 'bisheng-enterprise', model: `bisheng:${id}` })
const models = [
  { id: 'bisheng:1', display_name: 'Flash', capabilities: {}, pricing_hint: { ratio: '1.00', base: true, free: false } },
  { id: 'bisheng:2', display_name: 'Sol', capabilities: {}, pricing_hint: { ratio: '0.76', base: false, free: false } },
  { id: 'bisheng:3', display_name: 'Qwen', capabilities: {} }
]
const dm = (personal, tenant, effective) => ({
  personal: { mode: null, model_id: null, unavailable: false, ...personal },
  tenant: { model_id: null, visible: false, ...tenant },
  effective: { source: 'last', model_id: null, ...effective }
})
const account = (defaultModel, view) => ({
  connected: true, secureStorageAvailable: true, phase: 'connected', revision: 1, base: 'https://bisheng.example.com',
  models, modelsAvailable: true, user: { display_name: 'Alice' }, connectionKey: 'login-1',
  ...(defaultModel ? { defaultModel, defaultModelView: view, defaultModelEpoch: 4 } : {})
})
let cleanup

afterEach(async () => {
  await cleanup?.()
  cleanup = undefined
  vi.unstubAllGlobals()
})

async function mount(initial, { save, refresh, modelDirectories, blocks } = {}) {
  const dom = new JSDOM('<html lang="zh-CN"><div id="root"></div><div id="picker"></div></html>', { url: 'http://localhost/' })
  vi.stubGlobal('window', dom.window)
  vi.stubGlobal('document', dom.window.document)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ left: 40, top: 500, width: 80, height: 20, right: 120, bottom: 520, x: 40, y: 500 })
  let state = initial
  const requests = []
  const fetch = async (path, options) => {
    const body = options?.body ? JSON.parse(options.body) : undefined
    requests.push({ path, body })
    if (path === '/api/enterprise.models.refresh' && refresh) state = refresh(state)
    if (path === '/api/enterprise.default-model') {
      const result = save ? await save(body) : { ok: true }
      if (!result.ok) return { ok: false, status: 500, json: async () => ({ ok: false, error: 'failed', ...(result.errorCode ? { errorCode: result.errorCode } : {}) }) }
      state = result.state ?? state
    }
    return { ok: true, json: async () => structuredClone(state) }
  }
  const definitions = new Map()
  dom.window.__ModuleLoader__ = { load: value => definitions.set(value.id, value) }
  vm.runInNewContext(localeSource + '\n' + source, {
    window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage,
    Date, AbortController, fetch, CustomEvent: dom.window.CustomEvent
  })
  const extension = definitions.get('dsh-desktop-enterprise').factory(name => {
    if (name === 'react') return React
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return {
      Button: ({ variant, size, ...props }) => React.createElement('button', props),
      // Minimal stand-in for the primitives Menu: anchor plus, when open, one row per item.
      Menu: ({ open, anchor, items = [], selectedId, onSelect }) => React.createElement('div', null, anchor,
        open ? React.createElement('div', { role: 'menu' }, ...items.map(item => React.createElement('button', {
          key: item.id, disabled: item.disabled, role: 'menuitemradio', 'aria-checked': item.id === selectedId, 'data-id': item.id, onClick: () => onSelect(item.id)
        }, item.label))) : null)
    }
    throw new Error(name)
  })
  const { LocaleRuntime } = definitions.get('@deepseek-ai/dsh-client-locale').factory(name =>
    name === 'react' ? React : name === 'react/jsx-runtime' ? jsx : {})
  const localeContext = new Context()
  const locale = new LocaleRuntime(localeContext, undefined, { languages: ['zh-CN'], preference: null })
  const disposers = []
  const root = createRoot(dom.window.document.getElementById('root'))
  const labels = []
  // The Work sessions list: the viewed session carries mainView retention.
  let rows = {}
  const sessionListeners = new Set()
  const sessions = { list: {
    getSnapshot: () => ({ byId: rows }),
    subscribe: listener => { sessionListeners.add(listener); return () => sessionListeners.delete(listener) }
  } }
  cleanup = async () => {
    await act(async () => {
      disposers.reverse().forEach(dispose => dispose())
      root.unmount()
    })
    await localeContext.fiber.dispose()
    dom.window.close()
  }
  await act(async () => {
    extension.apply({
      locale,
      inject: (deps, callback) => {
        if (deps.join() === 'sessions') return callback({ sessions })
        if (blocks && deps.join() === 'sessions,conversation') {
          return callback({ sessions, conversation: { blocks }, effect: setup => setup() })
        }
        if (modelDirectories && deps.join() === 'sessions,modelDirectories') {
          return callback({ sessions, modelDirectories, effect: setup => setup() })
        }
      },
      effect: callback => {
        const dispose = callback()
        if (dispose) disposers.push(dispose)
      },
      slots: {
        inject: (_slot, callback) => callback(),
        register: (config, component) => {
          if (config.id === 'enterprise-account') root.render(React.createElement(component, {
            ...config.inject(),
            // The usage slot wraps the selector in the settings button styles.
            renderSlot: (_, { models }) => React.createElement('section', { className: 'dshSettingsSection dshUsage' }, models)
          }))
          if (config.name === 'conversation.input.model.label') labels.push(component)
          return () => {}
        }
      }
    })
  })
  const page = dom.window.document
  return {
    page,
    requests,
    labels,
    /** A later read returns `next` (for example a stale refresh); foregrounding triggers it. */
    async deliver(next) {
      state = next
      Object.defineProperty(dom.window.document, 'visibilityState', { configurable: true, value: 'visible' })
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.Event('focus'))
        await new Promise(resolve => setTimeout(resolve, 50))
      })
    },
    async view(id, blank = true) {
      rows = id ? { [id]: { id, blank, retainedBy: { mainView: 1 } } } : {}
      await act(async () => { for (const listener of [...sessionListeners]) listener() })
    },
    selector: () => page.getElementById('dsh-enterprise-default-model'),
    value: () => page.getElementById('dsh-enterprise-default-model').dataset.value,
    current: () => page.getElementById('dsh-enterprise-default-model').textContent,
    text: () => page.getElementById('root').textContent,
    async options() {
      const selector = page.getElementById('dsh-enterprise-default-model')
      await act(async () => selector.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })))
      const labels = [...page.querySelectorAll('[role=menuitemradio]')].map(item => item.textContent)
      await act(async () => selector.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })))
      return labels
    },
    async choose(value) {
      await act(async () => page.getElementById('dsh-enterprise-default-model').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })))
      await act(async () => page.querySelector(`[role=menuitemradio][data-id="${value}"]`).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })))
    },
    /** Mimic the picker trigger: upstream wraps the name in data-provider-id / data-model-id. */
    async showTrigger(model, { inMenu = false } = {}) {
      const holder = page.getElementById('picker')
      holder.innerHTML = inMenu
        ? `<div role="menu"><button role="menuitemradio"><span data-provider-id="bisheng-enterprise" data-model-id="${model}">x</span></button></div>`
        : `<button><span data-provider-id="bisheng-enterprise" data-model-id="${model}">x</span></button>`
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)) })
    },
    async click(node) {
      await act(async () => node.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })))
    }
  }
}

it.each([route(2), { provider: 'local', model: 'device' }])('reports only a successful repeat choice through the Work directory for $provider', async current => {
  // The browser provides the snapshot store. Exercise the actual directory's transitions.
  function createSnapshotStore(value) {
    const listeners = new Set()
    const set = next => { value = next; for (const notify of listeners) notify() }
    return {
      getSnapshot: () => value, set,
      update: edit => { const next = { ...value }; edit(next); set(next) },
      subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) }
    }
  }
  let definition
  vm.runInNewContext(directorySource, { window: { __ModuleLoader__: { load: value => { definition = value } } } })
  const { ModelDirectory, apply: installPicker } = definition.factory(name => ({
    '@deepseek-ai/dsh-client-store': { createSnapshotStore },
    '@deepseek-ai/cordis': { Service },
    'react/jsx-runtime': jsx, react: React
  })[name] ?? {})
  const select = vi.fn(async selected => ({ ok: true, value: { selected } }))
  const groups = [{ id: current.provider, name: 'Provider', models: [{ id: current.model, name: 'Current' }] }]
  const directory = new ModelDirectory(select, 'blank', () => undefined, {
    load: async () => undefined,
    store: createSnapshotStore({ status: 'ready', error: null, value: { groups, failures: [] } }),
    reasoningFor: () => undefined
  }, createSnapshotStore({ next: current }), () => true)
  const initial = account(dm({}, { model_id: 2, visible: true }, { source: 'tenant', model_id: 2 }), { source: 'tenant', selection: route(2) })
  const modelDirectories = { directoryFor: () => directory }
  const page = await mount(initial, { modelDirectories })
  await page.view('blank')
  const reports = () => page.requests.filter(item => item.path === '/api/enterprise.model.reselected')
  select.mockResolvedValueOnce({ ok: false, error: { code: 'failed', message: 'unavailable' } })
  await directory.select(current)
  await directory.select(route(3))
  await directory.select({ ...current, reasoningEffort: 'high' })
  expect(reports()).toEqual([])
  // Pick the highlighted option via the real /model command.
  let command
  const effect = callback => callback()
  installPicker({
    effect, plugin() {}, locale: { register() {}, bind: () => key => key },
    inject(deps, setup) {
      if (!deps.includes('commandUi')) return
      setup({ effect, modelDirectories, sessions: { subagentAddress: () => undefined },
        get: () => ({ register: entry => { command = entry } }) })
    }
  })
  const context = { sessionId: 'blank' }
  const active = (await command.ui.options(context)).find(option => option.active)
  expect(active).toBeDefined()
  await command.ui.onSelect(active, context)
  expect(select).toHaveBeenLastCalledWith(current)
  expect(reports().map(item => item.body)).toEqual([{ sessionId: 'blank', connectionKey: 'login-1', epoch: 4, selection: current }])
  // A started session is reported too: the host pins nothing there, but records the pick for this
  // login so a save landing after an account switch is not inherited (round 10 P2-1).
  await page.view('blank', false)
  await directory.select(current)
  expect(reports().map(item => item.body)).toEqual([
    { sessionId: 'blank', connectionKey: 'login-1', epoch: 4, selection: current },
    { sessionId: 'blank', connectionKey: 'login-1', epoch: 4, selection: current }
  ])
  directory.dispose()
})

it('hides the entry against an older server (T62)', async () => {
  const page = await mount(account(undefined))
  expect(page.selector()).toBeNull()
  expect(page.text()).toContain('企业提供的模型')
})

it('selects the company default and marks it in the options (T12)', async () => {
  const page = await mount(account(dm({}, { model_id: 2, visible: true }, { source: 'tenant', model_id: 2 }), { source: 'tenant', selection: route(2) }))
  expect(page.value()).toBe('bisheng:2')
  expect(page.current()).toBe('Sol · 0.76x（公司默认）')
  expect(await page.options()).toEqual([
    '不设置', 'Flash · 1.00x', 'Sol · 0.76x（公司默认）', 'Qwen'
  ])
  expect(page.text().indexOf('默认模型')).toBeLessThan(page.text().indexOf('企业提供的模型'))
})

it.each([
  [dm({}, {}, {}), '公司未设置默认模型'],
  [dm({}, { model_id: 3, visible: false }, {}), '公司默认模型对你不可用']
])('keeps "Not set" short and shows the reason separately when nothing applies (T30)', async (state, reason) => {
  const page = await mount(account(state, { source: 'last', selection: route(1) }))
  expect(page.value()).toBe('last')
  expect(page.current()).toBe('不设置')
  expect(page.text()).toContain(reason)
})

it('uses the compact model selector and keeps the same short label in the menu', async () => {
  const page = await mount(account(dm({ mode: 'last' }, {}, {}), { source: 'last', selection: route(1) }))
  const { defaultView } = page.page
  const style = defaultView.getComputedStyle(page.selector())
  expect(style.fontSize).toBe('13px')
  expect(style.lineHeight).toBe('1.5')
  expect(style.height).toBe('34px')
  expect(style.paddingLeft).toBe('12px')
  expect(style.paddingRight).toBe('12px')
  expect(style.gap).toBe('8px')
  const chevron = defaultView.getComputedStyle(page.selector().querySelector('.dshEnterpriseDefaultModelChevron'))
  expect(chevron.width).toBe('12px')
  expect(chevron.height).toBe('12px')
  expect(defaultView.getComputedStyle(page.page.querySelector('.dshEnterpriseDefaultModelLabel strong')).fontSize).toBe('14px')
  expect(page.selector().title).toBe('不设置')
  expect((await page.options())[0]).toBe('不设置')
})

it('warns in orange when the employee default is unavailable (T32)', async () => {
  const page = await mount(account(dm({ mode: 'model', model_id: 9, unavailable: true, display_name: 'Gone' }, { model_id: 1, visible: true }, { source: 'tenant', model_id: 1 }), { source: 'tenant', selection: route(1) }))
  expect(page.value()).toBe('bisheng:9')
  expect(page.current()).toBe('Gone（暂不可用）')
  expect(page.page.querySelector('.dshEnterpriseDefaultModelWarning').textContent).toBe('你设置的 Gone 暂不可用，新会话将使用 Flash')
})

it('excludes revoked choices in an older catalog and keeps the employee placeholder disabled', async () => {
  const revoked = dm({ mode: 'model', model_id: 2, unavailable: true }, { model_id: 1, visible: false }, {})
  const page = await mount(account(revoked, { source: 'first', selection: route(3) }))
  expect(page.current()).toBe('Sol（暂不可用）')
  expect(page.text()).toContain('新会话将使用 Qwen')
  expect(await page.options()).toEqual(['不设置', 'Qwen', 'Sol（暂不可用）'])
  await page.choose('bisheng:2')
  expect(page.requests.some(request => request.path === '/api/enterprise.default-model')).toBe(false)
})

it('does not promise a local model while the device catalog is still undecided', async () => {
  const pending = { source: 'last', pending: true }
  const page = await mount(account(dm({ mode: 'model', model_id: 9, unavailable: true, display_name: 'Gone' }, {}, {}), pending))
  expect(page.text()).toContain('尚未确认新会话将使用哪个模型')
  const last = await mount(account(dm({ mode: 'last' }, {}, {}), pending))
  expect(last.current()).toBe('正在确认新会话可用的模型')
})

it('never clears a pin by selecting its unavailable placeholder, even if it is also the hidden company model', async () => {
  const state = dm({ mode: 'model', model_id: 9, unavailable: true, display_name: 'Gone', version: 3 }, { model_id: 9, visible: false }, {})
  const page = await mount(account(state, { source: 'last', selection: route(1) }))
  await page.choose('bisheng:9')
  expect(page.requests.filter(item => item.path === '/api/enterprise.default-model')).toHaveLength(0)
  expect(page.page.querySelector('[data-id="bisheng:9"]').disabled).toBe(true)
  expect(page.value()).toBe('bisheng:9')
})

it('saves each choice with the contract body and confirms (T14, T17, T18)', async () => {
  const tenant = dm({}, { model_id: 2, visible: true }, { source: 'tenant', model_id: 2 })
  const personal = dm({ mode: 'model', model_id: 3 }, { model_id: 2, visible: true }, { source: 'personal', model_id: 3 })
  const states = [personal, tenant, dm({ mode: 'last' }, { model_id: 2, visible: true }, {})]
  const page = await mount(account(tenant, { source: 'tenant', selection: route(2) }), {
    save: () => ({ ok: true, state: account(states.shift(), { source: 'personal', selection: route(3) }) })
  })
  await page.choose('bisheng:3')
  await page.choose('bisheng:2')
  await page.choose('last')
  expect(page.requests.filter(item => item.path === '/api/enterprise.default-model').map(item => item.body)).toEqual([
    { mode: 'model', model_id: 3 }, { mode: null }, { mode: 'last' }
  ].map(request => ({ connectionKey: 'login-1', epoch: 4, request })))
  expect(page.value()).toBe('last')
  expect(page.current()).toBe('不设置')
  expect(page.text()).toContain('已设为默认模型，新会话生效')
})

it('saves when only the stored mode differs from what the dropdown shows (P2-8)', async () => {
  // Never set, no company default: shown as "Not set", stored as "follow the company".
  const unset = await mount(account(dm({}, {}, {}), { source: 'last', selection: route(1) }), { save: () => ({ ok: true }) })
  await unset.choose('last')
  expect(unset.requests.filter(item => item.path === '/api/enterprise.default-model').map(item => item.body.request)).toEqual([{ mode: 'last' }])
  await cleanup()
  // Fixed on Sol, which later also became the company default: picking it means "follow the company".
  const following = account(dm({}, { model_id: 2, visible: true }, { source: 'tenant', model_id: 2 }), { source: 'tenant', selection: route(2) })
  const pinned = await mount(account(dm({ mode: 'model', model_id: 2 }, { model_id: 2, visible: true }, { source: 'personal', model_id: 2 }), { source: 'personal', selection: route(2) }), { save: () => ({ ok: true, state: following }) })
  await pinned.choose('bisheng:2')
  expect(pinned.requests.filter(item => item.path === '/api/enterprise.default-model').map(item => item.body.request)).toEqual([{ mode: null }])
  // Picking what is already stored sends nothing.
  await pinned.choose('bisheng:2')
  expect(pinned.requests.filter(item => item.path === '/api/enterprise.default-model')).toHaveLength(1)
})

it('keeps the reason outside the selector when the company default is filtered out of Work (P2-12)', async () => {
  // Flash (bisheng:9) is the company default and visible on the platform, but not in the Work list.
  const page = await mount(account(dm({}, { model_id: 9, visible: true }, { source: 'tenant', model_id: 9 }), { source: 'first', selection: route(1) }))
  expect(page.value()).toBe('last')
  expect(page.current()).toBe('不设置')
  expect(page.text()).toContain('公司默认模型对你不可用')
})

it('restores the dropdown and asks to retry when saving fails (T40, E9)', async () => {
  const page = await mount(account(dm({}, { model_id: 2, visible: true }, { source: 'tenant', model_id: 2 }), { source: 'tenant', selection: route(2) }), {
    save: () => ({ ok: false })
  })
  await page.choose('bisheng:1')
  expect(page.value()).toBe('bisheng:2')
  expect(page.page.querySelector('.dshEnterpriseDefaultModelError').textContent).toBe('保存失败，请重试')
})

it('leaves the Work model picker to upstream rendering', async () => {
  const page = await mount(account(dm({ mode: 'model', model_id: 3 }, { model_id: 2, visible: true }, { source: 'personal', model_id: 3 }), { source: 'personal', selection: route(3) }))
  expect(page.labels).toEqual([])
  expect(page.page.querySelector('.dshDefaultModelSet, .dshDefaultModelTag, .dshDefaultModelCompany')).toBeNull()
})

it('tells once next to the picker that new sessions use the default (T60, T61)', async () => {
  const page = await mount(account(dm({}, { model_id: 2, visible: true }, { source: 'tenant', model_id: 2 }), { source: 'tenant', selection: route(2), notice: { session: 'session-1', model: 'bisheng:2' } }))
  await page.view('session-1')
  // Only next to the composer trigger, not to a menu row.
  await page.showTrigger('bisheng:2', { inMenu: true })
  const notice = page.page.querySelector('.dshDefaultModelNotice')
  expect(notice.hidden).toBe(true)
  await page.showTrigger('bisheng:2')
  expect(notice.hidden).toBe(false)
  expect(notice.textContent).toContain('新会话现在默认使用 Sol。想换成别的，可以在 设置 → 账号与用量 里设置默认模型，或选「不设置」沿用上次使用的模型。')
  expect(notice.textContent).not.toContain('设为默认')
  // Below the model button (stub rect bottom 520) so the composer's own controls stay visible.
  expect(notice.style.top).toBe('528px')
  await page.click(notice.querySelector('button'))
  expect(page.page.querySelector('.dshDefaultModelNotice')).toBeNull()
  expect(page.page.defaultView.localStorage.getItem('dshDesktopEnterprise.defaultModelNotice.v1')).toBe('1')
  await page.showTrigger('bisheng:2')
  expect(page.page.querySelector('.dshDefaultModelNotice')).toBeNull()
})

it('does not show the notice when the default equals the last model', async () => {
  const page = await mount(account(dm({}, {}, {}), { source: 'last', selection: route(2) }))
  await page.showTrigger('bisheng:2')
  expect(page.page.querySelector('.dshDefaultModelNotice')).toBeNull()
})

it.each([{ selection: route(2) }, { pending: true }])('stops session reads once the host decides against a notice (%j)', async view => {
  const initial = account(dm({}, {}, {}), { source: 'last', ...view })
  const page = await mount(initial)
  const reads = () => page.requests.filter(item => item.path === '/api/enterprise.state').length
  const before = reads()
  await page.view('session-1')
  expect(reads()).toBe(before + 1)
  await page.deliver({ ...initial, revision: 2, defaultModelView: { ...initial.defaultModelView, noticeDone: true } })
  const after = reads()
  await page.view('session-1', false)
  await page.view('session-2')
  await page.view('session-3')
  expect(reads()).toBe(after)
  expect(page.page.defaultView.localStorage.getItem('dshDesktopEnterprise.defaultModelNotice.v1')).toBeNull()
})

it('keeps the notice hidden while the Work composer is not on screen', async () => {
  const page = await mount(account(dm({}, { model_id: 2, visible: true }, { source: 'tenant', model_id: 2 }), { source: 'tenant', selection: route(2), notice: { session: 'session-1', model: 'bisheng:2' } }))
  let visible = false
  page.page.defaultView.HTMLElement.prototype.checkVisibility = () => visible
  await page.view('session-1')
  await page.showTrigger('bisheng:2')
  const notice = page.page.querySelector('.dshDefaultModelNotice')
  expect(notice.hidden).toBe(true)
  visible = true
  await page.showTrigger('bisheng:2')
  expect(notice.hidden).toBe(false)
})

it('shows the notice only in the session it was decided for (P3-1)', async () => {
  const page = await mount(account(dm({}, { model_id: 2, visible: true }, { source: 'tenant', model_id: 2 }), { source: 'tenant', selection: route(2), notice: { session: 'session-1', model: 'bisheng:2' } }))
  // Another session showing the same model does not get it.
  await page.view('session-2')
  await page.showTrigger('bisheng:2')
  expect(page.page.querySelector('.dshDefaultModelNotice')?.hidden ?? true).toBe(true)
  await page.view('session-1')
  await page.showTrigger('bisheng:2')
  expect(page.page.querySelector('.dshDefaultModelNotice').hidden).toBe(false)
  // Switching sessions re-reads the host state.
  expect(page.requests.filter(item => item.path === '/api/enterprise.state').length).toBeGreaterThan(1)
})

it('ignores an older snapshot of the same login in the settings page (P2-3)', async () => {
  const initial = { ...account(dm({ mode: 'model', model_id: 3 }, { model_id: 2, visible: true }, { source: 'personal', model_id: 3 }), { source: 'personal', selection: route(3) }), revision: 5 }
  const page = await mount(initial)
  expect(page.value()).toBe('bisheng:3')
  const stale = { ...account(dm({}, { model_id: 2, visible: true }, { source: 'tenant', model_id: 2 }), { source: 'tenant', selection: route(2) }), revision: 4 }
  const reads = page.requests.length
  await page.deliver(stale)
  expect(page.requests.length).toBeGreaterThan(reads)
  expect(page.value()).toBe('bisheng:3')
})

it('shows a foreground catalog update in the open settings page and saves the displayed version', async () => {
  const initial = account(dm({ version: 3 }, { model_id: 2, visible: true }, { source: 'tenant', model_id: 2 }), { source: 'tenant', selection: route(2) })
  const page = await mount(initial)
  const newer = dm({ version: 4, mode: 'model', model_id: 1 }, {}, { source: 'personal', model_id: 1 })
  await page.deliver({ ...account(newer, { source: 'personal', selection: route(1) }), revision: 2 })
  expect(page.value()).toBe('bisheng:1')
  await page.choose('bisheng:3')
  const sent = page.requests.find(item => item.path === '/api/enterprise.default-model')
  expect(sent.body.request).toEqual({ mode: 'model', model_id: 3, version: 4 })
  await page.deliver({ ...account(), revision: 3 })
  expect(page.selector()).toBeNull()
})

it('never rebinds the control to a new login epoch on a catalog refresh', async () => {
  const initial = account(dm({}, { model_id: 2, visible: true }, { source: 'tenant', model_id: 2 }), { source: 'tenant', selection: route(2) })
  const page = await mount(initial)
  await page.deliver({ ...account(dm({}, {}, {}), { source: 'last', selection: route(1) }), revision: 2, defaultModelEpoch: 5 })
  expect(page.value()).toBe('bisheng:2')
  await page.choose('bisheng:3')
  expect(page.requests.find(item => item.path === '/api/enterprise.default-model').body.epoch).toBe(4)
})

it('binds the control to the account the page shows, not to a later read (P1-2)', async () => {
  const alice = { ...account(dm({}, { model_id: 2, visible: true }, { source: 'tenant', model_id: 2 }), { source: 'tenant', selection: route(2) }), revision: 5 }
  const page = await mount(alice)
  expect(page.text()).toContain('Alice')
  // Another window signed bob in; this window regains focus and refreshes its model catalog.
  const bob = { ...account(dm({}, { model_id: 1, visible: true }, { source: 'tenant', model_id: 1 }), { source: 'tenant', selection: route(1) }), revision: 9, connectionKey: 'login-2', defaultModelEpoch: 9, user: { display_name: 'Bob' } }
  await page.deliver(bob)
  expect(page.text()).toContain('Alice')
  await page.choose('bisheng:3')
  const sent = page.requests.filter(item => item.path === '/api/enterprise.default-model').at(-1)
  expect(sent.body).toMatchObject({ connectionKey: 'login-1', epoch: 4 })
})

it('only offers models the default-model endpoint can save while keeping the full catalog visible', async () => {
  const unsupported = ['openai:gpt-4.1', 'bisheng:0', 'bisheng:01', 'bisheng:9007199254740992', 'last']
  const page = await mount({
    ...account(dm({}, {}, {}), { source: 'last', selection: route(1) }),
    models: [...models, ...unsupported.map(id => ({ id, display_name: id, capabilities: {} }))]
  })
  expect(page.text()).toContain('openai:gpt-4.1')
  expect(await page.options()).toEqual(['不设置', 'Flash · 1.00x', 'Sol · 0.76x', 'Qwen'])
})

it.each(['failed', 'unchanged'])('avoids claiming the latest setting when the conflict refresh is %s', async outcome => {
  const setting = dm({ version: 3 }, { model_id: 2, visible: true }, { source: 'tenant', model_id: 2 })
  const page = await mount(account(setting, { source: 'tenant', selection: route(2) }), {
    save: () => ({ ok: false, errorCode: '26130' }),
    refresh: previous => {
      if (outcome === 'failed') throw new Error('offline')
      return previous
    }
  })
  await page.choose('bisheng:3')
  expect(page.value()).toBe('bisheng:2')
  expect(page.page.querySelector('.dshEnterpriseDefaultModelError').textContent).toBe('设置已在别处更新，本次修改未保存。请刷新后重试')
})

it('sends the version it showed and reloads after a conflict from elsewhere (P2-5)', async () => {
  const versioned = dm({ version: 3 }, { model_id: 2, visible: true }, { source: 'tenant', model_id: 2 })
  const newer = dm({ version: 4, mode: 'model', model_id: 1 }, {}, { source: 'personal', model_id: 1 })
  const page = await mount(account(versioned, { source: 'tenant', selection: route(2) }), {
    save: () => ({ ok: false, errorCode: '26130' }),
    refresh: () => ({ ...account(newer, { source: 'personal', selection: route(1) }), revision: 2 })
  })
  await page.choose('bisheng:3')
  const sent = page.requests.filter(item => item.path === '/api/enterprise.default-model').at(-1)
  expect(sent.body.request).toEqual({ mode: 'model', model_id: 3, version: 3 })
  expect(page.value()).toBe('bisheng:1')
  expect(page.page.querySelector('.dshEnterpriseDefaultModelError').textContent).toBe('设置已在别处更新，已显示最新设置')
  expect(page.requests.some(item => item.path === '/api/enterprise.models.refresh' && item.body !== undefined)).toBe(true)
})

it.each(['before', 'after'])('reports the setting actually displayed when a newer read arrives %s the save response', async order => {
  const before = dm({ version: 2 }, { model_id: 2, visible: true }, { source: 'tenant', model_id: 2 })
  const pinned = (id, version) => ({
    ...account(dm({ mode: 'model', model_id: id, version }, {}, { source: 'personal', model_id: id }), { source: 'personal', selection: route(id) }),
    revision: version
  })
  const reply = Promise.withResolvers()
  const page = await mount(account(before, { source: 'tenant', selection: route(2) }), { save: () => reply.promise })
  await page.choose('bisheng:3')
  if (order === 'before') await page.deliver(pinned(1, 4))
  await act(async () => { reply.resolve({ ok: true, state: pinned(3, 3) }) })
  if (order === 'after') {
    expect(page.text()).toContain('已设为默认模型，新会话生效')
    await page.deliver(pinned(1, 4))
  }
  expect(page.value()).toBe('bisheng:1')
  expect(page.text()).not.toContain('已设为默认模型，新会话生效')
  expect(page.page.querySelector('.dshEnterpriseDefaultModelError').textContent).toBe('设置已在别处更新，已显示最新设置')
})

it('does not report success when the save was overtaken by a newer setting from elsewhere (round 9 P3-1)', async () => {
  const before = dm({ version: 2 }, { model_id: 2, visible: true }, { source: 'tenant', model_id: 2 })
  // The host kept version 4 (model 1, saved on another device) over this save's version 3.
  const newer = dm({ mode: 'model', model_id: 1, version: 4 }, { model_id: 2, visible: true }, { source: 'personal', model_id: 1 })
  const page = await mount(account(before, { source: 'tenant', selection: route(2) }), {
    save: () => ({ ok: true, state: account(newer, { source: 'personal', selection: route(1) }) })
  })
  await page.choose('bisheng:3')
  expect(page.text()).not.toContain('已设为默认模型，新会话生效')
  expect(page.page.querySelector('.dshEnterpriseDefaultModelError').textContent).toBe('设置已在别处更新，已显示最新设置')
  expect(page.value()).toBe('bisheng:1')
})

it('blocks only the viewed Work composer for an empty catalog and releases it after reauthorization', async () => {
  const entries = new Map()
  const blocks = {
    storeFor: id => ({ getSnapshot: () => entries.get(id) }),
    set: (id, block) => { if (block) entries.set(id, block); else entries.delete(id) }
  }
  const ui = await mount(account(), { blocks })
  const empty = { ...account(), revision: 3, models: [], modelsAvailable: false }
  await ui.view('old', false)
  await ui.deliver({ ...empty, revision: 2, phase: 'degraded' })
  expect(entries.size).toBe(0)
  await ui.deliver(empty)
  expect(entries.get('old')?.reason).toBe('暂无可用模型，请联系管理员授权。')
  await ui.deliver(account())
  expect(entries.has('old')).toBe(true)
  await ui.view('new')
  expect(entries.has('old')).toBe(false)
  expect(entries.has('new')).toBe(true)
  await ui.deliver({ ...account(), revision: 4 })
  expect(entries.size).toBe(0)
  const other = { reason: 'Read only' }
  blocks.set('new', other)
  await ui.deliver({ ...empty, revision: 5 })
  await ui.deliver({ ...account(), revision: 6 })
  expect(entries.get('new')).toBe(other)
})
