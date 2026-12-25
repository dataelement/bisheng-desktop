import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '..')
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

const DOWNSTREAM_ALLOWED_PATCHES = new Set([
  '@deepseek-ai+dsh-tool-web+0.3.0-rc.2.patch'
])

describe('downstream patch provenance', () => {
  it('keeps every current patch byte-identical to the V0.14.1 baseline', () => {
    const patches = readdirSync(path.join(root, 'patches')).filter(name => name.endsWith('.patch')).sort()
    expect(patches.length).toBeGreaterThan(0)
    const upstreamPatches = patches.filter(name => !DOWNSTREAM_ALLOWED_PATCHES.has(name))
    for (const name of upstreamPatches) {
      expect(() => git('cat-file', '-e', `upstream/V0.14.1:patches/${name}`)).not.toThrow()
    }
    const excludes = [...DOWNSTREAM_ALLOWED_PATCHES].map(name => `:(exclude)patches/${name}`)
    expect(git('diff', '--quiet', 'upstream/V0.14.1', '--', 'patches', ...excludes)).toBe('')
    const report = readFileSync(path.join(root, 'docs/downstream-patch-provenance.md'), 'utf8')
    for (const name of patches) expect(report).toContain('`' + name + '`')
  })
})
