<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { CATEGORIES, RATING_LABEL, type Category, type PromptSet } from '../lib/types'
import { anonymousName, makePreview, positive, publicPost, sendPost, type Post } from '../lib/community'
import { pinnedName } from '../lib/community'
import PinAuthor from './PinAuthor.vue'
import { maxBytes, maxWithPreview, previewBytes } from '../../community/protocol'
import { getImage, imgSrc } from '../lib/imagedb'

const props = defineProps<{ current?: PromptSet; endpoint: string }>()
const emit = defineEmits<{ busy: [value: boolean]; published: [number: number, category: Category]; dirty: [value: boolean] }>()
const picker = ref<HTMLInputElement>()
const nickname = ref('')
const title = ref('')
const level = ref<Category>('SAFE')
type Source = File | string
const images = ref<{ url: string; source: Source }[]>([])
const fields = [
  { key: 'model', label: '模型', hint: '仅名称，不填路径' },
  { key: 'sampler', label: '采样器', hint: 'Euler a' },
  { key: 'steps', label: '步数', hint: '1–1000' },
  { key: 'cfg', label: 'CFG', hint: '0–100' },
  { key: 'width', label: '宽度', hint: '1–65536' },
  { key: 'height', label: '高度', hint: '1–65536' },
  { key: 'seed', label: '种子', hint: '最多 20 位数字' },
] as const
const params = ref<Partial<Record<keyof NonNullable<Post['params']>, string>>>({})
const filled = computed(() => fields.filter(f => params.value[f.key]?.trim()))
const confirmed = ref(false)
const error = ref('')
const action = ref<'image' | 'post' | ''>('')
const published = ref<number>()
const locked = computed(() => !!action.value || !!published.value)
const bytes = (post: Post) => new TextEncoder().encode(JSON.stringify(post)).length
const text = computed(() => {
  try {
    const values = Object.fromEntries(filled.value.map(({ key, label }) => {
      const value = params.value[key]!.trim()
      if (key === 'model' || key === 'sampler' || key === 'seed') return [key, value]
      if (!/^\d+(?:\.\d+)?$/.test(value)) throw Error(`请检查${label}的数字格式`)
      return [key, Number(value)]
    }))
    return { post: publicPost({ nickname: nickname.value, name: title.value, category: level.value,
      tags: props.current?.tags, negative: props.current?.negative, params: filled.value.length ? values : undefined }) }
  } catch (e) { return { error: (e as Error).message } }
})
const preview = computed(() => {
  if (!text.value.post || !images.value.length) return text.value
  const [preview, ...extras] = images.value.map(image => image.url)
  try { return { post: publicPost({ ...text.value.post, preview, extras: extras.length ? extras : undefined }) } }
  catch (e) { return { error: (e as Error).message } }
})

let initialName = ''
watch(() => props.current?.id, () => {
  nickname.value = initialName = pinnedName(props.endpoint) || anonymousName()
  title.value = props.current?.name || ''
  level.value = props.current?.category || 'SAFE'
  published.value = undefined
  images.value = []
  params.value = {}
  error.value = ''
  confirmed.value = false
}, { immediate: true })
watch([preview, images, () => props.endpoint], () => {
  confirmed.value = false
  error.value = ''
}, { flush: 'sync' })
watch(action, value => emit('busy', !!value), { flush: 'sync' })
watch(() => !!props.current && !published.value && (confirmed.value || !!images.value.length || !!filled.value.length ||
  nickname.value !== initialName || title.value !== props.current.name || level.value !== (props.current.category || 'SAFE')),
  value => emit('dirty', value), { flush: 'sync' })

