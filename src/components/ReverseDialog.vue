<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { aiReason } from '../lib/guide'
import { aiDraft, readReverseFile, type ReverseDraft } from '../lib/reverse'
import { buildTags, doc, folders, newSet, settings } from '../lib/store'
import { FORMAT_LABEL } from '../lib/types'
import { fileToDataUrl } from '../lib/image'
import { putImage } from '../lib/imagedb'
import { uid } from '../lib/tags'
import { reversePicture, type GenResult } from '../lib/translate'
import { focuses, detailViews, type Focus } from '../lib/vision'
import { boxesToRegions, relsToRegions } from '../lib/layout'
import { genInfo, infoLine } from '../lib/pngmeta'

const props = defineProps<{ hidden: boolean }>()
const emit = defineEmits<{ close: []; minimize: []; select: [id: string]; toast: [msg: string] }>()
const picker = ref<HTMLInputElement>()
const panel = ref<HTMLElement>()
const preview = ref<HTMLImageElement>()
const hover = ref(false)
const file = ref<Awaited<ReturnType<typeof readReverseFile>>>()
const ai = ref<{ draft: ReverseDraft; result: GenResult }>()
const useAi = ref(false)
const draft = computed(() => useAi.value ? ai.value?.draft : file.value?.draft)
const details = computed(() => {
  const info = genInfo(file.value?.meta?.raw)
  return info && infoLine(info)
})
const instruction = ref('')
const focus = ref<Focus>('auto')
const detail = ref(false)
let original: File | undefined
const lines = computed(() => ai.value?.result.boxes.filter(b => b.kind === 'text') || [])
const transcript = computed(() => lines.value.map(b => `${b.label || '文字'}${b.speaker ? ' · ' + b.speaker : ''}：${b.text}`).join('\n'))
const folder = ref('')
const attach = ref(true)
const format = ref(settings().genFormat)
const model = computed(() => settings().routes?.generate?.model?.trim() || settings().model)
const busy = ref<'read' | 'ai' | 'save' | ''>('')
const error = ref('')
const dirty = ref(false)
const previous = document.activeElement
let request: AbortController | undefined
function cancel() {
  request?.abort()
  request = undefined
  busy.value = ''
  error.value = '已取消反推，草稿已保留。已发送的请求仍可能计费。'
}
defineExpose({ cancel, busy, error })
watch(() => props.hidden, hidden => { if (!hidden) panel.value?.focus() }, { flush: 'post' })

function close() {
  if (busy.value === 'save') return
  if (busy.value === 'ai') return emit('minimize')
  if ((dirty.value || ai.value) && !confirm('放弃未保存的草稿？')) return
  emit('close')
}

async function load(files?: FileList | null) {
  hover.value = false
  if (!files?.length || busy.value) return
  if ((dirty.value || ai.value) && !confirm('换图将清空当前草稿，继续吗？')) return
  busy.value = 'read'
  error.value = ''
  try {
    const input = Array.from(files)
    const next = await readReverseFile(input, fileToDataUrl)
    original = input[0]
    if (file.value) instruction.value = ''
    file.value = next
    ai.value = undefined
    useAi.value = dirty.value = false
  } catch (e) {
    error.value = (e as Error).message + (file.value ? '。仍在预览上一张图片。' : '')
  } finally { busy.value = '' }
}
function choose(e: Event) {
  const input = e.target as HTMLInputElement
  load(input.files)
  input.value = ''
}
function paste(e: ClipboardEvent) {
  if (props.hidden || !e.clipboardData?.files.length) return
  e.preventDefault()
  e.stopPropagation()
  load(e.clipboardData.files)
}
onMounted(() => {
  panel.value?.focus()
  window.addEventListener('paste', paste, true)
})
onBeforeUnmount(() => {
  request?.abort()
  window.removeEventListener('paste', paste, true)
  if (previous instanceof HTMLElement) previous.focus()
})

