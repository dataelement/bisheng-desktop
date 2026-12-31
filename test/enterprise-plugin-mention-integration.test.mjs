// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import React from 'react'
import * as jsx from 'react/jsx-runtime'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { parsePluginMentions } from '@deepseek-ai/dsh-plugin-manager/grammar'
import { installPluginMentions } from '../packages/dsh-desktop-enterprise/plugin-mention.js'
import { shippedFixture } from './enterprise-harness-fixture.mjs'
import { mountPluginMentions } from '../packages/dsh-desktop-enterprise/plugin-mention-client.js'

// Run the distributed client code. Only the host inventory, UI services and network are fixtures.
const shipped = name => shippedFixture(readFileSync(`node_modules/@deepseek-ai/dsh-client-ui-${name}/lib/client.js`, 'utf8'))
const primitives = { Tag: ({ children }) => React.createElement('span', null, children), PluginArtworkDefault: () => null }
const installLocal = vm.runInNewContext(shipped('plugin-manager').declarations('installPluginReference') + ';installPluginReference', {
  react_jsx_runtime: jsx, _deepseek_ai_dsh_client_ui_primitives_client: primitives
})
const conversation = shipped('conversation')
const { UserTextDocument, serializeDraftPrompt } = vm.runInNewContext(
  conversation.declarations('UserTextDocument', 'serializeDraftPrompt') + ';({UserTextDocument, serializeDraftPrompt})')
const triggers = shipped('input-trigger')
const InputTriggerController = vm.runInNewContext(triggers.declarations('InputTriggerController') + '; InputTriggerController', {
  AbortController,
  _deepseek_ai_dsh_client_store: {
    createSnapshotStore: value => ({ getSnapshot: () => value, set: next => { value = next } })
  }
})
const item = { ref: 'a'.repeat(64), title: '合同助手', name: '@office/helper', version: '1.2.3' }
const legacy = '@[合同助手](dsh-plugin:@office/helper)'
const managed = `@[合同助手](bisheng-plugin:v1:${item.ref})`
const disposers = []
afterEach(() => { for (const off of disposers.splice(0).reverse()) off?.() })

function setup() {
  const sources = new Map(), rules = new Map(), slots = new Map(), locales = new Map()
  const events = new EventTarget()
  let controller
  function register(map, key, value) {
    if (map.has(key)) throw new Error('Duplicate entry: ' + key)
    map.set(key, value)
    return () => map.delete(key)
  }
  const row = { installed: true, enabled: true, meta: { title: item.title } }
  const ctx = {
    on: () => () => {}, get: () => undefined, inject: (_, bind) => bind(ctx), effect: fn => disposers.push(fn()),
    remote: { $on(name, fn) {
      events.addEventListener(name, fn)
      return () => events.removeEventListener(name, fn)
    }, pluginManager: { listBundles: async () => ({ ok: true, value: [
      { ...row, name: item.name },
      { ...row, name: `enterprise:${'b'.repeat(64)}:${'a'.repeat(32)}`, managedSource: true }
    ] }) } },
    locale: {
      register: (key, value) => register(locales, key, value), bind: key => name => locales.get(key).zh[name],
      resolveText: text => text
    },
    inputTriggers: { registerSource(source) {
      const remove = register(sources, source.name, source)
      controller?.sourceAdded(source)
      return () => { remove(); controller?.sourceRemoved(source) }
    } },
    uiConversation: { userText: { register: rule => register(rules, rule.id, rule) } },
    slots: {
      inject: (_name, setup) => { const off = setup(); disposers.push(off); return off },
      register: (config, component) => register(slots, config.key, { config, component })
    }
  }
  const api = vi.fn(async (path, body) => {
    if (path === '/api/enterprise.market.references') return { items: [item] }
    if (path === '/api/enterprise.market.references/resolve' && body.refs.length === 1 && body.refs[0] === item.ref) return { items: [item] }
    throw new Error('Unexpected request: ' + path)
  })
  installLocal(ctx, () => '插件')
  disposers.push(mountPluginMentions(ctx, { React, primitives, api, accountEvent: 'test-account-change' }))

  const signal = new AbortController().signal
  const roster = {
    all: () => [...sources.values()],
    sources: trigger => [...sources.values()].filter(s => s.trigger === trigger).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  }
  const bail = vi.fn(() => true)
  controller = new InputTriggerController({ actx: { bail }, sessionId: 'mixed', roster })
  disposers.push(() => { controller.dispose(); controller = undefined })
  const group = id => controller.menu.getSnapshot().groups.find(entry => entry.source === id)
  async function pickBoth() {
    const groups = await Promise.all(roster.all().map(async source => {
      const candidates = await source.candidates({}, { query: '合同', signal })
      expect(candidates).toHaveLength(1)
      const [candidate] = candidates
      return source.onPick({ candidate, action: 'pick' }).insert
    }))
    expect(groups.map(row => row.source)).toEqual(['plugin', 'enterprise-plugin'])
    return groups
  }
  function submit(inserts) {
    const text = inserts.map(insert => insert.clipboardText).join(' 和 ')
    const references = inserts.map(({ source, ref, clipboardText }) => ({
      source, ref, offset: text.indexOf(clipboardText), length: clipboardText.length
    }))
    return serializeDraftPrompt({ text, references }, (source, ref) =>
      controller.serializeReference(source, ref, signal))
  }
  function reopen(text) {
    const nodes = new UserTextDocument().evaluate({ text, facts: {} }, [...rules.values()].sort((a, b) => a.order - b.order))
    return nodes.filter(node => node.id !== 'text').map(node => {
      const { component, config } = slots.get(node.id)
      const raw = text.slice(node.start, node.end)
      const html = renderToStaticMarkup(React.createElement(component, { node, raw, interactive: false, ...config.inject?.() }))
      const view = document.createElement('div')
      view.innerHTML = html
      return { id: node.id, raw, label: view.textContent }
    })
  }
  return { api, pickBoth, submit, reopen, controller, events, group, bail, sources }
}

