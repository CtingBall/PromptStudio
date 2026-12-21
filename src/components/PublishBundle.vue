<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { doc } from '../lib/store'
import { prepareParts } from '../lib/partImages'
import { CATEGORIES, RATING_LABEL, type Category, type PromptSet } from '../lib/types'
import { anonymousName, encodeImage, positive, publicPost, sendPost, getMediaPolicy } from '../lib/community'
import { publishingPaused, readMediaPolicy, uploadsPaused } from '../lib/mediaPolicy'
import { useSelection } from '../lib/explorer'
import { communityOrigin, pinnedName } from '../lib/community'
import PinAuthor from './PinAuthor.vue'
import GroupSearch from './GroupSearch.vue'
import { useGroupList, thumbnail } from '../lib/useGroupList'
import { fmtDate } from '../lib/date'
import { publicGroup, maxWithPreview, previewPrefix, mediaPost } from '../../community/protocol'

const props = defineProps<{ current?: PromptSet; endpoint: string }>()
const policy = ref(readMediaPolicy())
const ready = getMediaPolicy(props.endpoint).then(value => policy.value = value)
const media = computed(() => policy.value.media)
const bundleLimit = computed(() => policy.value.bundleLimit)
const canUpload = computed(() => policy.value.enabled && policy.value.uploads)
const emit = defineEmits<{ busy: [value: boolean]; published: [number: number, category: Category]; dirty: [value: boolean] }>()
const initialName = pinnedName(props.endpoint) || anonymousName()
const nickname = ref(initialName)
const title = ref('')
const picker = ref<HTMLInputElement>()
const cover = ref<string>()
const coverWarning = ref('')
let coverSource = ''
const confirmed = ref(false)
const error = ref('')
const action = ref<'' | 'image' | 'post'>('')
const published = ref<number>()
const locked = computed(() => action.value === 'post' || !!published.value)
const coverLocked = computed(() => locked.value || action.value === 'image')

const library = computed(() => new Map(doc.sets.map(s => [s.id, s])))
const initial = props.current?.tags.length && library.value.has(props.current.id) ? props.current : undefined
function entry(s: PromptSet) { return { id: s.id, name: s.name, include: !!s.shots?.[0]?.id } }
const selection = ref(initial ? [entry(initial)] : [])
const selected = computed(() => new Set(selection.value.map(item => item.id)))
const shots = computed(() => selection.value.map(item => library.value.get(item.id)?.shots?.[0]?.id))
const { filters, matches, visible, page, pages } = useGroupList(() => doc.sets, 60, 'more', () => shots.value)
const order = computed(() => visible.value.filter(s => s.tags.length).map(s => s.id))
const bulk = useSelection(() => order.value)
const rangeHint = ref('')
bulk.set(initial ? [initial.id] : [])
function toggle(e: MouseEvent, s: PromptSet) {
  if (locked.value || !s.tags.length) return
  rangeHint.value = ''
  const prior = new Map(selection.value.map(item => [item.id, item]))
  const anchor = bulk.anchor.value
  bulk.set([...prior.keys()], prior.has(anchor) && order.value.includes(anchor) ? anchor : '')
  // Same bulk click semantics as the sidebar; never span hidden or empty groups.
  if (e.shiftKey && bulk.anchor.value) bulk.click(e, s.id)
  else bulk.toggle(s.id)
  if (bulk.sel.value.length > bundleLimit.value && bulk.sel.value.length >= prior.size) {
    rangeHint.value = `本次将选中 ${bulk.sel.value.length} 组，超过 ${bundleLimit.value} 组上限。已保留原选择，请缩小范围。`
    bulk.set([...prior.keys()], anchor)
    return
  }
  selection.value = bulk.sel.value.map(id => prior.get(id) ?? entry(library.value.get(id)!))
}
function remove(i: number) {
  const [removed] = selection.value.splice(i, 1)
  if (bulk.anchor.value === removed.id) bulk.anchor.value = selection.value.at(-1)?.id ?? ''
  rangeHint.value = ''
}
function move(i: number, delta: number) {
  const next = selection.value.slice()
  next.splice(i + delta, 0, ...next.splice(i, 1))
  selection.value = next
}
const minimum = computed(() => Math.max(0, ...selection.value.map(item => CATEGORIES.indexOf(library.value.get(item.id)?.category || 'SAFE'))))
const requested = ref<Category>('SAFE')
const category = computed(() => CATEGORIES[Math.max(minimum.value, CATEGORIES.indexOf(requested.value))])

