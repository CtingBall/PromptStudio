<script setup lang="ts">
import { FORMAT_LABEL } from '../lib/types'
const FORMAT_TIP = { moss: '全局场景 + 每框独立描述和对白，生成后复制 MOSS JSON', tags: 'SD / NovelAI / Illustrious / Anima', natural: 'MOSS / Flux / Qwen-Image 等', mixed: '两类模型都想兼顾时', gbc: 'KohakuGBC：全局 + 框内描述、标签和关系' } as const
import { ref, reactive, computed, onBeforeUnmount } from 'vue'
import { aiReason } from '../lib/guide'
import { generateSet, type GenSection, type GenMode } from '../lib/translate'
import { listSkills, type SkillInfo } from '../lib/skills'
const skillList = ref<SkillInfo[]>([])
listSkills().then((l) => (skillList.value = l))
function toggleSkill(id: string) {
  const cur = doc.settings.skills ?? []
  doc.settings.skills = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
}
import { doc, settings } from '../lib/store'
import { DEFAULT_GEN_PREFIX, DEFAULT_GEN_NEGATIVE, DEFAULT_GBC_TAIL, type Region, type Char, type Relation } from '../lib/types'
import { fileToDataUrl } from '../lib/image'
import LayoutPanel from './LayoutPanel.vue'
import { parseChars, boxesToRegions, checkLayout, relsToRegions } from '../lib/layout'

export interface GenPayload {
  name: string
  prefix: string
  sections: GenSection[]
  negative: string[]
  regions?: Region[]
  canvas?: { w: number; h: number }
  chars?: Char[]
  relations?: Relation[]
}

const props = defineProps<{ initialRaw?: string; initialMode?: GenMode; hidden: boolean }>()
const emit = defineEmits<{
  (e: 'minimize'): void
  (e: 'toast', message: string): void
  (e: 'close'): void
  (e: 'apply', payload: GenPayload): void
}>()

const mode = ref<GenMode>(props.initialMode || 'theme')
const MODES: Array<{ id: GenMode; label: string }> = [
  { id: 'theme', label: '主题生成' },
  { id: 'rewrite', label: '改写原始提示词' },
  { id: 'layout', label: '画框布局' },
]
const theme = ref('')
const raw = ref(props.initialRaw || '')
const scene = ref('')
const regions = reactive<Region[]>([])
const canvas = reactive({ w: 832, h: 1216 })
const temp = ref(0.7)
const busy = ref(false)
const err = ref('')
const ready = ref<GenPayload>()
let request: AbortController | undefined
function cancel() {
  request?.abort()
  request = undefined
  busy.value = false
  err.value = '已取消生成，输入已保留。已发送的请求仍可能计费。'
}
onBeforeUnmount(() => request?.abort())
defineExpose({ cancel, busy, ready, err })
const showInject = ref(false)
const removed = ref<string[]>([])
const chars = computed(() => parseChars(doc.settings.genChars || ''))

// ---- optional: AI designs a grid layout too (theme / rewrite modes) ----
const autoLayout = ref(localStorage.getItem('ps-auto-layout') === '1')
const autoGrid = ref(8)
const SIZES = [
  { label: '竖 2:3', w: 832, h: 1216 }, { label: '方 1:1', w: 1024, h: 1024 }, { label: '横 3:2', w: 1216, h: 832 },
  { label: '竖 9:16', w: 768, h: 1344 }, { label: '横 16:9', w: 1344, h: 768 },
]
const autoSize = ref(0)
function setAuto(v: boolean) { autoLayout.value = v; localStorage.setItem('ps-auto-layout', v ? '1' : '0') }

// ---- reference images ----
const images = ref<string[]>([])
const fileEl = ref<HTMLInputElement>()
const maxImages = computed(() => Math.min(8, Math.max(1, settings().maxImages || 4)))
const layoutBg = ref(true)
async function addFiles(files: FileList | File[] | null | undefined) {
  if (!files || busy.value || ready.value) return
  for (const f of Array.from(files)) {
    if (!f.type.startsWith('image/')) continue
    if (images.value.length >= maxImages.value) { err.value = `最多 ${maxImages.value} 张参考图（可在设置里改）`; break }
    try { images.value.push(await fileToDataUrl(f)) } catch (e: any) { err.value = e?.message || String(e) }
  }
}
function onPaste(e: ClipboardEvent) {
  const files = Array.from(e.clipboardData?.files || [])
  if (files.length) addFiles(files)
}

