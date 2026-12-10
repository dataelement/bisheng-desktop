import { lstat, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp'])
const MAX_SOURCE_BYTES = 20 * 1024 * 1024
const MAX_DATA_URL_CHARS = 600 * 1024

const SHRINK_STEPS = [
  { width: 1280, quality: 75 },
  { width: 960, quality: 60 },
  { width: 720, quality: 45 },
  { width: 480, quality: 30 }
] as const

/**
 * Workspace directory that owns [sessionId].
 *
 * `session/list` does not include this directory. A row without a path, or a
 * session that is not listed, cannot be read from disk.
 */
export function workspaceDirectoryForSession(snapshot: unknown, sessionId: string): string | undefined {
  if (typeof snapshot !== 'object' || snapshot === null || Array.isArray(snapshot)) return undefined
  const items = (snapshot as { items?: unknown }).items
  if (!Array.isArray(items)) return undefined
  for (const item of items) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const row = item as { path?: unknown; sessionIds?: unknown }
    if (typeof row.path !== 'string' || row.path.length === 0) continue
    if (!Array.isArray(row.sessionIds) || !row.sessionIds.includes(sessionId)) continue
    return row.path
  }
  return undefined
}

/** Relative image path, or undefined when it leaves the workspace or is not an image. */
export function relativeImagePath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > 1024) return undefined
  if (trimmed.includes('\0') || trimmed.includes(':')) return undefined
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || trimmed.startsWith('~')) return undefined
  const parts = trimmed.split(/[/\\]+/)
  if (parts.some((part) => part.length === 0 || part === '.' || part === '..')) return undefined
  const name = parts[parts.length - 1]
  if (name === undefined) return undefined
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return undefined
  const extension = name.slice(dot + 1).toLowerCase()
  if (!IMAGE_EXTENSIONS.has(extension)) return undefined
  return parts.join('/')
}

/**
 * One jpeg data URL for a file inside [root].
 *
 * `..` and a symlink that resolves outside [root] are refused before the bytes
 * are encoded. The result stays small enough for one gateway frame.
 */
export async function readWorkspaceImage(root: string, requested: string): Promise<string> {
  const relative = relativeImagePath(requested)
  if (relative === undefined) throw new Error('Image path is not in the session workspace.')
  const directory = await realpath(root)
  const rootStat = await lstat(directory)
  if (!rootStat.isDirectory()) throw new Error('Image path is not in the session workspace.')
  const target = path.join(directory, ...relative.split('/'))
  const resolved = await realpath(target)
  const prefix = directory.endsWith(path.sep) ? directory : directory + path.sep
  if (!resolved.startsWith(prefix)) throw new Error('Image path is not in the session workspace.')
  const stat = await lstat(resolved)
  if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_SOURCE_BYTES) {
    throw new Error('Image path is not in the session workspace.')
  }
  return shrinkSessionImage(await readFile(resolved))
}

/** One jpeg data URL small enough for a phone frame. Animated input keeps its first frame. */
export async function shrinkSessionImage(bytes: Buffer): Promise<string> {
  const sharp = (await import('sharp')).default
  for (const step of SHRINK_STEPS) {
    const jpeg = await sharp(bytes, {
      limitInputPixels: 64_000_000,
      animated: false,
      failOn: 'none'
    })
      .rotate()
      .resize({ width: step.width, height: step.width, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: step.quality })
      .toBuffer()
    const url = `data:image/jpeg;base64,${jpeg.toString('base64')}`
    if (url.length <= MAX_DATA_URL_CHARS) return url
  }
  throw new Error('Image preview is too large.')
}
