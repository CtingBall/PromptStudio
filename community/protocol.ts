import { CATEGORIES, type Category } from '../src/lib/types.ts'

export interface Post {
  nickname: string
  name: string
  category: Category
  tags: { en: string; weight: number; section?: string }[]
  negative: string
}
export interface Entry extends Post { number: number; created: string }
export interface Feed { items: Entry[]; more: boolean }
export const pageSize = 10
export const maxBytes = 48000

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

// Rebuild each level on both sides of the network. Never serialize a local set directly.
export function publicPost(input: unknown): Post {
  const v = record(input)
  if (!Array.isArray(v.tags) || !v.tags.length || v.tags.length > 600) throw Error('每组需有 1–600 个提示词')
  const nickname = text(v.nickname, 24, '匿名昵称')
  if (!/^[\p{L}\p{N}_ -]+$/u.test(nickname)) throw Error('昵称只允许文字、数字、空格、下划线和短横线')
  const post = {
    nickname, name: text(v.name, 80, '标题'), category: rating(v.category),
    tags: v.tags.map(value => {
      const t = record(value)
      const weight = t.weight
      if (typeof weight !== 'number' || !(weight > 0 && weight <= 3)) throw Error('提示词权重应大于 0 且不超过 3')
      return { en: text(t.en, 8000, '提示词'), weight, section: t.section ? text(t.section, 80, '分段名') : undefined }
    }),
    negative: text(v.negative, 8000, '负面词', false),
  }
  if (new TextEncoder().encode(JSON.stringify(post)).length > maxBytes) throw Error('内容过长，请精简后再发布')
  return post
}

export function entry(input: unknown): Entry {
  const v = record(input)
  if (typeof v.number !== 'number' || !Number.isSafeInteger(v.number) || v.number < 1 ||
      typeof v.created !== 'string' || !Number.isFinite(Date.parse(v.created))) throw Error('无效的帖子信息')
  return { ...publicPost(v), number: v.number, created: v.created }
}