function resetInject() {
  doc.settings.genPrefix = DEFAULT_GEN_PREFIX
  doc.settings.genNegative = DEFAULT_GEN_NEGATIVE
  doc.settings.genRules = ''
  doc.settings.gbcTail = DEFAULT_GBC_TAIL
  doc.settings.banIdentity = true
}

const structured = computed(() => ['moss', 'gbc'].includes(doc.settings.genFormat))
const useAuto = computed(() => (autoLayout.value || structured.value) && mode.value !== 'layout')
const mainText = computed(() => (mode.value === 'theme' ? theme.value : mode.value === 'rewrite' ? raw.value : scene.value).trim())
const missingInput = computed(() => {
  if (mainText.value) return ''
  if (mode.value === 'rewrite') return '请先粘贴要改写的原始提示词。'
  if (mode.value === 'layout') return regions.length ? '' : '请先画一个框，或填写整体画面描述。'
  return images.value.length ? '' : '请先描述画面主题，或添加一张参考图。'
})

async function run() {
  if (busy.value || missingInput.value) return
  busy.value = true
  const ctrl = request = new AbortController()
  err.value = ''
  removed.value = []
  try {
    const s = { ...settings() }
    const cast = chars.value
    const withBoxes = useAuto.value
    const r = await generateSet(s.model, {
      mode: mode.value,
      text: mainText.value,
      images: [...images.value],
      regions: mode.value === 'layout' ? regions : undefined,
      canvas: mode.value === 'layout' ? canvas : useAuto.value ? SIZES[autoSize.value] : undefined,
      autoLayout: useAuto.value,
      grid: autoGrid.value,
      chars: cast,
    }, { temperature: temp.value, rules: s.genRules, banIdentity: s.banIdentity, format: s.genFormat, signal: ctrl.signal })
    ctrl.signal.throwIfAborted()
    if (r.caption) r.sections.unshift({ name: 'Caption', tags: [r.caption] })
    if (!r.sections.length) throw new Error('模型没有返回可用的标签，请重试或换个模型')
    removed.value = r.removed
    const neg = [...s.genNegative.split(',').map((t) => t.trim()).filter(Boolean), ...r.negative]
    let outRegions: Region[] | undefined
    const ids: string[] = [] // region id of each reply box, for relations
    let outCanvas: { w: number; h: number } | undefined
    if (mode.value === 'layout' && regions.length) {
      // AI rewrites each box by spec; coords stay as drawn (matched by n)
      outRegions = r.boxes.length ? boxesToRegions(r.boxes, 0, regions, ids)
        : regions.map((g) => ({ ...g }))
      // keep boxes the AI forgot
      for (const g of regions) if (!outRegions.some((x) => x.id === g.id)) outRegions.push({ ...g })
      outCanvas = { ...canvas }
    } else if (withBoxes && r.boxes.length) {
      outRegions = boxesToRegions(r.boxes, autoGrid.value, undefined, ids)
      outCanvas = { w: SIZES[autoSize.value].w, h: SIZES[autoSize.value].h }
    } else if (withBoxes) {
      err.value = '模型没给布局，已只生成提示词'
    }
    const isGbc = s.genFormat === 'gbc'
    const relations = outRegions && (isGbc || s.genFormat === 'moss') ? relsToRegions(r.relations, ids) : undefined
    const warn = outRegions ? checkLayout(outRegions, isGbc) : []
    if (warn.length) window.dispatchEvent(new CustomEvent('ps:toast', { detail: '布局检查：' + warn.join('；') }))
    const nameSrc = r.name || mainText.value || (mode.value === 'layout' ? '布局' : '参考图生成')
    const payload: GenPayload = {
      name: nameSrc.replace(/\s+/g, ' ').slice(0, 20),
      prefix: s.genPrefix,
      sections: r.sections,
      negative: Array.from(new Map(neg.map((t) => [t.toLowerCase(), t])).values()),
      regions: outRegions,
      canvas: outCanvas,
      chars: cast.length ? cast : undefined,
      relations: relations?.length ? relations : undefined,
    }
    if (props.hidden) {
      ready.value = payload
      emit('toast', '生成完成，点右下角查看并新建组')
    } else emit('apply', payload)
  } catch (e: any) {
    if (ctrl.signal.aborted) return
    err.value = e?.message || String(e)
    if (props.hidden) emit('toast', '生成失败，点右下角查看')
  } finally {
    if (request === ctrl) { request = undefined; busy.value = false }
  }
}
</script>