// Build the text part first so the selected cover can fit in the remaining Issue budget.
const text = computed(() => {
  if (selection.value.length < 2) return { error: '请至少选择两组提示词。' }
  if (selection.value.length > bundleLimit.value) return { error: `当前最多可选 ${bundleLimit.value} 组，请移除多余组。` }
  try {
    const [first, ...bundle] = selection.value.map(({ id, name }, i) => {
      const set = library.value.get(id)
      if (!set) throw Error(`第 ${i + 1} 组已不在本地库，请移除。`)
      if (set.category && !CATEGORIES.includes(set.category)) throw Error(`请检查第 ${i + 1} 组的本地分级。`)
      return { name, tags: set.tags, negative: set.negative }
    })
    const post = publicPost({ nickname: nickname.value, name: title.value, category: category.value,
      firstName: first.name, tags: first.tags, negative: first.negative, bundle })
    return { post, bytes: new TextEncoder().encode(JSON.stringify(post)).length }
  } catch (e) { return { error: (e as Error).message } }
})
const imageIds = computed(() => selection.value.map((item, i) => canUpload.value && item.include ? shots.value[i] || null : null))
const partImages = ref<(string | null)[]>([])
const included = computed(() => partImages.value.filter(Boolean).length)
const preparing = ref(false)
const imageError = ref('')
function coverBudget(size: number, ids = imageIds.value) {
  if (media.value) return media.value.maxBytes
  const count = ids.filter(Boolean).length
  const overhead = ',"preview":""'.length + previewPrefix.length +
    (count ? ',"partImages":'.length + JSON.stringify(ids.map(() => null)).length + count * (previewPrefix.length - 2) : 0)
  return Math.floor((maxWithPreview - size - overhead) / (count + 1) / 4) * 3
}
let previousBudget = 0
// Invalidate the previous order immediately, but batch rapid edits before decoding local images.
watch([text, imageIds, cover, media], ([{ post, bytes }, ids, currentCover], _, cleanup) => {
  partImages.value = []
  imageError.value = ''
  const budget = coverBudget(bytes || 0, ids)
  const resize = !!currentCover && !!bytes && previousBudget !== budget
  preparing.value = !!post && (resize || ids.some(Boolean))
  if (!post || !preparing.value) return
  let stale = false
  const timer = setTimeout(async () => {
    try {
      await ready
      if (stale) return
      if (resize) {
        const next = await encodeImage(coverSource, budget, media.value)
        if (stale) return
        previousBudget = budget
        if (next !== currentCover) {
          cover.value = next // Restarts preparation with the new cover size.
          return
        }
      }
      const result = await prepareParts(ids, post, currentCover, () => stale, media.value)
      if (!stale) partImages.value = result
    } catch (e) {
      if (!stale) imageError.value = (e as Error).message || '返图处理失败，请取消配图后重试。'
    } finally { if (!stale) preparing.value = false }
  }, 180)
  cleanup(() => { stale = true; clearTimeout(timer) })
}, { immediate: true, flush: 'sync' })
const missing = computed(() => selection.value.flatMap((item, i) => canUpload.value && item.include && !partImages.value[i] ? [i + 1] : []))
const preview = computed(() => {
  const { post, error } = text.value
  if (!post) return { error }
  if (preparing.value) return { error: '正在本地压缩返图，可继续选择和调整顺序…' }
  if (imageError.value) return { error: imageError.value }
  const input = { ...post, preview: cover.value || undefined, ...(included.value ? { partImages: partImages.value } : {}) }
  try { return { post: media.value ? mediaPost(input, media.value) : publicPost(input) } }
  catch (e) { return { error: (e as Error).message } }
})
const reviewGuide = computed(() => {
  try { communityOrigin(props.endpoint) } catch {
    return { reason: '请先在连接设置中保存可信的社区地址。', target: '[aria-label="连接设置"]' }
  }
  if (!policy.value.enabled) return { reason: publishingPaused, target: '.bundle .guide-note' }
  if (selection.value.length < 2) return {
    reason: `合集至少需要两组，请再选 ${2 - selection.value.length} 个非空组。`, target: '.bundle input[type=search]',
  }
  const reason = preview.value.error || ''
  if (reason.includes('昵称')) return { reason, target: '.bundle [aria-label="匿名昵称"]' }
  if (!title.value.trim()) return { reason: '请填写公开合集名（1–80 字符）。', target: '.bundle [aria-label="合集名"]' }
  if (!text.value.post) {
    for (const [i, item] of selection.value.entries()) {
      const set = library.value.get(item.id)
      const target = `.bundle .order article:nth-child(${i + 1})`
      if (!set || (set.category && !CATEGORIES.includes(set.category))) return { reason, target }
      try { publicGroup({ ...set, name: item.name }) } catch (e) {
        const message = (e as Error).message
        return message.includes('标题')
          ? { reason: `请填写第 ${i + 1} 组公开名称（1–80 字符）。`, target: `${target} input` }
          : { reason: `第 ${i + 1} 组：${message}。请移除或回本地修改。`, target }
      }
    }
    if (reason.includes('标题')) return { reason, target: '.bundle [aria-label="合集名"]' }
  }
  return { reason, target: '.bundle .order' }
})
const publishGuide = computed(() => reviewGuide.value.reason ? reviewGuide.value : {
  reason: confirmed.value ? '' : '请核对各组内容、分级与分享权限，同意后手动勾选发布声明。', target: '.bundle .consent input',
})
watch([preview, cover, () => props.endpoint], () => {
  confirmed.value = false
  error.value = ''
}, { flush: 'sync' })
watch(action, value => emit('busy', !!value), { flush: 'sync' })
watch(() => !published.value && (!!title.value || !!cover.value || confirmed.value || nickname.value !== initialName ||
  requested.value !== 'SAFE' || selection.value.length !== (initial ? 1 : 0) ||
  selection.value[0]?.id !== initial?.id || selection.value[0]?.name !== initial?.name ||
  !!selection.value[0]?.include !== !!initial?.shots?.[0]?.id),
  value => emit('dirty', value), { flush: 'sync' })

