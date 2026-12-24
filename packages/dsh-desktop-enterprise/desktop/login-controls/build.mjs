// Render the two upstream atoms at build time. The pre-auth renderer has no
// client module loader and must not load React, a server or an external script.
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const primitives = dirname(require.resolve('@deepseek-ai/dsh-client-ui-primitives/package.json'))
const output = new URL('../../../../.build/login-controls/', import.meta.url)
await mkdir(output, { recursive: true })
await build({
  entryPoints: [fileURLToPath(new URL('controls.jsx', import.meta.url))],
  outfile: fileURLToPath(new URL('controls.cjs', output)),
  alias: { 'login-primitives': join(primitives, 'src/client') },
  bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic',
  external: ['react', 'react-dom/server'], minify: true,
})
const { default: controls } = await import(new URL('controls.cjs', output))
// The horizontal lockup contains ISHENG followed by eight strokes of the B.
// Keep only paths so the app icon's background never enters the login page.
const logo = await readFile(new URL('../../../../build/bisheng-logo-horizontal.svg', import.meta.url), 'utf8')
const [letters, ...strokes] = Array.from(logo.matchAll(/<path d="([^"]+)"/g), match => `<path d="${match[1]}"/>`)
if (strokes.length !== 8) throw new Error('Unexpected BISHENG horizontal logo geometry')
const brand = `<svg viewBox="688 531 6748 1298" fill="currentColor" aria-hidden="true">
  <g class="mark">${strokes.join('')}</g><g class="letters">${letters}</g>
</svg>`
const theme = dirname(require.resolve('@deepseek-ai/dsh-client-ui-theme/package.json'))
const css = await Promise.all(['base.css', 'design-platform.css', 'gradient-shadow-text.css'].map(name =>
  readFile(join(theme, 'src/styles', name), 'utf8')
))
css.push(await readFile(new URL('controls.css', output), 'utf8'))
const checkingGif = await readFile(new URL('../../../../build/bisheng-startup.gif', import.meta.url), 'base64')
const wave = await build({
  entryPoints: [fileURLToPath(new URL('tidal-lines.ts', import.meta.url))],
  bundle: true, platform: 'browser', format: 'iife', write: false, minify: true,
})
await writeFile(new URL('markup.json', output), JSON.stringify({
  ...controls.markup, brand, checkingGif, tidalLines: wave.outputFiles[0].text, css: css.join('\n'),
=======
const tidalLines = wave.outputFiles[0]?.text
if (!tidalLines || !/\(\(\)|function\s*\(/.test(tidalLines)) throw new Error('Tidal login animation bundle is empty or invalid')
await writeFile(new URL('markup.json', output), JSON.stringify({
  ...controls.markup, brand, checkingGif, tidalLines, css: css.join('\n'),
>>>>>>> ea44ef72 (修复登录潮汐动效测试与兼容性问题)
}))