// Do not resolve links from imported libraries as remote thumbnails.
function thumbnail(id: string) {
  const src = imgSrc(id)
  return /^data:image\/(png|jpeg|webp);base64,/i.test(src) ? src : undefined
}
function readLocal(file: File) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 24 * 1024 * 1024) {
    throw Error('请选择不超过 24 MB 的 PNG、JPEG 或 WebP 图片')
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = reader.onabort = () => reject(Error('无法读取图片，请重新选择'))
    reader.readAsDataURL(file)
  })
}
function fromFile(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (files.length) choose(files)
}
function shotIndex(id: string) { return images.value.findIndex(i => i.source === id) }
function toggle(id: string) {
  const index = shotIndex(id)
  if (index >= 0) remove(index)
  else choose([id])
}
function move(index: number, delta: number) {
  const next = images.value.slice()
  next.splice(index + delta, 0, ...next.splice(index, 1))
  images.value = next
}
function remove(index: number) {
  images.value = images.value.filter((_, i) => i !== index)
  if (images.value.length) choose([])
}
// Reserve space for JSON keys and data URL prefixes, then account for base64 expansion.
function budget(count: number) {
  const size = text.value.post ? bytes(text.value.post) : maxBytes
  return Math.min(previewBytes, Math.floor((maxWithPreview - size - 200) / count / 4) * 3)
}
watch(text, ({ post }) => {
  if (post && images.value.length && !preview.value.post) choose([])
})
async function choose(added: Source[]) {
  if (locked.value) return
  const owner = props.current?.id
  confirmed.value = false
  error.value = ''
  const sources = [...images.value.map(i => i.source), ...added]
  if (sources.length > 4) { error.value = `最多附 4 张返图，还可选择 ${4 - images.value.length} 张。`; return }
  action.value = 'image'
  try {
    const next = []
    const limit = budget(sources.length)
    for (const source of sources) {
      const data = typeof source === 'string' ? await getImage(source) : await readLocal(source)
      if (!data) throw Error('原返图已不可用，请重新选择')
      const url = await makePreview(data, limit)
      if (owner !== props.current?.id) return
      next.push({ source, url })
    }
    images.value = next
  } catch (e) {
    if (owner === props.current?.id) error.value = `${(e as Error).message}。当前附图 ${images.value.length} 张。`
  } finally { action.value = '' }
}
async function publish() {
  const post = preview.value.post
  if (!confirmed.value || !props.current || !post || !props.endpoint || locked.value) return
  action.value = 'post'
  error.value = ''
  try {
    published.value = await sendPost(props.endpoint, post)
  } catch (e) { error.value = `${(e as Error).message}。结果不确定时请先刷新社区，避免重复发布。` }
  finally { confirmed.value = false; action.value = '' }
  if (published.value) emit('published', published.value, post.category)
}
</script>

