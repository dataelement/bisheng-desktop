import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { observeEnterpriseModals } from '../packages/dsh-desktop-enterprise/desktop/preload/enterprise-modal'

let dom, observer, report, frames

beforeEach(() => {
  dom = new JSDOM('<body><main id="root"></main></body>', {
    url: 'https://enterprise.example/workspace/c/new', pretendToBeVisual: true
  })
  for (const name of ['document', 'location', 'HTMLDialogElement', 'MutationObserver']) vi.stubGlobal(name, dom.window[name])
  // jsdom has no layout; only test the observer's selection of portaled elements here.
  dom.window.Element.prototype.checkVisibility = function () { return !this.closest('[hidden]') }
  frames = new Map()
  let next = 0
  vi.stubGlobal('requestAnimationFrame', callback => { frames.set(++next, callback); return next })
  vi.stubGlobal('cancelAnimationFrame', id => frames.delete(id))
  report = vi.fn()
  observer = observeEnterpriseModals(report)
})

afterEach(() => {
  observer.dispose()
  vi.unstubAllGlobals()
  dom.window.close()
})

async function flush() {
  await Promise.resolve()
  const callbacks = [...frames.values()]
  frames.clear()
  for (const callback of callbacks) callback()
  await Promise.resolve()
}

function dialog(className = '') {
  const element = document.createElement('div')
  element.setAttribute('role', 'dialog')
  element.className = className
  element.dataset.state = 'open'
  return element
}

it('opens the whole-window presentation for a portaled knowledge picker without root isolation', async () => {
  await flush()
  const picker = document.body.appendChild(dialog('dsh-knowledge-dialog'))
  await flush()

  expect(report.mock.calls).toEqual([[false], [true]])
  expect(document.documentElement.hasAttribute('data-dsh-modal-open')).toBe(true)

  picker.dataset.state = 'closed'
  await flush()
  expect(report).toHaveBeenCalledTimes(2)

  picker.remove()
  await flush()
  expect(report.mock.calls).toEqual([[false], [true], [false]])
  expect(document.documentElement.hasAttribute('data-dsh-modal-open')).toBe(false)
})

it('ignores inline, hidden, and explicitly nonmodal pickers and ordinary portaled popovers', async () => {
  document.getElementById('root').append(dialog('dsh-knowledge-dialog'))
  const hidden = document.body.appendChild(dialog('dsh-knowledge-dialog'))
  hidden.hidden = true
  const nonmodal = document.body.appendChild(dialog('dsh-knowledge-dialog'))
  nonmodal.setAttribute('aria-modal', 'false')
  document.body.append(dialog())
  await flush()

  expect(report).toHaveBeenCalledExactlyOnceWith(false)
})
