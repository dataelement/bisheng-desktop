import fs from 'node:fs'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { join, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'

// Use the same normalized DOS name as native realpath. Permit other handles to
// remain open while querying metadata (FILE_SHARE_READ | WRITE | DELETE).
export function windowsFinalPath(koffi) {
  const kernel = koffi.load('kernel32.dll')
  const open = kernel.func('CreateFileW', 'void *', ['str16', 'uint32', 'uint32', 'void *', 'uint32', 'uint32', 'void *'])
  const finalName = kernel.func('GetFinalPathNameByHandleW', 'uint32', ['void *', 'void *', 'uint32', 'uint32'])
  const close = kernel.func('CloseHandle', 'int', ['void *'])
  return path => {
    const handle = open(win32.toNamespacedPath(path), 0, 7, null, 3, 0x02000000, null)
    if (!handle || handle === -1n || handle === 0xffffffffffffffffn) return
    try {
      const buffer = Buffer.alloc(65536)
      const length = finalName(handle, buffer, buffer.length / 2, 0)
      if (!length || length >= buffer.length / 2) return
      const name = buffer.toString('utf16le', 0, length * 2)
      if (name.startsWith('\\\\?\\UNC\\')) return '\\\\' + name.slice(8)
      if (name.startsWith('\\\\?\\') && /^[a-z]:\\/iu.test(name.slice(4))) return name.slice(4)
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
          /^[a-z]:[\\/]/iu.test(value) && !/[\x00-\x1f:]/u.test(value.slice(2)) &&
          !value.split(/[\\/]/u).includes('..') && (!Buffer.isBuffer(input) || Buffer.from(value).equals(input))) {
        const canonical = resolveFinal(value)
        if (canonical) {
          const encoding = typeof options === 'string' ? options : options?.encoding
          if (!encoding || encoding === 'utf8') return canonical
          const bytes = Buffer.from(canonical)
          return encoding === 'buffer' ? bytes : bytes.toString(encoding)
        }
      }
    } catch { /* Preserve the original syscall, path and error code. */ }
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
