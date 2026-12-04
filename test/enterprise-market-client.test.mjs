import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import React from 'react'
import * as jsx from 'react/jsx-runtime'
import { Context } from '@deepseek-ai/cordis'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Coverage AC: AC-03, AC-30, AC-31, AC-56.
const source = await readFile(new URL('../packages/dsh-desktop-enterprise/client.js', import.meta.url), 'utf8')
const localeSource = await readFile(new URL('../node_modules/@deepseek-ai/dsh-client-locale/lib/client.js', import.meta.url), 'utf8')
const disposers = []
afterEach(async () => { for (const dispose of disposers.splice(0).reverse()) await dispose(); vi.useRealTimers() })

async function client(initial, language = 'zh', workbenches, stateResponses = []) {
  let account = initial, resolveState
  const pluginDisposers = []
  const events = new Map(), registrations = new Map(), injectedSlots = []
  const dom = new JSDOM('<html lang="zh-CN"><head></head><body></body></html>', { url: 'http://localhost/' })
  const window = dom.window, definitions = new Map()
  const add = window.addEventListener.bind(window), remove = window.removeEventListener.bind(window)
  window.addEventListener = (name, listener, options) => { events.set(name, listener); add(name, listener, options) }
  window.removeEventListener = (name, listener, options) => { events.delete(name); remove(name, listener, options) }
  window.__ModuleLoader__ = { load: value => definitions.set(value.id, value) }
  disposers.push(() => dom.window.close())
  vm.runInNewContext(localeSource + '\n' + source, {
    window, navigator: window.navigator, Date, AbortController, document: window.document,
    fetch: async () => stateResponses.length ? stateResponses.shift() : ({ ok: true, json: async () => resolveState ? new Promise(resolve => { resolveState(resolve) }) : structuredClone(account) })
  })
  const plugin = definitions.get('dsh-desktop-enterprise').factory(id => {
    if (id === 'react') return React
    throw new Error(id)
  })
  const { LocaleRuntime } = definitions.get('@deepseek-ai/dsh-client-locale').factory(name =>
    name === 'react' ? React : name === 'react/jsx-runtime' ? jsx : {})
  const localeContext = new Context()
  const locale = new LocaleRuntime(localeContext, undefined, { languages: [language === 'zh' ? 'zh-CN' : 'en-US'], preference: null })
  disposers.push(() => localeContext.fiber.dispose())
  plugin.apply({
    locale,
    effect: callback => { const dispose = callback(); if (dispose) { disposers.push(dispose); pluginDisposers.push(dispose) } },
    ...(workbenches ? { inject: (names, callback) => { const dispose = callback({ desktopWorkbenches: workbenches }); if (dispose) disposers.push(dispose) } } : {}),
    slots: {
      inject: (slot, callback) => { injectedSlots.push(slot); return callback() },
      register: (config, component) => {
        registrations.set(config.id, { config, component })
        return () => registrations.delete(config.id)
      }
    }
  })
  const sync = () => events.get('dsh-desktop:enterprise-account-changed')()
  await new Promise(resolve => setImmediate(resolve))
  const disposePlugin = () => {
    for (const dispose of pluginDisposers.splice(0).reverse()) {
      dispose()
      const index = disposers.indexOf(dispose)
      if (index >= 0) disposers.splice(index, 1)
    }
  }
  return { registrations, injectedSlots, events, sync, disposePlugin, set: value => { account = value }, defer: capture => { resolveState = capture } }
}

const account = { connected: true, base: 'https://bisheng.example', tenant: { id: '1', name: '企业一' }, user: { id: '20' }, sessionExpiresAt: new Date(Date.now() + 60000).toISOString() }

