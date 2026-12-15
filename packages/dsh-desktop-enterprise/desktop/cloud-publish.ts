/**
 * Cloud workbench publishing (F009 C1, plan v1.4 §4.8 items 6–7, §4.9.5).
 *
 * Everything the confirmation card shows is read from the project here, in the
 * main process; the Agent's arguments only name the project and a release note.
 * The progress file `.bisheng/desktop-publish.json` is written by the Desktop and
 * read by external tools.
 */
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { c as createTar } from 'tar'
import ignore from 'ignore'
import { parse as parseYaml } from 'yaml'

export const CLOUD_PACKAGE_LIMIT = 64 * 1024 * 1024
export const PROGRESS_DIRECTORY = '.bisheng'
export const PROGRESS_FILE = 'desktop-publish.json'
export const CLOUD_MENU_KEY = 'plugin_workbench_cloud'

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const RELATIVE_DIRECTORY = /^[A-Za-z0-9_.-]+$/u
const HEX_ID = /^[a-f0-9]{32}$/u
/** Never packaged: credentials, dependencies, local data and the Desktop's own records. */
export const PRIVATE_ENTRY = /^(?:\.git|node_modules|\.venv|venv|\.npmrc|\.pypirc|\.netrc|\.DS_Store|\.ssh|\.aws|\.azure|\.cache|\.env(?:\..*)?|\.bisheng|\.local|\.dsh|__pycache__|data|sessions?|logs?)$|\.(?:pem|key|p12|pfx|(?:db|sqlite3?)(?:-(?:wal|shm|journal))?)$/iu

export class CloudPublishError extends Error {
  constructor(message: string, readonly code: string, readonly status = 400) {
    super(message)
    this.name = 'CloudPublishError'
  }
}

export interface CloudProjectSummary {
  path: string
  manifest: { name: string; slug: string | null; kind: 'workbench'; package: string; service: string; runtime: string; port: number | null }
  packageName: string | null
  packageVersion: string | null
  serviceFiles: number
  serviceBytes: number
  /** Tables declared in the manifest; the server decides whether a change is destructive. */
  tables: string[]
  /** Raw `capabilities` block, forwarded verbatim when a development credential is requested (F006). */
  capabilities: Record<string, unknown> | null
  /** `delivery.startup.command` when the manifest pins one (deploy-hosting §启动命令). */
  startupCommand?: string[]
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

async function directoryInside(root: string, name: string, label: string): Promise<string> {
  if (!RELATIVE_DIRECTORY.test(name)) throw new CloudPublishError(`Invalid ${label} directory "${name}" in bisheng-app.yaml.`, 'invalid_manifest')
  const candidate = join(root, name)
  let resolved: string
  try { resolved = await realpath(candidate) } catch { throw new CloudPublishError(`The ${label} directory "${name}" does not exist.`, 'invalid_project') }
  const inside = relative(root, resolved)
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) throw new CloudPublishError(`The ${label} directory must stay inside the project.`, 'invalid_project')
  if (!(await lstat(resolved)).isDirectory()) throw new CloudPublishError(`The ${label} entry "${name}" is not a directory.`, 'invalid_project')
  return resolved
}

async function countFiles(directory: string, root: string): Promise<{ files: number; bytes: number }> {
  let files = 0
  let bytes = 0
  const walk = async (current: string): Promise<void> => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (PRIVATE_ENTRY.test(entry.name) || entry.isSymbolicLink()) continue
      const path = join(current, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile()) { files += 1; bytes += (await stat(path)).size }
      if (files > 20000) throw new CloudPublishError('The cloud service directory has too many files.', 'too_large', 413)
    }
  }
  if (!relative(root, directory).startsWith('..')) await walk(directory)
  return { files, bytes }
}

