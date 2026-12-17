<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { CATEGORIES, RATING_LABEL, type Category, type PromptSet } from '../lib/types'
import { doc } from '../lib/store'
import { communityKey } from '../lib/community'
import { anonymousName, communityOrigin, importPost, listPosts, positive, publicPost, sendPost, type Feed, type Post } from '../lib/community'

const props = defineProps<{ current?: PromptSet }>()
const emit = defineEmits<{ close: []; select: [id: string]; toast: [msg: string] }>()
const storageKey = 'ps-community-origin'
const official = 'https://ctingball-promptstudio.pages.dev'
const endpoint = ref(localStorage.getItem(storageKey) || import.meta.env.VITE_COMMUNITY_URL || official)
const address = ref(endpoint.value)
const writing = ref(false)
const busy = ref(false)
const error = ref('')
const category = ref<Category>('SAFE')
const query = ref('')
const page = ref(1)
const feed = ref<Feed>()
const nickname = ref(anonymousName())
const title = ref(props.current?.name || '')
const level = ref<Category>(props.current?.category || 'SAFE')
const confirmed = ref(false)
const published = ref<number>()
const preview = computed(() => {
  try {
    return { post: publicPost({ nickname: nickname.value, name: title.value, category: level.value,
      tags: props.current?.tags, negative: props.current?.negative }) }
  } catch (e) { return { error: (e as Error).message } }
})
watch([preview, endpoint], () => { confirmed.value = false; published.value = undefined })
watch(writing, () => { error.value = ''; confirmed.value = false })
watch(query, () => { feed.value = undefined; page.value = 1 })

async function load(target = 1) {
  if (!endpoint.value || busy.value) return
  busy.value = true
  error.value = ''
  feed.value = undefined
  page.value = target
  try { feed.value = await listPosts(endpoint.value, category.value, query.value, target) }
  catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}
onMounted(() => load())
function connect() {
  try {
    const origin = communityOrigin(address.value.trim())
    localStorage.setItem(storageKey, origin)
    endpoint.value = address.value = origin
    category.value = 'SAFE'
    query.value = ''
    writing.value = false
    load()
  } catch (e) { error.value = (e as Error).message }
}
async function publish() {
  if (!confirmed.value || !preview.value.post || busy.value || published.value) return
  busy.value = true
  error.value = ''
  try {
    published.value = await sendPost(endpoint.value, preview.value.post)
    emit('toast', `已发布到社区 #${published.value}`)
  } catch (e) { error.value = `${(e as Error).message}。结果不确定时请先刷新社区，避免重复发布。` }
  finally { busy.value = false; confirmed.value = false }
}
async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); emit('toast', '已复制') }
  catch { emit('toast', '请手动选中文字复制') }
}
function take(post: Post) {
  const set = importPost(post)
  const key = communityKey(set)
  const existing = doc.sets.find(s => !s.regions?.length && !s.chars?.length && communityKey(s) === key)
  if (!existing) doc.sets.unshift(set)
  emit('select', existing?.id ?? set.id)
  emit('toast', existing ? '已打开本地相同提示词' : '已导入社区提示词')
  emit('close')
}
</script>

