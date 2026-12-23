import { appendFile, copyFile, mkdir, stat, truncate } from 'node:fs/promises'
import { dirname } from 'node:path'

const LOG_LIMIT_BYTES = 4 * 1024 * 1024
const MAX_PENDING_LINES = 256

/** Enterprise-owned main-process diagnostics; Host diagnostics already use the Harness log. */
export function createEnterpriseDiagnosticLog(path: string, limitBytes = LOG_LIMIT_BYTES) {
  let pending = 0
  let queue = Promise.resolve()
  let warned = false
  let closed = false
  const warn = () => {
    if (warned) return
    warned = true
    // Logging is best effort and must never change authentication or model outcomes.
    try { console.warn('[enterprise] diagnostic_log_unavailable') } catch {
      // A broken console sink must not reject flush/close or a model request.
    }
  }
  return {
    note(line: string): void {
      if (closed) return
      if (pending >= MAX_PENDING_LINES) { warn(); return }
      const record = new Date().toISOString() + ' ' + line.replace(/[\r\n]/g, ' ').slice(0, 8192) + '\n'
      pending++
      queue = queue.then(async () => {
        await mkdir(dirname(path), { recursive: true })
        let size = 0
        try { size = (await stat(path)).size } catch (error) {
          if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT')) throw error
        }
        if (size + Buffer.byteLength(record) > limitBytes && size > 0) {
          // Keep one previous segment; copy/truncate also works when replacing an archive on Windows.
          await copyFile(path, path + '.1')
          await truncate(path, 0)
        }
        await appendFile(path, record, { mode: 0o600 })
      }).catch(warn).finally(() => { pending-- })
    },
    async flush(): Promise<void> { await queue },
    async close(): Promise<void> { closed = true; await queue }
  }
}
