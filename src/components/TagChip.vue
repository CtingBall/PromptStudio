<script setup lang="ts">
// One tag: English + Chinese line. Double-click a line to edit it in a box that
// grows with the text (width up to 32em, then wraps and grows in height).
import { ref, nextTick } from 'vue'
import { editedField } from '../lib/tags'
import type { Tag } from '../lib/types'
import { lookup, remember } from '../lib/store'

const props = defineProps<{ tag: Tag }>()
const emit = defineEmits<{ (e: 'remove'): void; (e: 'change'): void }>()

const editing = ref<'none' | 'en' | 'zh'>('none')
const box = ref<HTMLTextAreaElement>()
const setBox = (el: unknown) => { if (el) box.value = el as HTMLTextAreaElement }

function fit() {
  const el = box.value
  if (!el) return
  const text = el.value || el.placeholder || ' '
  // CJK chars are ~2ch wide
  const len = Math.max(...text.split('\n').map((l) => [...l].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 2 : 1), 0)))
  el.style.width = `min(32em, ${Math.max(6, len + 2)}ch)`
  el.style.height = 'auto'
  el.style.height = el.scrollHeight + 2 + 'px'
}

const draft = ref('')
let original = ''
async function startEdit(which: 'en' | 'zh') {
  draft.value = original = props.tag[which]
  editing.value = which
  await nextTick()
  // stop the draggable wrapper from hijacking text selection while editing
  const w = box.value?.closest('[draggable]') as HTMLElement | null
  if (w) w.draggable = false
  fit()
  box.value?.focus()
  box.value?.select()
}

function endEdit() {
  const w = box.value?.closest('[draggable]') as HTMLElement | null
  if (w) w.draggable = true
  editing.value = 'none'
}
function commit() {
  if (editing.value === 'none') return
  const which = editing.value
  endEdit()
  const t = props.tag
  const next = editedField(t[which], original, draft.value)
  if (next === undefined) return
  if (which === 'en' && !next) { emit('remove'); return }
  t[which] = next
  if (which === 'en' && t.en.toLowerCase() !== original.toLowerCase()) {
    // the old Chinese gloss belongs to the old word
    t.zh = lookup(t.en.toLowerCase())
  }
  if (which === 'zh' && t.zh) remember(t.en, t.zh)
  emit('change')
}
function cancel() {
  if (editing.value === 'none') return
  endEdit() // blur fires afterwards but editing is already 'none'
}

function bump(delta: number) {
  props.tag.weight = Math.min(2, Math.max(0.1, Math.round((props.tag.weight + delta) * 100) / 100))
  emit('change')
}
</script>

<template>
  <div class="tag-chip" :class="{ editing: editing !== 'none' }" :title="tag.en + (tag.zh ? '  →  ' + tag.zh : '') + '\n双击修改，拖动排序'">
    <span v-if="tag.weight !== 1" class="w">{{ tag.weight }}</span>
    <template v-for="k in (['en', 'zh'] as const)" :key="k">
      <textarea v-if="editing === k" :ref="setBox" v-model="draft" class="chip-edit" rows="1"
        :title="k === 'en' ? '回车确认，Esc 取消。清空英文会删除标签。' : '回车确认，Esc 取消。新译文会记入词典。'"
        :placeholder="k === 'zh' ? '中文' : 'english tag'" draggable="false"
        @input="fit" @blur="commit" @keydown.enter.exact="!$event.isComposing && ($event.preventDefault(), commit())" @keydown.esc.prevent="cancel"
        @dragstart.stop.prevent @pointerdown.stop />
      <span v-else :class="k" @dblclick="startEdit(k)">{{ tag[k] || (k === 'en' ? '…' : '（未译）') }}</span>
    </template>
    <div class="chip-ctl">
      <button v-guide="{ reason: tag.weight <= 0.1 ? '已达到最低权重 0.1。' : '' }" class="ghost" title="降低权重 0.1" @click="bump(-0.1)">−</button>
      <button v-guide="{ reason: tag.weight >= 2 ? '已达到最高权重 2。' : '' }" class="ghost" title="提高权重 0.1" @click="bump(0.1)">＋</button>
      <button class="ghost danger" title="删除" @click="emit('remove')">×</button>
    </div>
  </div>
</template>
