import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '..')
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

describe('downstream patch provenance', () => {
  it('keeps every current patch byte-identical to the pinned upstream commit', () => {
    const { commit } = JSON.parse(readFileSync(path.join(root, 'ops/ci/upstream-baseline.json'), 'utf8'))
    expect(commit).toMatch(/^[0-9a-f]{40}$/)
    const patches = readdirSync(path.join(root, 'patches')).filter(name => name.endsWith('.patch')).sort()
    expect(patches.length).toBeGreaterThan(0)
    for (const name of patches) {
      expect(() => git('cat-file', '-e', `${commit}:patches/${name}`)).not.toThrow()
    }
    expect(git('diff', '--quiet', commit, '--', 'patches')).toBe('')
    const report = readFileSync(path.join(root, 'docs/downstream-patch-provenance.md'), 'utf8')
    const listed = Array.from(report.matchAll(/^\| `([^`]+\.patch)` \|/gm), match => match[1]).sort()
    expect(listed).toEqual(patches)
  })
})
