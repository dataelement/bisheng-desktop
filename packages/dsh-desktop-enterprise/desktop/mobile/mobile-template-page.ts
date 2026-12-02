import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

const require = createRequire(import.meta.url)

/** One phone catalogue page stays under the 768 KiB gateway frame. */
export const TEMPLATE_PAGE_BYTE_BUDGET = 600 * 1024

const TEMPLATE_FIELDS = ['id', 'name', 'title', 'displayName', 'revision', 'mode'] as const
const COVER_FIELDS = ['thumbnail', 'cover', 'coverImage', 'coverUrl', 'cover_image', 'cover_url'] as const
const COVER_LADDER = [
  { width: 192, quality: 70 },
  { width: 160, quality: 55 },
  { width: 128, quality: 40 },
  { width: 96, quality: 30 }
] as const
const LARGE_LADDER = [
  { width: 1280, quality: 75 },
  { width: 960, quality: 60 },
  { width: 720, quality: 45 },
  { width: 480, quality: 30 }
] as const

const shrunkCovers = new Map<string, string>()
const previewImages = new Map<string, string>()
let shrinkCount = 0

/** Clears process cover caches. Tests use this between cases. */
export function resetMobileTemplateCaches(): void {
  shrunkCovers.clear()
  previewImages.clear()
  shrinkCount = 0
}

/** How many times a cover was actually resized. A cache hit does not increment. */
export function mobileCoverShrinkCount(): number {
  return shrinkCount
}

/** A large preview already shrunk for this id and revision. Undefined sends the caller back to the host. */
export function cachedMobileTemplatePreview(kind: 'office' | 'ppt', id: unknown, revision: unknown): string | undefined {
  const key = previewCacheKey(kind, id, revision)
  if (key === undefined) return undefined
  return previewImages.get(key)
}

interface JpegEncoder {
  resize(options: { width: number; withoutEnlargement: boolean }): JpegEncoder
  jpeg(options: { quality: number }): JpegEncoder
  toBuffer(): Promise<Buffer>
}

type SharpFactory = (input: Buffer) => JpegEncoder

let sharpFactory: SharpFactory | undefined

function loadSharp(): SharpFactory | undefined {
  if (sharpFactory !== undefined) return sharpFactory
  try {
    const name = 'sharp'
    sharpFactory = require(name) as SharpFactory
  } catch {
    sharpFactory = undefined
  }
  return sharpFactory
}

export interface TemplatePageOptions {
  offset?: unknown
  limit?: unknown
  mode?: unknown
  kind: 'office' | 'ppt'
  /** Overrides the installed PPT reference directory. Tests pass a temp root. */
  pptReferenceRoot?: string
}

/**
 * One page of template rows for the phone sheet.
 * A cover is the catalogue thumbnail, otherwise the first preview image.
 * Each cover is resized so the page fits the gateway frame.
 */
export async function projectMobileTemplatePage(
  value: unknown,
  options: TemplatePageOptions
): Promise<{ templates: Record<string, unknown>[]; hasMore: boolean }> {
  const filtered = filteredTemplates(value, options)
  const offset = pageOffset(options.offset)
  const limit = pageLimit(options.limit)
  const page = filtered.slice(offset, offset + limit)
  const hasMore = offset + page.length < filtered.length
  const sources = await Promise.all(page.map((item) => coverBytes(item, options)))
  let rendered = { templates: [] as Record<string, unknown>[], hasMore }
  for (const step of COVER_LADDER) {
    rendered = await renderPage(page, sources, step.width, step.quality, hasMore)
    if (Buffer.byteLength(JSON.stringify(rendered), 'utf8') < TEMPLATE_PAGE_BYTE_BUDGET) return rendered
  }
  return rendered
}

/**
 * One large preview for a tapped cover.
 * The list page stays small; this image is a separate response under the same byte budget.
 */
export async function projectMobileTemplatePreview(
  input: { image?: string, item?: Record<string, unknown> },
  options: Pick<TemplatePageOptions, 'kind' | 'pptReferenceRoot'> = { kind: 'office' }
): Promise<{ image?: string }> {
  const item = input.item ?? {}
  let bytes = decodeDataUrl(input.image) ?? decodeDataUrl(templateCoverSource(item))
  if (bytes === undefined && options.kind === 'ppt') {
    const file = builtInCoverFile(options.pptReferenceRoot ?? defaultPptReferenceRoot(), item)
    if (file !== undefined) {
      try {
        bytes = await readFile(file)
      } catch {
        bytes = undefined
      }
    }
  }
  if (bytes === undefined) return {}
  const remembered = cachedMobileTemplatePreview(options.kind, item.id, item.revision)
  if (remembered !== undefined) return { image: remembered }
  for (const step of LARGE_LADDER) {
    const image = await cachedShrink(item, bytes, step.width, step.quality)
    if (image !== undefined && Buffer.byteLength(JSON.stringify({ image }), 'utf8') < TEMPLATE_PAGE_BYTE_BUDGET) {
      const key = previewCacheKey(options.kind, item.id, item.revision)
      if (key !== undefined) previewImages.set(key, image)
      return { image }
    }
  }
  return {}
}

/** Cover string on a catalogue row. Empty and non-strings are skipped. */
export function templateCoverSource(item: Record<string, unknown>): string | undefined {
  for (const field of COVER_FIELDS) {
    const value = text(item[field])
    if (value !== undefined) return value
  }
  const previews = item.previewImages ?? item.preview_images
  if (!Array.isArray(previews)) return undefined
  for (const entry of previews) {
    const value = text(entry)
    if (value !== undefined) return value
  }
  return undefined
}

