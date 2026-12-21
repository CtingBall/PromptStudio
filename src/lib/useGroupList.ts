import { computed, reactive, ref, watch } from 'vue'
import { groupMatcher, type GroupFilters } from './groupSearch'
import { getImage, imageCache } from './imagedb'
import type { PromptSet } from './types'

export function useGroupList(source: () => PromptSet[], size: number, mode: 'pages' | 'more', selectedShots: () => (string | undefined)[]) {
  const filters = reactive<GroupFilters>({ query: '', category: '', dateFrom: '', dateTo: '' })
  const matches = computed(() => source().filter(groupMatcher(filters)))
  const page = ref(0)
  const pages = computed(() => Math.ceil(matches.value.length / size))
  const visible = computed(() => matches.value.slice(mode === 'pages' ? page.value * size : 0, (page.value + 1) * size))
  watch(filters, () => page.value = 0)
  watch(pages, n => page.value = Math.max(0, Math.min(page.value, n - 1)))
  watch(() => [...visible.value.map(s => s.shots?.[0]?.id), ...selectedShots()], ids => {
    for (const id of new Set(ids)) if (id && !imageCache[id]) getImage(id).catch(() => undefined)
  }, { immediate: true })
  return { filters, matches, visible, page, pages }
}

// Never resolve links from imported libraries as remote thumbnails.
export function thumbnail(id?: string) {
  const src = id && imageCache[id]
  return src && /^data:image\/(png|jpeg|webp);base64,/i.test(src) ? src : undefined
}