<template>
  <div class="publisher">
    <p v-if="!current" class="empty">请先在本地选择一组提示词，再来分享。</p>
    <div v-else class="layout">
      <section class="editor">
        <div class="line"><h3>发布设置</h3><small>不修改本地提示词组</small></div>
        <label>
          <span class="line">公开标题 <small>{{ title.length }} / 80</small></span>
          <input v-model="title" maxlength="80" placeholder="为这组提示词取个名字" aria-label="公开标题" :disabled="locked" />
        </label>
        <div>
          <div class="caption">匿名昵称</div>
          <div class="line">
            <input v-model="nickname" maxlength="24" aria-label="匿名昵称" :disabled="locked" />
            <button :disabled="locked" @click="nickname = anonymousName()">随机昵称</button>
          </div>
          <PinAuthor :endpoint="endpoint" :name="nickname" :locked="locked" />
        </div>
        <div>
          <div class="caption">内容分级</div>
          <div class="ratings" role="group" aria-label="发布分级">
            <button v-for="c in CATEGORIES" :key="c" :disabled="locked" :aria-pressed="level === c" @click="level = c">
              {{ RATING_LABEL[c] }} <small>{{ c }}</small>
            </button>
          </div>
        </div>
        <div class="media">
          <div class="line">
            <strong>返图 <small>选填 · {{ images.length }} / 4 · 首张为封面</small></strong>
            <button v-if="images.length" class="ghost sm danger" :disabled="locked" @click="images = []">全部移除</button>
          </div>
          <div v-if="current.shots?.length" class="strip" aria-label="当前组返图">
            <button v-for="(shot,i) in current.shots" :key="shot.id" :disabled="locked || (images.length === 4 && shotIndex(shot.id) < 0)" :aria-pressed="shotIndex(shot.id) >= 0"
              :aria-label="`选择当前组返图 ${i + 1}`" @click="toggle(shot.id)">
              <img v-if="thumbnail(shot.id)" :src="thumbnail(shot.id)" loading="lazy" alt="" />
              <small v-else>#{{ i + 1 }}</small>
            </button>
          </div>
          <input ref="picker" type="file" multiple hidden accept="image/png,image/jpeg,image/webp" :disabled="locked" @change="fromFile" />
          <button class="pick" :disabled="locked || images.length === 4" @click="picker?.click()">
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="m3 16 5-5 5 5 3-3 5 5"/><circle cx="15.5" cy="8.5" r="1"/></svg>
            从本地选择图片（可多选）
          </button>
          <small role="status">{{ action === 'image' ? '正在本地压缩返图…' : images.length ? '已移除原图元数据。多图会分摊容量，请检查压缩效果和画面隐私。' : '默认不附图。支持 PNG、JPEG、WebP，单张最大 24 MB。' }}</small>
        </div>
        <details class="settings">
          <summary>生成参数 · 选填{{ filled.length ? `（已填 ${filled.length} 项）` : '' }}</summary>
          <small>只公开手动填写的参数。请勿填写本地路径或密钥。</small>
          <div class="fields">
            <label v-for="field in fields" :key="field.key">{{ field.label }}
              <input v-model="params[field.key]" :placeholder="field.hint" :disabled="locked" />
            </label>
            <button :disabled="locked || !filled.length" @click="params = {}">清空参数</button>
          </div>
        </details>
      </section>

      <section class="proof">
        <div class="line"><h3>公开预览</h3><small class="kind">{{ images.length ? `${images.length} 张返图` : '仅文字' }}</small></div>
        <template v-if="preview.post">
          <div class="identity">
            <h2>{{ preview.post.name }}</h2>
            <small>{{ preview.post.nickname }}　·　{{ RATING_LABEL[level] }}　·　{{ preview.post.tags.length }} 个提示词</small>
          </div>
          <div class="prompts" tabindex="0" aria-label="公开提示词全文">
            <small>正面词</small>
            <pre>{{ positive(preview.post) }}</pre>
            <template v-if="preview.post.negative"><small>负面词</small><pre>{{ preview.post.negative }}</pre></template>
          </div>
        </template>
        <p v-else role="alert">{{ preview.error }}</p>
        <div v-if="images.length" class="art">
          <div v-for="(image, i) in images" :key="i" class="frame">
            <img :src="image.url" :alt="`将公开的压缩返图 ${i + 1}`" />
            <div class="tools">
              <small>{{ i ? `#${i+1}` : '封面' }}</small>
              <button :disabled="locked || !i" :aria-label="`前移返图 ${i+1}`" @click="move(i,-1)">←</button>
              <button :disabled="locked || i === images.length-1" :aria-label="`后移返图 ${i+1}`" @click="move(i,1)">→</button>
              <button class="danger" :disabled="locked" :aria-label="`移除返图 ${i+1}`" @click="remove(i)">移除</button>
            </div>
          </div>
        </div>
        <div v-if="preview.post?.params" class="values">
          <span v-for="f in filled" :key="f.key"><small>{{ f.label }}</small> {{ preview.post.params[f.key] }}</span>
        </div>
        <details v-if="preview.post"><summary>查看实际发送的全部字段</summary><pre>{{ JSON.stringify(preview.post, null, 2) }}</pre></details>
      </section>

      <footer>
        <p v-if="error" role="alert">{{ error }}</p>
        <p v-if="published" role="status">已发布 #{{ published }}</p>
        <template v-else>
          <small>将公开昵称、标题、分级、提示词（含权重和分段名）、负面词{{ filled.length ? `、手填的 ${filled.length} 项生成参数` : '' }}{{ images.length ? `和 ${images.length} 张返图` : '，不附图' }}。不发送翻译、备注、目录、历史或设置。昵称未经身份验证。</small>
          <div class="consent">
            <label>
              <input v-model="confirmed" type="checkbox" :disabled="locked || !preview.post || !endpoint" />
              <span>我已核对分级、分享权限和敏感信息，同意通过 <bdi>{{ endpoint || '社区服务' }}</bdi> 公开发布到 GitHub Issues，<strong>无法自行撤回</strong>。</span>
            </label>
            <button class="primary" :disabled="!confirmed || locked || !endpoint || !preview.post" @click="publish">
              {{ action === 'post' ? '发布中…' : '确认公开发布' }}
            </button>
          </div>
        </template>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.publisher { container-type: inline-size; width: 100%; min-width: 0; overflow-wrap: anywhere; }
