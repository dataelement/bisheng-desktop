import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'

let entry: typeof import('../../src/main/shell/product-entry')
let runtime: typeof import('../../src/main/shell/product-runtime')
beforeEach(async () => {
  vi.resetModules()
  entry = await import('../../src/main/shell/product-entry')
  runtime = await import('../../src/main/shell/product-runtime')
})

const loadDesktopProductEntry: typeof entry.loadDesktopProductEntry = (...args) => entry.loadDesktopProductEntry(...args)
const disposeDesktopProduct = () => runtime.disposeDesktopProduct()
const isDesktopProductRegistered = () => runtime.isDesktopProductRegistered()

describe('installed Desktop product entry', () => {
  it.each([undefined, null, [], true, {}, { dshDesktopProductRequired: false }, { dshDesktopProductRequired: 'true' }])(
    'skips optional or invalid product metadata in Safe Mode: %j', metadata => {
      expect(entry.shouldStartDesktopProduct(metadata, true)).toBe(false)
      expect(entry.shouldStartDesktopProduct(metadata, false)).toBe(true)
    }
  )

  it('starts explicitly required products in either mode', () => {
    expect(entry.shouldStartDesktopProduct({ dshDesktopProductRequired: true }, true)).toBe(true)
    expect(entry.shouldStartDesktopProduct({ dshDesktopProductRequired: true }, false)).toBe(true)
  })

  it('skips loading the product entry in Safe Mode even if metadata or entry throws', async () => {
    const root = await mkdtemp(join(tmpdir(), 'desktop-product-safe-mode-'))
    try {
      await expect(loadDesktopProductEntry({ dshDesktopProductEntry: '../escape.mjs' }, '/tmp/desktop-app', true))
        .resolves.toBeUndefined()
      await writeFile(join(root, 'throwing.mjs'), 'throw new Error("broken product entry")\n')
      await expect(loadDesktopProductEntry({ dshDesktopProductEntry: 'throwing.mjs' }, root, true))
        .resolves.toBeUndefined()
      expect(isDesktopProductRegistered()).toBe(false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('requires an entry when the product is marked required in either mode', async () => {
    for (const safeMode of [false, true]) {
      await expect(loadDesktopProductEntry({ dshDesktopProductRequired: true }, '/tmp/desktop-app', safeMode))
        .rejects.toThrow('dshDesktopProductEntry is required')
      await expect(loadDesktopProductEntry({ dshDesktopProductRequired: true, dshDesktopProductEntry: 'missing.mjs' }, '/tmp/desktop-app', safeMode))
        .rejects.toThrow('Desktop product entry does not exist')
    }
    await expect(loadDesktopProductEntry({}, '/tmp/desktop-app')).resolves.toBeUndefined()
    await expect(loadDesktopProductEntry({ dshDesktopProductRequired: false }, '/tmp/desktop-app', true)).resolves.toBeUndefined()
  })

  it('accepts a statically registered required product in Safe Mode without an entry', async () => {
    const attachWindow = vi.fn()
    runtime.registerDesktopProduct(context => ({
      hostEnvironment: () => ({ PRODUCT_SAFE_MODE: String(context.safeMode) }),
      attachWindow, dispose: async () => {}
    }))
    try {
      await expect(loadDesktopProductEntry({ dshDesktopProductRequired: true }, '/fixture/app', true)).resolves.toBeUndefined()
      await runtime.startDesktopProduct({ userDataPath: '/fixture', dshHome: '/fixture/harness', safeMode: true, version: '1' })
      expect(runtime.readDesktopProductEnvironment()).toEqual({ PRODUCT_SAFE_MODE: 'true' })
      runtime.attachDesktopProductWindow({} as BrowserWindow, {
        checkForUpdates: async () => {}, showAbout: async () => {}, dismissDesktopDialog: () => {}, restackDesktopDialog: () => {}, setDesktopOverlayVisible: () => {}, showLogs: async () => {}, restartInSafeMode: () => {}
      })
      expect(attachWindow).toHaveBeenCalledOnce()
      await expect(loadDesktopProductEntry({
        dshDesktopProductRequired: true, dshDesktopProductEntry: 'missing.mjs'
      }, '/fixture/app', true)).rejects.toThrow('Desktop product entry does not exist')
      await expect(loadDesktopProductEntry({
        dshDesktopProductRequired: true, dshDesktopProductEntry: '../escape.mjs'
      }, '/fixture/app', true)).rejects.toThrow('must stay inside')
    } finally {
      await disposeDesktopProduct()
    }
  })

  it('loads a required product entry in Safe Mode', async () => {
    const root = await mkdtemp(join(tmpdir(), 'desktop-product-required-'))
    try {
      await writeFile(join(root, 'product.mjs'), `
        export function registerDesktopProduct(register) {
          register(context => ({
            hostEnvironment: () => ({ PRODUCT_SAFE_MODE: String(context.safeMode) }),
            attachWindow: (_window, services) => { void services.showLogs() },
            dispose: async () => {}
          }))
        }
      `)
      await loadDesktopProductEntry({ dshDesktopProductRequired: true, dshDesktopProductEntry: 'product.mjs' }, root, true)
      expect(isDesktopProductRegistered()).toBe(true)
      await runtime.startDesktopProduct({ userDataPath: root, dshHome: join(root, 'harness'), safeMode: true, version: '1.0.0' })
      expect(runtime.readDesktopProductEnvironment()).toEqual({ PRODUCT_SAFE_MODE: 'true' })
      const showLogs = vi.fn(async () => {})
      runtime.attachDesktopProductWindow({} as BrowserWindow, {
        checkForUpdates: async () => {}, showAbout: async () => {}, dismissDesktopDialog: () => {}, restackDesktopDialog: () => {}, setDesktopOverlayVisible: () => {}, showLogs, restartInSafeMode: () => {}
      })
      expect(showLogs).toHaveBeenCalledOnce()
    } finally {
      await disposeDesktopProduct()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('guards shell product entry and runtime calls in Safe Mode', async () => {
    const source = await readFile(join(import.meta.dirname, '../../src/main/shell/app.ts'), 'utf8')
    expect(source).toContain('await loadDesktopProductEntry(readDesktopPackageMetadata(), app.getAppPath(), safeMode)')
    expect(source).toContain('...(shouldStartDesktopProduct(readDesktopPackageMetadata(), safeMode) ? readDesktopProductEnvironment() : {})')
    expect(source).toMatch(/if \(!shouldStartDesktopProduct\(readDesktopPackageMetadata\(\), safeMode\)\) return\s*await startDesktopProduct\([\s\S]*attachDesktopProductWindow\(window,/u)
    expect(source).toMatch(/attachDesktopProductWindow\(window,[\s\S]*?await waitForDesktopProductAccess\(signal\)[\s\S]*?const startup = startHost\(\)/u)
    expect(source).toContain('bootSession.track(backend.start(prepareDesktopHost))')
  })

  it('rejects entries outside the installed application', async () => {
    await expect(loadDesktopProductEntry({ dshDesktopProductEntry: '../product.mjs' }, '/tmp/desktop-app'))
      .rejects.toThrow('must stay inside')
  })

  it('rejects symlinks resolving outside the installed application', async () => {
    const root = await mkdtemp(join(tmpdir(), 'desktop-product-entry-app-'))
    const outside = await mkdtemp(join(tmpdir(), 'desktop-product-entry-out-'))
    try {
      const target = join(outside, 'escape.mjs')
      await writeFile(target, 'export function registerDesktopProduct() {}\n')
      await symlink(target, join(root, 'escape-link.mjs'))
      await expect(loadDesktopProductEntry({ dshDesktopProductEntry: 'escape-link.mjs' }, root))
        .rejects.toThrow('must stay inside')
    } finally {
      await rm(root, { recursive: true, force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('loads the declared entry and registers against the host runtime', async () => {
    const root = await mkdtemp(join(tmpdir(), 'desktop-product-entry-'))
    try {
      await writeFile(join(root, 'product.mjs'), `
        export function registerDesktopProduct(register) {
          register(() => ({
            hostEnvironment: () => ({ PRODUCT_ENTRY: 'loaded' }),
            attachWindow: () => {},
            dispose: async () => {}
          }))
        }
      `)
      await loadDesktopProductEntry({ dshDesktopProductEntry: 'product.mjs' }, root)
      expect(isDesktopProductRegistered()).toBe(true)
    } finally {
      await disposeDesktopProduct()
      await rm(root, { recursive: true, force: true })
    }
  })
})