/** Read what the confirmation card shows. Refuses anything that is not a cloud workbench project. */
export async function inspectCloudProject(input: unknown): Promise<CloudProjectSummary> {
  if (typeof input !== 'string' || !isAbsolute(input) || input.includes('\0')) throw new CloudPublishError('An absolute project path is required.', 'invalid_path')
  let root: string
  try { root = await realpath(input) } catch { throw new CloudPublishError('The project directory does not exist.', 'invalid_path') }
  if (!(await lstat(root)).isDirectory()) throw new CloudPublishError('The project path is not a directory.', 'invalid_path')
  let text: string | undefined
  for (const name of ['bisheng-app.yaml', 'bisheng-app.yml']) {
    try { text = await readFile(join(root, name), 'utf8'); break } catch (error) { if ((error as { code?: string }).code !== 'ENOENT') throw error }
  }
  if (text === undefined) throw new CloudPublishError('bisheng-app.yaml was not found in the project.', 'missing_manifest')
  if (Buffer.byteLength(text) > 256 * 1024) throw new CloudPublishError('bisheng-app.yaml is too large.', 'invalid_manifest')
  let parsed: unknown
  try { parsed = parseYaml(text) } catch { throw new CloudPublishError('bisheng-app.yaml is not valid YAML.', 'invalid_manifest') }
  const manifest = record(parsed)
  if (manifest.kind !== 'workbench') throw new CloudPublishError('bisheng-app.yaml must declare kind: workbench.', 'not_workbench')
  if (typeof manifest.name !== 'string' || !manifest.name.trim() || manifest.name.length > 64) throw new CloudPublishError('bisheng-app.yaml needs a name (1–64 characters).', 'invalid_manifest')
  const slug = manifest.slug === undefined || manifest.slug === null ? null : manifest.slug
  if (slug !== null && (typeof slug !== 'string' || !SLUG.test(slug) || slug.length > 64)) throw new CloudPublishError('slug must use lowercase letters, digits and hyphens.', 'invalid_manifest')
  if (typeof manifest.runtime !== 'string' || !manifest.runtime.trim()) throw new CloudPublishError('bisheng-app.yaml needs a runtime.', 'invalid_manifest')
  const port = typeof manifest.port === 'number' && Number.isInteger(manifest.port) && manifest.port >= 1 && manifest.port <= 65535 ? manifest.port : null
  const workbench = record(manifest.workbench)
  const packageDirectory = workbench.package === undefined ? 'workbench' : workbench.package
  const serviceDirectory = workbench.service === undefined ? 'service' : workbench.service
  if (typeof packageDirectory !== 'string' || typeof serviceDirectory !== 'string') throw new CloudPublishError('workbench.package and workbench.service must be directory names.', 'invalid_manifest')
  const packagePath = await directoryInside(root, packageDirectory, 'workbench package')
  const servicePath = await directoryInside(root, serviceDirectory, 'cloud service')
  if (packagePath === servicePath) throw new CloudPublishError('workbench.package and workbench.service must be different directories.', 'invalid_manifest')
  let packageName: string | null = null
  let packageVersion: string | null = null
  try {
    const pkg = record(JSON.parse(await readFile(join(packagePath, 'package.json'), 'utf8')))
    packageName = typeof pkg.name === 'string' ? pkg.name : null
    packageVersion = typeof pkg.version === 'string' ? pkg.version : null
  } catch (error) {
    if ((error as { code?: string }).code !== 'ENOENT') throw new CloudPublishError('The workbench package.json could not be read.', 'invalid_project')
    throw new CloudPublishError('The workbench package has no package.json.', 'invalid_project')
  }
  const service = await countFiles(servicePath, root)
  if (service.files === 0) throw new CloudPublishError('The cloud service directory is empty.', 'invalid_project')
  const tables = (Array.isArray(record(manifest.database).tables) ? record(manifest.database).tables as unknown[] : [])
    .map(table => record(table).name).filter((name): name is string => typeof name === 'string')
  const capabilities = manifest.capabilities && typeof manifest.capabilities === 'object' && !Array.isArray(manifest.capabilities) ? manifest.capabilities as Record<string, unknown> : null
  const startup = record(record(manifest.delivery).startup).command
  const startupCommand = Array.isArray(startup) && startup.length && startup.every(part => typeof part === 'string') ? startup as string[] : undefined
  return {
    path: root,
    manifest: { name: manifest.name.trim(), slug, kind: 'workbench', package: packageDirectory, service: serviceDirectory, runtime: manifest.runtime, port },
    packageName, packageVersion, serviceFiles: service.files, serviceBytes: service.bytes, tables, capabilities,
    ...(startupCommand ? { startupCommand } : {})
  }
}

/** Match the CLI's gitignore syntax; the mandatory exclusions above cannot be negated. */
async function projectExclusions(root: string) {
  const rules = ignore()
  const file = join(root, '.bishengignore')
  try {
    const info = await lstat(file)
    if (!info.isFile() || info.isSymbolicLink() || info.size > 128 * 1024) throw new CloudPublishError('Invalid .bishengignore file.', 'invalid_project')
    rules.add(await readFile(file, 'utf8'))
  } catch (error) {
    if ((error as { code?: string }).code !== 'ENOENT') throw error
  }
  return rules
}

