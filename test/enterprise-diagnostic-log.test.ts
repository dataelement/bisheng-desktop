import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createEnterpriseDiagnosticLog } from '../packages/dsh-desktop-enterprise/desktop/enterprise-diagnostic-log'
import { createEnterpriseFetch } from '../packages/dsh-desktop-enterprise/desktop/platform-fetch'

it('persists ordered timestamped records, rotates, and flushes at shutdown', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'enterprise-log-'))
  try {
    const path = join(directory, 'logs', 'network.log')
    const log = createEnterpriseDiagnosticLog(path, 100)
    log.note('first')
    await log.flush()
    expect(await readFile(path, 'utf8')).toMatch(/^\d{4}-\d{2}-\d{2}T.* first\n$/)
    log.note('second'.repeat(10))
    await log.flush()
    log.note('third')
    await log.close()
    expect(await readFile(path + '.1', 'utf8')).toContain('second')
    expect(await readFile(path, 'utf8')).toContain('third')
    log.note('after-close')
    await log.flush()
    expect(await readFile(path, 'utf8')).not.toContain('after-close')
  } finally { await rm(directory, { recursive: true, force: true }) }
})

it('does not fail HTTP requests when a diagnostic sink throws', async () => {
  const response = new Response('ok')
  const raw = vi.fn(async () => response)
  const transport = createEnterpriseFetch(raw, () => { throw new Error('sink failure') })
  expect(await transport('https://enterprise.example/api/v1/dsh/models')).toBe(response)
  expect(raw).toHaveBeenCalledTimes(1)
})

it('degrades logging failures without rejecting business shutdown', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const directory = await mkdtemp(join(tmpdir(), 'enterprise-log-error-'))
  try {
    warn.mockImplementation(() => { throw new Error('console unavailable') })
    const log = createEnterpriseDiagnosticLog(directory)
    log.note('cannot append to a directory')
    log.note('another failure')
    await expect(log.close()).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(1)
  } finally { warn.mockRestore(); await rm(directory, { recursive: true, force: true }) }
})
