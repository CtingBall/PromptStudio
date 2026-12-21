import { fmtDate, localDateRange } from './date.ts'
import { genInfo } from './pngmeta.ts'
import type { Category, PromptSet } from './types'

export type GroupFilters = { query: string; category: Category | ''; dateFrom: string; dateTo: string }

export function readModels(s: PromptSet): string[] {
  const out = new Set<string>()
  for (const shot of s.shots || []) {
    const info = genInfo(shot.meta)
    if (info?.model) out.add(info.model)
    info?.loras.forEach(l => out.add(l.name))
  }
  return [...out]
}

// Compile once per query. Callers can supply a cached model lookup and compose other predicates.
export function groupMatcher({ query, category, dateFrom = '', dateTo = '' }: Partial<GroupFilters>, models = readModels) {
  const { start, end } = localDateRange({ dateFrom, dateTo })
  const q = query?.trim().toLowerCase()
  const date = q && /^(?:(\d{4})[-/.年])?(\d{1,2})[-/.月](\d{1,2})日?$/.exec(q)
  const day = date && `${date[1] ? date[1] + '-' : ''}${date[2].padStart(2, '0')}-${date[3].padStart(2, '0')}`
  return (s: PromptSet) => {
    if (category && (s.category || 'SAFE') !== category) return false
    if ((dateFrom || dateTo) && !(s.createdAt >= start && s.createdAt <= end)) return false
    if (!q) return true
    const created = fmtDate(s.createdAt)
    if (day && created.endsWith(day)) return true
    return [s.name, created, s.folder, ...s.labels || [], ...models(s),
      ...(s.regions || []).map(r => r.text), ...s.tags.map(t => `${t.en} ${t.zh || ''}`)]
      .join(' ').toLowerCase().includes(q)
  }
}
