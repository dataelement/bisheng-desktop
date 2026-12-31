// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://desktop.test/"}
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mountWindowsTitlebarLayout } from '../src/preload/windows-titlebar'

// Vitest copies window globals during environment setup, including storage.
// A file: origin makes jsdom's storage getters throw before the tests can run.
// Reconfigure the real document only after setup so the layout still exercises
// the production file: branch, and restore it before environment teardown.
declare const jsdom: { reconfigure(options: { url: string }): void }

const observers: MutationObserver[] = []

afterEach(() => {
  // Mounting installs long-lived observers; stop them before jsdom closes.
  for (const observer of observers.splice(0)) observer.disconnect()
  jsdom.reconfigure({ url: 'https://desktop.test/' })
  vi.unstubAllGlobals()
})

beforeEach(() => {
  vi.stubGlobal('MutationObserver', class extends MutationObserver {
    constructor(callback: MutationCallback) {
      super(callback)
      observers.push(this)
    }
  })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn() }))
})

it('keeps the standalone caption without sending theme IPC during startup or recovery', () => {
  jsdom.reconfigure({ url: 'file:///desktop/plugin-recovery.html' })
  expect(document.location.protocol).toBe('file:')
  const invoke = vi.fn(async () => undefined)
  document.body.innerHTML = '<div class="shell"><header>DSH Desktop</header></div>'
  mountWindowsTitlebarLayout({ document, ipcRenderer: { invoke } })
  expect(document.body.hasAttribute('data-dsh-standalone-titlebar')).toBe(true)
  expect(getComputedStyle(document.body).paddingTop).toBe('40px')
  expect(document.querySelector('[data-dsh-windows-menu]')).not.toBeNull()
  const shell = document.querySelector<HTMLElement>('.shell')
  if (!shell) throw new Error('standalone shell missing')
  expect(getComputedStyle(shell).height).toBe('100%')
  expect(invoke).not.toHaveBeenCalledWith('desktop-titlebar:set-theme', expect.anything())
})

it('continues to synchronize the application caption when the theme changes', async () => {
  jsdom.reconfigure({ url: 'dsh-app://app/' })
  const invoke = vi.fn(async () => undefined)
  document.body.innerHTML = '<div id="root"></div>'
  document.body.style.backgroundColor = '#fff'
  mountWindowsTitlebarLayout({ document, ipcRenderer: { invoke } })

  expect(invoke).toHaveBeenLastCalledWith('desktop-titlebar:set-theme', false)
  document.body.setAttribute('data-ds-dark-theme', '')
  await Promise.resolve()
  expect(invoke).toHaveBeenLastCalledWith('desktop-titlebar:set-theme', true)
})
