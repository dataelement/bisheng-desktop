// @vitest-environment jsdom
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWorkUi } from '../packages/dsh-desktop-enterprise/work-ui-client.js'

const disposers = []
afterEach(() => {
  for (const dispose of disposers.splice(0).reverse()) dispose()
})

const options = {
  skills: { id: JSON.stringify({ name: 'review', label: 'Review', enterprise: true }), label: 'Review' },
  tools: { id: JSON.stringify({ name: 'mcp__bisheng__search', label: 'Search', connectionKey: 'fixture' }), label: 'Search' }
}

function setup({ phase = 'plain', occurrences = [], resolved = true } = {}) {
  let draftRev = 3
  const input = {
    state: { getSnapshot: () => ({ draftRev, phase, occurrences }) },
    focus: vi.fn(),
    insertReference: vi.fn(() => true)
  }
  const scope = { bail: vi.fn(() => { draftRev += 1 }) }
  const commands = new Map()
  const referenceSources = new Map()
  const ctx = {
    uiWorkspace: {},
    sessions: { scope: () => resolved ? scope : undefined },
    conversation: { input: { for: () => input } },
    locale: { register() {}, bind: () => key => key },
    inputTriggers: { registerSource: source => referenceSources.set(source.name, source) },
    commandUi: { register: command => commands.set(command.name, command) },
    slots: { inject() {} },
    inject(dependencies, callback) {
      if (dependencies.includes('commandUi')) callback(this)
    },
    effect(callback) {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    on() {}
  }
  createWorkUi(React).apply(ctx)
  const select = name => commands.get(name).ui.onSelect(options[name], { sessionId: 'task' })
  return { input, scope, select, commands, referenceSources }
}

it.each([
  ['skills', 'M19 17V5'],
  ['tools', 'M15.0002 12L6.62718']
])('renders the original %s glyph in the slash menu', (name, pathStart) => {
  const { commands } = setup()
  const icon = renderToStaticMarkup(React.createElement(commands.get(name).icon, { size: 14, className: 'slash-icon' }))
  expect(icon).toContain('<svg width="14" height="14" class="slash-icon"')
  expect(icon).toContain('aria-hidden="true"')
  expect(icon).toContain(`<path d="${pathStart}`)
})

it('uses the same book artwork for the knowledge command and knowledge reference chips', () => {
  const { commands } = setup()
  const menuIcon = document.createElement('template')
  menuIcon.innerHTML = renderToStaticMarkup(React.createElement(commands.get('knowledge').icon, { size: 14 }))
  const menuSvg = menuIcon.content.querySelector('svg')
  const rules = Array.from(document.getElementById('desktop-work-resources-style').sheet.cssRules)
  const chipRule = rules.find(rule => rule.selectorText === '[data-composer-chip="desktop-knowledge"] > span > svg')
  const mask = chipRule.style.getPropertyValue('mask').match(/data:image\/svg\+xml,([^"\s)]+)/u)[1]
  const chipSvg = new DOMParser().parseFromString(decodeURIComponent(mask), 'image/svg+xml').documentElement
  const paths = svg => Array.from(svg.querySelectorAll('path'), path => path.getAttribute('d'))
  expect(paths(menuSvg)).toHaveLength(3)
  expect(paths(menuSvg)[0]).toMatch(/^M3\.5 18\.5C3\.5 14\.6484/)
  expect(paths(chipSvg)).toEqual(paths(menuSvg))
  expect(chipSvg.getAttribute('viewBox')).toBe(menuSvg.getAttribute('viewBox'))
})

describe('Work popup caret', () => {
  it('opts tools, skills and knowledge spaces into two-step reference deletion', () => {
    const { referenceSources } = setup()
    expect(Object.fromEntries(Array.from(referenceSources, ([name, source]) => [name, source.selectReferenceBeforeDelete]))).toEqual({
      'desktop-knowledge': true,
      'desktop-skill': true,
      'desktop-tool': true
    })
  })

  it.each([
    ['skills', 'skill', 'plain'],
    ['tools', 'tool', 'claimed']
  ])('returns focus before inserting a reference from %s', (name, kind, phase) => {
    const { input, scope, select } = setup({ phase })
    select(name)
    expect(scope.bail).toHaveBeenCalledExactlyOnceWith(scope, 'slash/input-consume-token', { guard: { kind: 'bare-token', token: '/' + name } })
    expect(input.focus).toHaveBeenCalledBefore(input.insertReference)
    expect(input.insertReference).toHaveBeenCalledExactlyOnceWith({
      source: 'desktop-' + kind, appearance: kind, ref: options[name].id, label: options[name].label, clipboardText: '/' + options[name].label
    }, { start: 0, end: 0, draftRev: 4 })
  })

  it.each(['skills', 'tools'])('does not leave a %s popup when the draft is locked', name => {
    const { input, scope, select } = setup({ phase: 'submitting' })
    expect(() => select(name)).toThrow('Finish editing the current command')
    expect(scope.bail).not.toHaveBeenCalled()
    expect(input.focus).not.toHaveBeenCalled()
    expect(input.insertReference).not.toHaveBeenCalled()
  })

  it('keeps duplicate tool choices from inserting another chip or returning focus early', () => {
    const { input, select } = setup({ occurrences: [{ source: 'desktop-tool', ref: options.tools.id }] })
    select('tools')
    expect(input.focus).not.toHaveBeenCalled()
    expect(input.insertReference).not.toHaveBeenCalled()
  })

  it('does not focus another work task after the opening task is gone', () => {
    const { input, select } = setup({ resolved: false })
    expect(() => select('skills')).toThrow('Work task changed.')
    expect(input.focus).not.toHaveBeenCalled()
  })
})
