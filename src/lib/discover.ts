import { entry, type Post } from '../../community/protocol.ts'
import type { Category } from './types'

export type Work = Post & { art?: string; collection?: string; intro?: string; number?: number; created?: string }
export const workId = (p: Work) => p.number ? `post:${p.number}` : `art:${p.name}`
export const wordCount = (p: Work) => p.tags.length + (p.bundle?.reduce((n,m) => n + m.tags.length,0) ?? 0)
export const workCover = (p: Work) => p.art || p.preview || p.partImages?.find(img => img !== null) || undefined
export function members(p: Work): Work[] {
  if (!p.bundle) return [p]
  const author = { category:p.category, nickname:p.nickname }
  return [{ ...author, name:p.firstName || p.name, tags:p.tags, negative:p.negative },
    ...p.bundle.map(item => ({ ...item, ...author }))].map((item,i) => {
      const preview = p.partImages?.[i]
      return preview ? { ...item, preview } : item
    })
}
export function parameters(p: Work) {
  const v = p.params
  if (!v) return []
  return [['模型',v.model],['采样器',v.sampler],['步数',v.steps],['CFG',v.cfg],
    ['分辨率',v.width && v.height ? `${v.width} × ${v.height}` : undefined],
    ['宽度',!v.height ? v.width : undefined],['高度',!v.width ? v.height : undefined],['种子',v.seed]]
    .filter(([,value]) => value != null).map(([label,value]) => [String(label),String(value)])
}
export type Filters = { category: Category | 'ALL'; query: string; format: string; negative: boolean; weighted: boolean; order: string; dateFrom: string; dateTo: string }
export function defaults(): Filters {
  return { category: 'ALL', query: '', format: '', negative: false, weighted: false, order: '', dateFrom: '', dateTo: '' }
}
// Date-only ISO strings parse as UTC. Use local midnights, even on 23/25-hour days.
export function publicationRange({ dateFrom, dateTo }: Pick<Filters, 'dateFrom' | 'dateTo'>) {
  const start = dateFrom ? Date.parse(dateFrom + 'T00:00:00') : -Infinity
  const end = dateTo ? Date.parse(dateTo + 'T23:59:59.999') : Infinity
  return { start, end }
}
export function discover(items: Work[], f: Filters) {
  const q = f.query.toLowerCase().trim()
  const { start, end } = publicationRange(f)
  function inRange(p: Work) {
    if (!f.dateFrom && !f.dateTo) return true
    const time = Date.parse(p.created ?? '')
    return time >= start && time <= end
  }
  const result = items.filter(p => (f.category === 'ALL' || p.category === f.category) &&
    inRange(p) &&
    (!f.format || (f.format === 'shot' ? !!(p.preview || p.partImages) : f.format === 'art' ? !!p.art :
      f.format === 'bundle' ? !!p.bundle : f.format === 'multi' ? !!p.extras?.length || (p.partImages?.filter(Boolean).length ?? 0) + Number(!!p.preview) > 1 :
      f.format === 'params' ? !!p.params : !workCover(p))) &&
    members(p).some(m => (!f.negative || m.negative) && (!f.weighted || m.tags.some(t => t.weight !== 1)) &&
      (!q || [p.name, p.nickname, p.collection, p.intro, p.params?.model, p.params?.sampler, m.name, m.negative,
        ...m.tags.flatMap(t => [t.en, t.section])].some(s => s?.toLowerCase().includes(q)))))
  if (f.order === 'long') result.sort((a,b) => wordCount(b) - wordCount(a))
  if (f.order === 'short') result.sort((a,b) => wordCount(a) - wordCount(b))
  if (f.order === 'visual') result.sort((a,b) => Number(!!workCover(b)) - Number(!!workCover(a)))
  return result
}

// Only bundle assets may supply art URLs. Revalidate stored community snapshots like network responses.
export function readShelf(raw: string | null, folio: Work[]) {
  const items: Work[] = []
  if (!raw) return items
  const data = JSON.parse(raw)
  if (!Array.isArray(data)) throw Error('收藏格式异常')
  for (const row of data) {
    const item = typeof row === 'string' ? folio.find(p => workId(p) === row) : entry(row)
    if (item) items.push(item)
  }
  return items
}

export type Album = { id: string; name: string; ids: string[] }
export function unpack(raw: string | null, art: Work[]) {
  const data = raw ? JSON.parse(raw) : []
  if (Array.isArray(data)) return { items: readShelf(raw, art), albums: [] as Album[] }
  if (data?.version !== 2 || !Array.isArray(data.albums)) throw Error('未知收藏版本')
  const items = readShelf(JSON.stringify(data.items), art)
  const known = new Set(items.map(workId))
  const albums: Album[] = data.albums.map((a: Album) => {
    if (!a.id || typeof a.id !== 'string' || typeof a.name !== 'string' || !Array.isArray(a.ids)) throw Error('合集格式异常')
    return { id:a.id, name:a.name, ids:[...new Set(a.ids.filter(id => known.has(id)))] }
  })
  return { items, albums }
}
export function pack(items: Work[], albums: Album[]) {
  return JSON.stringify({ version:2, items:items.map(p => p.art ? workId(p) : p), albums })
}
// The first member of each rating supplies its cover. Never preview another rating.
export function albumView(a: Album, index: Map<string, Work>, category: Filters['category']) {
  const items = a.ids.map(id => index.get(id)).filter((p): p is Work => !!p && (category === 'ALL' || p.category === category))
  return { ...a, items, cover:items[0] && workCover(items[0]) }
}
export function assignWork(albums: Album[], id: string, choices: string[]) {
  return albums.map(a => {
    const keep = choices.includes(a.id)
    if (keep === a.ids.includes(id)) return a
    return { ...a, ids:keep ? [...a.ids,id] : a.ids.filter(k => k !== id) }
  })
}

// Keep image snapshots out of the editor's limited localStorage quota.
export class ShelfConflict extends Error {}
export async function shelfStore(key: string, value?: string, expected?: string | null): Promise<string | null> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('prompt-studio-community', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('shelves')
    req.onerror = () => reject(req.error)
    req.onsuccess = () => resolve(req.result)
  })
  try {
    return await new Promise<string | null>((resolve, reject) => {
      const tx = db.transaction('shelves', value === undefined ? 'readonly' : 'readwrite')
      const store = tx.objectStore('shelves')
      const request = store.get(key)
      if (value !== undefined) request.onsuccess = () => {
        if (expected !== undefined && (request.result ?? null) !== expected) {
          reject(new ShelfConflict())
          tx.abort()
        } else store.put(value, key)
      }
      tx.oncomplete = () => resolve(value === undefined ? request.result ?? null : null)
      tx.onabort = () => reject(tx.error)
    })
  } finally { db.close() }
}