async function choose(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || coverLocked.value) return
  confirmed.value = false
  error.value = ''
  action.value = 'image'
  try {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 24 * 1024 * 1024) throw Error('请选择不超过 24 MB 的 PNG、JPEG 或 WebP 图片')
    await ready
    if (!canUpload.value) return
    const budget = coverBudget(text.value.bytes || 0)
    if (budget <= 0) throw Error('没有剩余封面空间，请精简合集')
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = reader.onabort = () => reject(Error('无法读取图片'))
      reader.readAsDataURL(file)
    })
    const next = await encodeImage(data, budget, media.value)
    coverSource = data
    previousBudget = budget
    cover.value = next
    coverWarning.value = ''
  } catch (e) { coverWarning.value = `${(e as Error).message}。${cover.value ? '仍保留原封面。' : '当前无封面。'}` }
  finally { action.value = '' }
}
function removeCover() {
  coverSource = ''
  cover.value = undefined
  coverWarning.value = ''
}
async function publish() {
  const post = preview.value.post
  if (!confirmed.value || !post || !props.endpoint || coverLocked.value || reviewGuide.value.reason) return
  action.value = 'post'
  error.value = ''
  try { published.value = await sendPost(props.endpoint, post, media.value) }
  catch (e) { error.value = `${(e as Error).message}。结果不确定时请先刷新社区，避免重复发布。` }
  finally { confirmed.value = false; action.value = '' }
  if (published.value) emit('published', published.value, post.category)
}
</script>

