import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import vm from 'node:vm'
import { parseDocument } from 'yaml'
import { describe, expect, it } from 'vitest'
import { desktopArtifacts, verifyDesktopArtifacts } from '../ops/ci/desktop-artifacts.mjs'

const root = path.resolve(import.meta.dirname, '..')
const require = createRequire(import.meta.url)
const manifest = require('../package.json')
const development = require('../electron-builder.dev.cjs')
const document = parseDocument(await readFile(path.join(root, '.github/workflows/release.yml'), 'utf8'), { uniqueKeys: true })
if (document.errors.length) throw document.errors[0]
const workflow = document.toJS()
const jobs = workflow.jobs
const named = (job, name) => jobs[job].steps.find(step => step.name === name)
const uploads = job => jobs[job].steps.filter(step => step.uses === 'actions/upload-artifact@v4')

// Evaluate the actual YAML expressions, with only the GitHub functions used here.
// No duplicated release predicates: changing a workflow guard changes the tested behavior.
function context(overrides = {}) {
  return {
    github: { event_name: 'workflow_dispatch', ref: 'refs/heads/codex/bisheng-unified' },
    inputs: { mode: 'development', target: 'all', version: '', delivery_zip: false, source_run_id: '', checks: 'extended' },
    needs: Object.fromEntries(Object.keys(jobs).map(name => [name, { result: 'success' }])),
    matrix: { arch: 'arm64' }, ...overrides
  }
}
function evaluate(expression, ctx) {
  if (expression === undefined) return true
  const source = expression.replace(/^\s*\$\{\{\s*|\s*\}\}\s*$/g, '')
    .replace(/needs\.([a-zA-Z0-9_-]+)\./g, (_, name) => 'needs[' + JSON.stringify(name) + '].')
    .replaceAll('\\', '\\\\')
  return vm.runInNewContext('(' + source + ')', {
    ...ctx, startsWith: (value, prefix) => value.startsWith(prefix), always: () => true, success: () => true, failure: () => false
  }, { timeout: 100 })
}
function enabledJobs(ctx) {
  return Object.entries(jobs).filter(([, job]) => evaluate(job.if, ctx)).map(([name]) => name)
}
function interpolate(value, ctx) {
  return value.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, expression) => String(evaluate(expression, ctx)))
}

