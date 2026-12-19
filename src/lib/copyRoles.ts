import type { PromptSet } from './types'

export interface CopyRoles { enabled: boolean; plain: boolean; gbc?: 'desc' | 'tags' | 'both'; slots: string[]; presets: { name: string; slots: string[] }[] }
export const roleKey = 'ps-copy-roles-v1'
export function loadRoles(): CopyRoles {
  try {
    const v = JSON.parse(localStorage.getItem(roleKey) || 'null')
    const valid = (a: unknown) => Array.isArray(a) && a.length <= 26 && a.every(t => typeof t === 'string')
    if (valid(v?.slots) && Array.isArray(v.presets) && v.presets.every((p: any) => typeof p?.name === 'string' && valid(p.slots))) return v
  } catch { /* unavailable local storage */ }
  return { enabled: false, plain: false, gbc: 'both', slots: ['', ''], presets: [] }
}
const prefix = /^(?:角色|character)\s*([a-z]|[1-9]\d?)(?=$|[,:，：\s])/i
function slot(text: string) {
  const id = text.trim().match(prefix)?.[1]?.toUpperCase()
  return !id ? -1 : /[A-Z]/.test(id) ? id.charCodeAt(0) - 65 : Number(id) - 1
}
function strip(text: string, word: string) {
  const rest = text.slice(word.length)
  return word && text.toLowerCase().startsWith(word.toLowerCase()) && (!rest || /^[,，:：\s]/.test(rest)) ? rest.replace(/^[,，:：\s]+/, '') : text
}
export function roleSlots(s: PromptSet) {
  const slots = (s.regions || []).map(r => {
    if (r.kind !== 'char') return -2
    const marker = slot(r.text)
    return marker >= 0 ? marker : r.cid ? slot('角色' + r.cid) : -1
  })
  const used = new Set(slots)
  let next = 0
  return slots.map(n => {
    if (n !== -1) return n
    while (used.has(next)) next++
    return next++
  })
}

export function copyLayout(s: PromptSet, config: CopyRoles, gbc = false): PromptSet {
  if (!config.enabled || !s.regions?.length) return s
  const slots = roleSlots(s)
  const regions = s.regions.map((r, i) => {
    const trigger = config.slots[slots[i]]?.trim()
    if (!trigger || r.kind !== 'char') return r
    const c = s.chars?.find(c => c.id === r.cid)
    let text = r.text.trim().replace(prefix, '').replace(/^[,，:：\s]+/, '')
    text = strip(strip(text, c?.trigger || ''), trigger)
    const outfit = r.outfit || c?.outfit || ''
    const desc = [gbc && config.gbc === 'tags' ? '' : trigger, c?.guide, outfit && (/^(wearing|dressed|in )/i.test(outfit) ? outfit : 'wearing ' + outfit), text].filter(Boolean).join(', ')
    const tags = (r.tags || '').split(',').filter(t => ![c?.trigger, trigger].some(v => v && v.toLowerCase() === t.trim().toLowerCase()))
    if (gbc && config.gbc !== 'desc') tags.unshift(trigger)
    return { ...r, text: desc, tags: tags.filter(Boolean).join(','), copyCaption: true }
  })
  return { ...s, regions }
}

export function copyPlain(s: PromptSet, config: CopyRoles): PromptSet {
  if (!config.enabled || !config.plain || !s.tags.length) return s
  let found = false
  const tags = s.tags.map(t => {
    const n = slot(t.en)
    if (n < 0) return t
    found = true
    const word = config.slots[n]?.trim()
    return word ? { ...t, en: t.en.trim().replace(prefix, () => word) } : t
  })
  if (!found) {
    const assigned = new Set<string>()
    for (let i = 0; i < tags.length; i++) {
      const t = tags[i], section = t.section || ''
      const n = slot(section.replace(/^(P\d+)\s+([A-Z])$/i, '角色$2'))
      if (n < 0 || assigned.has(section)) continue
      found = true; assigned.add(section)
      const word = config.slots[n]?.trim()
      if (word) tags[i] = { ...t, en: [word, strip(t.en, word)].filter(Boolean).join(', ') }
    }
  }
  const first = config.slots[0]?.trim()
  if (!found && first && !tags.some(t => t.en.toLowerCase() === first.toLowerCase())) {
    tags.unshift({ ...tags[0], en: first, weight: 1, section: undefined })
  }
  return { ...s, tags }
}
