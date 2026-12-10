import fs from 'node:fs'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { join, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'

// The opened name alone cannot establish a sandbox boundary.
class UnsupportedSmbNormalizedName extends Error {}

// Use the same normalized DOS name as native realpath. Permit other handles to
// remain open while querying metadata (FILE_SHARE_READ | WRITE | DELETE).
export function windowsFinalPath(koffi) {
  const kernel = koffi.load('kernel32.dll')
  const open = kernel.func('CreateFileW', 'void *', ['str16', 'uint32', 'uint32', 'void *', 'uint32', 'uint32', 'void *'])
  const finalName = kernel.func('GetFinalPathNameByHandleW', 'uint32', ['void *', 'void *', 'uint32', 'uint32'])
  const close = kernel.func('CloseHandle', 'int', ['void *'])
  const query = koffi.load('ntdll.dll').func('NtQueryInformationFile', 'int32',
    ['void *', 'void *', 'void *', 'uint32', 'uint32'])
  const info = kernel.func('GetFileInformationByHandleEx', 'int',
    ['void *', 'uint32', 'void *', 'uint32'])
  const valid = handle => handle && handle !== -1n && handle !== 0xffffffffffffffffn
  function finalDos(handle, flags) {
    const buffer = Buffer.alloc(65536)
    const length = finalName(handle, buffer, buffer.length / 2, flags)
    if (!length || length >= buffer.length / 2) return
    const name = buffer.toString('utf16le', 0, length * 2)
    if (name.startsWith('\\\\?\\UNC\\')) return '\\\\' + name.slice(8)
    if (name.startsWith('\\\\?\\') && /^[a-z]:\\/iu.test(name.slice(4))) return name.slice(4)
  }
  function normalizedRemote(handle) {
    // Only take the server/share authority from FILE_NAME_OPENED. Its path
    // components are not evidence of containment (they may traverse a link).
    const opened = finalDos(handle, 8)
    if (!opened?.startsWith('\\\\')) return
    const share = win32.parse(opened).root.replace(/\\$/, '')
    // SMB2 QUERY_INFO permits at most 65536 output bytes, including the header.
    const buffer = Buffer.alloc(65536)
    const io = Buffer.alloc(16)
    // FileNormalizedNameInformation asks the filesystem for the name of the
    // final object. Older redirectors/servers can reject this request.
    const status = query(handle, io, buffer, buffer.length, 48)
    if ((status >>> 0) === 0xc00000bb) {
      throw new UnsupportedSmbNormalizedName('SMB 不支持规范路径查询 (0xC00000BB)，无法确认工作区边界')
    }
    if (status !== 0) return
    const size = buffer.readUInt32LE()
    if (!size || size % 2 || size + 4 > buffer.length || BigInt(size + 4) > io.readBigUInt64LE(8)) return
    const name = buffer.toString('utf16le', 4, 4 + size)
    if (!name.startsWith('\\') || name.startsWith('\\\\') || /[\x00-\x1f/:]/u.test(name) ||
        name.split('\\').some(part => part === '.' || part === '..')) return
    const full = '\\' + name
    const hasAuthority = full.toLowerCase() === share.toLowerCase() || full.toLowerCase().startsWith(share.toLowerCase() + '\\')
    if (!hasAuthority) return
    const candidate = full
    // Reopen the server-supplied normalized name; compare volume + 128-bit
    // file ID on both live handles before returning it to security consumers.
    const other = open(win32.toNamespacedPath(candidate), 0, 7, null, 3, 0x02000000, null)
    if (!valid(other)) return
    try {
      const first = Buffer.alloc(24)
      const second = Buffer.alloc(24)
      if (info(handle, 18, first, 24) && info(other, 18, second, 24) &&
          first.readBigUInt64LE() && first.subarray(8).some(byte => byte !== 0) && first.equals(second)) return candidate
    } finally {
      close(other)
    }
  }
  return path => {
    const handle = open(win32.toNamespacedPath(path), 0, 7, null, 3, 0x02000000, null)
    if (!valid(handle)) return
    try {
      return finalDos(handle, 0) ?? normalizedRemote(handle)
    } finally {
      close(handle)
    }
  }
}

export function installWindowsRealpath(api, resolveFinal) {
  function retry(input, options, error) {
    try {
      const value = input instanceof URL ? fileURLToPath(input) : Buffer.isBuffer(input) ? input.toString() : input
      if (['EPERM', 'EACCES', 'EBUSY', 'UNKNOWN'].includes(error?.code) && typeof value === 'string' &&
          (/^[a-z]:[\\/]/iu.test(value) || /^\\\\(?![?.]\\)[^\\/:]+\\[^\\/:]+(?:\\|$)/u.test(value)) && !/[\x00-\x1f:]/u.test(value.slice(2)) &&
          !value.split(/[\\/]/u).includes('..') && (!Buffer.isBuffer(input) || Buffer.from(value).equals(input))) {
        const canonical = resolveFinal(value)
        if (canonical) {
          const encoding = typeof options === 'string' ? options : options?.encoding
          if (!encoding || encoding === 'utf8') return canonical
          const bytes = Buffer.from(canonical)
          return encoding === 'buffer' ? bytes : bytes.toString(encoding)
        }
      }
    } catch (failure) {
      if (failure instanceof UnsupportedSmbNormalizedName) {
        throw Object.assign(new Error(error.message + ' — ' + failure.message, { cause: error }), {
          code: error.code, path: error.path, errno: error.errno, syscall: error.syscall
        })
      }
      // Preserve the original syscall, path and error code for unclassified failures.
    }
    throw error
  }
  const wrapSync = fn => function(input, options) {
    try { return fn(input, options) } catch (error) { return retry(input, options, error) }
  }
  const wrapCallback = fn => function(input, options, cb) {
    if (typeof options === 'function') { cb = options; options = undefined }
    if (typeof cb !== 'function') return fn(input, options, cb)
    return fn(input, options, (error, result) => {
      if (error) {
        try { result = retry(input, options, error) } catch (failure) { return cb(failure) }
      }
      return cb(null, result)
    })
  }
  const sync = api.realpathSync
  const callback = api.realpath
  api.realpathSync = Object.assign(wrapSync(sync), { native: wrapSync(sync.native) })
  api.realpath = Object.assign(wrapCallback(callback), { native: wrapCallback(callback.native) })
  const promise = api.promises.realpath.bind(api.promises)
  api.promises.realpath = (input, options) => promise(input, options).catch(error => retry(input, options, error))
}

export function installDesktopMappedRealpath(runtimeDir) {
  let resolveFinal
  installWindowsRealpath(fs, path => {
    resolveFinal ??= windowsFinalPath(createRequire(join(runtimeDir, 'package.json'))('koffi'))
    return resolveFinal(path)
  })
  syncBuiltinESMExports()
}