describe('private desktop release YAML contracts', () => {
  it('retains failed Office inputs only as scoped diagnostic artifacts', () => {
    expect(jobs.macos.env?.DSH_OFFICE_SMOKE_DIAGNOSTICS_DIR).toBeUndefined()
    for (const name of ['Build signed ${{ matrix.label }} package', 'Build isolated ${{ matrix.label }} development package']) {
      expect(named('macos', name).env.DSH_OFFICE_SMOKE_DIAGNOSTICS_DIR).toBe('${{ runner.temp }}/office-smoke-diagnostics')
    }
    const diagnostic = named('macos', 'Preserve failed Office smoke diagnostics')
    expect(diagnostic.if).toBe('failure()')
    expect(diagnostic.with.path).toBe('${{ runner.temp }}/office-smoke-diagnostics/')
    expect(diagnostic.with.name).toBe('office-smoke-diagnostics-${{ matrix.arch }}')
    expect(diagnostic.with['retention-days']).toBe(7)
    expect(diagnostic.with['if-no-files-found']).toBe('ignore')
  })
  it('keeps native targets, locked Node and least privilege; packaging runs only on tags or dispatch', () => {
    expect(workflow.on.pull_request).toBeUndefined()
    expect(workflow.on.push).toEqual({ tags: ['v*'] })
    expect(workflow.on.workflow_dispatch).toBeDefined()
    expect(workflow.permissions).toEqual({ contents: 'write' })
    expect(jobs.macos.strategy.matrix.include.map(row => [row.arch, row.runner])).toEqual([
      ['arm64', 'macos-15'], ['x64', 'macos-15-intel']
    ])
    expect(jobs['windows-x64']['runs-on']).toBe('windows-2022')
    for (const [name, job] of Object.entries(jobs)) {
      for (const step of job.steps ?? []) {
        if (step.uses === 'actions/setup-node@v4') expect(step.with['node-version']).toBe('24.15.0')
      }
      if (job.permissions?.contents === 'write') expect(['publish', 'publish-prerelease']).toContain(name)
    }
    expect(jobs.publish.permissions).toEqual({ actions: 'read', contents: 'write' })
    expect(jobs['publish-prerelease'].permissions).toEqual({ contents: 'write' })
  })

  it('development and PR events select artifacts only, even after successful build dependencies', () => {
    for (const branch of ['main', 'codex/bisheng-unified']) {
      for (const target of ['all', 'macos', 'windows']) {
        const ctx = context()
        ctx.github.ref = 'refs/heads/' + branch
        ctx.inputs.target = target
        expect(enabledJobs(ctx).sort()).toEqual(['validate-dispatch',
          ...(target !== 'windows' ? ['macos'] : []), ...(target !== 'macos' ? ['windows-x64'] : [])].sort())
        for (const job of ['macos', 'windows-x64']) {
          const active = jobs[job].steps.filter(step => evaluate(step.if, ctx))
          expect(active.flatMap(step => Object.keys(step.env ?? {}))).not.toContain('CSC_LINK')
          expect(active.map(step => step.run ?? '').join('\n')).not.toMatch(/gh release|api\.upload|configure-rollout|signed_test_build|confirm_popup_release/)
          expect(uploads(job).filter(step => evaluate(step.if, ctx)).some(step => step.with.name.endsWith('-dev'))).toBe(true)
        }
      }
    }
    expect(enabledJobs(context({ github: { event_name: 'pull_request', ref: 'refs/pull/1/merge' }, inputs: {} }))).toEqual(['validate-dispatch', 'windows-x64'])
  })

  it('retains release, signing, source reuse and human approval gates', () => {
    const tag = context({ github: { event_name: 'push', ref: 'refs/tags/v1.2.3' }, inputs: { mode: '', version: '' } })
    expect(enabledJobs(tag)).toEqual(['validate-dispatch', 'macos', 'windows-x64', 'sign-windows', 'publish'])
    for (const dependency of ['macos', 'sign-windows', 'validate-dispatch']) {
      for (const result of ['failure', 'cancelled', 'skipped']) {
        const failed = structuredClone(tag)
        failed.needs[dependency].result = result
        expect(evaluate(jobs.publish.if, failed)).toBe(false)
      }
    }
    const recovery = context()
    Object.assign(recovery.inputs, { mode: 'publish', version: 'v1.2.3', source_run_id: '123' })
    expect(enabledJobs(recovery)).toEqual(['validate-dispatch', 'publish'])
    const steps = jobs.publish.steps.map(step => step.name)
    const review = steps.indexOf('Wait for Feishu release confirmation')
    expect(review).toBeGreaterThan(steps.indexOf('Verify release assets before publication'))
    for (const name of ['Inject approved popup notes into update feeds', 'Create or update release', 'Mirror release assets to ModelScope']) {
      expect(steps.indexOf(name)).toBeGreaterThan(review)
    }
    expect(named('publish', 'Recheck immutable source after human approval').if).toBe("inputs.mode == 'publish'")
    expect(named('sign-windows', 'Remove local signing files').if).toBe('always()')
    const prefix = manifest.build.artifactName.split('-' + '$' + '{os}')[0]
    for (const job of ['publish', 'publish-prerelease']) {
      expect(named(job, 'Verify release assets before publication').run).toContain('--artifact-prefix ' + prefix)
    }
    const signing = named('sign-windows', 'Sign Windows installer with SafeNet UKey')
    expect(signing.run).toContain("--name 'BISHENG'")
    expect(signing.run).toContain('--url https://www.dshdesktop.com')
    const upload = named('publish-signed-test', 'Upload test installers, verify downloads, and send Feishu notification')
    expect(upload.run).toContain('--artifact-prefix ' + prefix + ' --product-name ' + manifest.build.productName)
    const signed = context()
    signed.inputs.mode = 'signed'
    expect(enabledJobs(signed)).toContain('publish-signed-test')
    expect(enabledJobs(signed)).not.toContain('publish')
    const prerelease = context()
    Object.assign(prerelease.inputs, { mode: 'prerelease', version: '1.2.3-rc.1' })
    expect(enabledJobs(prerelease)).toContain('publish-prerelease')
    prerelease.inputs.target = 'windows'
    expect(enabledJobs(prerelease)).not.toContain('publish-prerelease')
  })

  it('creates an optional delivery ZIP without changing the standard client or distributing the test build', () => {
    const customer = context()
    Object.assign(customer.inputs, { mode: 'signed', delivery_zip: true, version: '1.7.1' })
    expect(enabledJobs(customer)).not.toContain('publish-signed-test')
    expect(enabledJobs(customer)).not.toContain('publish')
    expect(enabledJobs(customer)).not.toContain('publish-prerelease')
    for (const job of ['macos', 'windows-x64']) {
      expect(jobs[job].steps.map(step => step.run ?? '').join('\n')).not.toContain('dshDesktopUpdates.edition')
    }
    for (const job of ['macos', 'sign-windows']) {
      const pack = named(job, 'Assemble signed enterprise delivery ZIP')
      expect(pack.env).not.toHaveProperty('BISHENG_UPDATE_SIGNING_KEY')
      const signing = jobs[job].steps.findIndex(step => step.name?.startsWith(
        job === 'macos' ? 'Verify signed and notarized' : 'Sign Windows installer'
      ))
      expect(signing).toBeGreaterThanOrEqual(0)
      expect(jobs[job].steps.indexOf(pack)).toBeGreaterThan(signing)
      const artifact = uploads(job).find(step => step.with.path === 'enterprise-delivery/*.zip')
      expect(evaluate(pack.if, customer)).toBe(true)
      expect(evaluate(artifact.if, customer)).toBe(true)
      expect(interpolate(artifact.with.name, customer)).toMatch(/^delivery-standard-1[.]7[.]1-/)
      const ordinary = context()
      ordinary.inputs.mode = 'signed'
      expect(evaluate(pack.if, ordinary)).toBe(false)
      expect(evaluate(artifact.if, ordinary)).toBe(false)
      expect(evaluate(pack.if, context())).toBe(false)
      expect(evaluate(artifact.if, context())).toBe(false)
    }
  })

  it('matches every uploaded platform file to real builder metadata', () => {
    for (const [channel, config] of [['release', manifest.build], ['development', development]]) {
      for (const [platform, job, arches] of [['mac', 'macos', ['arm64', 'x64']], ['win', 'windows-x64', ['x64']]]) {
        for (const arch of arches) {
          const inventory = desktopArtifacts(config, { platform, arch, channel })
          const upload = uploads(job).find(step => platform === 'mac'
            ? step.with.name === (channel === 'release' ? '${{ matrix.artifact }}' : '${{ matrix.artifact }}-dev')
            : step.with.name === (channel === 'release' ? 'windows-x64-unsigned' : 'windows-x64-dev'))
          const paths = interpolate(upload.with.path, context({ matrix: { arch } })).trim().split('\n')
          expect(paths).toEqual([...inventory.assets.slice(0, platform === 'win' && channel === 'release' ? 1 : undefined),
            ...(platform === 'win' && channel === 'release' ? ['dist/win-unpacked.tar.gz', ...inventory.assets.slice(1)] : []),
            ...(platform === 'mac' && channel === 'release' ? [`dist/bisheng-mac-${arch}.runtime.json`] : [])])
          expect(upload.with['if-no-files-found']).toBe('error')
          const verification = named(job, 'Verify all desktop build outputs')
          const ctx = context({ matrix: { arch } })
          ctx.inputs.mode = channel === 'release' ? 'signed' : 'development'
          expect(interpolate(verification.env.BUILD_CHANNEL, ctx)).toBe(channel)
          const channelArgument = platform === 'win' ? '$env:BUILD_CHANNEL' : '$BUILD_CHANNEL'
          expect(interpolate(verification.run, ctx)).toBe('node ops/ci/desktop-artifacts.mjs "' + channelArgument + '" ' + platform + ' ' + arch)
          if (platform === 'win') expect(verification.shell).toBe('pwsh')
          expect(jobs[job].steps.indexOf(verification)).toBeLessThan(jobs[job].steps.indexOf(upload))
        }
      }
    }
    const smoke = named('windows-x64', 'Smoke test packaged Windows Harness')
    for (const [mode, config, channel] of [['development', development, 'development'], ['signed', manifest.build, 'release']]) {
      const ctx = context()
      ctx.inputs.mode = mode
      expect(interpolate(smoke.env.SMOKE_EXE, ctx).replaceAll('\\', '/')).toBe(desktopArtifacts(config, { platform: 'win', arch: 'x64', channel }).app)
      expect(interpolate(smoke.env.SMOKE_USERDATA, ctx)).toBe(channel === 'release' ? manifest.dshDesktopIdentity.userDataDirectory : manifest.dshDesktopIdentity.developmentUserDataDirectory)
    }
    expect(named('macos', 'Verify signed and notarized ${{ matrix.label }} app').run).toContain('/' + manifest.build.productName + '.app')
    const archive = uploads('windows-x64').find(step => step.with.name === 'windows-x64-dev-unpacked')
    expect(archive.with.path).toBe('dist-dev/win-unpacked.tar.gz')
    expect(evaluate(archive.if, context())).toBe(true)
    const standard = context()
    standard.inputs.checks = 'standard'
    expect(evaluate(archive.if, standard)).toBe(false)
  })

  it('runs the dispatch shell guard against valid and rejected input combinations', () => {
    const guard = named('validate-dispatch', 'Validate workflow_dispatch inputs').run
    function check(patch) {
      return spawnSync('bash', ['-c', guard], { encoding: 'utf8', env: {
        PATH: process.env.PATH, DELIVERY_ZIP: 'false', MODE: 'development', TARGET: 'all', VERSION: '', SOURCE_RUN_ID: '', CHECKS: 'extended', ...patch
      } })
    }
    for (const target of ['all', 'windows', 'macos']) expect(check({ TARGET: target }).status).toBe(0)
    expect(check({ MODE: 'signed', VERSION: '1.7.1', DELIVERY_ZIP: 'true' }).status).toBe(0)
    for (const invalid of [
      { MODE: 'development', DELIVERY_ZIP: 'true' },
      { MODE: 'signed', VERSION: '1.7.1-rc.1', DELIVERY_ZIP: 'true' },
      { MODE: 'prerelease', VERSION: '1.7.1', DELIVERY_ZIP: 'true' },
      { VERSION: '1.2.3' }, { SOURCE_RUN_ID: '12' }, { MODE: 'unknown' }, { TARGET: 'linux' }, { CHECKS: 'off' },
      { MODE: 'publish' }, { MODE: 'publish', VERSION: 'v1.2.3', SOURCE_RUN_ID: '12', TARGET: 'macos' },
      { MODE: 'signed', VERSION: 'v1.2.3' }, { MODE: 'resign', VERSION: '1.2.3', SOURCE_RUN_ID: '12' }
    ]) expect(check(invalid).status, JSON.stringify(invalid)).not.toBe(0)
    expect(check({ MODE: 'publish', VERSION: 'v1.2.3', SOURCE_RUN_ID: '12' }).status).toBe(0)
    expect(check({ MODE: 'resign', VERSION: '1.2.3', SOURCE_RUN_ID: '12', TARGET: 'windows' }).status).toBe(0)
  })

  it('keeps verify-target before native packaging and prevents packaging on target failure', async () => {
    const work = await mkdtemp(path.join(tmpdir(), 'desktop-command-'))
    try {
      // Child-shell functions exercise the exact && guard without relying on a
      // runner's execution of extensionless shebang files or its architecture.
      const drivers = 'node() { printf "%s\\n" "$*" >> "$CALLS"; return "$TARGET_EXIT"; }; npx() { printf "%s\\n" "$*" >> "$CALLS"; return 0; };\n'
      for (const job of ['macos', 'windows-x64']) {
        const commands = jobs[job].steps.filter(step => step.run?.startsWith('node scripts/verify/verify-target.mjs'))
        expect(commands).toHaveLength(2)
        for (const step of commands) {
          const command = interpolate(step.run, context())
          expect(command).toMatch(/verify-target\.mjs (darwin arm64|win32 x64) && /)
          expect(command).toContain('--publish never')
          for (const result of ['1', '0']) {
            const calls = path.join(work, 'calls')
            await writeFile(calls, '')
            const run = spawnSync('bash', ['-c', drivers + command], { env: { PATH: process.env.PATH, CALLS: calls, TARGET_EXIT: result }, encoding: 'utf8' })
            expect(run.status, run.error?.message || run.stderr).toBe(Number(result))
            expect((await readFile(calls, 'utf8')).trim().split('\n')).toHaveLength(result === '1' ? 1 : 2)
          }
        }
      }
    } finally { await rm(work, { recursive: true, force: true }) }
  })
})