it('keeps the local choice highlighted while enterprise search is pending and on settlement', async () => {
  const { api, controller } = setup()
  const { promise, resolve } = Promise.withResolvers()
  api.mockReturnValueOnce(promise)
  controller.track('@合同', 3, { tier: 'plain' }, 1)
  const highlight = () => controller.menu.getSnapshot().highlight
  await vi.waitFor(() => expect(highlight()).toEqual({ source: 'plugin', index: 0 }))
  resolve({ items: [item] })
  await vi.waitFor(() => expect(controller.menu.getSnapshot().groups.every(g => g.status === 'ready')).toBe(true))
  expect(highlight()).toEqual({ source: 'plugin', index: 0 })
  controller.arbitrate('down', false)
  expect(highlight()).toEqual({ source: 'enterprise-plugin', index: 0, origin: 'keyboard' })
})

it('refreshes the open @ menu on a market change, rejects the stale row and allows further filtering', async () => {
  const { api, controller, events, group, bail, sources } = setup()
  controller.track('@合', 2, { tier: 'plain' }, 1)
  const candidate = () => group('enterprise-plugin')?.items[0]
  await vi.waitFor(() => expect(candidate()?.value).toBe(managed))
  expect(group('plugin').items[0].value).toBe(legacy)
  const stale = candidate()
  const replacement = { ...item, title: '合同审阅', ref: 'c'.repeat(64) }
  api.mockResolvedValue({ items: [replacement] })
  events.dispatchEvent(new Event('plugin-manager/changed'))
  expect(sources.get('enterprise-plugin').onPick({ candidate: stale })).toBeUndefined()
  await vi.waitFor(() => expect(candidate()?.label).toBe(replacement.title))
  expect(group('plugin').items[0].value).toBe(legacy)
  controller.track('@合同审', 4, { tier: 'plain' }, 2)
  await vi.waitFor(() => expect(group('enterprise-plugin')?.status).toBe('ready'))
  expect(group('plugin').items).toHaveLength(0)
  controller.pick('enterprise-plugin', 0)
  expect(bail).toHaveBeenCalledWith(expect.anything(), 'slash/input-insert-reference', expect.objectContaining({
    reference: expect.objectContaining({ source: 'enterprise-plugin', ref: `@[合同审阅](bisheng-plugin:v1:${replacement.ref})` })
  }))
})

it('clears visible account rows before the next identity lookup finishes', async () => {
  const { controller, group, api } = setup()
  controller.track('@合', 2, { tier: 'plain' }, 1)
  await vi.waitFor(() => expect(group('enterprise-plugin')?.items[0]?.value).toBe(managed))
  const { promise, resolve } = Promise.withResolvers()
  api.mockReturnValueOnce(promise)
  window.dispatchEvent(new CustomEvent('test-account-change', { detail: { actionStarted: true } }))
  await vi.waitFor(() => expect(group('enterprise-plugin')?.items).toHaveLength(0))
  expect(group('plugin').items[0].value).toBe(legacy)
  window.dispatchEvent(new CustomEvent('test-account-change', { detail: { actionFinished: true } }))
  const replacement = { ...item, ref: 'd'.repeat(64), title: '合规审阅' }
  resolve({ items: [replacement] })
  await vi.waitFor(() => expect(group('enterprise-plugin')?.items[0]?.label).toBe(replacement.title))
})

it('keeps both same-name choices distinct through copy, mixed submission, and reopening history', async () => {
  const composer = setup()
  const [local, enterprise] = await composer.pickBoth()
  expect([local.clipboardText, enterprise.clipboardText]).toEqual([legacy, managed])
  const text = await composer.submit([enterprise, local])
  expect(text).toBe(managed + ' 和 ' + legacy)
  expect(parsePluginMentions(text)).toEqual([{ label: item.title, packageName: item.name }])
  const resolveReferences = vi.fn(async () => [item])
  let beforeStep
  installPluginMentions({ on: (_, listener) => { beforeStep = listener } }, { resolveReferences })
  const message = { source: { kind: 'user' }, content: [{ type: 'text', text }] }
  const decision = await beforeStep({ signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [message] }))
  expect(resolveReferences).toHaveBeenCalledExactlyOnceWith([item.ref])
  expect(decision.messages[0]).toBe(message)
  expect(decision.messages[1].content[0].text).toContain(item.version)
  const reopened = setup()
  const chips = reopened.reopen(text)
  expect(chips.map(chip => [chip.id, chip.raw])).toEqual([['enterprise-plugin', managed], ['plugin', legacy]])
  for (const chip of chips) {
    expect(chip.label).toContain(item.title)
    expect(chip.label).not.toContain(item.ref)
  }
  expect(reopened.api).not.toHaveBeenCalled()
})

it('preserves local submission and old history after an enterprise reference is revoked', async () => {
  const { api, pickBoth, submit, reopen } = setup()
  const [local, enterprise] = await pickBoth()
  api.mockResolvedValue({ items: [{ ref: item.ref, unavailable: true }] })
  await expect(submit([local, enterprise])).rejects.toThrow()
  api.mockClear()
  expect(await submit([local])).toBe(legacy)
  expect(reopen(legacy)).toEqual([{ id: 'plugin', raw: legacy, label: item.title }])
  expect(api).not.toHaveBeenCalled()
})
