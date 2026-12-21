<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { doc } from '../lib/store'
import { CATEGORIES, RATING_LABEL, type Category, type PromptSet } from '../lib/types'
import { anonymousName, encodeImage, positive, publicPost, sendPost, getMediaPolicy, type Post } from '../lib/community'
import { publishingPaused, readMediaPolicy, uploadsPaused } from '../lib/mediaPolicy'
import { communityOrigin, pinnedName } from '../lib/community'
import PinAuthor from './PinAuthor.vue'
import GroupSearch from './GroupSearch.vue'
import { useGroupList, thumbnail } from '../lib/useGroupList'
import { fmtDate } from '../lib/date'
import { draftFields, maxBytes, maxWithPreview, mediaPost, previewPrefix } from '../../community/protocol'
import { getImage } from '../lib/imagedb'

const props = defineProps<{ current?: PromptSet; endpoint: string }>()
const policy = ref(readMediaPolicy())
const ready = getMediaPolicy(props.endpoint).then(value => policy.value = value)
const media = computed(() => policy.value.media)
const maxImages = computed(() => policy.value.maxImages)
const emit = defineEmits<{ busy: [value: boolean]; published: [number: number, category: Category]; dirty: [value: boolean] }>()
const picker = ref<HTMLInputElement>()
const initialName = pinnedName(props.endpoint) || anonymousName()
const nickname = ref(initialName)
const selectedId = ref(props.current?.tags.length ? props.current.id : undefined)
const selected = computed(() => doc.sets.find(s => s.id === selectedId.value))
const { filters, matches, visible, page, pages } = useGroupList(() => doc.sets, 12, 'pages',
  () => selected.value?.shots?.map(s => s.id) || [])
const title = ref('')
const level = ref<Category>('SAFE')
const minimum = computed(() => CATEGORIES.indexOf(selected.value?.category || 'SAFE'))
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
const mediaWarning = ref('')
const action = ref<'image' | 'post' | ''>('')
const published = ref<number>()
const locked = computed(() => !!action.value || !!published.value)
const bytes = (post: Post) => new TextEncoder().encode(JSON.stringify(post)).length
const text = computed(() => {
  try {
    if (minimum.value < 0 || CATEGORIES.indexOf(level.value) < minimum.value) throw Error('发布分级不能低于本地分级，请检查分级')
    const values = Object.fromEntries(filled.value.map(({ key, label }) => {
      const value = params.value[key]!.trim()
      if (key === 'model' || key === 'sampler' || key === 'seed') return [key, value]
      if (!/^\d+(?:\.\d+)?$/.test(value)) throw Error(`请检查${label}的数字格式`)
      return [key, Number(value)]
    }))
    return { post: draftFields({ nickname: nickname.value, name: title.value, category: level.value,
      tags: selected.value?.tags, negative: selected.value?.negative, params: filled.value.length ? values : undefined }) }
  } catch (e) { return { error: (e as Error).message } }
})
const preview = computed(() => {
  if (!text.value.post) return text.value
  const [preview, ...extras] = images.value.map(image => image.url)
  const input = { ...text.value.post, preview, extras: extras.length ? extras : undefined }
  try { return { post: media.value ? mediaPost(input, media.value) : publicPost(input) } }
  catch (e) { return { error: (e as Error).message } }
})
const reviewGuide = computed(() => {
  try { communityOrigin(props.endpoint) } catch {
    return { reason: '请先在连接设置中保存可信的社区地址。', target: '[aria-label="连接设置"]' }
  }
  if (!policy.value.enabled) return { reason: publishingPaused, target: '.publisher .library' }
  const reason = preview.value.post ? '' : preview.value.error
  if (reason.includes('昵称')) return { reason, target: '.publisher [aria-label="匿名昵称"]' }
  if (reason.includes('标题')) return { reason: '请填写公开标题（1–80 字符）。', target: '.publisher [aria-label="公开标题"]' }
  if (reason.includes('分级')) return { reason, target: '.publisher .ratings' }
  const field = fields.find(f => reason.includes(f.label) || reason.startsWith(f.key + ' '))
  if (field) return { reason: reason.replace(field.key, field.label), target: `.publisher [data-param="${field.key}"]` }
  if (reason && !text.value.post) return { reason: `${reason}。请更换组或返回本地修改。`, target: '.publisher .chosen' }
  return { reason, target: images.value.length ? '.publisher .art' : '.publisher .chosen' }
})
const publishGuide = computed(() => reviewGuide.value.reason ? reviewGuide.value : {
  reason: confirmed.value ? '' : '请核对公开预览、分级与分享权限，同意后手动勾选发布声明。', target: '.publisher .consent input',
})
const fullMedia = computed(() => ({ reason: `最多附 ${maxImages.value} 张返图，请先在预览中移除一张。`, target: '.publisher .art .danger' }))

