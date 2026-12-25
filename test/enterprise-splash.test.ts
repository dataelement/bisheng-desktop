import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { expect, it } from 'vitest'
import { installEnterpriseSplash, installHarnessSplash } from '../packages/dsh-desktop-enterprise/desktop/enterprise-splash'

const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
  JSDOM: new (html: string, options: { url: string }) => { window: Window }
}
const html = readFileSync('build/splash.html', 'utf8')

it.each([
  ['file:///workspace/build/splash.html?productName=BISHENG%20Dev', 'bisheng-startup.gif'],
  ['file:///C:/workspace/build/splash.html', 'bisheng-startup.gif'],
  ['file:///app/Resources/splash.html', 'startup-whale.gif'],
  ['file:///workspace/build/web-import.html', 'startup-whale.gif'],
  ['https://example.org/build/splash.html', 'startup-whale.gif']
])('applies the correct splash resources and caption at %s', async (url, expected) => {
  const { window } = new JSDOM(html, { url })
  const { document, location } = window
  installEnterpriseSplash(location, document, 'zh-CN')
  await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }))
  const status = document.querySelector('[role="status"]')
  if (url.startsWith('file:') && location.pathname.endsWith('/splash.html')) {
    expect(status?.textContent?.trim()).toBe('正在启动…')
    expect(status?.hasAttribute('aria-hidden')).toBe(false)
    const mark = document.querySelector('img')
    if (!mark || !status) throw new Error('Missing startup animation')
    expect(window.getComputedStyle(mark).width).toBe('120px')
    expect(window.getComputedStyle(status).gap).toBe('8px')
    expect(window.getComputedStyle(status).transform).toBe('none')
  } else {
    expect(status).toBeNull()
  }
  expect(document.images[0]?.getAttribute('src')).toBe(expected)
})

it.each([
  ['zh-CN', '正在启动 Harness'],
  ['en-US', 'Starting Harness']
])('localizes Harness startup in %s and preserves failure details', async (language, expected) => {
  const { window } = new JSDOM('<div id="root"></div>', { url: 'dsh-app://app/' })
  const { document } = window
  installHarnessSplash(document, language)
  document.body.innerHTML = `<div data-dsh-boot><div id="card">HARNESS<div data-dsh-boot-spinner></div><div>Loading plugins…</div></div></div>`
  await Promise.resolve()
  const status = document.querySelector('[data-bisheng-startup]')
  const card = document.getElementById('card')
  if (!status || !card) throw new Error('Missing Harness startup elements')
  expect(status.querySelector('span')?.textContent).toBe(expected)
  expect(status.querySelector('img')?.src).toBe('data:image/gif;base64,' + readFileSync('build/bisheng-startup.gif', 'base64'))
  expect(window.getComputedStyle(card).display).toBe('none')
  card.textContent = 'Failed to load plugins'
  expect(window.getComputedStyle(card).display).not.toBe('none')
  expect(window.getComputedStyle(status).display).toBe('none')
  document.querySelector('[data-dsh-boot]')?.remove()
  expect(status.isConnected).toBe(false)
})

it('keeps the Harness boot retry visible after the branded spinner is hidden', async () => {
  const { window } = new JSDOM('<div id="root"></div>', { url: 'dsh-app://app/' })
  const { document } = window
  installHarnessSplash(document, 'en-US')
  document.body.innerHTML = `<div data-dsh-boot><div id="card">HARNESS<div data-dsh-boot-spinner></div><div>Loading plugins…</div></div></div>`
  await Promise.resolve()
  const status = document.querySelector('[data-bisheng-startup]')
  const card = document.getElementById('card')
  const spinner = document.querySelector('[data-dsh-boot-spinner]')
  if (!status || !card || !spinner) throw new Error('Missing Harness startup elements')
  spinner.toggleAttribute('hidden', true)
  const retry = document.createElement('div')
  retry.id = 'dsh-boot-retry'
  retry.innerHTML = '<button type="button">Retry</button>'
  card.append(retry)
  expect(window.getComputedStyle(card).display).not.toBe('none')
  expect(window.getComputedStyle(status).display).toBe('none')
  expect(window.getComputedStyle(retry).display).not.toBe('none')
})
