import { mkdtemp, writeFile, rm, truncate } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { collectEnterpriseDiagnostics, parseEnterpriseDiagnostic } from '../packages/dsh-desktop-enterprise/diagnose-model.mjs'

it('links model operation, local trace and upstream request across safe timeline records', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'enterprise-query-'))
  try {
    const first = join(directory, 'host.log')
    const second = join(directory, 'broker.log')
    await writeFile(first, [
      '[2026-12-03T06:01:44.106Z] +12ms [stdout] [enterprise-model] {"event":"model_start","operationId":"op-1","traceId":"trace-1","model":"bisheng:241","body":"private-prompt"}',
      '[2026-12-03T06:01:45.106Z] [stdout] [enterprise-model] {"event":"model_response_headers","operationId":"op-1","traceId":"server-trace","requestId":"request-2","status":200}',
      '[2026-12-03T06:06:50.490Z] [stdout] [enterprise-model] {"event":"model_failed","operationId":"op-1","diagnosticRequestId":"body-diagnostic-id","code":"STREAM_CLOSED","message":"private-error","authorization":"secret"}',
      '[enterprise-model] {"event":"model_failed","operationId":"unrelated","traceId":"other","model":"other"}'
    ].join('\n'))
    await writeFile(second, [
      '2026-12-03T06:01:44.206Z [enterprise-http] {"event":"http_start","traceId":"trace-1","clientRequestId":"request-2","method":"POST","url":"secret-url"}',
      '2026-12-03T06:01:45.106Z [enterprise] chat_headers traceId=trace-1 requestId=request-2 attempt=1 durationMs=1000 bytes=0 modelsAvailable=false errorEventWritten=false'
    ].join('\n'))
    const result = await collectEnterpriseDiagnostics({ id: 'request-2', files: [first, second] })
    expect(result.matched).toBe(5)
    expect(result.events.map(item => item.event)).toEqual(['model_start', 'http_start', 'model_response_headers', 'chat_headers', 'model_failed'])
    expect(result.relatedIds).toEqual(expect.arrayContaining(['op-1', 'trace-1', 'server-trace', 'request-2']))
    expect(result.events.find(item => item.event === 'chat_headers')).toMatchObject({ bytes: 0, modelsAvailable: false, errorEventWritten: false })
    expect(JSON.stringify(result)).not.toMatch(/private-|secret|unrelated|other/)
    expect((await collectEnterpriseDiagnostics({ id: 'request-2', files: [first, second], maxResults: 2 })).truncated).toBe(true)
    expect((await collectEnterpriseDiagnostics({ id: 'missing', files: [first] })).events).toEqual([])
    const byDeliveredId = await collectEnterpriseDiagnostics({ id: 'body-diagnostic-id', files: [first, second] })
    expect(byDeliveredId.matched).toBe(5)
    expect(byDeliveredId.relatedIds).toContain('request-2')
  } finally { await rm(directory, { recursive: true, force: true }) }
})

it('retains known HTTP operations and network classifications without accepting arbitrary paths', () => {
  for (const operation of ['token', 'chat/completions', 'responses', 'models']) {
    const record = { event: 'http_failed', operation, traceId: 'local-id' }
    expect(parseEnterpriseDiagnostic('[enterprise-http] ' + JSON.stringify(record))).toEqual(record)
  }
  expect(parseEnterpriseDiagnostic('[enterprise-http] {"event":"http_failed","operation":"private/path"}')).toEqual({ event: 'http_failed' })
  expect(parseEnterpriseDiagnostic('[enterprise-model] {"event":"model_failed","networkCategory":"TIMEOUT","networkCode":"ETIMEDOUT"}'))
    .toMatchObject({ networkCategory: 'TIMEOUT', networkCode: 'ETIMEDOUT' })
})

it('ignores malformed records and rejects unsafe ID fields', () => {
  expect(parseEnterpriseDiagnostic('[enterprise-http] {bad')).toBeUndefined()
  expect(parseEnterpriseDiagnostic('[other] {"event":"model_failed"}')).toBeUndefined()
  expect(parseEnterpriseDiagnostic('[enterprise-model] {"event":"model_failed","traceId":"line break secret","requestId":"safe","durationMs":-1,"body":"secret"}'))
    .toEqual({ event: 'model_failed', requestId: 'safe' })
})

it('bounds inputs and refuses oversized or directory inputs', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'enterprise-query-limit-'))
  try {
    const file = join(directory, 'large')
    await writeFile(file, '')
    await truncate(file, 16 * 1024 * 1024 + 1)
    await expect(collectEnterpriseDiagnostics({ id: 'safe', files: [file] })).rejects.toThrow('16 MiB')
    await expect(collectEnterpriseDiagnostics({ id: 'safe', files: [directory] })).rejects.toThrow('regular file')
    await expect(collectEnterpriseDiagnostics({ id: 'bad id', files: [file] })).rejects.toThrow('safe identifier')
    await expect(collectEnterpriseDiagnostics({ id: 'safe', files: [] })).rejects.toThrow('one to four')
  } finally { await rm(directory, { recursive: true, force: true }) }
})
