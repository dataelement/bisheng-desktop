// Real SMB identity with traverse-only parent and writable child, provisioned on an ephemeral Windows runner.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { installDesktopMappedRealpath, installWindowsRealpath, windowsFinalPath } from '../../build/bisheng-windows-realpath.mjs'
import { windowsWorkspaceFiles } from '../../packages/dsh-desktop-enterprise/windows-workspace-files.js'
import { workspaceDirectory } from '../../packages/ppt-runtime/core/lib/workspace-directory.js'
import { fillNativePptx, inspectNativePptx } from '../../packages/ppt-runtime/core/lib/native-pptx.js'

const [parent, share] = process.argv.slice(2)
const root = path.join(parent, 'workspace')
const outside = path.join(parent, 'sibling')
assert.throws(() => fs.readdirSync(parent), e => ['EPERM', 'EACCES'].includes(e.code))
fs.writeFileSync(path.join(root, 'permission-probe'), 'allowed', { flag: 'wx' })
fs.unlinkSync(path.join(root, 'permission-probe'))
console.log('SMB: traverse-only parent refuses enumeration; workspace allows create/delete')
try {
  console.log('Native realpath before Host startup:', fs.realpathSync.native(root))
} catch (e) {
  console.log('Native realpath before Host startup:', e.code)
  assert.ok(['EACCES', 'EPERM', 'UNKNOWN', 'EBUSY'].includes(e.code))
}

installDesktopMappedRealpath(process.cwd())
const execution = { agent: { session: { header: { cwd: root } } }, signal: new AbortController().signal }
let cwd = root
const ctx = { sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: root }) },
  workingDirectory: { ensure: async () => cwd } }
const directory = await workspaceDirectory(ctx, execution)
assert.equal(fs.statSync(directory, { bigint: true }).ino, fs.statSync(root, { bigint: true }).ino)
const template = fs.readFileSync(new URL('../../packages/ppt-runtime/core/native-templates/nordic-operating-report.pptx', import.meta.url))
const slots = inspectNativePptx(template).pages[0].slots.filter(slot => slot.action === 'replace-content')
const replacements = slots.map(slot => ({ element_id: slot.elementId, text: 'OK' }))
const result = fillNativePptx(template, { title: 'SMB', pages: [{ source_slide: 1, replacements }] })
const files = windowsWorkspaceFiles(ctx.sandboxPolicy)
files.createDirectory(execution, 'handle-project')
files.writeNewFile(execution, 'handle-project/slides.pptx', result.bytes)
files.replaceFile(execution, 'handle-project/slides.pptx', result.bytes)
files.publishDirectory(execution, 'handle-project', 'handle-output')
const reopened = files.readFile(execution, 'handle-output/slides.pptx', result.bytes.length)
assert.deepEqual(reopened, result.bytes)
assert.equal(inspectNativePptx(reopened).pages.length, 1)
assert.throws(() => files.writeNewFile(execution, 'outside-link/escape', Buffer.from('rejected')))
assert.ok(!fs.existsSync(path.join(outside, 'escape')))
console.log('SMB directory handles published and reopened PPT bytes and rejected the outward junction')
const output = path.join(directory, 'acceptance.pptx')
fs.writeFileSync(output, result.bytes, { flag: 'wx' })
const pages = inspectNativePptx(fs.readFileSync(output)).pages
assert.equal(pages.length, 1)
assert.ok(pages[0].slots.some(slot => slot.text === 'OK'))
console.log('PPT native engine generated and reopened a one-slide PPTX in the SMB workspace')
for (cwd of [outside, path.join(root, 'outside-link')]) {
  await assert.rejects(workspaceDirectory(ctx, execution))
}
assert.ok(!fs.existsSync(path.join(outside, 'acceptance.pptx')))
console.log('PPT policy rejected both the accessible sibling and the outward junction')

// Exercise the new backend even when a recent redirector already supports the first query.
// Only suppress the legacy normalized-name API. All opens, SMB queries and file IDs are real.
const koffi = createRequire(import.meta.url)('koffi')
const forced = windowsFinalPath({ load: library => {
  const dll = koffi.load(library)
  return { func(name, ...signature) {
    const fn = dll.func(name, ...signature)
    return (...args) => {
      if (name === 'GetFinalPathNameByHandleW' && args[3] === 0) return 0
      const rc = fn(...args)
      if (name === 'NtQueryInformationFile') {
        const size = args[2].readUInt32LE()
        console.log('SMB normalized name:', rc, String(args[1].readBigUInt64LE(8)), args[2].toString('utf16le', 4, 4 + size))
      }
      if (name === 'GetFinalPathNameByHandleW') console.log('SMB authority:', rc, args[1].toString('utf16le', 0, 2 * rc))
      if (name === 'GetFileInformationByHandleEx') console.log('SMB identity:', rc, args[2].toString('hex'))
      return rc
    }
  } }
} })
for (const leaf of ['workspace', 'workspace\\acceptance.pptx']) {
  const expected = path.join(share, 'private', leaf)
  const actual = forced(path.join(parent, leaf))
  assert.equal(actual?.toLowerCase(), expected.toLowerCase())
}
console.log('SMB server-normalized path recovered for the mapped directory and generated file')

// Reproduce the reported first-stage EPERM for network paths, retaining all real
// SMB permissions, final-handle queries, plugin policy checks, reads and writes.
const original = fs.promises.realpath.bind(fs.promises)
fs.promises.realpath = async (input, options) => {
  if (typeof input === 'string' && (input.toLowerCase().startsWith(parent.toLowerCase()) ||
      input.toLowerCase().startsWith(share.toLowerCase()))) {
    throw Object.assign(new Error('fixture: native realpath denied'), { code: 'EPERM' })
  }
  return original(input, options)
}
let recovered = 0
installWindowsRealpath(fs, input => {
  const canonical = forced(input)
  if (canonical) recovered++
  return canonical
})
syncBuiltinESMExports()
cwd = root
const { preparePptProject } = await import('./test-smb-ppt-master.mjs')
await preparePptProject(ctx, execution, result.bytes)
assert.ok(recovered >= 2)
for (cwd of [outside, path.join(root, 'outside-link')]) {
  await assert.rejects(workspaceDirectory(ctx, execution))
}
console.log('Global fallback used by PPT Master; outside sibling and junction rejected under fallback')

// Reproduce the legacy share rejecting both normalized name queries. Only
// the root realpath failure is injected; all project and output IO uses SMB.
cwd = root
const workingRealpath = fs.promises.realpath.bind(fs.promises)
fs.promises.realpath = async (input, options) => {
  if (input === root) throw Object.assign(new Error('legacy SMB normalized name unavailable'), { code: 'EPERM', syscall: 'realpath', path: root })
  return workingRealpath(input, options)
}
syncBuiltinESMExports()
await preparePptProject({ ...ctx, get: name => name === 'windowsWorkspaceFiles' ? files : undefined }, execution, result.bytes, true)
