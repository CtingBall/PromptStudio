import { CATEGORIES, type Category } from '../src/lib/types.ts'

export interface PublicGroup {
  name: string
  tags: { en: string; weight: number; section?: string }[]
  negative: string
}
export interface GenerationParams {
  model?: string
  sampler?: string
  steps?: number
  cfg?: number
  width?: number
  height?: number
  seed?: string
}
export interface Post extends PublicGroup {
  nickname: string
  category: Category
  preview?: string
  partImages?: (string | null)[]
  extras?: string[]
  params?: GenerationParams
  firstName?: string
  bundle?: PublicGroup[]
}
export interface Entry extends Post { number: number; created: string }
export interface Feed { items: Entry[]; more: boolean }
export const pageSize = 10
export const maxBytes = 48000
// Leave room for the JSON fence within GitHub's 65,536-character Issue body.
export const maxWithPreview = 64000
export const maxSide = 1280
export const previewPrefix = 'data:image/webp;base64,'
export const previewBytes = 48000
export const mediaBytes = 192000
export const mediaSide = 2048
export const mediaPath = /^\/media\/[a-f0-9]{32}\/(?:[0-9]|[1-4][0-9]|50)\.webp$/
export const legacySide = 640
export const legacyBytes = 30000

// For already validated frames only. Decode just the header for old clients.
export function needsHD(image: string) {
  if (image.length > previewPrefix.length + legacyBytes / 3 * 4) return true
  const header = atob(image.slice(previewPrefix.length, previewPrefix.length + 40))
  const dimension = (i: number) => header.charCodeAt(i) + 256 * header.charCodeAt(i + 1)
  return dimension(26) > legacySide || dimension(28) > legacySide
}

// Only allow a simple, opaque lossy WebP with one displayed VP8 keyframe.
// Reject extended containers (metadata, animation, alpha), extra chunks and padding data.
export function validatePreview(value: unknown): string {
  return validateFrame(value, previewBytes, maxSide)
}
type Limits = { maxBytes: number, maxSide: number }
export function validateMedia(value: unknown, limits?: Limits): string {
  return validateFrame(value, limits?.maxBytes ?? mediaBytes, limits?.maxSide ?? mediaSide)
}
function validateFrame(value: unknown, previewBytes: number, maxSide: number): string {
  const invalid = () => Error(`返图必须是经压缩的单张 WebP（最长边 ${maxSide} 像素，最多 ${previewBytes / 1000} KB）`)
  if (typeof value !== 'string' || !value.startsWith(previewPrefix) || value.length > previewPrefix.length + Math.ceil(previewBytes / 3) * 4) throw invalid()
  const encoded = value.slice(previewPrefix.length)
  let raw: string
  try { raw = atob(encoded) } catch { throw invalid() }
  if (raw.length < 32 || raw.length > previewBytes || btoa(raw) !== encoded || !raw.startsWith('RIFF') || raw.slice(8, 16) !== 'WEBPVP8 ') throw invalid()
  const view = new DataView(Uint8Array.from(raw.slice(0,30), c => c.charCodeAt(0)).buffer)
  const size = view.getUint32(16, true)
  const firstPartition = (view.getUint32(20, true) & 0xffffff) >>> 5
  const w = view.getUint16(26, true), h = view.getUint16(28, true)
  if (view.getUint32(4, true) !== raw.length - 8 || size + 20 + (size & 1) !== raw.length ||
      ((size & 1) && raw.charCodeAt(raw.length - 1) !== 0) || (view.getUint8(20) & 0x19) !== 0x10 ||
      !firstPartition || firstPartition + 10 >= size || raw.slice(23, 26) !== '\x9d\x01\x2a' ||
      !w || !h || w > maxSide || h > maxSide) throw invalid()
  return value
}

function record(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('无效的社区数据')
  return v as Record<string, unknown>
}

function text(v: unknown, limit: number, field: string, required = true) {
  if (typeof v !== 'string' || (required && !v.trim()) || v.length > limit || /[\x00-\x08\x0b\x0c\x0e-\x1f\u202a-\u202e\u2066-\u2069]/u.test(v)) {
    throw Error(`请检查${field}（最多 ${limit} 字符）`)
  }
  return v.trim()
}

export function rating(value: unknown): Category {
  if (!CATEGORIES.includes(value as Category)) throw Error('请选择内容分级')
  return value as Category
}

export function publicGroup(input: unknown): PublicGroup {
  const v = record(input)
  if (!Array.isArray(v.tags) || !v.tags.length || v.tags.length > 600) throw Error('每组需有 1–600 个提示词')
  return {
    name: text(v.name, 80, '标题'),
    tags: Array.from(v.tags, value => {
      const t = record(value)
      const weight = t.weight
      if (typeof weight !== 'number' || !(weight > 0 && weight <= 3)) throw Error('提示词权重应大于 0 且不超过 3')
      return { en: text(t.en, 8000, '提示词'), weight, section: t.section === undefined || t.section === '' ? undefined : text(t.section, 80, '分段名') }
    }),
    negative: text(v.negative, 8000, '负面词', false),
  }
}

