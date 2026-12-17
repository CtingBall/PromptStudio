<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Entry } from '../../community/protocol.ts'
import { members, parameters } from '../lib/discover'

const props = defineProps<{ item: Entry }>()
const params = computed(() => parameters(props.item))
const groups = computed(() => members(props.item))
const pictures = computed(() => {
  const { preview, extras, bundle } = props.item
  return preview ? [preview, ...(extras ?? [])].map((src, i) => ({
    src, label: i === 0 && bundle ? '合集封面' : `返图 ${i + 1}`,
  })) : []
})

const shown = ref(new Set<string>())
watch([() => props.item, () => props.item.number], () => shown.value.clear())
function toggle(label: string) {
  if (shown.value.has(label)) shown.value.delete(label)
  else shown.value.add(label)
}
</script>

<template>
  <div class="admin-detail">
    <div class="meta">
      <time :datetime="item.created" :title="item.created">投稿于 {{ new Date(item.created).toLocaleString('zh-CN') }}</time>
      <span>{{ groups.length }} 组 · {{ pictures.length + (item.partImages?.filter(Boolean).length ?? 0) }} 张图</span>
    </div>
    <dl v-if="params.length">
      <div v-for="[label, value] in params" :key="label"><dt>{{ label }}</dt><dd>{{ value }}</dd></div>
    </dl>
    <button v-for="{ src, label } in pictures" :key="label" type="button" :aria-expanded="shown.has(label)" @click="toggle(label)">
      {{ label }} · {{ shown.has(label) ? '收起' : '点击显示' }}
      <img v-if="shown.has(label)" :src="src" :alt="label" />
    </button>
    <section v-for="(group, i) in groups" :key="i">
      <h4 v-if="item.bundle">第 {{ i + 1 }} 组 · {{ group.name }}</h4>
      <button v-if="item.bundle && group.preview" type="button" :aria-expanded="shown.has(`组${i}`)" @click="toggle(`组${i}`)">
        第 {{ i + 1 }} 组返图 · {{ shown.has(`组${i}`) ? '收起' : '点击显示' }}
        <img v-if="shown.has(`组${i}`)" :src="group.preview" :alt="`第 ${i + 1} 组返图`" />
      </button>
      <small v-else-if="item.partImages">本组未附图</small>
      <div class="label">正向提示词 · {{ group.tags.length }}</div>
      <p><template v-for="(tag, j) in group.tags" :key="j"><span v-if="j">, </span><strong v-if="tag.section">[{{ tag.section }}] </strong>{{ tag.weight === 1 ? tag.en : `(${tag.en}:${tag.weight})` }}</template></p>
      <div class="label">负向提示词</div>
      <p>{{ group.negative || '无' }}</p>
    </section>
  </div>
</template>

<style scoped>
.admin-detail { min-width:0; overflow-wrap:anywhere; line-height:1.65; color:var(--text); user-select:text }
.meta, dl, dl div { display:flex; flex-wrap:wrap; gap:4px 14px }
.meta { justify-content:space-between }
.meta, dt, small, .label { color:var(--muted); font-size:12px }
dl { margin:8px 0; padding:8px 10px; background:var(--bg); border-radius:10px }
dl div { min-width:0; gap:0 6px; align-items:baseline }
dd, p, h4 { margin:0; white-space:pre-wrap }
section { border-top:1px solid var(--border); margin-top:12px; padding-top:6px }
h4, .label { margin-top:6px }
strong { color:var(--accent); font-weight:500 }
button { display:block; width:100%; height:auto; white-space:normal; margin-top:8px; padding:10px; border:1px dashed var(--border2); border-radius:10px; color:var(--accent); background:var(--accent-soft); cursor:pointer }
button:hover, button:focus-visible { border-color:var(--accent) }
img { display:block; max-width:100%; height:auto; margin:8px auto 0; border-radius:6px }
</style>
