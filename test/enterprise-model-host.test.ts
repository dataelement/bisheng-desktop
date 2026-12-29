import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, it } from 'vitest'
import { prepareEnterpriseModels } from '../packages/dsh-desktop-enterprise/desktop/enterprise-model-policy'
import { DesktopHostProcess } from '../src/main/shell/backend/host-process'
import { writeDesktopProductPatch } from '../src/main/shell/product-patch'
import { ensureHostBundle, hostBundle } from './host/host-bundle-helper'
import { COMPUTER_USE_OFF_PATCH } from './host/pin-computer-use-off'
import { projectRoot } from './patch-path'

beforeAll(ensureHostBundle, 180_000)

it.each(['desktop', 'desktop-safe-mode'])('boots %s with enterprise selection only and no model calls', async profile => {
  const home = await mkdtemp(join(tmpdir(), 'enterprise-model-boot-'))
  const directory = join(home, 'profiles', profile)
  const safe = profile === 'desktop-safe-mode'
  const calls: string[] = []
  const broker = createServer((request, response) => {
    calls.push(request.url ?? '')
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ phase: 'connected', connected: true, revision: 1, modelsAvailable: false, models: [] }))
  })
  await new Promise<void>(resolve => broker.listen(0, '127.0.0.1', resolve))
  try {
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'package.json'), JSON.stringify({
      name: 'dsh-profile-' + profile, private: true,
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } }
    }))
    await writeFile(join(directory, 'cordis.yml'), '[]\n')
    await writeFile(join(directory, 'cordis.patch.yml'), COMPUTER_USE_OFF_PATCH + '- id: llm-pi-ai\n  disabled: false\n')
    const metadata = createRequire(import.meta.url)('../package.json')
    const patch = await writeDesktopProductPatch(home, safe ? 'safe' : 'desktop', metadata)
    await prepareEnterpriseModels(home, safe)
    const host = new DesktopHostProcess({
      node: process.execPath, entry: hostBundle, runtimeDir: projectRoot,
      projectDir: directory, dshHome: home, profile, environment: {
        HOME: home, DSH_DESKTOP_PATCH_FILE: patch, DSH_DESKTOP_SAFE_MODE: safe ? '1' : '0',
        DSH_DESKTOP_ENTERPRISE_BROKER_URL: 'http://127.0.0.1:' + (broker.address() as { port: number }).port,
        DSH_DESKTOP_ENTERPRISE_BROKER_CAPABILITY: 'fixture-capability'
      }
    })
    try {
      const ready = await host.start()
      for (const id of ['ui-model-selection', 'session-controller', 'web-fetch-http', 'web-deepseek-api']) {
        expect(ready.enabledPlugins).toContain('include:' + id)
      }
      for (const id of ['llm-pi-ai', 'llm-deepseek-account', 'llm-deepseek', 'web-search-deepseek', 'ui-settings-models']) {
        expect(ready.enabledPlugins).not.toContain('include:' + id)
      }
      expect(ready.enabledPlugins?.includes('include:dsh-desktop-enterprise')).toBe(!safe)
      expect(ready.enabledPlugins?.includes('include:schedule')).toBe(!safe)
      if (!safe) expect(calls).toContain('/v1/state')
      expect(calls.some(path => /chat|responses/.test(path))).toBe(false)
    } finally { await host.stop() }
  } finally {
    broker.closeAllConnections()
    broker.close()
    await rm(home, { recursive: true, force: true })
  }
}, 45_000)