<template>
  <div class="modal-mask">
    <div class="modal" :style="{ width: mode === 'layout' ? 'min(980px, 96vw)' : 'min(700px, 94vw)' }" @paste="onPaste">
      <div :inert="busy || !!ready">
      <div class="row">
        <h3 style="margin: 0">一键生成提示词</h3>
        <span class="spacer" />
        <button v-for="m in MODES" :key="m.id" :class="mode === m.id ? 'primary' : 'ghost'" @click="mode = m.id">{{ m.label }}</button>
      </div>
      <p class="guide-note">
        {{ mode === 'theme' ? '写主题或添加参考图' : mode === 'rewrite' ? '粘贴原始提示词' : '画框指定位置或描述场景' }}，选好写法后点「生成」。AI 会新建提示词组，不直接出图。
      </p>

      <textarea v-if="mode === 'theme'" id="gen-input" v-model="theme" rows="3"
        placeholder="描述画面主题，例如「天台边缘坐着的水手服少女，乌鸦群，逆光积云」；也可以只放参考图" />
      <textarea v-else-if="mode === 'rewrite'" id="gen-input" v-model="raw" rows="8"
        placeholder="粘贴逗号标签、自然语言或带权重的提示词，AI 会按人物、动作、背景等分段整理" />
      <template v-else>
        <textarea id="gen-input" v-model="scene" rows="2" placeholder="整体画面描述（可选），例如「夜晚废墟，少女站在左侧仰望右上角的满月」" />
        <div style="margin-top: 8px">
          <LayoutPanel :regions="regions" :canvas="canvas" :chars="chars" :gbc="doc.settings.genFormat === 'gbc'" :background="layoutBg ? images[0] : undefined" />
        </div>
      </template>

      <!-- reference images -->
      <div style="margin-top: 10px">
        <div class="row" style="gap: 6px">
          <strong style="font-size: 13px">参考图</strong>
          <span class="muted" style="font-size: 12px">{{ images.length }}/{{ maxImages }}，可点选或直接 Ctrl+V 粘贴；需要模型支持看图</span>
          <span class="spacer" />
          <label v-if="mode === 'layout' && images.length" class="row muted" style="gap: 4px; font-size: 12px">
            <input v-model="layoutBg" type="checkbox" style="width: auto" />第 1 张作画框底图
          </label>
          <button class="ghost" v-guide="{ reason: images.length >= maxImages ? `最多添加 ${maxImages} 张参考图，请先点 × 移除一张。` : '', target: '.gen-remove' }" @click="fileEl?.click()">＋ 添加图片</button>
          <input ref="fileEl" type="file" accept="image/png,image/jpeg,image/webp" multiple style="display: none"
            @change="addFiles(($event.target as HTMLInputElement).files); ($event.target as HTMLInputElement).value = ''" />
        </div>
        <div v-if="images.length" class="row" style="gap: 6px; margin-top: 6px; flex-wrap: wrap">
          <div v-for="(src, i) in images" :key="i" style="position: relative">
            <img :src="src" style="height: 72px; border-radius: 6px; border: 1px solid var(--border)" />
            <button class="ghost danger gen-remove" :aria-label="`移除第 ${i + 1} 张参考图`" style="position: absolute; top: 0; right: 0; padding: 0 5px" @click="images.splice(i, 1)">×</button>
          </div>
        </div>
      </div>

      <div v-if="mode !== 'layout'" class="row wrap" style="margin-top: 10px; gap: 6px">
        <label class="row" style="gap: 6px">
          <input type="checkbox" :checked="useAuto" :disabled="structured" style="width: auto" @change="setAuto(($event.target as HTMLInputElement).checked)" />
          同时生成画框布局{{ structured ? '（格式自带）' : '（可选）' }}
        </label>
        <template v-if="useAuto">
          <select v-model.number="autoSize" style="width: auto">
            <option v-for="(z, i) in SIZES" :key="i" :value="i">{{ z.label }} {{ z.w }}×{{ z.h }}</option>
          </select>
          <label class="row muted" style="gap: 4px">网格
            <select v-model.number="autoGrid" style="width: auto">
              <option :value="0">自由</option><option :value="4">4×4</option><option :value="8">8×8</option>
              <option :value="12">12×12</option><option :value="16">16×16</option>
            </select></label>
          <span class="muted" style="font-size: 12px">生成后可在「画框布局」里继续拖动调整</span>
        </template>
      </div>

      <div style="margin-top: 10px">
        <label class="muted" style="font-size: 12px">画面角色（每行一个：名字=触发词 | 引导词 | 默认服装。都会原样放进角色框，AI 只写动作；主题要换装时 AI 会替换服装，也可在画框里手动改）</label>
        <textarea v-model="doc.settings.genChars" rows="2" placeholder="花火=hanabi | 1girl | black frilled dress&#10;狐耳少女=sqxMOSS | 1girl | white blouse, pleated skirt" />
        <div v-if="chars.length" class="muted" style="font-size: 12px">
          <span v-for="c in chars" :key="c.id" style="margin-right: 10px">{{ c.id }}：{{ c.name }}{{ c.trigger ? '（' + c.trigger + '）' : '' }}{{ c.guide ? ' | ' + c.guide : '' }}{{ c.outfit ? ' | 👗' + c.outfit : '' }}</span>
        </div>
      </div>

      <div class="row wrap" style="margin-top: 10px">
        <label class="muted">提示词写法</label>
        <div class="btn-group">
          <button v-for="(l, f) in FORMAT_LABEL" :key="f" :class="{ on: doc.settings.genFormat === f }" @click="doc.settings.genFormat = f">{{ l }}</button>
        </div>
        <span class="muted fmt-tip">{{ FORMAT_TIP[doc.settings.genFormat] }}。所有写法均参考 Danbooru 词汇，纯标签只输出词条。</span>
      </div>

      <div v-if="skillList.length" class="row wrap" style="margin-top: 10px">
        <label class="muted">内置技能</label>
        <div class="btn-group">
          <button v-for="k in skillList" :key="k.id" :class="{ on: (doc.settings.skills ?? []).includes(k.id) }" :title="k.desc" @click="toggleSkill(k.id)">📚 {{ k.name }}</button>
        </div>
        <span class="muted fmt-tip">开启后 AI 生成/修改/诊断时会按主题检索相关段落作为参考</span>
      </div>

      <div class="row" style="margin-top: 10px">
        <label class="muted">创意度 {{ temp.toFixed(1) }}</label>
        <input type="range" min="0" max="1" step="0.1" v-model.number="temp" style="flex: 1" />
      </div>

      <div class="row" style="margin-top: 10px">
        <label class="row" style="gap: 6px">
          <input type="checkbox" v-model="doc.settings.banIdentity" style="width: auto" />
          不写发色 / 瞳色 / 耳朵（角色 LoRA 用）
        </label>
        <span class="spacer" />
        <button class="ghost" @click="showInject = !showInject">{{ showInject ? '收起注入设置' : '注入设置…' }}</button>
      </div>

      <div v-if="showInject" style="display: flex; flex-direction: column; gap: 10px; margin-top: 10px">
        <label>
          质量词前缀（固定加在最前面）
          <textarea v-model="doc.settings.genPrefix" rows="2" style="margin-top: 4px" />
        </label>
        <label>
          默认负向词（会和模型给的负向词合并）
          <textarea v-model="doc.settings.genNegative" rows="2" style="margin-top: 4px" />
        </label>
        <label>
          附加规则（每次生成都会注入给模型，例如「画风偏厚涂」「必须 cowboy shot」）
          <textarea v-model="doc.settings.genRules" rows="3" style="margin-top: 4px" />
        </label>
        <label v-if="doc.settings.genFormat === 'gbc'">
          GBC 结尾行（复制 GBC 时加在最后，和训练标注一致：质量 / 年代 / 分级，留空不加）
          <input v-model="doc.settings.gbcTail" style="margin-top: 4px" placeholder="masterpiece, recent, safe" />
        </label>
        <div class="row"><span class="spacer" /><button class="ghost" @click="resetInject">恢复默认</button></div>
      </div>

      </div>
      <p v-if="ready">已生成「{{ ready.name }}」 · {{ ready.sections.length }} 个分段</p>
      <p v-if="removed.length" class="muted" style="font-size: 12px">已过滤：{{ removed.join('；') }}</p>
      <p v-if="err" style="color: var(--danger)">{{ err }}</p>
      <div class="row" style="margin-top: 14px">
        <span class="spacer" />
        <template v-if="busy">
          <span class="muted">生成中…</span>
          <button @click="cancel">取消生成</button>
          <button class="primary" @click="emit('minimize')">后台运行</button>
        </template>
        <template v-else-if="ready">
          <button @click="ready = undefined">放弃结果</button>
          <button class="primary" @click="emit('apply', ready)">查看并新建组</button>
        </template>
        <template v-else>
          <button class="ghost" @click="emit('close')">取消</button>
          <button class="primary" v-guide="{ reason: missingInput || aiReason('generate'), target: missingInput ? '#gen-input' : undefined }" @click="run">生成</button>
        </template>
      </div>
    </div>
  </div>
</template>
