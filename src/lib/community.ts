import { entry, isRichPost, maxSide, pageSize, previewBytes, previewPrefix, publicPost, validatePreview, type Feed, type Post } from '../../community/protocol.ts'
import { uid, serializeTags } from './tags'
import { mediaPath, mediaPost, validateMedia } from '../../community/protocol.ts'
import { defaultLimits, publishingPaused, readMediaPolicy, uploadsPaused, type MediaMode } from './mediaPolicy.ts'
import { bundleLimit, legacyBytes, legacySide, needsHD, publicNickname, publicGroup, rating } from '../../community/protocol.ts'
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
export async function makePreview(dataUrl: string, budget = previewBytes, sideLimit = maxSide, media: MediaMode = false): Promise<string> {
  if (!Number.isFinite(budget) || budget < 32) throw Error('返图空间不足，请精简内容或减少图片')
  const limits = media === true ? defaultLimits : media
  const limit = Math.min(limits ? limits.maxBytes : previewBytes, Math.floor(budget))
  if (!/^data:image\/(?:jpeg|png|webp);base64,/i.test(dataUrl)) throw Error('请选择本地 JPEG、PNG 或 WebP 图片')
  const image = new Image()
  image.src = dataUrl
  try { await image.decode() } catch { throw Error('图片解码失败，请更换图片') }
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw Error('无法创建返图画布')
  async function encode(quality: number) {
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', quality))
    if (blob?.type !== 'image/webp') throw Error('当前环境无法编码 WebP 返图')
    return frameOnly(await blob.arrayBuffer())
  }
  const longest = Math.max(image.naturalWidth, image.naturalHeight)
  let side = Math.min(longest, sideLimit, limits ? limits.maxSide : maxSide)
  const minimum = Math.min(side, 128)
  // Estimate the next pixel area from the actual frame rather than dropping both
  // resolution and quality in fixed steps. Always resample from the original.
  while (side >= minimum && side > 0) {
    const scale = side / longest
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    ctx.imageSmoothingQuality = 'high'
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    let frame = await encode(.78)
    if (frame.length <= limit) {
      // Spend spare bytes on detail, keeping the best fitting candidate.
      let low = 78, high = 94
      for (let q = high; q > low && frame.length < limit * .96; q = Math.floor((low + high) / 2)) {
        const candidate = await encode(q / 100)
        if (candidate.length <= limit) { frame = candidate; low = q }
        else high = q
      }
      let raw = ''
      for (let i=0;i<frame.length;i+=8192) raw += String.fromCharCode(...frame.subarray(i,i+8192))
      const url = previewPrefix + btoa(raw)
      return limits ? validateMedia(url, limits) : validatePreview(url)
    }
    if (side === minimum) break
    side = Math.max(minimum, Math.floor(side * Math.min(.94, .97 * Math.sqrt(limit / frame.length))))
  }
  throw Error('无法将返图压缩至可用空间，请精简内容或减少图片')
}

