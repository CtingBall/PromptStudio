<script setup lang="ts">
// AI actions on the current set: free-form edit, quick actions, variants,
// auto-classify, prompt/result-image review, reverse prompt. Every change can be undone.
// Every async action captures its target set up-front, so switching sets mid-run
// can never write the result onto the wrong set.
import { computed, ref } from 'vue'
import { aiReason } from '../lib/guide'
import type { PromptSet, Tag } from '../lib/types'
import { doc, touch, snapshot, promptText, buildTags, dedupe, settings, newSet, folders, allLabels } from '../lib/store'
import { aiEdit, aiVariants, aiClassify, aiReview, aiCritique, translateSetMissing, QUICK_ACTIONS, ctxOf, type ReviewResult } from '../lib/ai'
import { boxesToRegions, relsToRegions } from '../lib/layout'
import type { Region, Relation } from '../lib/types'
import { reversePicture, type GenResult } from '../lib/translate'
import { getImage } from '../lib/imagedb'
import Icon from './Icon.vue'
import { markUsed, isNew } from '../lib/usage'
import { applyFiling, draftKey, organizationKey } from '../lib/organize'

const props = defineProps<{ set: PromptSet }>()
const emit = defineEmits<{ (e: 'select', id: string): void; (e: 'toast', msg: string): void }>()

const instruction = ref('')
const nVar = ref(1)
const busy = ref('')
const note = ref('')
const undo = ref<{ id: string; tags: Tag[]; negative: string; name: string; regions?: Region[]; relations?: Relation[] } | null>(null)
const review = ref<ReviewResult | null>(null)
const reviewSet = ref<PromptSet | null>(null) // the set the current review was made for
let reviewedKey = ''
const fixReason = computed(() => {
  if (reviewSet.value !== props.set) return '请回到接受诊断的组后再应用。'
  if (draftKey(props.set) !== reviewedKey) return '原稿已变化，请重新诊断。'
  return review.value?.fix.sections.length ? '' : '本次诊断没有可用的修正版，请根据建议手动调整，或重新诊断。'
})
function useFix(asNew: boolean) {
  const source = reviewSet.value
  const fix = review.value?.fix
  if (busy.value || !source || !fix?.sections.length || fixReason.value) return
  if (asNew) addSetFrom(source, fix, source.name + ' 修正')
  else apply(source, fix)
  review.value = null
}

// Run fn with the set captured NOW; nothing inside reads props.set after an await.
async function job(label: string, fn: (set: PromptSet) => Promise<void>) {
  markUsed(/看图|点评|诊断/.test(label) ? 'review' : 'aiEdit')
  if (busy.value) { emit('toast', '正在执行：' + busy.value); return }
  const set = props.set
  busy.value = label
  note.value = ''
  try { await fn(set) } catch (e: any) { emit('toast', label + '失败：' + (e?.message || e)) } finally { busy.value = '' }
}

function withNeg(base: string, r: GenResult) { return dedupe([...base.split(','), ...r.negative]).join(', ') }

// GBC replies carry the whole-image caption separately; keep it as the Caption section
function sectionsOf(r: GenResult) {
  return r.caption && !r.sections.some((s) => s.name === 'Caption')
    ? [{ name: 'Caption', tags: [r.caption] }, ...r.sections] : r.sections
}
// new boxes (+ relations) from a reply; old boxes give back character/outfit links
function layoutOf(r: GenResult, old?: Region[]): { regions: Region[]; relations?: Relation[] } {
  const ids: string[] = []
  const regions = boxesToRegions(r.boxes, 0, old, ids)
  const relations = relsToRegions(r.relations, ids)
  return { regions, relations: relations.length ? relations : undefined }
}

function apply(set: PromptSet, r: GenResult) {
  if (!r.sections.length) throw new Error('模型没有返回可用的标签')
  snapshot(set, 'AI 修改前')
  undo.value = { id: set.id, tags: JSON.parse(JSON.stringify(set.tags)), negative: set.negative, name: set.name,
    regions: set.regions ? JSON.parse(JSON.stringify(set.regions)) : undefined,
    relations: set.relations ? JSON.parse(JSON.stringify(set.relations)) : undefined }
  set.tags = buildTags(settings().genPrefix, sectionsOf(r))
  if (set.regions?.length && r.boxes.length) {
    const l = layoutOf(r, set.regions)
    set.regions = l.regions
    // no new relations in the reply: keep old ones whose boxes still exist
    set.relations = l.relations || set.relations?.filter((x) => x.ids.every((id) => l.regions.some((g) => g.id === id)))
  }
  if (r.negative.length) set.negative = withNeg(settings().genNegative, r)
  if (r.name && /^(未命名|生成|示例|返图|布局|参考图)/.test(set.name)) set.name = r.name
  touch(set)
  if (r.removed.length) note.value = '已过滤：' + r.removed.join('；')
  if (settings().autoTranslate) translateSetMissing(set).catch(() => {})
}
function undoLast() {
  const u = undo.value
  const s = doc.sets.find((x) => x.id === u?.id)
  if (!u || !s) return
  snapshot(s, '撤销 AI 修改前')
  s.tags = u.tags
  s.negative = u.negative
  s.name = u.name
  if (u.regions) s.regions = u.regions
  s.relations = u.relations
  touch(s)
  undo.value = null
}

