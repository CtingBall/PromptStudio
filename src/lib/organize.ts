import type { PromptSet } from './types'

// Compare the actual content, not updatedAt: unrelated actions can touch the group.
export function draftKey(s: PromptSet) {
  return JSON.stringify([s.name, s.tags, s.negative, s.regions, s.relations, s.chars, s.canvas])
}

export function organizationKey(s: PromptSet) {
  return JSON.stringify([draftKey(s), s.category, s.folder, s.labels])
}

type Filing = Pick<PromptSet, 'category' | 'folder' | 'labels'>
const clean = (x: unknown) => typeof x === 'string' ? x.trim() : ''

export function filingSuggestion(raw: unknown) {
  const r = (raw ?? {}) as Record<string, unknown>
  const rating = clean(r.rating)
  const category = rating === 'SAFE' || rating === 'SFW' || rating === 'NSFW' ? rating : undefined
  const folder = clean(r.folder).split('/').map(clean).filter(Boolean).join('/')
  const labels = [...new Set(Array.isArray(r.labels) ? r.labels.map(clean).filter(Boolean) : [])]
  if (!category && !folder && !labels.length) throw new Error('未返回有效的分级、文件夹或组标签')
  return { category, folder, labels, reason: clean(r.reason) } as const
}

// Never spread a model response onto a group, even when invoked from the batch UI.
export function applyFiling(target: Filing, suggestion: ReturnType<typeof filingSuggestion>) {
  if (suggestion.category) target.category = suggestion.category
  if (suggestion.folder) target.folder = suggestion.folder
  if (suggestion.labels.length) target.labels = [...new Set([...(target.labels || []), ...suggestion.labels])]
}
