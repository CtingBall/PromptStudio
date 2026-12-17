<script setup lang="ts">
// Canvas size + snap grid + box list around BBoxEditor. Mutates the given
// regions array / canvas object in place (they live on a PromptSet or in the
// generate dialog).
import { ref, computed } from 'vue'
import BBoxEditor from './BBoxEditor.vue'
import type { Region, Char, Relation } from '../lib/types'
import { describeBox } from '../lib/translate'

const props = defineProps<{
  regions: Region[]
  canvas: { w: number; h: number }
  background?: string
  chars?: Char[]
  gbc?: boolean            // show per-box tags / names
  relations?: Relation[]   // GBC relations between boxes (edited in place)
}>()
const emit = defineEmits<{ (e: 'change'): void }>()
function addRel() {
  const r = props.regions
  if (r.length < 2 || !props.relations) return
  props.relations?.push({ ids: [r[0].id, r[1].id], text: '' })
  emit('change')
}
// character ids available for char / speaker selects
const cids = computed(() => {
  const ids = new Set<string>(['A', 'B', 'C', 'D'])
  for (const c of props.chars || []) ids.add(c.id)
  for (const r of props.regions) if (r.cid) ids.add(r.cid)
  return [...ids].sort()
})
const cname = (id: string) => props.chars?.find((c) => c.id === id)?.name
const cout = (id?: string) => props.chars?.find((c) => c.id === id)?.outfit
function setKind(r: Region) {
  if (r.kind === 'char' && !r.cid) r.cid = cids.value.find((id) => !props.regions.some((x) => x.cid === id)) || 'A'
  emit('change')
}

// Aspect ratio + total pixels → size rounded to multiples of 16.
const RATIOS: Array<[string, number, number]> = [
  ['1:1', 1, 1], ['2:3', 2, 3], ['3:2', 3, 2], ['3:4', 3, 4], ['4:3', 4, 3],
  ['9:16', 9, 16], ['16:9', 16, 9], ['21:9', 21, 9],
]
const PIXELS = [
  { label: '1MP', v: 1024 * 1024 },
  { label: '1.5MP', v: 1536 * 1024 },
  { label: '2MP', v: 2048 * 1024 },
]
const mp = ref(PIXELS[0].v)
const r16 = (v: number) => Math.max(256, Math.round(v / 16) * 16)
const ratioIdx = computed({
  get: () => RATIOS.findIndex(([, a, b]) => Math.abs(props.canvas.w / props.canvas.h - a / b) < 0.02),
  set: (i: number) => { if (i >= 0) applyRatio(i) },
})
function applyRatio(i: number) {
  const [, a, b] = RATIOS[i]
  props.canvas.w = r16(Math.sqrt((mp.value * a) / b))
  props.canvas.h = r16(Math.sqrt((mp.value * b) / a))
  emit('change')
}
function onMp() { if (ratioIdx.value >= 0) applyRatio(ratioIdx.value) }
const grid = ref(8)
const selected = ref('')

function remove(id: string) {
  const i = props.regions.findIndex((r) => r.id === id)
  if (i >= 0) props.regions.splice(i, 1)
  if (props.relations) {
    for (let k = props.relations.length - 1; k >= 0; k--) if (props.relations[k].ids.includes(id)) props.relations.splice(k, 1)
  }
  if (selected.value === id) selected.value = ''
  emit('change')
}
function clearAll() {
  if (!props.regions.length && !props.relations?.length) return
  if (!confirm(props.relations?.length ? '清空所有框及其关系？' : '清空所有框？')) return
  props.regions.splice(0)
  props.relations?.splice(0)
  selected.value = ''
  emit('change')
}
function onKey(e: KeyboardEvent) {
  const t = e.target as HTMLElement
  if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable) return
  if ((e.key === 'Delete' || e.key === 'Backspace') && selected.value) remove(selected.value)
}
</script>

