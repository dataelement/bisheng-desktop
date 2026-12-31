import { createRequire } from 'node:module'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { DesktopHostProcess } from '../src/main/shell/backend/host-process'
import { writeDesktopProductPatch } from '../src/main/shell/product-patch'
import { ensureSafeModeProfile, SAFE_MODE_PROFILE } from '../src/main/recovery/safe-mode-profile'
import { ensureHostBundle, hostBundle } from './host/host-bundle-helper'

const require = createRequire(import.meta.url)
const app = require('../package.json')

it.each(['desktop', 'safe'] as const)('disables both session exporters but preserves local feedback with legacy opt-in (%s)', async mode => {
  await ensureHostBundle()
  const home = await mkdtemp(join(tmpdir(), 'enterprise-log-'))
  const profileName = mode === 'safe' ? SAFE_MODE_PROFILE : 'desktop'
  const profile = join(home, 'profiles', profileName)
  try {
    const metadata = mode === 'safe' ? app.build.extraMetadata : app
    expect(metadata.dshDesktopSessionLog).toBe(false)
    await writeFile(join(home, 'cordis.patch.yml'), [
      '- id: session-log-deepseek',
      '  config:',
      '    enabled: true',
      '- id: session-telemetry-otel',
      '  disabled: false',
      '  config:',
      '    mode: FEEDBACK_ONLY',
      '    exporter:',
      '      url: http://127.0.0.1:1/v1/logs'
    ].join('\n'))
    if (mode === 'safe') {
      await ensureSafeModeProfile(home)
    } else {
      await mkdir(profile, { recursive: true })
      await writeFile(join(profile, 'package.json'), JSON.stringify({
        name: 'dsh-profile-desktop', private: true, dependencies: {},
        dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } }
      }))
      await writeFile(join(profile, 'cordis.yml'), '[]\n')
      await writeFile(join(profile, 'cordis.patch.yml'), '[]\n')
    }
    const host = new DesktopHostProcess({
      node: process.execPath, entry: hostBundle, runtimeDir: resolve(import.meta.dirname, '..'),
      projectDir: profile, dshHome: home, profile: profileName,
      environment: {
        HOME: home, DSH_DESKTOP_PATCH_FILE: await writeDesktopProductPatch(home, mode, metadata),
        DSH_DESKTOP_ENTERPRISE_BROKER_URL: 'http://127.0.0.1:1',
        DSH_DESKTOP_ENTERPRISE_BROKER_CAPABILITY: 'fixture-capability'
      },
      primaryRuntime: join(home, 'unused-runtime')
    })
    try {
      const ready = await host.start()
      expect(ready.enabledPlugins).toContain('include:session-log-download')
      expect(ready.enabledPlugins).not.toContain('include:session-log-deepseek')
      expect(ready.enabledPlugins).not.toContain('include:session-telemetry-otel')
      expect(ready.enabledPlugins).not.toContain('include:ui-settings-session-log')
      expect(ready.enabledPlugins).toContain('include:message-feedback')
      expect(ready.enabledPlugins).toContain('include:ui-message-feedback')
      if (mode === 'desktop') expect(ready.enabledPlugins).toContain('include:dsh-desktop-enterprise')
    } finally {
      await host.stop()
    }
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}, 180_000)