<template>
  <div class="modal-mask" @keydown.esc.stop="!busy && emit('close')">
    <section class="modal community" role="dialog" aria-modal="true" aria-label="匿名社区">
      <header class="row">
        <h3>匿名社区</h3>
        <div class="btn-group">
          <button :class="{ on: !writing }" :disabled="busy" @click="writing = false; load()">发现</button>
          <button :class="{ on: writing }" :disabled="busy" @click="writing = true">发布当前组</button>
        </div>
        <span class="spacer" />
        <button class="ghost" aria-label="关闭" :disabled="busy && writing" @click="emit('close')">✕</button>
      </header>
      <details :open="!endpoint">
        <summary class="muted">{{ endpoint === official ? '官方公共区 · 连接设置' : endpoint }}</summary>
        <p>请只连接可信的社区 Worker。服务方能看到 IP 和搜索词，发布内容会公开到 GitHub。无需个人令牌。</p>
        <form class="row" @submit.prevent="connect">
          <input v-model="address" placeholder="https://….workers.dev" aria-label="社区地址" :disabled="busy" />
          <button :disabled="busy">保存并连接</button>
          <button v-if="endpoint !== official" type="button" :disabled="busy" @click="address = official; connect()">恢复官方地址</button>
        </form>
      </details>
      <p v-if="error" role="alert">{{ error }}</p>
      <template v-if="!writing">
        <form class="row" @submit.prevent="load()">
          <select v-model="category" aria-label="分级筛选" :disabled="busy" @change="load()">
            <option v-for="c in CATEGORIES" :key="c" :value="c">{{ RATING_LABEL[c] }}</option>
          </select>
          <input v-model="query" type="search" maxlength="64" placeholder="搜索标题、昵称或提示词" :disabled="busy" />
          <button :disabled="busy || !endpoint">{{ query ? '搜索' : '刷新' }}</button>
        </form>
        <p v-if="busy" role="status">正在读取社区…</p>
        <p v-else-if="feed && !feed.items.length" class="muted">本页暂无匹配的分享。新帖可能需要一些时间才能被搜索到。</p>
        <div class="stream">
          <article v-for="item in feed?.items" :key="item.number">
            <strong>{{ item.name }}</strong>
            <div class="muted">#{{ item.number }} · {{ item.nickname }} · {{ RATING_LABEL[item.category] }} · {{ new Date(item.created).toLocaleDateString() }}</div>
            <pre>{{ positive(item) }}</pre>
            <pre v-if="item.negative">负面：{{ item.negative }}</pre>
            <div class="row">
              <button @click="copy(positive(item))">复制正面词</button>
              <button v-if="item.negative" @click="copy(item.negative)">复制负面词</button>
              <span class="spacer" />
              <button class="primary" @click="take(item)">导入到本地</button>
            </div>
          </article>
        </div>
        <footer v-if="endpoint" class="row">
          <button :disabled="busy || page <= 1" @click="load(page - 1)">上一页</button>
          第 {{ page }} 页
          <button :disabled="busy || !feed?.more" @click="load(page + 1)">下一页</button>
        </footer>
      </template>
      <p v-else-if="!current">请先在本地选择一组提示词。</p>
      <template v-else>
        <div class="row">
          <input v-model="nickname" maxlength="24" placeholder="匿名昵称" aria-label="匿名昵称" :disabled="busy" />
          <button :disabled="busy" @click="nickname = anonymousName()">随机昵称</button>
          <select v-model="level" aria-label="发布分级" :disabled="busy">
            <option v-for="c in CATEGORIES" :key="c" :value="c">{{ RATING_LABEL[c] }}</option>
          </select>
        </div>
        <input v-model="title" maxlength="80" placeholder="公开标题" aria-label="公开标题" :disabled="busy" />
        <p v-if="preview.error" role="alert">{{ preview.error }}</p>
        <article v-if="preview.post" class="stream">
          <strong>公开预览 · {{ preview.post.name }}</strong>
          <div class="muted">{{ preview.post.nickname }} · {{ RATING_LABEL[level] }}</div>
          <pre>{{ positive(preview.post) }}</pre>
          <pre v-if="preview.post.negative">负面：{{ preview.post.negative }}</pre>
          <details><summary>查看实际发送的全部字段</summary><pre>{{ JSON.stringify(preview.post, null, 2) }}</pre></details>
        </article>
        <p class="muted">只发送昵称、标题、分级、提示词（含权重与分段名）和负面词。不发送图片、翻译、备注、目录、历史或设置。昵称不代表已验证身份。</p>
        <p v-if="published" role="status">已发布 #{{ published }}，可在「发现」中选择对应分级刷新。</p>
        <template v-else>
          <label><input v-model="confirmed" type="checkbox" :disabled="busy || !preview.post || !endpoint" /> 我已核对分级和敏感信息，同意通过 {{ endpoint || '社区服务' }} 公开发布到 GitHub Issues，无法自行撤回。</label>
          <button class="primary" :disabled="!confirmed || busy || !endpoint || !preview.post" @click="publish">{{ busy ? '发布中…' : '确认公开发布' }}</button>
        </template>
      </template>
    </section>
  </div>
</template>

<style scoped>
.community { width: min(760px, 94vw); height: min(740px, 90vh); display: flex; flex-direction: column; gap: 12px; }
.community > * { flex-shrink: 0; }
.stream { flex: 1 1 auto; min-height: 120px; overflow: auto; }
article { padding: 14px; border: 1px solid var(--border); border-radius: 12px; background: var(--panel2); }
article + article { margin-top: 10px; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; font: inherit; line-height: 1.6; }
summary { cursor: pointer; }
.row input { min-width: 120px; flex: 1; }
footer { justify-content: center; }
h3, p { margin: 0; }
[role=alert] { color: var(--accent); }
</style>
