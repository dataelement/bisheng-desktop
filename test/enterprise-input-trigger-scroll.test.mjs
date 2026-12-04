// @vitest-environment jsdom
import { shippedFixture } from './enterprise-harness-fixture.mjs'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import React, { act } from 'react'
import * as jsx from 'react/jsx-runtime'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const source = readFileSync(path.resolve('node_modules/@deepseek-ai/dsh-client-ui-input-trigger/lib/client.js'), 'utf8')
const workUi = readFileSync(path.resolve('packages/dsh-desktop-enterprise/work-ui-client.js'), 'utf8')
const fixture = shippedFixture(source)
const { menuReduce, MenuView } = vm.runInNewContext(`(() => {
  ${fixture.declarations('menuReduce', 'MenuView')}
  return { menuReduce, MenuView }
})()`, {
  react: React,
  react_jsx_runtime: jsx,
  document,
  window,
  getComputedStyle,
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
  Node,
  clsx: (...values) => values.filter(Boolean).join(' '),
  MenuView_module_css_default: new Proxy({}, { get: (_, key) => String(key) }),
  _deepseek_ai_dsh_client_ui_primitives_client: {
    MenuSurface: React.forwardRef((props, ref) => React.createElement('div', { ...props, ref })),
    useAnchoredMaxHeight: (_, cap) => cap,
    IconChevronRightOutlineRegular: () => null,
    ReferenceIconRegular: () => null
  }
})