function addSetFrom(from: PromptSet, r: GenResult, name: string, picture?: HTMLImageElement): PromptSet {
  const s = newSet(r.name || name)
  s.tags = buildTags(settings().genPrefix, sectionsOf(r), !!picture)
  s.negative = withNeg(settings().genNegative, r)
  s.category = from.category
  s.folder = from.folder
  s.labels = from.labels ? [...from.labels] : undefined
  if (picture) {
    Object.assign(s, layoutOf(r))
    s.canvas = { w: picture.naturalWidth, h: picture.naturalHeight }
    s.chars = [...new Set(r.boxes.flatMap(b => b.cid ? [b.cid] : []))].map(id => ({ id, name: id }))
  } else if (from.regions?.length) {
    if (r.boxes.length) {
      const l = layoutOf(r, from.regions)
      s.regions = l.regions
      s.relations = l.relations
    } else {
      s.regions = JSON.parse(JSON.stringify(from.regions))
      if (from.relations) s.relations = JSON.parse(JSON.stringify(from.relations))
    }
    s.canvas = from.canvas ? { ...from.canvas } : undefined
  }
  if (!picture && from.chars) s.chars = JSON.parse(JSON.stringify(from.chars))
  doc.sets.unshift(s)
  if (settings().autoTranslate) translateSetMissing(s).catch(() => {})
  return s
}

const run = (text: string) => text.trim() && job('AI 修改', async (set) => {
  const before = draftKey(set)
  const result = await aiEdit(promptText(set, true), set.negative, text, undefined, 0.5, ctxOf(set))
  if (!doc.sets.includes(set) || draftKey(set) !== before) throw new Error('原稿已变化，没有覆盖本地内容')
  apply(set, result)
})
const variants = () => job('生成变体', async (set) => {
  const n = Math.min(8, Math.max(1, Math.round(Number(nVar.value) || 1)))
  nVar.value = n
  const rs = await aiVariants(promptText(set, true), set.negative, n, instruction.value.trim(), ctxOf(set))
  if (!rs.length) throw new Error('没有成功的变体')
  rs.forEach((r, i) => addSetFrom(set, r, `${set.name} 变体${i + 1}`))
  emit('toast', `已新建 ${rs.length} 个变体组`)
})
const filing = ref<{ target: PromptSet; before: string; result: Awaited<ReturnType<typeof aiClassify>> }>()
const classify = () => job('AI 整理', async (set) => {
  filing.value = undefined
  const before = organizationKey(set)
  const result = await aiClassify(promptText(set, true), folders.value, allLabels.value)
  filing.value = { target: set, before, result }
})
function confirmFiling() {
  const f = filing.value
  if (!f || f.target !== props.set || busy.value) return
  filing.value = undefined
  if (!doc.sets.includes(f.target) || organizationKey(f.target) !== f.before) return emit('toast', '原稿或分类已变化，请重新整理')
  applyFiling(f.target, f.result)
  touch(f.target)
  emit('toast', '整理完成，组名与提示词已保留')
}
async function diagnose(set: PromptSet, img?: string) {
  review.value = null
  const before = draftKey(set)
  const args = [promptText(set, true), set.negative] as const
  const result = img ? await aiReview(...args, img, ctxOf(set)) : await aiCritique(...args, ctxOf(set))
  reviewedKey = before
  reviewSet.value = set
  review.value = result
}
const critique = () => job('提示词诊断', async (set) => {
  await diagnose(set)
})

// called from App when the gallery asks for it
function reviewImage(id: string) {
  return job('返图诊断', async (set) => {
    const img = await getImage(id)
    if (!img) throw new Error('找不到图片')
    await diagnose(set, img)
  })
}
function reverseImage(id: string) {
  return job('反推', async (set) => {
    const img = await getImage(id)
    if (!img) throw new Error('找不到图片')
    const s0 = settings()
    const picture = new Image()
    picture.src = img
    await picture.decode()
    const r = await reversePicture(s0.model, [img], instruction.value.trim(), s0)
    const s = addSetFrom(set, r, `${set.name} 反推`, picture)
    s.shots = [{ id, at: Date.now() }]
    emit('select', s.id)
  })
}
defineExpose({ reviewImage, reverseImage })
</script>