.layout { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 6fr); gap: 18px 24px; }
.editor, .proof, .media, footer { display: flex; flex-direction: column; min-width: 0; gap: 14px; }
.editor { padding: 6px 0; }
h2, h3, p, pre { margin: 0; }
h3 { font-size: 1.06em; }
h2 { font-size: 1.45em; line-height: 1.35; margin-bottom: 5px; }
small, summary { font-size: .87em; font-weight: 400; color: var(--muted); line-height: 1.55; }
.line, .consent, .consent label, .pick { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.caption, label .line { margin-bottom: 6px; }
input:not([type]), input[type=text] { width: 100%; flex: 1; padding: .57em .72em; background: var(--bg); border-radius: 9px; }
button { border-radius: 9px; padding: .54em .85em; }
.ratings { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 6px; }
.ratings button { white-space: normal; padding-inline: 3px; }
[aria-pressed=true] { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); }
[aria-pressed=true] small { color: inherit; }
.media { border-top: 1px solid var(--border); padding-top: 14px; gap: 8px; }
.strip { display: flex; gap: 7px; overflow-x: auto; padding: 2px 0; }
.strip button { width: 60px; height: 60px; flex: none; padding: 2px; border-width: 2px; }
.strip img { display: block; width: 100%; height: 100%; border-radius: 5px; object-fit: cover; }
.pick { justify-content: center; background: transparent; border: 1px dashed var(--border2); padding: .9em; }
.pick:hover { color: var(--accent); background: var(--accent-soft); }
svg { width: 1.25em; fill: none; stroke: currentColor; stroke-width: 1.65; }
.proof { border: 1px solid var(--border); border-radius: 16px; padding: 18px; background: radial-gradient(ellipse at top right, var(--accent-soft), transparent 60%), var(--panel2); }
.kind { padding: .18em .75em; color: var(--accent); background: var(--panel); border-radius: 20px; }
.identity { user-select: text; }
.art, .fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 145px), 1fr)); gap: 10px; }
.fields { margin-top: 10px; align-items: end; grid-template-columns: repeat(2, minmax(0,1fr)); }
.fields input { margin-top: 5px; }
.settings { margin-top: 0; }
.settings summary { font-size: 1em; color: var(--text); }
.frame { border-radius: 10px; background: var(--bg); overflow: hidden; }
.frame img { display: block; width: 100%; height: 144px; object-fit: contain; }
.frame:only-child img { height: 210px; }
.tools, .values { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.tools { padding: 6px; }
.tools small { margin-right: auto; color: var(--accent); }
.tools button { padding: 4px 6px; font-size: .9em; }
.values span { padding: 4px 8px; background: var(--bg); border-radius: 7px; user-select: text; }
.prompts { order: 2; max-height: 265px; overflow: auto; border-top: 1px solid var(--border2); padding-top: 12px; }
.art ~ details { margin-top: 0; }
pre { white-space: pre-wrap; user-select: text; font: inherit; line-height: 1.65; margin-top: 4px; }
pre + small { display: block; margin-top: 12px; }
details { order: 3; margin-top: auto; }
summary { cursor: pointer; }
summary:hover { color: var(--accent); }
details pre { max-height: 180px; overflow: auto; font: .88em/1.55 monospace; }
footer { grid-column: 1/-1; gap: 10px; border-top: 1px solid var(--border); padding-top: 14px; }
.consent { gap: 22px; }
.consent label { align-items: flex-start; line-height: 1.55; cursor: pointer; }
input[type=checkbox] { flex: none; width: 16px; height: 16px; margin: .2em 0 0; accent-color: var(--accent); }
bdi { color: var(--accent); user-select: text; }
.primary { padding: .8em 1.55em; }
.empty { padding: 42px 12px; text-align: center; color: var(--muted); }
[role=alert] { color: var(--danger); }
@container (max-width: 690px) {
  .layout { grid-template-columns: minmax(0, 1fr); }
  .consent { flex-direction: column; align-items: stretch; gap: 12px; }
  .proof { padding: 14px; }
}
</style>