async function run() {
  const source = file.value
  if (!source || busy.value) return
  if (ai.value && !confirm('重新反推将再次发送图片并替换 AI 草稿，继续吗？')) return
  busy.value = 'ai'
  const ctrl = request = new AbortController()
  error.value = ''
  try {
    const s = settings()
    const images = [source.image, ...(detail.value && original ? await detailViews(original) : [])]
    ctrl.signal.throwIfAborted()
    const result = await reversePicture(s.model, images, instruction.value.trim(), { ...s, genFormat: format.value }, focus.value, ctrl.signal)
    ctrl.signal.throwIfAborted()
    ai.value = { result, draft: aiDraft(result, source.draft.name) }
    useAi.value = true
    if (props.hidden) emit('toast', '图片反推完成，点右下角查看草稿')
  } catch (e) {
    if (!ctrl.signal.aborted) {
      error.value = '反推失败：' + (e as Error).message
      if (props.hidden) emit('toast', '图片反推失败，点右下角查看')
    }
  } finally { if (request === ctrl) { request = undefined; busy.value = '' } }
}
async function copy(text: string) {
  if (!text.trim()) return
  try { await navigator.clipboard.writeText(text); emit('toast', '已复制提示词') }
  catch { emit('toast', '无法访问剪贴板，请选中文字后手动复制') }
}
async function save() {
  const d = draft.value
  if (!d || !file.value || busy.value) return
  busy.value = 'save'
  error.value = ''
  try {
    const set = newSet(d.name.trim() || '图片反推', d.positive)
    if (!d.positive.trim() || !set.tags.length) throw new Error('请填写有效的正向提示词')
    set.negative = d.negative.trim()
    set.folder = folder.value.split('/').map(s => s.trim()).filter(Boolean).join('/') || undefined
    const r = useAi.value && ai.value?.result
    if (r && d.positive === aiDraft(r, '').positive) {
      const sections = [...r.sections]
      if (r.caption && !sections.some(s => s.name === 'Caption')) sections.unshift({ name: 'Caption', tags: [r.caption] })
      set.tags = buildTags('', sections, true)
    }
    if (r && r.boxes.length) {
      const ids: string[] = []
      set.regions = boxesToRegions(r.boxes, 0, undefined, ids)
      set.relations = relsToRegions(r.relations, ids)
      set.chars = [...new Set(r.boxes.flatMap(b => b.cid ? [b.cid] : []))].map(id => ({ id, name: id }))
      const img = preview.value
      if (img?.naturalWidth) set.canvas = { w: img.naturalWidth, h: img.naturalHeight }
    }
    if (attach.value) {
      const id = uid('img')
      await putImage(id, file.value.image)
      set.shots = [{ id, at: Date.now(), meta: file.value.meta?.raw }]
    }
    doc.sets.unshift(set)
    emit('select', set.id)
    emit('toast', '已新建提示词组：' + set.name)
    emit('close')
  } catch (e) { error.value = '保存失败：' + (e as Error).message }
  finally { busy.value = '' }
}
</script>