const mediaEdited = ref(false)
const edited = computed(() => !!selected.value && (confirmed.value || mediaEdited.value || !!filled.value.length ||
  title.value !== selected.value.name || level.value !== (selected.value.category || 'SAFE')))
function selectGroup(group: PromptSet) {
  if (action.value === 'post' || published.value || !group.tags.length || selectedId.value === group.id) return
  if (edited.value && !window.confirm('切换将清除本次标题、分级、参数和配图调整，继续吗？')) return
  selectedId.value = group.id
}
let generation = 0
onBeforeUnmount(() => { generation++ })
watch(action, value => emit('busy', !!value), { flush: 'sync' })
watch(selected, group => {
  generation++
  if (action.value === 'image') action.value = ''
  images.value = []
  mediaEdited.value = false
  mediaWarning.value = ''
  title.value = group?.name || ''
  level.value = group?.category || 'SAFE'
  params.value = {}
  error.value = ''
  confirmed.value = false
  const defaults = group?.shots?.slice(0, maxImages.value).map(s => s.id)
  if (defaults?.length) choose(defaults, true)
}, { immediate: true, flush: 'sync' })
watch([preview, images, () => props.endpoint], () => {
  confirmed.value = false
  error.value = ''
}, { flush: 'sync' })
watch(() => !published.value && (edited.value || nickname.value !== initialName),
  value => emit('dirty', value), { flush: 'sync' })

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
  mediaEdited.value = true
  const next = images.value.slice()
  next.splice(index + delta, 0, ...next.splice(index, 1))
  images.value = next
}
function remove(index: number) {
  mediaEdited.value = true
  images.value = images.value.filter((_, i) => i !== index)
  if (images.value.length) choose([])
}
function clearMedia() {
  generation++
  action.value = ''
  mediaWarning.value = ''
  mediaEdited.value = true
  images.value = []
}
// Reserve space for JSON keys and data URL prefixes, then account for base64 expansion.
function imageRoom(count: number) {
  const size = text.value.post ? bytes(text.value.post) : maxBytes
  const keys = ',"preview":""'.length + (count > 1 ? ',"extras":[]'.length + 3 * (count - 1) - 1 : 0)
  return maxWithPreview - size - keys - count * previewPrefix.length
}
watch(text, ({ post }) => {
  if (post && images.value.length && !preview.value.post && bytes(post) <= maxWithPreview &&
      (post.params || images.value.length > 1 || bytes(post) <= maxBytes)) choose([])
})
async function choose(added: Source[], automatic = false) {
  if (locked.value) return
  const owner = generation
  confirmed.value = false
  error.value = ''
  const sources = [...images.value.map(i => i.source), ...added]
  action.value = 'image'
  try {
    const next = []
    const skipped: number[] = []
    await ready
    if (owner !== generation || !policy.value.uploads || !policy.value.enabled) return
    if (automatic) sources.splice(maxImages.value)
    if (sources.length > maxImages.value) {
      mediaWarning.value = `最多附 ${maxImages.value} 张返图，还可选择 ${maxImages.value - images.value.length} 张。`
      return
    }
    let room = imageRoom(sources.length)
    for (const [i, source] of sources.entries()) {
      try {
        const data = typeof source === 'string' ? await getImage(source) : await readLocal(source)
        if (owner !== generation) return
        if (!data) throw Error('原返图已不可用，请重新选择')
        const limit = Math.floor(room / (sources.length - i) / 4) * 3
        const url = await encodeImage(data, limit, media.value)
        room -= url.length - previewPrefix.length
        next.push({ source, url })
      } catch (e) {
        if (!automatic) throw e
        skipped.push(i + 1)
      }
      if (owner !== generation) return
    }
    images.value = next
    if (!automatic && added.length) mediaEdited.value = true
    if (added.length) mediaWarning.value = skipped.length ? `第 ${skipped.join('、')} 张返图无法读取或压缩，已跳过。请核对预览或手动补图。` : ''
  } catch (e) {
    if (owner === generation) mediaWarning.value = `${(e as Error).message}。当前附图 ${images.value.length} 张。`
  } finally { if (owner === generation) action.value = '' }
}
async function publish() {
  const post = preview.value.post
  if (!confirmed.value || !selected.value || !post || !props.endpoint || locked.value || reviewGuide.value.reason) return
  action.value = 'post'
  error.value = ''
  try {
    published.value = await sendPost(props.endpoint, post, media.value)
  } catch (e) { error.value = `${(e as Error).message}。结果不确定时请先刷新社区，避免重复发布。` }
  finally { confirmed.value = false; action.value = '' }
  if (published.value) emit('published', published.value, post.category)
}
</script>