describe('enterprise plugins entry', () => {
  it('adds the 企业市场 top-level tab after login, replaces account context on tenant switch, and removes it on logout', async () => {
    const app = await client({ connected: false })
    expect(app.registrations.has('enterprise-market')).toBe(false)
    app.set(account); await app.sync()
    const entry = app.registrations.get('enterprise-market')
    expect(entry.config.name).toBe('plugins.tab')
    expect(app.injectedSlots).toContain('plugins.tab')
    expect(app.injectedSlots).not.toContain('plugins.item')
    expect(app.injectedSlots).not.toContain('settings.plugins.tab')
    expect(entry.config.label()).toBe('企业市场')
    expect([...app.registrations.values()].some(({ config }) => ['settings.plugins.tab', 'plugins.item'].includes(config.name) && config.id === 'enterprise-market')).toBe(false)
    expect(entry.component({ view: 'page' }).props.account.tenant.id).toBe('1')
    app.set({ ...account, tenant: { id: '2', name: '企业二' } }); await app.sync()
    expect(app.registrations.get('enterprise-market').component({ view: 'page' }).props.account.tenant.id).toBe('2')
    app.set({ connected: false }); await app.sync()
    expect(app.registrations.has('enterprise-market')).toBe(false)
    expect(app.registrations.has('enterprise-account')).toBe(true)
  })
  it('keeps the entry visible with incomplete account data and remounts across changes', async () => {
    const app = await client({ connected: true, base: account.base })
    const first = app.registrations.get('enterprise-market')
    expect(first).toBeDefined()
    expect(first.component({ view: 'page' }).props.account.tenant).toBeUndefined()
    app.set({ ...account, user: undefined }); await app.sync()
    expect(app.registrations.get('enterprise-market')).not.toBe(first)
    app.set(account); await app.sync()
    expect(app.registrations.get('enterprise-market').component({ view: 'page' }).props.account.user.id).toBe('20')
    app.set({ connected: false }); await app.sync()
    expect(app.registrations.has('enterprise-market')).toBe(false)
  })
  it('does not collide when identity fields contain delimiters', async () => {
    const app = await client({ ...account, tenant: { id: '1|2' }, user: { id: '3' } })
    const first = app.registrations.get('enterprise-market')
    app.set({ ...account, tenant: { id: '1' }, user: { id: '2|3' } }); await app.sync()
    expect(app.registrations.get('enterprise-market')).not.toBe(first)
  })
  it('recovers the entry after a transient account lookup failure without a focus or login event', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const app = await client(account, 'zh', undefined, [{ ok: false, status: 503 }])
    expect(app.registrations.has('enterprise-market')).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(app.registrations.get('enterprise-market').config.label()).toBe('企业市场')
  })
  it('bounds transient account retries', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const responses = Array.from({ length: 5 }, () => ({ ok: false, status: 503 }))
    const app = await client(account, 'zh', undefined, responses)
    await vi.advanceTimersByTimeAsync(15000)
    expect(responses).toHaveLength(1)
    expect(app.registrations.has('enterprise-market')).toBe(false)
  })
  it('waits for an account signal after authorization failure without retrying', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const app = await client(account, 'zh', undefined, [{ ok: false, status: 401 }])
    await vi.advanceTimersByTimeAsync(15000)
    expect(app.registrations.has('enterprise-market')).toBe(false)
    await app.sync()
    expect(app.registrations.has('enterprise-market')).toBe(true)
  })
  it('cancels pending account recovery when the plugin is disposed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const app = await client(account, 'zh', undefined, [{ ok: false, status: 503 }])
    app.disposePlugin()
    await vi.advanceTimersByTimeAsync(15000)
    expect(app.registrations.has('enterprise-market')).toBe(false)
  })
  it('localizes the market tab label in English', async () => {
    const app = await client(account, 'en')
    expect(app.registrations.get('enterprise-market').config.label()).toBe('Enterprise Market')
  })
  it('discards an older login response arriving after logout and removes expired sessions', async () => {
    const app = await client(account)
    let release
    app.defer(resolve => { release = resolve })
    const stale = app.sync()
    await new Promise(resolve => setImmediate(resolve))
    app.defer(null); app.set({ connected: false }); await app.sync()
    release(account); await stale
    expect(app.registrations.has('enterprise-market')).toBe(false)
    app.set({ ...account, sessionExpiresAt: '2000-01-01T00:00:00Z' }); await app.sync()
    expect(app.registrations.has('enterprise-market')).toBe(false)
  })
  it('keeps the tab registered and supplies updated display data for the same account', async () => {
    const app = await client(account)
    const entry = app.registrations.get('enterprise-market')
    app.set({ ...account, tenant: { ...account.tenant, name: '更新后的企业' } }); await app.sync()
    expect(app.registrations.get('enterprise-market')).toBe(entry)
    expect(entry.component({ view: 'page' }).props.account.tenant.name).toBe('更新后的企业')
  })
})