<template>
  <div class="modal-mask" @dragover.prevent.stop @drop.prevent.stop="load($event.dataTransfer?.files)" @keydown.stop @keydown.esc.prevent="close">
    <section ref="panel" class="modal reverse" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="reverse-title">
      <div class="row">
        <h3 id="reverse-title"><Icon name="picture" /> 图片反推</h3>
        <span class="spacer" />
        <template v-if="busy === 'ai'">
          <button class="sm" @click="cancel">取消反推</button>
          <button class="primary sm" @click="emit('minimize')">后台运行</button>
        </template>
        <button v-else class="ghost sm" :disabled="busy === 'save'" @click="close">关闭</button>
      </div>
      <p class="guide-note">选图后先看本地草稿，也可用 AI 推测提示词。核对正向词后，将当前草稿保存为新组。</p>
      <div class="workbench">
        <div class="column">
          <input ref="picker" hidden type="file" accept="image/png,image/jpeg,image/webp" @change="choose" />
          <button class="target" :class="{ hover }" :disabled="!!busy" aria-label="选择或更换图片" @click="picker?.click()"
            @dragover.prevent="hover = true" @dragleave="hover = false">
            <img v-if="file" ref="preview" :src="file.image" alt="所选图片预览" />
            <template v-else>
              <Icon name="picture" :size="52" />
              <strong>拖入图片或点击选择</strong>
              <small>也可按 Ctrl + V 粘贴图片</small>
              <small>PNG / JPG / WebP · 单张 ≤ 32 MB</small>
            </template>
            <span v-if="file" class="filename">换图 · {{ file.filename }}</span>
          </button>
          <small class="local" role="status"><Icon name="lock" />
            {{ busy === 'read' ? '正在本地读取…' : !file ? '先在本地查找提示词，不自动上传' : file.meta ? '已从图片元数据提取提示词' : '未找到提示词，可手填或使用 AI 反推' }}
          </small>
          <small v-if="details">{{ details }}</small>
          <div class="vision column">
            <div class="row">
              <strong><Icon name="wand" /> AI 反推</strong><span class="spacer" />
              <select v-model="format" class="sm" aria-label="反推格式" :disabled="!!busy">
                <option v-for="(label, id) in FORMAT_LABEL" :key="id" :value="id">{{ label }}</option>
              </select>
            </div>
            <select v-model="focus" aria-label="反推重点" :disabled="!!busy">
              <option v-for="(label, id) in focuses" :key="id" :value="id">{{ label }}</option>
            </select>
            <label><input type="checkbox" v-model="detail" :disabled="!!busy" /> 局部精读 · 小字与密集分镜</label>
            <small v-if="detail">会额外发送 3–4 张原图局部，费用可能增加。仅适用于支持多图的模型。</small>
            <input v-model="instruction" :disabled="!!busy" placeholder="可选要求，如：着重还原光影" aria-label="反推要求" />
            <small>点击下方按钮会将压缩图和要求发送至配置的视觉模型（{{ model || '未设置' }}），可能产生费用。</small>
            <button class="send" :disabled="!!busy" v-guide="{ reason: !file ? '请先选择、拖入或粘贴一张图片。' : aiReason('generate'), target: !file ? '.target' : undefined }" @click="run">{{ busy === 'ai' ? 'AI 正在分析…' : ai ? '重新发送并反推' : '发送图片并反推' }}</button>
          </div>
        </div>
        <div class="column">
          <div class="row tabs">
            <button :aria-pressed="!useAi" :disabled="!!busy" @click="useAi = false">本地草稿</button>
            <button :aria-pressed="useAi" :disabled="!!busy" @click="ai && (useAi = true)"
              v-guide="{ reason: ai ? '' : file ? '先点「发送图片并反推」，完成后即可对照草稿。' : '请先选图，再发送图片并反推。', target: file ? '.send' : '.target' }">AI 结果</button>
            <span class="spacer" />
            <small v-if="useAi && ai?.result.boxes.length">含 {{ ai.result.boxes.length }} 个画框</small>
          </div>
          <template v-if="draft">
            <div class="names">
              <input v-model="draft.name" :disabled="!!busy" aria-label="组名" placeholder="组名" @input="dirty = true" />
              <input v-model="folder" :disabled="!!busy" list="reverse-folders" aria-label="文件夹" placeholder="文件夹（可选）" />
              <datalist id="reverse-folders"><option v-for="f in folders" :key="f" :value="f" /></datalist>
            </div>
            <template v-for="key in (['positive', 'negative'] as const)" :key="key">
              <div class="row">
                <label :for="'rev-' + key">{{ key === 'positive' ? '正向提示词' : '负向提示词' }}</label>
                <span class="spacer" />
                <button class="ghost sm" @click="copy(draft[key])"
                  v-guide="{ reason: !draft[key].trim() ? `请先填写${key === 'positive' ? '正向' : '负向'}提示词再复制。` : '', target: '#rev-' + key }"><Icon name="copy" /> 复制</button>
              </div>
              <textarea :id="'rev-' + key" v-model="draft[key]" :rows="key === 'positive' ? 7 : 3" :disabled="!!busy" spellcheck="false"
                :placeholder="key === 'positive' ? '输入或粘贴提示词…' : '可选'" @input="dirty = true"></textarea>
            </template>
            <details v-if="useAi && lines.length">
              <summary>校对画面文字 · {{ lines.length }} 条（随画框保存）</summary>
              <small>□ 表示难辨。原文不混入标签；说话人可在布局中修改。</small>
              <div v-for="(b, i) in lines" :key="i" class="row">
                <small>{{ b.label || '文字' }} {{ b.speaker }}</small>
                <textarea v-model="b.text" :aria-label="`文字 ${i + 1}`" rows="2" :disabled="!!busy" @input="dirty = true" />
              </div>
              <button class="sm" @click="copy(transcript)">复制文字与归属</button>
            </details>
            <small v-if="useAi && ai?.result.removed.length">按角色设置已过滤 {{ ai.result.removed.length }} 项外貌描述</small>
          </template>
          <div v-else class="empty">
            <Icon name="scroll" :size="46" />
            <strong>等待图片</strong>
            <small>读取原图中的正向词、负向词和生成参数。<br />AI 推测的结果会单独保存为草稿，可切换对照。</small>
          </div>
        </div>
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
      <div class="row actions">
        <label><input v-model="attach" type="checkbox" :disabled="!!busy" /> 同时保存预览图与生成信息</label>
        <span class="spacer" />
        <small v-if="ai">仅保存当前草稿</small>
        <button class="primary" :disabled="!!busy" @click="save"
          v-guide="{ reason: !file ? '请先选图，读取本地草稿。' : !draft?.positive.trim() ? '请填写正向提示词，或用 AI 反推。' : '', target: file ? '#rev-positive' : '.target' }">{{ busy === 'save' ? '保存中…' : '保存为新提示词组' }}</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.reverse { width: 940px; max-height: 92vh; outline: none; overflow: auto; }