function publicParams(input: unknown): GenerationParams {
  const v = record(input)
  const params: GenerationParams = {}
  if (v.model !== undefined) params.model = text(v.model, 120, '模型名')
  if (v.sampler !== undefined) params.sampler = text(v.sampler, 80, '采样器')
  if (v.seed !== undefined) {
    if (typeof v.seed !== 'string' || !/^-?\d{1,20}$/.test(v.seed)) throw Error('种子应为最多 20 位的整数')
    params.seed = v.seed
  }
  for (const key of ['steps', 'width', 'height'] as const) {
    const value = v[key], limit = key === 'steps' ? 1000 : 65536
    if (value === undefined) continue
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > limit) throw Error(`${key} 应为 1–${limit} 的整数`)
    params[key] = value
  }
  if (v.cfg !== undefined) {
    if (typeof v.cfg !== 'number' || !Number.isFinite(v.cfg) || v.cfg < 0 || v.cfg > 100) throw Error('CFG 应为 0–100 的数字')
    params.cfg = v.cfg
  }
  if (!Object.keys(params).length) throw Error('请填写生成参数')
  return params
}

export function isRichPost(post: Post): boolean {
  return post.extras !== undefined || post.params !== undefined || post.bundle !== undefined || post.firstName !== undefined
}

export const bundleLimit = 50
export function publicNickname(value: unknown) {
  const nickname = text(value, 24, '匿名昵称')
  if (!/^[\p{L}\p{N}_ -]+$/u.test(nickname)) throw Error('昵称只允许文字、数字、空格、下划线和短横线')
  return nickname
}

// Draft fields only: the final size limit depends on the attachments. Always use publicPost before sending.
export function draftFields(input: unknown): Post {
  const v = record(input)
  const nickname = publicNickname(v.nickname)
  const post: Post = { nickname, ...publicGroup(v), category: rating(v.category) }
  if (v.params !== undefined) post.params = publicParams(v.params)
  return post
}

// Rebuild each level on both sides of the network. Never serialize a local set directly.
export function publicPost(input: unknown): Post {
  return project(input, validatePreview)
}

// Keep the same ordering for the upload, stored manifest and D1 slots.
export function mapFrames(post: Post, convert: (src: string, i: number) => string): Post {
  const result = { ...post }
  let i = 0
  if (post.preview) result.preview = convert(post.preview,i++)
  if (post.extras) result.extras = post.extras.map(src => convert(src,i++))
  if (post.partImages) result.partImages = post.partImages.map(src => src ? convert(src,i++) : null)
  return result
}
export function mediaPost(input: unknown, limits?: Limits): Post {
  return project(input, value => validateMedia(value,limits), true)
}
function project(input: unknown, frame: (value: unknown) => string, remote = false): Post {
  const v = record(input)
  const post = draftFields(v)
  if (v.bundle !== undefined || v.firstName !== undefined) {
    if (!Array.isArray(v.bundle) || !v.bundle.length || v.bundle.length >= bundleLimit) throw Error(`合集需有 2–${bundleLimit} 组提示词`)
    post.firstName = text(v.firstName, 80, '首组标题')
    post.bundle = Array.from(v.bundle, publicGroup)
  }
  if (v.partImages !== undefined) {
    if (!post.bundle || !Array.isArray(v.partImages) || v.partImages.length !== post.bundle.length + 1 || v.extras !== undefined)
      throw Error('合集返图须与提示词组一一对应')
    const images = Array.from(v.partImages, value => value === null ? null : frame(value))
    if (images.some(Boolean)) post.partImages = images
  }
  const encoder = new TextEncoder()
  // Keep legacy plain-text and single-preview submissions within old workers' text limit.
  if (!isRichPost(post) && v.extras === undefined) {
    if (encoder.encode(JSON.stringify(post)).length > maxBytes) throw Error('内容过长，请精简后再发布')
    if (v.preview === undefined) return post
  }
  if (v.preview !== undefined) post.preview = frame(v.preview)
  if (v.extras !== undefined) {
    if (!post.preview || !Array.isArray(v.extras) || !v.extras.length || v.extras.length > 3) throw Error('请先选择封面，返图合计最多 4 张')
    post.extras = Array.from(v.extras, value => frame(value))
  }
  const manifest = remote ? mapFrames(post, (_,i) => `/media/${'0'.repeat(32)}/${i}.webp`) : post
  if (encoder.encode(JSON.stringify(manifest)).length > maxWithPreview) throw Error(remote ? '文字和图片索引超过 64 KB，请精简内容' : '图文合计超过 64 KB，请精简内容或移除返图')
  return post
}

export function entry(input: unknown): Entry {
  const v = record(input)
  if (typeof v.number !== 'number' || !Number.isSafeInteger(v.number) || v.number < 1 ||
      typeof v.created !== 'string' || !Number.isFinite(Date.parse(v.created))) throw Error('无效的帖子信息')
  const post = project(v, value => typeof value === 'string' && mediaPath.test(value) ? value : validatePreview(value))
  return { ...post, number: v.number, created: v.created }
}
