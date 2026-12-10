const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')

const REQUIRED_FILES = ['usr/bin/bash.exe', 'usr/bin/msys-2.0.dll', 'usr/bin/ls.exe', 'ucrt64/bin/git.exe', 'etc/profile', 'LICENSE.txt']
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

/** Inventory the complete PortableGit tree, preserving its notices and DLL closure. */
function payloadFiles(root) {
  const stat = fs.lstatSync(root)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Git Bash payload must be a regular directory')
  const files = {}
  function visit(directory, prefix) {
    for (const name of fs.readdirSync(directory).sort()) {
      const relative = prefix + name
      const file = path.join(directory, name)
      const stat = fs.lstatSync(file)
      if (stat.isSymbolicLink()) throw new Error('Git Bash payload must not contain links: ' + relative)
      if (stat.isDirectory()) visit(file, relative + '/')
      else if (stat.isFile() && relative !== 'runtime.json') files[relative] = digest(fs.readFileSync(file))
      else if (!stat.isFile()) throw new Error('Unsupported Git Bash payload entry: ' + relative)
    }
  }
  visit(root, '')
  for (const name of REQUIRED_FILES) if (!files[name]) throw new Error('Git Bash payload is missing ' + name)
  return files
}

function verifyPayload(root, lock) {
  const metadata = JSON.parse(fs.readFileSync(path.join(root, 'runtime.json'), 'utf8'))
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata) ||
      metadata.schema !== 1 || metadata.version !== lock.version || metadata.archiveSha256 !== lock.sha256 ||
      metadata.platform !== lock.platform || metadata.arch !== lock.arch) throw new Error('Git Bash payload does not match its lock')
  if (JSON.stringify(metadata.files) !== JSON.stringify(payloadFiles(root))) throw new Error('Git Bash payload integrity mismatch')
  return metadata
}

module.exports = { REQUIRED_FILES, payloadFiles, verifyPayload }