<template>
  <div tabindex="0" style="outline: none" @keydown="onKey">
    <p class="guide-note">选画布比例或输入宽高 → 在空白处拖出框 → 按编号选类型、填写框内内容。关闭吸附可自由定位。</p>
    <div class="row" style="gap: 6px; flex-wrap: wrap; margin-bottom: 8px">
      <button v-for="(r, i) in RATIOS" :key="r[0]" :class="ratioIdx === i ? 'primary' : 'ghost'"
        style="padding: 2px 8px" @click="ratioIdx = i">{{ r[0] }}</button>
      <select v-model.number="mp" style="width: auto" title="总像素" @change="onMp">
        <option v-for="p in PIXELS" :key="p.v" :value="p.v">{{ p.label }}</option>
      </select>
      <span class="muted" style="font-size: 12px">自定义</span>
      <input v-model.number="canvas.w" type="number" step="16" min="256" max="4096" style="width: 76px" @change="emit('change')" />
      ×
      <input v-model.number="canvas.h" type="number" step="16" min="256" max="4096" style="width: 76px" @change="emit('change')" />
      <label class="muted">吸附网格
        <select v-model.number="grid" style="width: auto">
          <option :value="0">关</option>
          <option :value="4">4×4</option>
          <option :value="8">8×8</option>
          <option :value="12">12×12</option>
          <option :value="16">16×16</option>
        </select>
      </label>
      <span class="spacer" />
      <button v-guide="{ reason: regions.length || relations?.length ? '' : '画布已空。拖动画布空白处即可新建区域。', target: '.bbox-canvas' }" class="ghost danger" @click="clearAll">清空</button>
    </div>

    <BBoxEditor v-model:selected="selected" :regions="regions" :canvas="canvas" :grid="grid"
      :background="background" @change="emit('change')" />
    <p v-if="regions.length" class="muted" style="font-size: 12px; margin: 6px 0">
      拖框移动，拖白色角点缩放。选中后按 Delete 删除框及关联关系。
    </p>

    <div style="display: flex; flex-direction: column; gap: 6px">
      <div v-for="(r, i) in regions" :key="r.id" class="row"
        :style="{ gap: '6px', padding: '4px', borderRadius: '6px', flexWrap: 'wrap', background: r.id === selected ? 'var(--panel2)' : '' }"
        @click="selected = r.id">
        <span class="badge" :style="{ color: `hsl(${(i * 67) % 360} 85% 60%)` }">#{{ i + 1 }}</span>
        <span class="muted" style="font-size: 12px; width: 120px">{{ describeBox(r) }}</span>
        <select v-model="r.kind" style="width: auto" title="物体（也用于分镜格）/ 角色 / 文字" @change="setKind(r)">
          <option :value="undefined">物体</option>
          <option value="char">角色</option>
          <option value="text">文字</option>
        </select>
        <select v-if="r.kind === 'char'" v-model="r.cid" style="width: auto" title="这是哪个角色" @change="emit('change')">
          <option v-for="id in cids" :key="id" :value="id">{{ id }}{{ cname(id) ? ' ' + cname(id) : '' }}</option>
        </select>
        <input v-if="r.kind === 'char'" v-model="r.outfit" :placeholder="'服装：' + (cout(r.cid) || '未设') + '（填写则替换）'" style="width: 160px" title="只改这个框的服装；留空用角色默认服装" @change="emit('change')" />
        <select v-if="r.kind === 'text'" v-model="r.speaker" style="width: auto" title="谁说的（招牌/标题选「无」）" @change="emit('change')">
          <option :value="undefined">无人说</option>
          <option v-for="id in cids" :key="id" :value="id">{{ id }}{{ cname(id) ? ' ' + cname(id) : '' }} 说</option>
        </select>
        <input v-if="r.kind === 'text'" v-model="r.desc" placeholder="气泡样式（可空）" style="width: 140px" @change="emit('change')" />
        <input v-model="r.text" :placeholder="r.kind === 'text' ? '要画出来的文字，例如：MOSS' : '框里有什么，例如：持剑少女 / 满月 / 倒塌的钟楼'" style="flex: 1" @change="emit('change')" />
        <button class="ghost danger" :title="`删除 #${i + 1} 及其关系`" style="padding: 0 6px" @click.stop="remove(r.id)">×</button>
        <div v-if="gbc && r.kind !== 'text'" class="row" style="flex-basis: 100%; gap: 6px; padding-left: 28px">
          <input v-if="r.kind !== 'char'" v-model="r.label" placeholder="名称（如 umbrella）" style="width: 120px" title="GBC 里这个框的名字" @change="emit('change')" />
          <input v-model="r.tags" placeholder="这个框的标签，逗号分隔：动作、表情、服装、配饰…" style="flex: 1" title="GBC 每个框下面的 tags: 行" @change="emit('change')" />
        </div>
      </div>
    </div>

    <div v-if="relations" style="display: flex; flex-direction: column; gap: 6px; margin-top: 8px">
      <div class="row" style="gap: 6px">
        <b style="font-size: 13px">框之间的关系</b>
        <span class="muted" style="font-size: 12px">选两个框，写下动作或前后位置。留空不输出到 GBC。</span>
        <button class="ghost" style="margin-left: auto" v-guide="{ reason: regions.length < 2 ? '请先画出至少两个框，再添加框之间的关系。' : '', target: '.bbox-canvas' }" @click="addRel">+ 关系</button>
      </div>
      <div v-for="(rel, k) in relations" :key="k" class="row" style="gap: 6px">
        <select v-model="rel.ids[0]" style="width: auto" @change="emit('change')">
          <option v-for="(r, i) in regions" :key="r.id" :value="r.id">#{{ i + 1 }} {{ describeBox(r) }}</option>
        </select>
        <select v-model="rel.ids[1]" style="width: auto" @change="emit('change')">
          <option v-for="(r, i) in regions" :key="r.id" :value="r.id">#{{ i + 1 }} {{ describeBox(r) }}</option>
        </select>
        <input v-model="rel.text" placeholder="例如：the girl holds the umbrella over the boy" style="flex: 1" @change="emit('change')" />
        <button class="ghost danger" title="删除这条关系，保留两个框" style="padding: 0 6px" @click="relations.splice(k, 1); emit('change')">×</button>
      </div>
    </div>
  </div>
</template>