<template>
  <div class="bundle">
    <div class="columns">
      <section>
        <p class="guide-note">选 2–{{ bundleLimit }} 个非空组 → 填合集名、排顺序 → 核对各组图文和分级，勾选声明后公开发布。点击切换选择，Shift + 点击选中连续范围，Ctrl / ⌘ + Shift + 点击追加范围。</p>
        <GroupSearch title="本地提示词组" :filters="filters" :count="matches.length" :total="doc.sets.length" />
        <small v-if="rangeHint" role="alert">{{ rangeHint }}</small>
        <div v-if="visible.length" class="list">
          <button v-for="s in visible" :key="s.id" class="row option" :aria-pressed="selected.has(s.id)"
            :disabled="locked" @click="toggle($event, s)"
            v-guide="{ reason: s.tags.length ? '' : '空组无法发布，请选择其他组或回本地添加提示词。', target: '.bundle input[type=search]' }">
            <span>{{ selected.has(s.id) ? '✓' : '＋' }}</span>
            <img v-if="thumbnail(s.shots?.[0]?.id)" class="thumb" :src="thumbnail(s.shots?.[0]?.id)" loading="lazy" alt="首张返图" />
            <span class="label">{{ s.name || '未命名' }}<small>{{ fmtDate(s.createdAt) }} {{ s.folder }}</small></span>
            <small>{{ RATING_LABEL[s.category || 'SAFE'] }} · {{ s.tags.length }} 词</small>
          </button>
          <button v-if="page + 1 < pages" @click="page++">显示更多</button>
        </div>
        <template v-if="canUpload">
        <div class="row"><strong>独立合集封面</strong><small>{{ media ? '选填 · 独立存储' : '选填 · 占用返图空间' }}</small></div>
        <input ref="picker" type="file" hidden accept="image/png,image/jpeg,image/webp" :disabled="coverLocked" @change="choose" />
        <div class="row">
          <button :disabled="coverLocked" @click="picker?.click()">{{ action === 'image' ? '处理中…' : cover ? '更换封面' : '选择一张图片' }}</button>
          <button v-if="cover" :disabled="coverLocked" @click="removeCover">移除封面</button>
          <small v-else>PNG / JPEG / WebP ≤ 24 MB</small>
        </div>
        <img v-if="cover" :src="cover" alt="将公开发布的压缩封面" />
        </template>
      </section>
      <section class="proof">
        <div class="row"><h3>公开预览</h3><strong>{{ selection.length }} / {{ bundleLimit }} 组</strong></div>
        <small v-if="canUpload">{{ policy.description }}{{ media ? '文字和索引限 64 KB。' : '' }}默认附各组首张返图，本地压缩并移除元数据，可逐组取消。</small>
        <small v-else-if="policy.enabled" role="status">{{ uploadsPaused }}</small>
        <input v-model="title" :disabled="locked" maxlength="80" placeholder="填写公开合集名" aria-label="合集名" />
        <div class="row">
          <input v-model="nickname" :disabled="locked" maxlength="24" placeholder="匿名昵称" aria-label="匿名昵称" />
          <button :disabled="locked" @click="nickname = anonymousName()">随机昵称</button>
        </div>
        <PinAuthor :endpoint="endpoint" :name="nickname" :locked="locked" />
        <small>按下列顺序发布，首组为主组。可修改公开组名，不影响本地。</small>
        <div class="order">
          <article v-for="(item, i) in selection" :key="item.id">
            <div class="row">
              <strong>{{ i + 1 }}</strong>
              <input v-model="item.name" :disabled="locked" maxlength="80" :aria-label="`第 ${i+1} 组公开名称`" />
              <button :disabled="locked || !i" :aria-label="`上移第 ${i+1} 组`" @click="move(i, -1)">↑</button>
              <button :disabled="locked || i === selection.length-1" :aria-label="`下移第 ${i+1} 组`" @click="move(i, 1)">↓</button>
              <button :disabled="locked" :aria-label="`移除第 ${i+1} 组`" @click="remove(i)">×</button>
            </div>
            <div v-if="canUpload && (shots[i] || item.include)" class="row bundle-image">
              <img v-if="partImages[i] || (item.include && (!text.post || preparing) && thumbnail(shots[i]))"
                :src="partImages[i] || thumbnail(shots[i])" :alt="`第 ${i+1} 组${partImages[i] ? '公开压缩图' : '本地返图'}`" />
              <label><input v-model="item.include" type="checkbox" :disabled="locked" :aria-label="`第 ${i+1} 组附首张返图`" />附首张返图</label>
              <small v-if="!item.include">纯文字</small>
              <small v-else-if="!partImages[i]">{{ !text.post || preparing ? '待压缩' : '未附图' }}</small>
            </div>
            <details v-if="text.post">
              <summary>查看正负面词 · {{ RATING_LABEL[library.get(item.id)?.category || 'SAFE'] }}</summary>
              <pre>{{ positive(i ? { ...text.post, ...text.post.bundle![i-1] } : text.post) }}</pre>
              <pre>负面词：{{ (i ? text.post.bundle![i-1].negative : text.post.negative) || '无' }}</pre>
            </details>
          </article>
        </div>
        <small>合集分级不能低于所选组的最高分级，请同时考虑返图和封面。</small>
        <div class="row ratings" role="group" aria-label="合集分级">
          <button v-for="(c,i) in CATEGORIES" :key="c" :disabled="locked" :aria-pressed="category === c" @click="i >= minimum && (requested = c)"
            v-guide="{ reason: i < minimum ? `所选组中最高分级为「${RATING_LABEL[CATEGORIES[minimum]]}」，合集不能低于此级。` : '', target: '.bundle .ratings [aria-pressed=true]' }">{{ RATING_LABEL[c] }}</button>
        </div>
        <p v-if="reviewGuide.reason" role="status">{{ reviewGuide.reason }}</p>
        <p v-if="preview.post && missing.length" role="alert">第 {{ missing.join('、') }} 组返图不可用或超出容量，将仅发布文字。可移除封面或减少其他配图。</p>
        <details v-if="preview.post"><summary>查看实际发送的全部字段</summary><pre>{{ JSON.stringify(preview.post, null, 2) }}</pre></details>
      </section>
      <footer>
        <div v-if="coverWarning" class="row"><span role="alert">{{ coverWarning }}</span><button @click="coverWarning = ''">知道了</button></div>
        <p v-if="error" role="alert">{{ error }}</p>
        <p v-if="published" role="status">已发布合集 #{{ published }}</p>
        <template v-else>
          <small>将公开昵称、合集名、分级、全部所选组的公开名称、正负面词（含权重、分段名）{{ included ? `、${included} 张返图` : preview.post && !cover ? '，不附图' : '' }}{{ cover ? '、独立封面' : '' }}。不发送翻译、备注、目录、历史和设置。昵称未经验证。</small>
          <div class="row consent">
            <label><input v-model="confirmed" type="checkbox" :disabled="coverLocked || preparing" v-guide="reviewGuide" />
              <span>我已核对分享权限、分级与隐私，同意通过 <bdi>{{ endpoint || '社区服务' }}</bdi> 公开发布到 GitHub Issues{{ media && (cover || included) ? '，图片公开存入 D1，容量达到 3 GB 后按时间清理整个合集及配图' : '' }}，<strong>无法自行撤回</strong>。</span>
            </label>
            <button class="primary" :disabled="coverLocked || preparing" v-guide="publishGuide" @click="publish">{{ action === 'post' ? '发布中…' : '确认公开发布合集' }}</button>
          </div>
        </template>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.bundle { container-type:inline-size; width:100%; min-width:0; overflow-wrap:anywhere }