// Run only after a legacy capability response, never retry a submitted post.
export async function legacyPreviews(post: Post): Promise<Post> {
  const convert = async (image: string) => needsHD(image)
    ? makePreview(image, Math.min(legacyBytes, (image.length - previewPrefix.length) / 4 * 3), legacySide)
    : image
  const result = { ...post }
  if (post.preview) result.preview = await convert(post.preview)
  if (post.extras) result.extras = await Promise.all(post.extras.map(convert))
  if (post.partImages) {
    result.partImages = []
    for (const image of post.partImages) result.partImages.push(image ? await convert(image) : null)
  }
  return publicPost(result)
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
  const firstName = value.firstName ? publicPost({ ...value, preview:undefined, extras:undefined, partImages:undefined }).firstName : undefined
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

import { browseQuery } from '../../community/browse.ts'
import { readIssue } from '../../community/moderation.ts'

export const officialCommunity = 'https://ctingball-promptstudio.pages.dev'
// Never submit an unwrapped post or moderation action through a legacy route.
// A Worker rolled back between probing and posting must reject the body.
export function storageRequest(origin:string,path:string,body?:object) {
  if (origin!==officialCommunity || !/^\/storage(?:\/image)?(?:\?|$)/.test(path)) return {path,body}
  const url=new URL(path,origin)
  url.searchParams.set('op',url.pathname==='/storage/image'?'image':'storage')
  return {path:'/moderation'+url.search,body:body ? {storage:body} : undefined}
}
const source = { REPO: 'CtingBall/PromptStudio-Community', BOT: 'promptstudio-community-ct[bot]' }
const unsupportedRich = '社区服务尚不支持多图、生成参数或合集，请升级服务后再发布'

async function request(origin: string, path: string, options: RequestInit) {
  const url = communityOrigin(origin) + '/posts' + path
  const response = await fetch(url, { ...options, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    signal: options.signal ?? AbortSignal.timeout(18000) })
  if (path === '/preview' && response.status === 404) throw Error('社区服务尚不支持返图，请升级服务或移除返图后发布')
  if (path === '/rich' && response.status === 404) throw Error(unsupportedRich)
  const data = await response.json()
  if (!response.ok) throw Error(typeof data?.error === 'string' ? data.error.slice(0, 150) : `社区请求失败 (${response.status})`)
  return data
}

type Page = Feed & { localDates?: boolean; via?: string }
export async function getMediaPolicy(origin: string) {
  try {
    const compat=communityOrigin(origin)===officialCommunity
    const data=await request(origin, compat?'?op=media':'/media', { method:'GET', cache:'no-store', signal:AbortSignal.timeout(5000) })
    return readMediaPolicy(compat && data?.transport!==1 ? undefined : data)
  }
  catch { return readMediaPolicy() }
}
export async function supportsMedia(origin: string) {
  return !!(await getMediaPolicy(origin)).media
}
export function mediaUrl(origin: string, src?: string) {
  if (!src || !mediaPath.test(src)) return src
  const base=communityOrigin(origin)
  return base + (base===officialCommunity ? '/posts?op=image&src='+encodeURIComponent(src) : src)
}
export function encodeImage(data: string, budget: number, media: MediaMode) {
  const limits = media === true ? defaultLimits : media
  return limits ? makePreview(data, limits.maxBytes, limits.maxSide, limits) : makePreview(data,budget)
}
let recent: { key: string; time: number; feed: Page } | undefined
let preferDirect = false

async function directPage(query: ReturnType<typeof browseQuery>, signal: AbortSignal): Promise<Page> {
  const response = await fetch('https://api.github.com' + query.path, {
    credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal, cache: 'no-store',
  })
  if (!response.ok) throw Error(`公开列表读取失败 (${response.status})`)
  const data = await response.json()
  const rows = query.search ? data?.items : data
  if (!Array.isArray(rows) || rows.length > pageSize || (query.search && (!Number.isInteger(data.total_count) || data.incomplete_results))) throw Error('公开列表不完整')
  const items: Feed['items'] = []
  for (const row of rows) {
    const item = readIssue(row, source)
    if (item?.visible && (query.category === 'ALL' || item.post.category === query.category)) items.push(item.post)
  }
  const more = query.page < 100 && (query.search ? data.total_count > query.page * pageSize : rows.length === pageSize)
  return { items, more, via: '公开仓库直连' }
}

export async function listPosts(origin: string, category: Category | 'ALL' = 'ALL', q = '', page = 1, range?: { start: number; end: number }, options: { signal?: AbortSignal; preview?: (page: Page) => void } = {}): Promise<Page> {
  const params = new URLSearchParams({ category, q: q.trim(), page: String(page), preview: 'webp', rich: '1' })
  if (range && Number.isFinite(range.start)) params.set('from', new Date(range.start).toISOString().slice(0,19) + 'Z')
  if (range && Number.isFinite(range.end)) params.set('to', new Date(range.end).toISOString().slice(0,19) + 'Z')
  params.set('bundleLimit', String(bundleLimit))
  params.set('partImages', '1')
  params.set('hd', '1')
  params.set('media', '1')
  const gateway = async (signal: AbortSignal): Promise<Page> => {
    const data = await request(origin, '?' + params, { signal })
    if (!Array.isArray(data?.items) || data.items.length > pageSize || typeof data.more !== 'boolean') throw Error('社区响应异常')
    const items = data.items.map(entry) as Feed['items']
    const feed = { items: items.filter(item => category === 'ALL' || item.category === category), more: data.more }
    return (params.has('from') || params.has('to')) && data.dateSearch !== true ? { ...feed, localDates: true } : feed
  }
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000), ...(options.signal ? [options.signal] : [])])
  // A self-hosted community is a separate data set. Never forward its queries.
  if (communityOrigin(origin) !== officialCommunity) return gateway(signal)
  const query = browseQuery(params, source)
  const cacheable = page === 1 && !query.search
  if (cacheable && recent?.key === query.path && Date.now() - recent.time < 60000) options.preview?.(recent.feed)
  const direct = () => directPage(query, signal)
  const primary = () => gateway(signal).then(feed => ({ ...feed, via: '官方网关' }))
  const [first, backup] = preferDirect ? [direct, primary] : [primary, direct]
  // Stagger requests on fast links. A failed first attempt starts the other immediately.
  let start!: () => void
  const delayed = new Promise<void>(resolve => { start = resolve })
  const timer = setTimeout(start, preferDirect ? 650 : 250)
  try {
    const result = await Promise.any([first().catch(e => { start(); throw e }), delayed.then(() => { signal.throwIfAborted(); return backup() })])
    preferDirect = result.via === '公开仓库直连'
    if (cacheable) recent = { key: query.path, time: Date.now(), feed: result }
    return result
  } catch {
    options.signal?.throwIfAborted()
    throw Error('两条线路均未能读取作品，请稍后重试，或先浏览本机收藏。')
  } finally { clearTimeout(timer); controller.abort() }
}

