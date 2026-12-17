import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { expect, it } from 'vitest'
import { installDevSplash } from '../packages/dsh-desktop-enterprise/desktop/dev-splash'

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
])('selects the enterprise development animation only for %s', async (url, expected) => {
  const { window } = new JSDOM(html, { url })
  const { document, location } = window
  installDevSplash(location, document)
  await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }))
  expect(document.images[0]?.getAttribute('src')).toBe(expected)
})