function filteredTemplates(value: unknown, options: TemplatePageOptions): Record<string, unknown>[] {
  const body = record(value)
  const raw = Array.isArray(body?.templates) ? body.templates : Array.isArray(body?.items) ? body.items : []
  const mode = options.kind === 'office' && (options.mode === 'word' || options.mode === 'excel') ? options.mode : undefined
  const templates: Record<string, unknown>[] = []
  for (const item of raw) {
    const row = record(item)
    if (row === undefined) continue
    if (mode !== undefined && text(row.mode) !== mode) continue
    templates.push(row)
  }
  // The PPT catalogue lists built-ins first. The desktop "全部" view draws personal rows, newest first, before those built-ins.
  if (options.kind !== 'ppt') return templates
  return personalTemplatesFirst(templates)
}

function personalTemplatesFirst(templates: Record<string, unknown>[]): Record<string, unknown>[] {
  const personal: Record<string, unknown>[] = []
  const rest: Record<string, unknown>[] = []
  for (const item of templates) {
    if (text(item.origin) === 'personal') personal.push(item)
    else rest.push(item)
  }
  personal.sort((left, right) => createdStamp(right).localeCompare(createdStamp(left)))
  return [...personal, ...rest]
}

function previewCacheKey(kind: 'office' | 'ppt', id: unknown, revision: unknown): string | undefined {
  const templateId = text(id)
  if (templateId === undefined) return undefined
  const rev = typeof revision === 'string' || typeof revision === 'number' ? String(revision) : ''
  return `${kind}\0${templateId}\0${rev}`
}

function createdStamp(item: Record<string, unknown>): string {
  return text(item.createdAt) ?? text(item.created_at) ?? ''
}

async function coverBytes(item: Record<string, unknown>, options: TemplatePageOptions): Promise<Buffer | undefined> {
  const direct = decodeDataUrl(templateCoverSource(item))
  if (direct !== undefined) return direct
  if (options.kind === 'ppt') {
    const file = builtInCoverFile(options.pptReferenceRoot ?? defaultPptReferenceRoot(), item)
    if (file !== undefined) {
      try {
        return await readFile(file)
      } catch {
        return undefined
      }
    }
  }
  return undefined
}

async function renderPage(
  items: Record<string, unknown>[],
  sources: Array<Buffer | undefined>,
  width: number,
  quality: number,
  hasMore: boolean
): Promise<{ templates: Record<string, unknown>[]; hasMore: boolean }> {
  const templates: Record<string, unknown>[] = []
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (item === undefined) continue
    const projected: Record<string, unknown> = {}
    for (const field of TEMPLATE_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(item, field)) projected[field] = item[field]
    }
    const bytes = sources[index]
    const cover = bytes === undefined ? undefined : await cachedShrink(item, bytes, width, quality)
    if (cover !== undefined) projected.cover = cover
    templates.push(projected)
  }
  return { templates, hasMore }
}

async function cachedShrink(
  item: Record<string, unknown>,
  bytes: Buffer,
  width: number,
  quality: number
): Promise<string | undefined> {
  const key = coverCacheKey(item, width, quality)
  const cached = key === undefined ? undefined : shrunkCovers.get(key)
  if (cached !== undefined) return cached
  const cover = await shrinkCover(bytes, width, quality)
  if (key !== undefined && cover !== undefined) shrunkCovers.set(key, cover)
  return cover
}

function coverCacheKey(item: Record<string, unknown>, width: number, quality: number): string | undefined {
  const id = text(item.id)
  if (id === undefined) return undefined
  const revision = item.revision
  const rev = typeof revision === 'string' || typeof revision === 'number' ? String(revision) : ''
  return `${id}\0${rev}\0${width}\0${quality}`
}

async function shrinkCover(bytes: Buffer, width: number, quality: number): Promise<string | undefined> {
  const sharp = loadSharp()
  if (sharp === undefined) return undefined
  shrinkCount += 1
  try {
    const output = await sharp(bytes).resize({ width, withoutEnlargement: true }).jpeg({ quality }).toBuffer()
    if (output.length === 0) return undefined
    return `data:image/jpeg;base64,${output.toString('base64')}`
  } catch {
    return undefined
  }
}

function builtInCoverFile(root: string | undefined, item: Record<string, unknown>): string | undefined {
  if (root === undefined) return undefined
  const directory = item.referenceDirectory
  const slides = item.previewSlides
  const slide = Array.isArray(slides) ? slides[0] : undefined
  if (
    typeof directory !== 'string' ||
    !/^[a-z0-9][a-z0-9/_-]{0,160}$/.test(directory) ||
    directory.split('/').includes('..') ||
    typeof slide !== 'number' ||
    !Number.isInteger(slide) ||
    slide < 1 ||
    slide > 99
  ) {
    return undefined
  }
  const file = path.resolve(root, directory, 'pages', `${String(slide).padStart(2, '0')}.jpg`)
  const base = path.resolve(root) + path.sep
  if (!file.startsWith(base)) return undefined
  return file
}

function defaultPptReferenceRoot(): string | undefined {
  try {
    const name = 'dsh-ppt'
    return path.resolve(path.dirname(require.resolve(name)), '../skills/dsh-ppt/references')
  } catch {
    return undefined
  }
}

function decodeDataUrl(value: string | undefined): Buffer | undefined {
  if (value === undefined) return undefined
  const match = /^data:image\/(?:png|jpeg|jpg|webp);base64,([a-z0-9+/=\s]+)$/i.exec(value.trim())
  const payload = match?.[1]
  if (payload === undefined) return undefined
  const bytes = Buffer.from(payload.replace(/\s/g, ''), 'base64')
  return bytes.length === 0 ? undefined : bytes
}

function pageOffset(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 10000 ? value : 0
}

function pageLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return 10
  return Math.min(10, value)
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length === 0 ? undefined : trimmed
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}
