import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '..')
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

const SKIPPED_1037_PATCH = '@deepseek-ai+libreoffice-kit+0.2.5.patch'
const SKIPPED_1037_PATCH_OID = 'd2c403b29489326981e3b8e3f51158d4d122a86e'

describe('downstream patch provenance', () => {
  it('keeps current patches identical to the V0.14.1 baseline except the skipped #1037 LibreOffice patch', () => {
    const patches = readdirSync(path.join(root, 'patches')).filter(name => name.endsWith('.patch')).sort()
    expect(patches.length).toBeGreaterThan(0)
    for (const name of patches) {
      expect(() => git('cat-file', '-e', `upstream/V0.14.1:patches/${name}`)).not.toThrow()
    }
    const drifted = git('diff', '--name-only', 'upstream/V0.14.1', '--', 'patches').trim().split('\n').filter(Boolean)
    expect(drifted).toEqual(['patches/' + SKIPPED_1037_PATCH])
    expect(git('hash-object', 'patches/' + SKIPPED_1037_PATCH).trim()).toBe(SKIPPED_1037_PATCH_OID)
    const report = readFileSync(path.join(root, 'docs/downstream-patch-provenance.md'), 'utf8')
    for (const name of patches) expect(report).toContain('`' + name + '`')
  })
})
