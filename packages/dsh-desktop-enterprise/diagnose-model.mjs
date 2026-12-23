import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline'

const MAX_FILE_BYTES = 16 * 1024 * 1024
const MAX_RECORDS = 50_000
const HTTP_OPERATIONS = new Set(['config', 'authorizations', 'token', 'logout', 'models', 'chat/completions', 'responses', 'usage', 'other'])
const ID_FIELDS = ['diagnosticRequestId', 'operationId', 'traceId', 'requestId', 'clientRequestId', 'upstreamTraceId', 'serverRequestId']
const STRING_FIELDS = [...ID_FIELDS, 'event', 'protocol', 'model', 'sessionId', 'conversationId', 'purpose',
  'phase', 'stage', 'code', 'networkCode', 'outcome', 'action', 'reason', 'provider', 'instanceId', 'registrationId',
  'originHash', 'routeHash', 'method', 'errorCode', 'oldPhase', 'newPhase', 'desktopVersion']
const NUMBER_FIELDS = ['schemaVersion', 'status', 'durationMs', 'timeoutMs', 'bytes', 'attempt', 'revision', 'modelCount', 'oldModelCount', 'newModelCount']
const BOOLEAN_FIELDS = ['errorEventWritten', 'modelsAvailable', 'routeAvailable', 'routeReleased', 'oldModelsAvailable', 'newModelsAvailable']
const safeToken = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(value)

/** Parse only enterprise diagnostic records. Arbitrary logs, messages and payloads never leave this function. */
export function parseEnterpriseDiagnostic(line) {
  if (line.length > 32 * 1024) return undefined
  const marker = /\[(enterprise-model|enterprise-http|enterprise-llm|enterprise)\]\s+/.exec(line)
  if (!marker) return undefined
  const rest = line.slice(marker.index + marker[0].length)
  let raw
  if (rest.startsWith('{')) {
    try { raw = JSON.parse(rest) } catch { return undefined }
  } else if (marker[1] === 'enterprise') {
    const [event, ...parts] = rest.split(' ')
    if (!safeToken(event)) return undefined
    raw = { event }
    for (const part of parts) {
      const split = part.indexOf('=')
      if (split < 1) continue
      const key = part.slice(0, split)
      const value = part.slice(split + 1)
      if (NUMBER_FIELDS.includes(key)) raw[key] = Number(value)
      else if (BOOLEAN_FIELDS.includes(key) && ['true', 'false'].includes(value)) raw[key] = value === 'true'
      else raw[key] = value
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !safeToken(raw.event)) return undefined
  const record = { event: raw.event }
  if (marker[1] === 'enterprise-http' && HTTP_OPERATIONS.has(raw.operation)) record.operation = raw.operation
  if (raw.networkCategory === 'TRANSPORT' || raw.networkCategory === 'TIMEOUT') record.networkCategory = raw.networkCategory
  for (const key of STRING_FIELDS) if (safeToken(raw[key])) record[key] = raw[key]
  for (const key of NUMBER_FIELDS) if (typeof raw[key] === 'number' && Number.isFinite(raw[key]) && raw[key] >= 0) record[key] = raw[key]
  for (const key of BOOLEAN_FIELDS) if (typeof raw[key] === 'boolean') record[key] = raw[key]
  const timestamp = /^\[?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)/.exec(line)?.[1]
  if (timestamp) record.timestamp = timestamp
  return record
}

/** Read explicit local log files only, bounded by count, bytes and records; never read request bodies or remote systems. */
export async function collectEnterpriseDiagnostics({ id, files, maxResults = 200 }) {
  if (!safeToken(id)) throw new Error('Diagnostic ID must be a safe identifier of at most 256 characters.')
  if (!Array.isArray(files) || files.length < 1 || files.length > 4 || files.some(file => typeof file !== 'string')) {
    throw new Error('Specify one to four log files.')
  }
  if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 1000) throw new Error('Invalid diagnostic result limit.')
  const records = []
  for (let fileIndex = 0; fileIndex < files.length; fileIndex++) {
    const info = await stat(files[fileIndex])
    if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new Error('Log file is not a regular file or exceeds 16 MiB.')
    const stream = createReadStream(files[fileIndex], { encoding: 'utf8', end: MAX_FILE_BYTES - 1 })
    const lines = createInterface({ input: stream, crlfDelay: Infinity })
    try {
      for await (const line of lines) {
        const record = parseEnterpriseDiagnostic(line)
        if (!record) continue
        if (records.length >= MAX_RECORDS) throw new Error('Diagnostic scan exceeds 50000 records; specify narrower logs.')
        records.push({ ...record, source: fileIndex + 1 })
      }
    } finally { lines.close(); stream.destroy() }
  }
  const ids = new Set([id])
  const selected = new Set()
  for (let pass = 0; pass < 8; pass++) {
    const sizeBefore = ids.size
    for (const record of records) {
      if (!ID_FIELDS.some(key => ids.has(record[key]))) continue
      selected.add(record)
      for (const key of ID_FIELDS) if (safeToken(record[key])) ids.add(record[key])
    }
    if (ids.size === sizeBefore) break
  }
  const timeline = [...selected].sort((left, right) => (left.timestamp ?? '').localeCompare(right.timestamp ?? ''))
  return { schemaVersion: 1, queriedId: id, relatedIds: [...ids], matched: timeline.length,
    truncated: timeline.length > maxResults, events: timeline.slice(0, maxResults) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [id, ...files] = process.argv.slice(2)
  try { console.log(JSON.stringify(await collectEnterpriseDiagnostics({ id, files }), null, 2)) }
  catch (error) {
    // Do not print filesystem errors: paths or underlying details are not diagnostic output.
    console.error('Diagnostic query failed. Usage: node diagnose-model.mjs <ID> <log-file> [log-file ...]; up to 4 files, 16 MiB each.')
    process.exitCode = 1
  }
}