export async function sendPost(origin: string, post: Post, media: MediaMode = false): Promise<number> {
  if (media && (post.preview || post.partImages)) {
    const policy = await getMediaPolicy(origin)
    if (!policy.media) throw Error('无法确认图片存储服务，未发布。请检查连接后重试')
    if (!policy.enabled) throw Error(publishingPaused)
    if (!policy.uploads) throw Error(uploadsPaused)
    if ((post.extras?.length ?? 0) + 1 > policy.maxImages || (post.bundle?.length ?? 0) + 1 > policy.bundleLimit)
      throw Error('社区数量限制已更新，请重新打开发布页调整选择')
    const clean = mediaPost(post, policy.media)
    const compat=communityOrigin(origin)===officialCommunity
    const data = await request(origin, compat?'?op=media':'/media', { method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify(compat?{mediaPost:clean}:clean), signal:AbortSignal.timeout(120000) })
    if (!Number.isSafeInteger(data?.number) || data.number <= 0 || data.media !== 1) throw Error('未能确认发布结果，请先刷新列表')
    if (communityOrigin(origin) === officialCommunity) recent = undefined
    return data.number
  }
  let payload = publicPost(post)
  // Older workers ignore extra fields. Probe without image data and use a distinct route even after the check.
  const rich = isRichPost(payload)
  const path = rich ? '/rich' : payload.preview ? '/preview' : ''
  if (path) {
    const probe = await request(origin, path, { method: 'GET' })
    if (rich && probe?.rich !== true) throw Error(unsupportedRich)
    if (payload.partImages && probe?.partImages !== true) throw Error('当前站点尚不支持合集逐组返图，请升级服务或取消配图')
    if (payload.bundle && payload.bundle.length >= 12 && !(probe?.bundleLimit >= payload.bundle.length + 1)) throw Error('当前站点不支持超过 12 组的合集')
    if (!rich && probe?.preview !== 'webp') throw Error('社区服务尚不支持返图，请升级服务或移除返图后发布')
    if (probe?.hd !== true) payload = await legacyPreviews(payload)
  }
  const data = await request(origin, path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  })
  if (!Number.isSafeInteger(data?.number) || data.number <= 0 || (rich ? data.rich !== true : payload.preview && data.preview !== 'webp')) throw Error('未能确认发布结果，请先刷新列表')
  if (communityOrigin(origin) === officialCommunity) recent = undefined
  return data.number
}