.columns { display:grid; grid-template-columns:minmax(0,5fr) minmax(0,6fr); gap:18px 24px; align-items:start }
section,footer { display:flex; flex-direction:column; gap:10px; min-width:0 }
section:first-child { padding-top:10px }
.row,label { display:flex; align-items:center; gap:8px; justify-content:space-between }
h3,p,pre { margin:0 }
small,summary { color:var(--muted); line-height:1.55; font-size:.88em }
button,select,input:not([type=checkbox]) { padding:.55em .75em; border-radius:9px }
input:not([type=checkbox]),.label,.ratings button { flex:1; min-width:0 }
input:not([type=checkbox]) { background:var(--bg) }
.list,.order { overflow:auto; max-height:300px; scrollbar-gutter:stable }
.list { height:300px; border-block:1px solid var(--border); padding:5px 0 }
.option { width:100%; border-color:transparent; background:transparent; text-align:left }
.label,.label small { display:block; overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
[aria-pressed=true] { color:var(--accent); background:var(--accent-soft); border-color:var(--accent) }
img { width:100%; max-height:200px; object-fit:contain; border-radius:12px; background:var(--bg) }
.thumb { width:44px; height:44px; object-fit:cover; border-radius:7px }
article .bundle-image { margin-top:6px; justify-content:flex-start; gap:10px; flex-wrap:wrap; font-size:.9em }
.bundle-image img { width:84px; height:84px; border-radius:8px }
.bundle-image label { align-items:center }
.proof { background:radial-gradient(ellipse at top right,var(--accent-soft),transparent 60%),var(--panel2); padding:16px; border:1px solid var(--border); border-radius:16px }
article { padding:8px 0; border-bottom:1px solid var(--border) }
article .row { gap:5px }
article strong { min-width:1.4em; color:var(--accent) }
article button { padding-inline:8px }
article summary { margin:5px 0 0 2em }
summary { cursor:pointer }
summary:hover,bdi { color:var(--accent) }
pre { white-space:pre-wrap; margin:6px 0; user-select:text; font:inherit; line-height:1.55 }
.proof > details pre { max-height:180px; overflow:auto; font-family:monospace }
footer { grid-column:1/-1; border-top:1px solid var(--border); padding-top:12px }
label { align-items:flex-start; cursor:pointer; line-height:1.55 }
input[type=checkbox] { flex:none; width:16px; height:16px; accent-color:var(--accent) }
.primary { padding:.8em 1.5em }
[role=alert] { color:var(--danger) }
@container (max-width:700px) {
  .columns { grid-template-columns:minmax(0,1fr) }
  .list { height:210px }
  .consent { flex-direction:column; align-items:stretch }
}
</style>
