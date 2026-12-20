<script setup lang="ts">
// Anime-style colour icons (Fluent Emoji Flat, MIT © Microsoft), bundled from src/assets/icons.
const files = import.meta.glob('../assets/icons/*.svg', { eager: true, query: '?url', import: 'default' }) as Record<string, string>
const MAP: Record<string, string> = {}
for (const [p, url] of Object.entries(files)) MAP[p.slice(p.lastIndexOf('/') + 1, -4)] = url
defineProps<{ name: string; size?: number | string }>()
// Original engraved marks for the studio. Other pictograms retain the bundled fallback.
const marks: Record<string,string> = {
  camera: 'M3 7H7L9 4H15L17 7H21V19H3Z M16 13A4 4 0 1 1 8 13A4 4 0 1 1 16 13 M18 10H19',
  speech: 'M3 5H21V17H14L9 21V17H3Z M7 9H17M7 13H14',
  sparkles: 'M10 3Q11 12 18 13Q11 14 10 22Q9 14 2 13Q9 12 10 3Z M18 2V9M15 5.5H21',
  import: 'M3 14V20H21V14M12 3V16M7 11L12 16L17 11',
  export: 'M3 14V20H21V14M12 16V3M7 8L12 3L17 8',
  link: 'M10 7L13 4A5 5 0 0 1 20 11L17 14M7 10L4 13A5 5 0 0 0 11 20L14 17M8 16L16 8',
  compass: 'M21 12A9 9 0 1 1 3 12A9 9 0 1 1 21 12 M17 7L14 14L7 17L10 10Z M10 10L14 14',
  book: 'M12 6Q7 3 2 5V19Q7 17 12 20Q17 17 22 19V5Q17 3 12 6V20 M5 9L9 10M15 10L19 9',
  picture: 'M2 4H22V20H2Z M2 17L8 11L13 16L17 12L22 17 M17 8A1.5 1.5 0 1 1 14 8A1.5 1.5 0 1 1 17 8',
  gear: 'M9 5L10 2H14L15 5L18 6L21 6L22 10L20 12L22 15L20 18L17 18L15 20L14 22H10L9 20L7 18H4L2 15L4 12L2 10L3 6H6Z M16 12A4 4 0 1 1 8 12A4 4 0 1 1 16 12',
  search: 'M16 9.5A6.5 6.5 0 1 1 3 9.5A6.5 6.5 0 1 1 16 9.5M14 14L21 21',
  palette: 'M12 2C2 2 0 14 6 19C10 23 15 22 14 18Q12 14 17 14C25 14 22 2 12 2Z M7 10H8M11 6.5H12M16 8H17M7 15H8',
  clipboard: 'M8 5H4V22H20V5H16M8 3H16V7H8Z M8 12H16M8 16H14',
}
</script>

<template>
  <svg v-if="marks[name]" class="ico" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" stroke-width="1.5" :style="size ? {width: `${size}px`, height: `${size}px`} : undefined"><path :d="marks[name]" /></svg>
  <img v-else-if="MAP[name]" :src="MAP[name]" class="ico" alt="" draggable="false"
    :style="size ? { width: typeof size === 'number' ? size + 'px' : size, height: typeof size === 'number' ? size + 'px' : size } : undefined" />
</template>
