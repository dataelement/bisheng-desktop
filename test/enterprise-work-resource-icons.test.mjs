// @vitest-environment jsdom
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it } from 'vitest'
import { createWorkUi } from '../packages/dsh-desktop-enterprise/work-ui-client.js'

const disposers = []
afterEach(() => {
  for (const dispose of disposers.splice(0).reverse()) dispose()
})

function registerResourceCommands() {
  const commands = new Map()
  const ctx = {
    uiWorkspace: {},
    locale: { register() {}, bind: () => key => key },
    inputTriggers: { registerSource() {} },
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
  return commands
}

it.each([
  ['skills', 'M19 17V5'],
  ['tools', 'M15.0002 12L6.62718']
])('renders the original %s glyph in the slash menu', (name, pathStart) => {
  const commands = registerResourceCommands()
  const icon = renderToStaticMarkup(React.createElement(commands.get(name).icon, { size: 14, className: 'slash-icon' }))
  expect(icon).toContain('<svg width="14" height="14" class="slash-icon"')
  expect(icon).toContain('aria-hidden="true"')
  expect(icon).toContain(`<path d="${pathStart}`)
})

it('uses the same book artwork for the knowledge command and knowledge reference chips', () => {
  const commands = registerResourceCommands()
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
