import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { win32 } from 'node:path'

const require = createRequire(import.meta.url)
const reserved = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])(?:\.|$)/iu
function components(relative) {
  if (typeof relative !== 'string') throw new TypeError('Expected a workspace-relative file name')
  const parts = relative.split('/')
  for (const part of parts) {
    if (!part || part.length > 255 || /[\\:*?"<>|\x00-\x1f]|[. ]$/u.test(part) || reserved.test(part)) {
      throw new Error('Invalid workspace path component')
    }
  }
  return parts
}

function bindings() {
  const koffi = require('koffi')
  const kernel = koffi.load('kernel32.dll')
  const ntdll = koffi.load('ntdll.dll')
  const open = kernel.func('CreateFileW', 'void *', ['str16', 'uint32', 'uint32', 'void *', 'uint32', 'uint32', 'void *'])
  const close = kernel.func('CloseHandle', 'int', ['void *'])
  const info = kernel.func('GetFileInformationByHandleEx', 'int', ['void *', 'uint32', 'void *', 'uint32'])
  const setInfo = kernel.func('SetFileInformationByHandle', 'int', ['void *', 'uint32', 'void *', 'uint32'])
  const write = kernel.func('WriteFile', 'int', ['void *', 'void *', 'uint32', 'void *', 'void *'])
  const read = kernel.func('ReadFile', 'int', ['void *', 'void *', 'uint32', 'void *', 'void *'])
  const size = kernel.func('GetFileSizeEx', 'int', ['void *', 'void *'])
  const lastError = kernel.func('GetLastError', 'uint32', [])
  const create = ntdll.func('NtCreateFile', 'int32',
    ['void *', 'uint32', 'void *', 'void *', 'void *', 'uint32', 'uint32', 'uint32', 'uint32', 'void *', 'uint32'])
  function directory(handle) {
    const tag = Buffer.alloc(8)
    if (!info(handle, 9, tag, tag.length)) throw new Error('Workspace directory attributes unavailable: ' + lastError())
    if ((tag.readUInt32LE() & 0x410) !== 0x10) throw new Error('Expected an ordinary workspace directory')
  }
  const set = ntdll.func('NtSetInformationFile', 'int32', ['void *', 'void *', 'void *', 'uint32', 'uint32'])
  function renameAt(handle, parent, name, replace) {
    const text = Buffer.from(name, 'utf16le')
    const rename = Buffer.alloc(20 + text.length)
    rename.writeUInt32LE(Number(replace))
    rename.writeBigUInt64LE(parent, 8)
    rename.writeUInt32LE(text.length, 16)
    text.copy(rename, 20)
    const status = set(handle, Buffer.alloc(16), rename, rename.length, 10)
    if (status !== 0) throw new Error('Workspace rename failed: 0x' + (status >>> 0).toString(16))
  }
  function child(parent, name, operation) {
    const text = Buffer.from(name + '\0', 'utf16le')
    const unicode = Buffer.alloc(16)
    unicode.writeUInt16LE(text.length - 2)
    unicode.writeUInt16LE(text.length, 2)
    unicode.writeBigUInt64LE(koffi.address(text), 8)
    const attrs = Buffer.alloc(48)
    attrs.writeUInt32LE(attrs.length)
    attrs.writeBigUInt64LE(parent, 8)
    attrs.writeBigUInt64LE(koffi.address(unicode), 16)
    attrs.writeUInt32LE(0x1040, 24) // OBJ_DONT_REPARSE | OBJ_CASE_INSENSITIVE
    const result = Buffer.alloc(8)
    // One component per open. Deny rename/delete sharing while a directory
    // is in use. FILE_CREATE on the leaf can never overwrite an existing link.
    const isFile = ['write', 'replace', 'read'].includes(operation)
    const discovery = ['open', 'read', 'publish'].includes(operation)
    const access = { read: 0x100081, write: 0x110082, replace: 0x110082, publish: 0x110080 }
    const disposition = operation === 'ensure' ? 3 : discovery ? 1 : 2
    const status = create(result, access[operation] ?? 0x100080, attrs, Buffer.alloc(16), null,
      isFile ? 0x80 : 0, 1, disposition, 0x200020 | (isFile ? 0x40 : 1), null, 0)
    if (status !== 0) throw new Error('Workspace relative open failed: 0x' + (status >>> 0).toString(16))
    return result.readBigUInt64LE()
  }
  return {
    accessAt(root, parts, operation, bytes, limit) {
      const parent = open(win32.toNamespacedPath(root), 0x80, 1, null, 3, 0x02200000, null)
      if (!parent || parent === -1n || parent === 0xffffffffffffffffn) throw new Error('Workspace directory open failed: ' + lastError())
      const handles = [parent]
      try {
        directory(parent)
        for (const name of operation === 'ensure' ? parts : parts.slice(0, -1)) {
          const next = child(handles.at(-1), name, operation === 'ensure' ? 'ensure' : 'open')
          handles.push(next)
          directory(next)
        }
        if (operation === 'ensure') return
        if (operation === 'mkdir') {
          handles.push(child(handles.at(-1), parts.at(-1), 'mkdir'))
          return
        }
        const name = parts.at(-1)
        const file = child(handles.at(-1), operation === 'replace' ? '.' + randomUUID() + '.tmp' : name, operation)
        handles.push(file)
        if (operation === 'publish') {
          directory(file)
          renameAt(file, handles.at(-2), bytes, false)
          return
        }
        if (operation === 'read') {
          const tag = Buffer.alloc(8)
          const length = Buffer.alloc(8)
          if (!info(file, 9, tag, 8) || tag.readUInt32LE() & 0x410 || !size(file, length)) throw new Error('Expected an ordinary workspace file')
          if (length.readBigUInt64LE() > BigInt(limit)) throw new Error('Workspace file exceeds byte limit')
          const data = Buffer.alloc(Number(length.readBigUInt64LE()))
          const count = Buffer.alloc(4)
          for (let pos = 0; pos < data.length;) {
            const chunk = data.subarray(pos, pos + 1024 * 1024)
            if (!read(file, chunk, chunk.length, count, null)) throw new Error('Workspace read failed: ' + lastError())
            const taken = count.readUInt32LE()
            if (!taken || taken > chunk.length) throw new Error('Incomplete workspace read')
            pos += taken
          }
          return data
        }
        try {
          const count = Buffer.alloc(4)
          for (let pos = 0; pos < bytes.length;) {
            const chunk = bytes.subarray(pos, pos + 1024 * 1024)
            if (!write(file, chunk, chunk.length, count, null)) throw new Error('Workspace write failed: ' + lastError())
            const wrote = count.readUInt32LE()
            if (!wrote || wrote > chunk.length) throw new Error('Invalid workspace write count')
            pos += wrote
          }
          if (operation === 'replace') {
            renameAt(file, handles.at(-2), name, true)
          }
        } catch (error) {
          // Delete only this newly created object, using its still-open handle.
          if (!setInfo(file, 4, Buffer.from([1]), 1)) throw new AggregateError([error], 'Workspace write failed; partial file cleanup failed: ' + lastError())
          throw error
        }
      } finally {
        for (const handle of handles.reverse()) close(handle)
      }
    }
  }
}

/** Creates a new file below the root granted by the current session policy. */
export function windowsWorkspaceFiles(policyService, load = bindings) {
  let native
  function accessAt(execution, relative, operation, bytes, limit) {
    const policy = policyService.resolve({ session: execution.agent.session })
    if (!['workspace-write', 'danger-full-access'].includes(policy.mode) && !(operation === 'read' && policy.mode === 'read-only')) throw new Error('Workspace write permission required')
    if (typeof policy.workspaceRoot !== 'string' || !/^(?:[a-z]:[\\/]|\\\\[^?.\\/][^\\/]*[\\/][^\\/]+)/iu.test(policy.workspaceRoot)) throw new Error('Absolute session workspace required')
    const parts = components(relative)
    execution.signal.throwIfAborted()
    native ??= load()
    return native.accessAt(policy.workspaceRoot, parts, operation, bytes, limit)
  }
  return {
    ensureDirectory(execution, relative) { accessAt(execution, relative, 'ensure') },
    createDirectory(execution, relative) { accessAt(execution, relative, 'mkdir') },
    publishDirectory(execution, relative, name) {
      if (components(name).length !== 1) throw new Error('Expected a sibling directory name')
      accessAt(execution, relative, 'publish', name)
    },
    readFile(execution, relative, limit) {
      if (!Number.isSafeInteger(limit) || limit < 0 || limit > 512 * 1024 * 1024) throw new RangeError('Invalid workspace read limit')
      return accessAt(execution, relative, 'read', undefined, limit)
    },
    replaceFile(execution, relative, bytes) {
      if (!Buffer.isBuffer(bytes)) throw new TypeError('Expected file bytes')
      accessAt(execution, relative, 'replace', bytes)
    },
    writeNewFile(execution, relative, bytes) {
      if (!Buffer.isBuffer(bytes)) throw new TypeError('Expected file bytes')
      accessAt(execution, relative, 'write', bytes)
    }
  }
}
