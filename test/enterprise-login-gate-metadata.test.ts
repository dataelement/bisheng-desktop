import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { Packager } = require('app-builder-lib') as typeof import('app-builder-lib')
const configurations = [
  ['production (macOS/Windows)', undefined],
  ['development (macOS/Windows)', 'electron-builder.dev.cjs'],
  ['production Linux x64', 'electron-builder.linux.cjs'],
  ['development Linux x64', 'electron-builder.linux-dev.cjs'],
  ['production Linux arm64', 'electron-builder.linux-arm64.cjs'],
  ['development Linux arm64', 'electron-builder.linux-dev-arm64.cjs']
] as const

describe('enterprise login gate packaging metadata', () => {
  it.each(configurations)('requires the enterprise product after actual %s metadata loading', async (_name, config) => {
    // This executes the installed builder's package/config loaders and deep metadata
    // merge without downloading Electron, running hooks, or producing an installer.
    // Builder normalizes files in place; each scenario needs fresh CJS inputs.
    for (const path of ['package.json', ...configurations.flatMap(([, file]) => file ? [file] : [])]) {
      delete require.cache[require.resolve('../' + path)]
    }
    const packager = new Packager({ projectDir: resolve(import.meta.dirname, '..'), config })
    await packager.validateConfig()
    expect(packager.originalMetadata).toHaveProperty('dshDesktopProductRequired', true)
    expect(packager.metadata).toHaveProperty('dshDesktopProductRequired', true)
    if (config?.includes('dev')) {
      expect(packager.metadata).toHaveProperty('dshDesktopChannel', 'development')
    }
  })
})
