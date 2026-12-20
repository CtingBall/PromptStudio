import { entry, isRichPost, maxSide, pageSize, previewBytes, previewPrefix, publicPost, validatePreview, type Feed, type Post } from '../../community/protocol.ts'
import { uid, serializeTags } from './tags'
import { bundleLimit, publicNickname, publicGroup, rating } from '../../community/protocol.ts'
import type { Category, PromptSet } from './types'

export { publicPost, type Feed, type Post }

// Chromium's canvas encoder adds a colour profile in an extended WebP.
// Repack only its opaque VP8 chunk, never forwarding metadata or source bytes.
function frameOnly(buffer: ArrayBuffer) {
  const raw = new Uint8Array(buffer), view = new DataView(buffer)
  for (let offset = 12; offset + 8 <= raw.length;) {
    const size = view.getUint32(offset + 4, true)
    const end = offset + 8 + size + (size & 1)
    if (end > raw.length) break
    if (view.getUint32(offset) === 0x56503820) { // VP8 + space
      const frame = new Uint8Array(12 + end - offset)
      frame.set(raw.subarray(0, 12))
      new DataView(frame.buffer).setUint32(4, frame.length - 8, true)
      frame.set(raw.subarray(offset, end), 12)
      return frame
    }
    offset = end
  }
  throw Error('无法编码 WebP 返图')
}

// Budget is for the binary frame, before base64 expansion and JSON overhead.
export async function makePreview(dataUrl: string, budget = previewBytes): Promise<string> {
  if (!Number.isFinite(budget) || budget < 32) throw Error('返图空间不足，请精简内容或减少图片')
  const limit = Math.min(previewBytes, Math.floor(budget))
  if (!/^data:image\/(?:jpeg|png|webp);base64,/i.test(dataUrl)) throw Error('请选择本地 JPEG、PNG 或 WebP 图片')
  const image = new Image()
  image.src = dataUrl
  try { await image.decode() } catch { throw Error('图片解码失败，请更换图片') }
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw Error('无法创建返图画布')
  for (const [side, quality] of [[maxSide, .84], [560, .76], [448, .7], [352, .64], [256, .55], [160, .5], [112, .42], [80, .38]]) {
    const scale = Math.min(1, side / Math.max(image.naturalWidth, image.naturalHeight))
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', quality))
    if (blob?.type !== 'image/webp') throw Error('当前环境无法编码 WebP 返图')
    if (blob.size > limit + 1024) continue
    const frame = frameOnly(await blob.arrayBuffer())
    if (frame.length <= limit) return validatePreview(previewPrefix + btoa(String.fromCharCode(...frame)))
  }
  throw Error('无法将返图压缩至可用空间，请精简内容或减少图片')
}

export function anonymousName() {
  return `匿名画师-${crypto.randomUUID().slice(0, 6)}`
}

export function pinnedName(endpoint:string) {
  try { return publicNickname(localStorage.getItem('ps-author:' + endpoint)) } catch { return '' }
}
export function pinName(endpoint:string, value:string | null) {
  const key = 'ps-author:' + endpoint
  if (value === null) localStorage.removeItem(key)
  else localStorage.setItem(key, publicNickname(value))
}

export function importPost(value: Post): PromptSet {
  // A member of a validated bundle is not a standalone upload (48 KB limit).
  const { name, tags, negative } = publicGroup(value)
  const category = rating(value.category)
  const firstName = value.firstName ? publicPost(value).firstName : undefined
  const now = Date.now()
  return { id: uid('s'), name: firstName ?? name, category, negative, createdAt: now, updatedAt: now,
    tags: tags.map(tag => ({ ...tag, id: uid(), zh: '' })) }
}

export function communityKey(set: PromptSet) {
  return JSON.stringify([set.category, set.negative || '', set.tags.map(t => [t.en, t.weight ?? 1, t.section || ''])])
}

export function positive(post: Post) {
  return serializeTags(post.tags.map(tag => ({ ...tag, id: '', zh: '' })))
}

export function communityOrigin(value: string) {
  if (!value) throw Error('尚未配置社区服务，请填写受信任的 Worker 地址')
  const url = new URL(value)
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))) ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/') throw Error('请填写 HTTPS 服务根地址，不含路径、账号或参数')
  return url.origin
}

const unsupportedRich = '社区服务尚不支持多图、生成参数或合集，请升级服务后再发布'

async function request(origin: string, path: string, options: RequestInit) {
  const url = communityOrigin(origin) + '/posts' + path
  const response = await fetch(url, { ...options, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(18000) })
  if (path === '/preview' && response.status === 404) throw Error('社区服务尚不支持返图，请升级服务或移除返图后发布')
  if (path === '/rich' && response.status === 404) throw Error(unsupportedRich)
  const data = await response.json()
  if (!response.ok) throw Error(typeof data?.error === 'string' ? data.error.slice(0, 150) : `社区请求失败 (${response.status})`)
  return data
}

export async function listPosts(origin: string, category: Category | 'ALL' = 'ALL', q = '', page = 1, range?: { start: number; end: number }): Promise<Feed & { localDates?: boolean }> {
  const params = new URLSearchParams({ category, q: q.trim(), page: String(page), preview: 'webp', rich: '1' })
  if (range && Number.isFinite(range.start)) params.set('from', new Date(range.start).toISOString().slice(0,19) + 'Z')
  if (range && Number.isFinite(range.end)) params.set('to', new Date(range.end).toISOString().slice(0,19) + 'Z')
  params.set('bundleLimit', String(bundleLimit))
  params.set('partImages', '1')
  const data = await request(origin, '?' + params, {})
  if (!Array.isArray(data?.items) || data.items.length > pageSize || typeof data.more !== 'boolean') throw Error('社区响应异常')
  const items = data.items.map(entry) as Feed['items']
  const feed = { items: items.filter(item => category === 'ALL' || item.category === category), more: data.more }
  // Older workers ignore the range; discover still checks dates on every loaded page.
  return (params.has('from') || params.has('to')) && data.dateSearch !== true ? { ...feed, localDates: true } : feed
}

export async function sendPost(origin: string, post: Post): Promise<number> {
  const payload = publicPost(post)
  // Older workers ignore extra fields. Probe without image data and use a distinct route even after the check.
  const rich = isRichPost(payload)
  const path = rich ? '/rich' : payload.preview ? '/preview' : ''
  if (path) {
    const probe = await request(origin, path, { method: 'GET' })
    if (rich && probe?.rich !== true) throw Error(unsupportedRich)
    if (payload.partImages && probe?.partImages !== true) throw Error('当前站点尚不支持合集逐组返图，请升级服务或取消配图')
    if (payload.bundle && payload.bundle.length >= 12 && !(probe?.bundleLimit >= payload.bundle.length + 1)) throw Error('当前站点不支持超过 12 组的合集')
    if (!rich && probe?.preview !== 'webp') throw Error('社区服务尚不支持返图，请升级服务或移除返图后发布')
  }
  const data = await request(origin, path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  })
  if (!Number.isSafeInteger(data?.number) || data.number <= 0 || (rich ? data.rich !== true : payload.preview && data.preview !== 'webp')) throw Error('未能确认发布结果，请先刷新列表')
  return data.number
}
