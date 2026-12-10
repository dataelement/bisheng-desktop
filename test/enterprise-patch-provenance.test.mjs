import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { PUBLIC_OVERRIDE_BY_FILE } from '../scripts/downstream-public-overrides.mjs'

const root = path.resolve(import.meta.dirname, '..')
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

describe('downstream patch provenance', () => {
  it('requires every patch to match the pinned baseline or its exact override', () => {
    const { commit } = JSON.parse(readFileSync(path.join(root, 'ops/ci/upstream-baseline.json'), 'utf8'))
    const patches = readdirSync(path.join(root, 'patches')).filter(name => name.endsWith('.patch')).sort()
    expect(patches.length).toBeGreaterThan(0)
    const baselinePatches = git('ls-tree', '--name-only', `${commit}:patches`).trim().split('\n')
      .filter(name => name.endsWith('.patch')).sort()
    const reviewed = [...PUBLIC_OVERRIDE_BY_FILE.keys()].filter(file => file.startsWith('patches/')).map(file => path.basename(file))
    expect(patches).toEqual([...new Set([...baselinePatches, ...reviewed])].sort())
    const report = readFileSync(path.join(root, 'docs/downstream-patch-provenance.md'), 'utf8')
    for (const name of patches) {
      const file = `patches/${name}`
      const expected = PUBLIC_OVERRIDE_BY_FILE.get(file)?.oid ?? git('rev-parse', `${commit}:${file}`).trim()
      expect(git('hash-object', '--no-filters', '--', file).trim(), file).toBe(expected)
      expect(report).toContain('`' + name + '`')
    }
  })
})