summary { cursor: pointer; color: var(--accent); }
details textarea { flex: 1; min-width: 0; margin: 4px 0; }
details .row small { width: 28%; }
h3 { margin: 0; }
.workbench { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); gap: 20px; margin: 16px 0; }
.column { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.target, .empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; border-radius: 12px; }
.target { position: relative; height: clamp(185px, 31vh, 350px); border: 1px dashed var(--border2); background: radial-gradient(ellipse, var(--accent-soft), transparent), var(--bg); padding: 0; overflow: hidden; white-space: normal; }
.target.hover, .target:hover { border-color: var(--accent); background: var(--accent-soft); }
.target > * { pointer-events: none; }
.target img:not(.ico) { width: 100%; height: 100%; object-fit: contain; }
.filename { position: absolute; bottom: 8px; max-width: 90%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: white; background: #101018bf; border-radius: 20px; padding: 4px 12px; font-size: .84em; }
small, .actions label { color: var(--muted); line-height: 1.6; font-size: .86em; overflow-wrap: anywhere; }
.local { color: var(--accent2); }
.vision { background: var(--panel2); border-radius: 12px; padding: 14px; margin-top: auto; }
.send, .tabs [aria-pressed=true] { background: var(--accent-soft); color: var(--accent); border-color: var(--accent); }
.empty { flex: 1; padding: 20px; text-align: center; background: var(--panel2); }
.names { display: grid; grid-template-columns: 3fr 2fr; gap: 8px; }
textarea { background: var(--bg); line-height: 1.55; }
#rev-positive { flex: 1; min-height: 10em; }
.actions { border-top: 1px solid var(--border); padding-top: 14px; }
.actions input { width: auto; accent-color: var(--accent); }
[role=alert] { color: var(--danger); overflow-wrap: anywhere; }
@media (max-width: 740px) {
  .workbench { grid-template-columns: minmax(0, 1fr); }
  .target { height: 180px; }
}
</style>