<template>
  <div class="publisher">
    <section class="library" aria-label="选择本地提示词组">
      <p class="guide-note">选一个非空组 → 核对标题、分级和返图 → 检查公开预览，勾选声明后发布。只发文字可移除全部返图。</p>
      <GroupSearch title="选择提示词组" :filters="filters" :count="matches.length" :total="doc.sets.length" />
      <div v-if="visible.length" class="groups">
        <button v-for="s in visible" :key="s.id" class="group" :aria-pressed="selectedId === s.id"
          v-guide="{ reason: s.tags.length ? '' : '空组无法发布，请选择其他组或回本地添加提示词。', target: '.publisher .library input' }"
          :disabled="action === 'post' || !!published" :title="[s.folder, s.name].filter(Boolean).join(' / ')" @click="selectGroup(s)">
          <img v-if="thumbnail(s.shots?.[0]?.id)" :src="thumbnail(s.shots?.[0]?.id)" loading="lazy" alt="" />
          <span v-else class="placeholder" aria-hidden="true">{{ s.shots?.length ? '图' : 'Aa' }}</span>
          <span class="description">
            <strong>{{ selectedId === s.id ? '✓ ' : '' }}{{ s.name || '未命名组' }}</strong>
            <small>{{ RATING_LABEL[s.category || 'SAFE'] }} · {{ s.tags.length ? `${s.tags.length} 词` : '空组不可发布' }} · {{ s.shots?.length ? `${s.shots.length} 图` : '纯文字' }}</small>
            <small>{{ fmtDate(s.createdAt) }} {{ s.folder }}</small>
          </span>
        </button>
      </div>
      <div v-if="pages > 1" class="line">
        <button class="sm" :disabled="!page" @click="page--">上一页</button>
        <small>{{ page + 1 }} / {{ pages }}</small>
        <button class="sm" :disabled="page + 1 >= pages" @click="page++">下一页</button>
      </div>
      <p v-if="selected" class="chosen">已选：<strong>{{ selected.name || '未命名组' }}</strong> <small>{{ selected.folder }}</small></p>
      <small v-else-if="visible.length">选择一个有提示词的组。{{ policy.uploads ? `默认附上前 ${maxImages} 张返图，没有返图时仅发布文字。` : uploadsPaused }}</small>
    </section>
    <div v-if="selected" class="layout">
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
          <div class="caption">内容分级 <small>不能低于本地分级，请同时考虑返图。</small></div>
          <div class="ratings" role="group" aria-label="发布分级">
            <button v-for="(c,i) in CATEGORIES" :key="c" :disabled="locked" :aria-pressed="level === c" @click="i >= minimum && (level = c)"
              v-guide="{ reason: i < minimum ? `不能低于本地分级「${RATING_LABEL[CATEGORIES[minimum]]}」。` : '', target: '.publisher .ratings [aria-pressed=true]' }">
              {{ RATING_LABEL[c] }} <small>{{ c }}</small>
            </button>
          </div>
        </div>
        <p v-if="!policy.uploads" role="status">{{ uploadsPaused }}</p>
        <div v-else-if="policy.enabled" class="media">
          <div class="line">
            <strong>返图 <small>选填 · {{ images.length }} / {{ maxImages }} · 首张为封面</small></strong>
            <button v-if="action === 'image'" class="ghost sm" @click="clearMedia">取消并仅发文字</button>
            <button v-else-if="images.length" class="ghost sm danger" :disabled="locked" @click="clearMedia">全部移除</button>
          </div>
          <small v-if="selected.shots?.length">默认选取前 {{ maxImages }} 张，点击缩略图可取消或补选，在预览中调整顺序。</small>
          <div v-if="selected.shots?.length" class="strip" aria-label="当前组返图">
            <button v-for="(shot,i) in selected.shots" :key="shot.id" :disabled="locked" :aria-pressed="shotIndex(shot.id) >= 0"
              v-guide="images.length >= maxImages && shotIndex(shot.id) < 0 ? fullMedia : { reason: '' }"
              :aria-label="`选择当前组返图 ${i + 1}`" @click="toggle(shot.id)">
              <img v-if="thumbnail(shot.id)" :src="thumbnail(shot.id)" loading="lazy" alt="" />
              <small v-else>#{{ i + 1 }}</small>
              <b v-if="shotIndex(shot.id) >= 0">{{ shotIndex(shot.id) + 1 }}</b>
            </button>
          </div>
          <input ref="picker" type="file" multiple hidden accept="image/png,image/jpeg,image/webp" :disabled="locked" @change="fromFile" />
          <button class="pick" :disabled="locked" v-guide="images.length >= maxImages ? fullMedia : { reason: '' }" @click="picker?.click()">
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="m3 16 5-5 5 5 3-3 5 5"/><circle cx="15.5" cy="8.5" r="1"/></svg>
            从本地选择图片（可多选）
          </button>
          <small role="status">{{ policy.description }}{{ action === 'image' ? '正在本地压缩返图…' : images.length ? '已移除元数据。' : '当前仅发布文字。可附 PNG、JPEG、WebP，单张最大 24 MB。' }}</small>
        </div>
        <details class="settings">
          <summary>生成参数 · 选填{{ filled.length ? `（已填 ${filled.length} 项）` : '' }}</summary>
          <small>只公开手动填写的参数。请勿填写本地路径或密钥。</small>
          <div class="fields">
            <label v-for="field in fields" :key="field.key">{{ field.label }}
              <input v-model="params[field.key]" :data-param="field.key" :placeholder="field.hint" :disabled="locked" />
            </label>
            <button :disabled="locked" v-guide="{ reason: filled.length ? '' : '尚未填写参数，无需清空。', target: '.publisher .fields input' }" @click="params = {}">清空参数</button>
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
        <p v-else role="alert">{{ reviewGuide.reason }}</p>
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
        <div v-if="mediaWarning" class="line"><span role="alert">{{ mediaWarning }}</span><button class="sm" @click="mediaWarning = ''">知道了</button></div>
        <p v-if="error" role="alert">{{ error }}</p>
        <p v-if="published" role="status">已发布 #{{ published }}</p>
        <template v-else>
          <small>将公开昵称、标题、分级、提示词（含权重和分段名）、负面词{{ filled.length ? `、手填的 ${filled.length} 项生成参数` : '' }}{{ images.length ? `和 ${images.length} 张返图` : '，不附图' }}。不发送翻译、备注、目录、历史或设置。昵称未经身份验证。</small>
          <div class="consent">
            <label>
              <input v-model="confirmed" type="checkbox" :disabled="locked" v-guide="reviewGuide" />
              <span>我已核对分级、分享权限和敏感信息，同意通过 <bdi>{{ endpoint || '社区服务' }}</bdi> 公开发布到 GitHub Issues{{ media && images.length ? '，返图公开存入 D1，容量达到 3 GB 后按时间整帖清理' : '' }}，<strong>无法自行撤回</strong>。</span>
            </label>
            <button class="primary" :disabled="locked" v-guide="publishGuide" @click="publish">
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
.library { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; margin-bottom: 18px; }
.groups { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 215px), 1fr)); gap: 8px; max-height: 174px; overflow-y: auto; }
.groups .group { display: flex; align-items: center; justify-content: flex-start; gap: 10px; padding: 7px; min-width: 0; text-align: left; }
.group img, .placeholder { flex: none; width: 56px; height: 56px; border-radius: 7px; object-fit: cover; }
.placeholder { display: grid; place-items: center; background: var(--bg); color: var(--muted); font: 1.45em Georgia, serif; }
.description { display: grid; min-width: 0; }
.description > * { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.chosen { padding: 8px 12px; background: var(--accent-soft); color: var(--accent); border-radius: 9px; }
.layout { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 6fr); gap: 18px 24px; }
.editor, .proof, .media, footer { display: flex; flex-direction: column; min-width: 0; gap: 14px; }
.editor { padding: 6px 0; }
h2, h3, p, pre { margin: 0; }
h3 { font-size: 1.06em; }
h2 { font-size: 1.45em; line-height: 1.35; margin-bottom: 5px; }
small, summary { font-size: .87em; font-weight: 400; color: var(--muted); line-height: 1.55; }
.line, .consent, .consent label, .pick { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.caption, label .line { margin-bottom: 6px; }
input:not([type]), input[type=text] { width: 100%; min-width: 0; flex: 1; padding: .57em .72em; background: var(--bg); border-radius: 9px; }
button { border-radius: 9px; padding: .54em .85em; }
.ratings { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 6px; }
.ratings button { white-space: normal; padding-inline: 3px; }
[aria-pressed=true] { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); }
[aria-pressed=true] small { color: inherit; }
.media { border-top: 1px solid var(--border); padding-top: 14px; gap: 8px; }
.strip { display: flex; gap: 7px; overflow-x: auto; padding: 2px 0; }
.strip button { position: relative; width: 60px; height: 60px; flex: none; padding: 2px; border-width: 2px; }
.strip b { position: absolute; bottom: 2px; right: 2px; padding: 1px 5px; background: var(--panel); border-radius: 5px; }
.strip img { display: block; width: 100%; height: 100%; border-radius: 5px; object-fit: cover; }
.pick { justify-content: center; background: transparent; border: 1px dashed var(--border2); padding: .9em; white-space: normal; }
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