it('publishes the private product to the repository served by its update gateway', async () => {
  const config = await readFile(path.join(root, 'ops/nginx/work-updates.conf'), 'utf8')
  const match = /modelscope[.]cn\/models\/([^/]+\/[^/]+)\/resolve\/master\/releases\/latest/.exec(config)
  expect(match).not.toBeNull()
  const destinations = Object.values(jobs).flatMap(job => job.steps ?? []).map(step => step.env?.MODELSCOPE_REPO_ID).filter(Boolean)
  expect(destinations).toHaveLength(3)
  for (const destination of destinations) expect(destination).toBe(match[1])
})

describe('metadata-derived desktop output verification', () => {
  it('accepts a complete product fixture and rejects a missing or empty individual asset', async () => {
    const previousNoAsar = process.noAsar
    process.noAsar = true // Harness may execute Vitest under Electron; fixtures are ordinary files.
    const directory = await mkdtemp(path.join(tmpdir(), 'desktop-inventory-'))
    const inventory = desktopArtifacts(development, { platform: 'mac', arch: 'arm64', channel: 'development' })
    try {
      await mkdir(path.join(directory, inventory.app), { recursive: true })
      for (const name of [inventory.payload, ...inventory.assets]) {
        await mkdir(path.dirname(path.join(directory, name)), { recursive: true })
        await writeFile(path.join(directory, name), 'fixture')
      }
      await expect(verifyDesktopArtifacts(directory, inventory)).resolves.toBeUndefined()
      for (const name of inventory.assets) {
        await writeFile(path.join(directory, name), '')
        await expect(verifyDesktopArtifacts(directory, inventory)).rejects.toThrow('empty')
        await rm(path.join(directory, name))
        await expect(verifyDesktopArtifacts(directory, inventory)).rejects.toThrow()
        await writeFile(path.join(directory, name), 'fixture')
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
      process.noAsar = previousNoAsar
    }
  })

  it('derives alternate product names and fails closed on unsupported paths and targets', () => {
    const config = { ...development, productName: 'Example Dev', artifactName: 'example-${os}-${arch}.${ext}' }
    expect(desktopArtifacts(config, { channel: 'development', platform: 'mac', arch: 'x64' })).toMatchObject({
      app: 'dist-dev/mac/Example Dev.app', assets: ['dist-dev/example-mac-x64.dmg', 'dist-dev/example-mac-x64.zip', 'dist-dev/example-mac-x64.zip.blockmap']
    })
    for (const patch of [{ directories: { output: '../escape' } }, { productName: '../escape' }, { artifactName: '../escape.${ext}' }, { artifactName: '${version}.zip' }]) {
      expect(() => desktopArtifacts({ ...config, ...patch }, { channel: 'development', platform: 'mac', arch: 'arm64' })).toThrow()
    }
    expect(() => desktopArtifacts(config, { channel: 'development', platform: 'win', arch: 'arm64' })).toThrow()
  })
})


it('prepares the pinned baseline before changing release inputs on both native jobs', () => {
  const fetches = []
  for (const name of ['macos', 'windows-x64']) {
    const steps = jobs[name].steps
    const fetch = steps.find(step => step.name === 'Fetch reviewed upstream baseline')
    expect(fetch.shell).toBe('bash')
    expect(fetch.run).toContain('ops/ci/upstream-baseline.json')
    expect(fetch.run).toContain('git fetch --no-tags upstream "$baseline_commit"')
    expect(fetch.run).toContain('git update-ref refs/remotes/upstream/V0.14.1 "$baseline_commit"')
    const gate = steps.find(step => step.run === 'npm run verify:boundary')
    expect(gate.env.UPSTREAM_BASE).toBe('upstream/V0.14.1')
    expect(steps.indexOf(gate)).toBeGreaterThan(steps.indexOf(fetch))
    expect(steps.indexOf(gate)).toBeLessThan(steps.findIndex(step => step.name === 'Set app version from release tag'))
    fetches.push(fetch.run)
  }
  expect(fetches[0]).toBe(fetches[1])
})
