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
const portal = (await readFile(new URL('portal.svg', import.meta.url), 'utf8'))
  .replace(/stroke-width="([\d.]+)"/g, (_, width) => `stroke-width="${Math.round(Number(width) * 1500) / 1000}"`)
const theme = dirname(require.resolve('@deepseek-ai/dsh-client-ui-theme/package.json'))
const css = await Promise.all(['base.css', 'design-platform.css', 'gradient-shadow-text.css'].map(name =>
  readFile(join(theme, 'src/styles', name), 'utf8')
))
css.push(await readFile(new URL('controls.css', output), 'utf8'))
await writeFile(new URL('markup.json', output), JSON.stringify({
  ...controls.markup, portal, css: css.join('\n'),
}))