/** Pack the project (manifest + workbench/ + service/, minus exclusions) into a gzip tarball. */
export async function packCloudProject(project: CloudProjectSummary, archive: string): Promise<{ bytes: Buffer; digest: string; entries: string[] }> {
  const exclusions = await projectExclusions(project.path)
  const entries = (await readdir(project.path)).filter(name => name !== '.bishengignore' && !PRIVATE_ENTRY.test(name) && !exclusions.ignores(name) && !exclusions.ignores(`${name}/`)).sort()
  if (!entries.length) throw new CloudPublishError('The project has nothing to publish.', 'invalid_project')
  await createTar({ file: archive, cwd: project.path, gzip: true, portable: true, strict: true,
    filter: (name, entry) => {
      const symlink = 'isSymbolicLink' in entry ? (entry as { isSymbolicLink(): boolean }).isSymbolicLink() : (entry as { type?: string }).type === 'SymbolicLink'
      if (symlink || name.split('/').some(part => PRIVATE_ENTRY.test(part))) return false
      const relativeName = name.replace(/^\.\//u, '').replace(/\/$/u, '')
      if (!relativeName || relativeName === '.') return true
      const directory = 'isDirectory' in entry ? (entry as { isDirectory(): boolean }).isDirectory() : (entry as { type?: string }).type === 'Directory'
      return !exclusions.ignores(relativeName + (directory ? '/' : ''))
    } }, entries)
  const bytes = await readFile(archive)
  if (bytes.length > CLOUD_PACKAGE_LIMIT) throw new CloudPublishError('The package exceeds the 64 MiB limit.', 'too_large', 413)
  return { bytes, digest: createHash('sha256').update(bytes).digest('hex'), entries }
}

export type PublishState = 'submitted' | 'checking' | 'waiting_approval' | 'online' | 'rejected' | 'failed' | 'cancelled' | 'need_permission' | 'version_conflict'
export type ApplyState = 'pending' | 'approved' | 'rejected' | 'not_allowed' | 'cancelled' | 'already_granted' | 'already_pending'

export interface PublishProgress {
  action: 'publish' | 'try' | 'apply'
  state: string
  stage: string | null
  approvers: string[]
  server: string | null
  slug: string | null
  packageVersion: string | null
  packageName?: string | null
  /** Menu-access approval instance for an `apply` record. */
  instanceId?: number | null
  appId?: string
  deploymentId?: string
  versionId?: string
  /** The online version this project's content is based on (sent as `base_version_id`); absent until one of its releases went online. */
  baseVersionId?: string
  /** The online version shown by the last version_conflict: the only one a later "publish on top of the online version" may use. */
  conflictVersionId?: string
  application: string | null
  rejectReason: string | null
  failure: unknown
  localUrl?: string
  logs?: string
  updatedAt: string
}

/**
 * The project's identity on the platform — which application it is (`appId`), which online version its
 * content is based on (`baseVersionId`), its own last submitted version (`versionId`) and the online version a conflict
 * showed (`conflictVersionId`, the only one a later rebase may build on) — outlives any single action: a trial, an application, a cancelled
 * or failed publish write their own record but keep these two from the previous one, unless the writer
 * sets them explicitly (even to `undefined`, to forget a deleted application).
 */
export async function writePublishProgress(projectPath: string, progress: PublishProgress): Promise<void> {
  const carried = ['appId', 'baseVersionId', 'versionId', 'conflictVersionId'] as const
  const previous = carried.some(key => !(key in progress)) ? await readPublishProgress(projectPath) : null
  // Only within the same server: another server knows nothing of this application.
  if (previous && previous.server === progress.server) {
    const kept: Partial<PublishProgress> = {}
    for (const key of carried) if (!(key in progress) && typeof previous[key] === 'string') kept[key] = previous[key] as string
    progress = { ...progress, ...kept }
  }
  const directory = join(projectPath, PROGRESS_DIRECTORY)
  await mkdir(directory, { recursive: true })
  const target = join(directory, PROGRESS_FILE)
  const temporary = join(directory, `.${PROGRESS_FILE}.${randomUUID()}.tmp`)
  try {
    await writeFile(temporary, `${JSON.stringify(progress, null, 2)}\n`, { flag: 'wx' })
    await rename(temporary, target)
  } finally { await rm(temporary, { force: true }) }
}

export async function readPublishProgress(projectPath: string): Promise<PublishProgress | null> {
  try {
    const text = await readFile(join(projectPath, PROGRESS_DIRECTORY, PROGRESS_FILE), 'utf8')
    if (Buffer.byteLength(text) > 64 * 1024) return null
    const parsed = record(JSON.parse(text))
    return typeof parsed.action === 'string' && typeof parsed.state === 'string' ? parsed as unknown as PublishProgress : null
  } catch { return null }
}

/** Map one deployment status answer (`/dsh/apps/{app}/deployments/{id}`) to the progress file's state. */
export function publishStateOf(status: Record<string, unknown>): Pick<PublishProgress, 'state' | 'stage' | 'approvers' | 'rejectReason' | 'failure'> {
  const approval = record(status.approval)
  const approvers = Array.isArray(approval.approver_names) ? approval.approver_names.filter((name): name is string => typeof name === 'string') : []
  const rejectReason = typeof approval.reject_reason === 'string' ? approval.reject_reason : null
  const stage = typeof status.stage === 'string' ? status.stage : null
  let state: PublishState = 'checking'
  if (status.status === 'waiting_approval' || (status.status === 'running' && stage === 'approval_created')) state = 'waiting_approval'
  else if (status.status === 'succeeded' && stage === 'online') state = 'online'
  else if (status.status === 'failed') state = approval.status === 'rejected' || approval.status === 'withdrawn' ? 'rejected' : 'failed'
  else if (status.status === 'running' && stage === 'received') state = 'submitted'
  return { state, stage, approvers, rejectReason, failure: status.failure ?? null }
}

export function validDeploymentIdentity(value: unknown): value is string {
  return typeof value === 'string' && HEX_ID.test(value)
}

/** Keep the temporary archive outside the project so it is never packaged or left behind. */
export function temporaryArchivePath(root: string): string {
  return join(root, `cloud-publish-${randomUUID()}.tar.gz`)
}

export { sep as pathSeparator }
