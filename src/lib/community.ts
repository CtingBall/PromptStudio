import { entry, pageSize, publicPost, type Feed, type Post } from '../../community/protocol.ts'
import { uid, serializeTags } from './tags'
import type { Category, PromptSet } from './types'

export { publicPost, type Feed, type Post }

export function anonymousName() {
  return `匿名画师-${crypto.randomUUID().slice(0, 6)}`
}

export function importPost(value: Post): PromptSet {
  const { name, category, tags, negative } = publicPost(value)
  const now = Date.now()
  return { id: uid('s'), name, category, negative, createdAt: now, updatedAt: now,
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

async function request(origin: string, path: string, options: RequestInit) {
  const url = communityOrigin(origin) + '/posts' + path
  const response = await fetch(url, { ...options, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(18000) })
  const data = await response.json()
  if (!response.ok) throw Error(typeof data?.error === 'string' ? data.error.slice(0, 150) : `社区请求失败 (${response.status})`)
  return data
}

export async function listPosts(origin: string, category: Category = 'SAFE', q = '', page = 1): Promise<Feed> {
  const params = new URLSearchParams({ category, q: q.trim(), page: String(page) })
  const data = await request(origin, '?' + params, {})
  if (!Array.isArray(data?.items) || data.items.length > pageSize || typeof data.more !== 'boolean') throw Error('社区响应异常')
  const items = data.items.map(entry) as Feed['items']
  return { items: items.filter(item => item.category === category), more: data.more }
}

export async function sendPost(origin: string, post: Post): Promise<number> {
  const data = await request(origin, '', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(publicPost(post)),
  })
  if (!Number.isSafeInteger(data?.number) || data.number <= 0) throw Error('未能确认发布结果，请先刷新列表')
  return data.number
}