describe('input trigger menu scroll ownership', () => {
  let root, host, state, listeners, dispatch, scrollIntoView, onPick
  const headers = { subscribe: () => () => {}, getSnapshot: () => emptyHeaders }
  const emptyHeaders = new Map()
  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    listeners = new Set()
    state = {
      open: true, hit: null, generation: 1,
      groups: [{
        source: 'command', status: 'ready',
        items: Array.from({ length: 10 }, (_, i) => ({ name: `command-${i}`, section: i < 4 ? '添加' : '指令' }))
      }],
      highlight: { source: 'command', index: 0 }
    }
    scrollIntoView = vi.fn()
    onPick = vi.fn()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      if (this.getAttribute('role') === 'listbox') return { top: 100, bottom: 492 }
      if (this.getAttribute('role') === 'option') {
        const index = Number(this.id.split('-').at(-1))
        const scroll = this.parentElement.scrollTop
        return { top: 123 + index * 40 - scroll, bottom: 157 + index * 40 - scroll, height: 34 }
      }
      return { top: 96, bottom: 496 }
    })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(1000)
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView })
    dispatch = event => {
      state = menuReduce(state, event)
      listeners.forEach(fn => fn())
    }
    await act(async () => root.render(React.createElement(MenuView, {
      menu: { subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) }, getSnapshot: () => state },
      headers, t: key => key, onDismiss() {}, onPick, onCrumb() {},
      onHover: (source, index) => dispatch({ type: 'hover', source, index })
    })))
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    delete HTMLElement.prototype.scrollIntoView
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })
  const hoverLast = async host => act(async () => {
    host.querySelectorAll('[role=option]')[9].dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
  })

  it('shows the original provider name and description without the internal alias', async () => {
    const internal = 'bisheng-docx-bisheng-123456789012345678901234-22'
    state.groups[0].items = [{ name: internal, label: 'Word 文档制作', description: '生成 Word 文档', hideAlias: true }]
    state = { ...state, groups: [...state.groups] }
    await act(async () => listeners.forEach(fn => fn()))
    const option = host.querySelector('[role=option]')
    expect(option.textContent).toBe('Word 文档制作生成 Word 文档')
    expect(option.textContent).not.toContain(internal)
    expect(state.groups[0].items[0].name).toBe(internal)
    await act(async () => option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    expect(onPick).toHaveBeenCalledWith('command', 0)
  })

  it('preserves aliases for existing command sources by default', async () => {
    state.groups[0].items = [{ name: 'command-id', label: 'Command title' }]
    state = { ...state, groups: [...state.groups] }
    await act(async () => listeners.forEach(fn => fn()))
    expect(host.querySelector('[role=option]').textContent).toContain('command-id')
  })

  it('opens at the top and preserves the menu height when hovering a clipped last row', async () => {
    const list = host.querySelector('[role=listbox]')
    const menu = host.querySelector('[data-trigger-menu]')
    expect(list.scrollTop).toBe(0)
    const height = menu.style.maxHeight
    await hoverLast(host)
    expect(host.querySelectorAll('[role=option]')[9].getAttribute('aria-selected')).toBe('true')
    expect(list.scrollTop).toBe(0)
    expect(menu.style.maxHeight).toBe(height)
    expect(scrollIntoView).toHaveBeenCalledTimes(0)
  })

  it('preserves a manually scrolled position across pointer highlights and result refreshes', async () => {
    const list = host.querySelector('[role=listbox]')
    list.scrollTop = 12
    await hoverLast(host)
    await act(async () => dispatch({ type: 'source-settled', source: 'command', generation: 1, items: [...state.groups[0].items] }))
    expect(list.scrollTop).toBe(12)
    expect(scrollIntoView).toHaveBeenCalledTimes(0)
  })

  it('reveals an offscreen row for keyboard navigation and wraps back without scrolling ancestors', async () => {
    const list = host.querySelector('[role=listbox]')
    host.scrollTop = 41
    await act(async () => dispatch({ type: 'move', dir: -1 }))
    expect(list.scrollTop).toBe(25)
    expect(host.scrollTop).toBe(41)
    await act(async () => dispatch({ type: 'move', dir: 1 }))
    expect(list.scrollTop).toBe(23)
    expect(host.scrollTop).toBe(41)
    expect(scrollIntoView).toHaveBeenCalledTimes(0)
  })

  it('resumes keyboard reveal after a pointer highlight', async () => {
    const list = host.querySelector('[role=listbox]')
    await hoverLast(host)
    await act(async () => dispatch({ type: 'move', dir: -1 }))
    await act(async () => dispatch({ type: 'move', dir: 1 }))
    expect(list.scrollTop).toBe(25)
    expect(state.highlight.origin).toBe('keyboard')
  })

  it.each(['direct', 'slot item'])('fits the Work home menu and pickers to the same scrollport (%s)', async layout => {
    const panel = document.createElement('div')
    panel.className = 'dshWorkContent'
    panel.innerHTML = `<section data-content-phase="hero"><div data-conversation-scroll>
      <div data-composer-seat><div data-composer-overlay><div data-slot="conversation.input.overlay"></div></div></div></div></section>`
    document.body.append(panel)
    const scrollport = panel.querySelector('[data-conversation-scroll]')
    const overlay = panel.querySelector('[data-composer-overlay]')
    const slot = overlay.firstElementChild
    const menu = host.querySelector('[data-trigger-menu]')
    const list = host.querySelector('[role=listbox]')
    const picker = document.createElement('div')
    picker.dataset.menuMaterial = 'translucent'
    picker.style.maxHeight = '320px'
    picker.innerHTML = '<input type="text"><p>Loading…</p>'
    const knowledge = document.createElement('div')
    knowledge.dataset.dshWorkKnowledgePicker = ''
    knowledge.dataset.menuMaterial = 'translucent'
    knowledge.style.maxHeight = '320px'
    const unrelated = document.createElement('div')
    unrelated.dataset.menuMaterial = 'translucent'
    unrelated.innerHTML = '<label><input type="text"></label>'
    const renderPicker = element => {
      if (layout === 'direct') return element
      // Harness alpha.3 wraps each list contribution in a display:contents item.
      const item = document.createElement('div')
      item.dataset.slotItem = ''
      item.style.display = 'contents'
      item.append(element)
      return item
    }
    const heightSelector = workUi.match(/(\.dshWorkContent \[data-content-phase="hero"\] \[data-composer-overlay\] :is\([\s\S]+?\))\s*\{\s*height: calc-size/)[1]
    const property = '--bsw-trigger-menu-space'
    const availableHeight = () => overlay.style.getPropertyValue(property)
    const nativeHeight = menu.style.maxHeight
    const updateHint = vi.fn()
    list.addEventListener('scroll', updateHint)
    scrollport.getBoundingClientRect = () => ({ top: 96 })
    let bottom = 375.5
    menu.getBoundingClientRect = () => ({
      bottom,
      height: Math.min(parseFloat(nativeHeight), parseFloat(availableHeight()) || Infinity)
    })
    picker.getBoundingClientRect = () => ({ bottom, height: 320 })
    knowledge.getBoundingClientRect = () => ({ bottom, height: 320 })
    let resized
    const context = vm.createContext({
      MutationObserver, Event,
      ResizeObserver: class {
        constructor(update) { resized = update }
        observe() {}
        disconnect() {}
      }
    })
    vm.runInContext(workUi.slice(workUi.indexOf('function observeWorkTriggerMenu('), workUi.indexOf('function DesktopModes(')), context)
    const stop = context.observeWorkTriggerMenu(panel)
    try {
      await act(async () => slot.append(host))
      expect(availableHeight()).toBe('271.5px')
      expect(menu.style.maxHeight).toBe(nativeHeight)
      expect(updateHint).toHaveBeenCalledTimes(1)
      expect(menu.matches(heightSelector)).toBe(true)

      bottom -= 24
      await act(async () => scrollport.dispatchEvent(new Event('scroll')))
      expect(availableHeight()).toBe('247.5px')

      await act(async () => slot.replaceChildren(renderPicker(picker)))
      expect(availableHeight()).toBe('247.5px')
      expect(picker.matches(heightSelector)).toBe(true)
      bottom += 48
      await act(async () => resized())
      expect(availableHeight()).toBe('295.5px')
      expect(picker.style.maxHeight).toBe('320px')

      await act(async () => slot.replaceChildren(renderPicker(unrelated)))
      expect(availableHeight()).toBe('')
      expect(unrelated.matches(heightSelector)).toBe(false)
      await act(async () => slot.replaceChildren(renderPicker(knowledge)))
      expect(availableHeight()).toBe('295.5px')
      expect(knowledge.matches(heightSelector)).toBe(true)
      expect(knowledge.style.maxHeight).toBe('320px')

      await act(async () => { panel.firstElementChild.dataset.contentPhase = 'active' })
      expect(availableHeight()).toBe('')
    } finally {
      stop()
      document.body.append(host)
      panel.remove()
    }
  })
})