<template>
  <div class="card atelier" :aria-busy="!!busy">
    <div class="card-head">
      <strong class="card-title"><svg class="nib" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M16 2 26 16 20 24H12L6 16Z M16 2V14M11 27H21M13 30H19"/><circle cx="16" cy="16" r="2"/><path d="M1 16H6M26 16H31M5 9Q16 3 27 9"/></svg> AI 工具<i v-if="isNew('aiEdit')" class="dot" /></strong>
      <span class="spacer" />
      <span v-if="busy" class="muted" style="font-size: 12px">{{ busy }}中…</span>
      <button v-if="undo && undo.id === set.id && !busy" class="ghost sm" @click="undoLast">↶ 撤销上次 AI 修改</button>
    </div>

    <div class="tools">
      <button :disabled="!!busy" v-guide="{ reason: aiReason('review') }" title="先查看建议，不直接改稿" @click="critique"><Icon name="search" />诊断提示词</button>
      <button :disabled="!!busy" v-guide="{ reason: aiReason('classify') }" title="预览分级、文件夹和组标签，不改组名或提示词" @click="classify">自动分级整理</button>
    </div>
    <div v-if="filing" class="filing" role="status">
      <strong>整理预览 · {{ filing.target.name }}</strong>
      <div>分级：{{ filing.result.category || '不变' }}　文件夹：{{ filing.result.folder || '不变' }}</div>
      <div v-if="filing.result.labels.length">组标签：{{ filing.result.labels.join('、') }}</div>
      <p>{{ filing.result.reason }}</p>
      <small v-if="filing.target !== set">请切回原组确认</small>
      <div class="row"><button v-if="filing.target === set" class="primary" :disabled="!!busy" @click="confirmFiling">仅应用分类信息</button><button @click="filing = undefined">取消</button></div>
    </div>
    <small class="muted">诊断与整理只预览，不改原稿</small>
    <div class="rule">改写原稿</div>
    <textarea id="ai-instruction" v-model="instruction" rows="2"
      placeholder="例如：改成雨夜，增加街灯倒影…" />
    <div class="row wrap" style="margin-top: 6px; gap: 6px">
      <button class="primary" :disabled="!!busy" @click="run(instruction.trim())"
        v-guide="{ reason: !instruction.trim() ? '请先写下修改要求，例如「改成雨夜」。' : aiReason('edit'), target: !instruction.trim() ? '#ai-instruction' : undefined }">按描述修改</button>
      <span class="spacer" />
      <input v-model.number="nVar" aria-label="变体组数量" type="number" min="1" max="8" style="width: 52px" />
      <button :disabled="!!busy" v-guide="{ reason: aiReason('edit') }" title="另存 1–8 组，描述可留空" @click="variants">另存变体</button>
    </div>

    <div class="pills" style="margin-top: 8px">
      <button v-for="a in QUICK_ACTIONS" :key="a.label" class="pill" :disabled="!!busy" :title="a.text"
        v-guide="{ reason: aiReason('edit') }" @click="run(a.text)">{{ a.label }}</button>
    </div>
    <p v-if="note" class="muted" style="font-size: 12px; margin: 6px 0 0">{{ note }}</p>

    <div v-if="review" class="review">
      <div class="row">
        <strong>诊断</strong>
        <span v-if="reviewSet" class="muted" style="font-size: 12px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
          :style="{ color: reviewSet.id !== set.id ? 'var(--c-sfw)' : '' }">针对：{{ reviewSet.name }}</span>
        <span class="score" :style="{ color: review.score >= 75 ? 'var(--accent2)' : review.score >= 50 ? 'var(--c-sfw)' : 'var(--danger)' }">
          {{ review.score }} 分</span>
        <span class="spacer" />
        <button class="ghost sm" @click="review = null">✕</button>
      </div>
      <p style="margin: 6px 0">{{ review.summary }}</p>
      <div v-if="review.missing.length"><b>缺失/不足：</b>{{ review.missing.join('；') }}</div>
      <div v-if="review.extra.length"><b>问题：</b>{{ review.extra.join('；') }}</div>
      <ul v-if="review.suggestions.length" style="margin: 6px 0; padding-left: 18px">
        <li v-for="(x, i) in review.suggestions" :key="i">{{ x }}</li>
      </ul>
      <div class="row" style="gap: 6px">
        <button :disabled="!!busy" class="primary" v-guide="{ reason: fixReason }" @click="useFix(false)">应用修正版（可撤销）</button>
        <button :disabled="!!busy" v-guide="{ reason: fixReason }" @click="useFix(true)">另存为新组</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.nib { width: 23px; height: 23px; color: var(--gold) }
.tools { display:grid; grid-template-columns:repeat(auto-fit,minmax(112px,1fr)); gap:6px; margin-bottom:5px }
.tools button { color:var(--silver); border-color:var(--hairline); min-height:35px; font-weight:600 }
.rule { display:flex; align-items:center; gap:9px; color:var(--gold); font-size:12px; letter-spacing:.12em; margin:14px 0 7px }
.rule::after { content:''; flex:1; height:1px; background:linear-gradient(90deg,var(--hairline),transparent) }
.filing { border-inline-start:2px solid var(--gold); background:var(--paper); padding:10px; font-size:13px; line-height:1.7; overflow-wrap:anywhere }
.filing p { margin:4px 0 8px; color:var(--muted) }
@media (prefers-reduced-motion:no-preference) {
  .filing { animation:unfold .2s ease-out }
  [aria-busy=true] .nib { animation:ink 1.2s ease-in-out infinite alternate }
}
@keyframes unfold { from { opacity:0; transform:translateY(-4px) } }
@keyframes ink { to { transform:rotate(-15deg); color:var(--silver) } }
</style>
