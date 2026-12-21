<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import AdminDetail from './AdminDetail.vue'
import StoragePanel from './StoragePanel.vue'
import { CATEGORIES } from '../lib/types'
import { communityOrigin, storageRequest } from '../lib/community'
import { entry, pageSize, type Entry } from '../../community/protocol.ts'

const props = defineProps<{ endpoint: string; number?: number }>()
const emit = defineEmits<{ close: []; changed: []; toast: [msg: string] }>()
const reasons = { spam: '垃圾广告', rating: '分级不符', privacy: '泄露隐私', abuse: '恶意骚扰', copyright: '侵犯版权', other: '其他违规' }
const actions = { hide: '隐藏投稿', unlist: '主动下架', restore: '恢复投稿', dismiss: '驳回举报' }
const queues = { reported: '待审核', visible: '公开投稿', hidden: '已隐藏' }
type Reason = keyof typeof reasons
type Action = keyof typeof actions
type Queue = keyof typeof queues
type Item = Entry & { reasons: Reason[]; reported: boolean; hidden: boolean }
const dialog = ref<HTMLDialogElement>()
const password = ref<HTMLInputElement>()
const trusted = ref(false)
const reason = ref<Reason>()
const queue = ref<Queue>('reported'), page = ref(1), more = ref(false)
const items = shallowRef<Item[]>()
const pending = ref<{ number: number; action: Action }>()
const lookup = ref(''), exact = ref<number>(), chosen = ref<number>()
const query = ref(''), category = ref(''), cause = ref('')
const history = ref<{ number:number; action:Action; time:string }[]>([])
const logOpen = ref(false)
const storageOpen = ref(false), saving = ref(false)
const appearance = ref(false), storageWarning = ref(false)
const prefKey = 'ps-moderation-view-v1'
const defaults = { compact:false, width:31, size:100 }
const view = ref({ ...defaults })
try {
  const saved = JSON.parse(localStorage.getItem(prefKey) || '{}')
  view.value = { compact:saved?.compact === true,
    width:Number.isInteger(saved?.width) && saved.width >= 25 && saved.width <= 45 ? saved.width : defaults.width,
    size:Number.isInteger(saved?.size) && saved.size >= 90 && saved.size <= 140 ? saved.size : defaults.size }
} catch { storageWarning.value = true }
watch(view, value => {
  try { localStorage.setItem(prefKey, JSON.stringify(value)); storageWarning.value = false }
  catch { storageWarning.value = true }
}, { deep:true })
const filtered = computed(() => {
  const term = query.value.trim().toLowerCase()
  return (items.value || []).filter(x => (!category.value || category.value === x.category) &&
    (!cause.value || x.reasons.some(r => r === cause.value)) && (!term ||
      [x.nickname, x.name, x.firstName, ...[x, ...x.bundle || []].flatMap(g => [g.name, ...g.tags.map(t => t.en)])]
        .some(field => field?.toLowerCase().includes(term))))
})
const current = computed(() => filtered.value.find(x => x.number === chosen.value) || filtered.value[0])
const index = computed(() => filtered.value.findIndex(x => x.number === current.value?.number))
function move(delta:number) {
  const next = filtered.value[index.value + delta]
  if (!next || pending.value || busy.value) return
  chosen.value = next.number
}
function navigate(e:KeyboardEvent) {
  if (!items.value || storageOpen.value || logOpen.value || e.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey ||
      (e.target as HTMLElement).closest('input,textarea,select,[contenteditable]')) return
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    move(e.key === 'ArrowDown' ? 1 : -1)
  }
}
function cancel() {
  if (storageOpen.value) returnToReview()
  else if (pending.value) pending.value = undefined
  else if (appearance.value) appearance.value = false
  else close()
}
function openStorage() {
  appearance.value = false
  pending.value = undefined
  error.value = notice.value = ''
  storageOpen.value = true
}
function returnToReview() {
  if (saving.value) return
  storageOpen.value = false
  run(() => load(queue.value, page.value))
}
watch(() => current.value?.number, () => {
  dialog.value?.querySelector('.post[aria-pressed=true]')?.scrollIntoView({ block:'nearest' })
}, { flush:'post' })
function resetFilters() { query.value = category.value = cause.value = '' }
watch([query, category, cause, chosen, logOpen], () => { pending.value = undefined })
const busy = ref(false), error = ref(''), notice = ref('')
const lifetime = new AbortController()
// Pin the destination before accepting a secret. Never carry it across a site or mode change.
const target = props.number
let origin = '', token = ''
try { origin = communityOrigin(props.endpoint) } catch { error.value = '社区地址无效，请先检查服务设置。' }
const siteIssue = origin ? '' : '请关闭此窗口，到连接设置保存可信的社区地址。'
function clearSession() {
  token = ''
  if (password.value) password.value.value = ''
  trusted.value = false
  items.value = pending.value = undefined
  history.value = []
  logOpen.value = false
  storageOpen.value = false
  saving.value = false
  appearance.value = false
  lookup.value = ''
  resetFilters()
}
function dispose() {
  lifetime.abort()
  clearSession()
  dialog.value?.close()
}
function close() {
  dispose()
  emit('close')
}
watch(() => [props.endpoint, props.number], close)
onMounted(() => dialog.value?.showModal())
onBeforeUnmount(dispose)

const errors: Record<number, string> = {
  400: '请求无效，请检查投稿编号或升级社区服务。', 401: '管理员令牌无效，请重新输入。',
  404: '投稿不存在，或站点尚未支持此功能。', 409: '投稿状态已变化，请刷新后再试。',
  429: '操作过于频繁，请稍后再试。', 502: 'GitHub 暂不可用，请稍后刷新。', 503: '站点尚未配置此功能。',
}
async function send(path: string, body?: object, signal?: AbortSignal) {
  const headers = new Headers()
  if (target === undefined) headers.set('Authorization', 'Bearer ' + token)
  if (body) headers.set('Content-Type', 'application/json')
  const route=storageRequest(origin,path,body)
  const response = await fetch(origin + route.path, {
    method: body ? 'POST' : 'GET', body: JSON.stringify(route.body), headers,
    credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
    signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(body && path === '/storage' ? 90000 : 18000), ...(signal ? [signal] : [])]),
  })
  if (response.status === 401) { clearSession(); error.value = errors[401] }
  if (!response.ok) throw response.status
  return response
}
async function image(id:string, slot:number, signal:AbortSignal) {
  const response = await send(`/storage/image?id=${encodeURIComponent(id)}&slot=${slot}`, undefined, signal)
  const blob = await response.blob()
  if (blob.type !== 'image/webp') throw Error()
  return blob
}
async function request(path: string, body?: object, signal?:AbortSignal) {
  const response = await send(path, body, signal)
  const data = await response.json()
  if (body && data?.ok !== true) throw Error()
  return data
}
async function run(work: () => Promise<void>) {
  if (busy.value || !origin || lifetime.signal.aborted) return
  busy.value = true
  notice.value = error.value = ''
  pending.value = undefined
  try { await work() } catch (e) {
    // Do not echo arbitrary server messages or request details containing secrets.
    error.value = typeof e === 'number' ? errors[e] || `社区请求失败 (${e})` : '未能确认结果，请检查网络和服务版本，刷新后再试。'
  } finally { busy.value = false }
}
function report() {
  if (!target || !reason.value) return
  run(async () => {
    await request('/reports', { number: target, reason: reason.value })
    emit('toast', `已提交对 #${target} 的举报`)
    close()
  })
}
async function load(status: Queue, next: number, id?:number) {
  const data = await request(id ? `/moderation?number=${id}` : `/moderation?status=${status}&page=${next}`)
  if (!Array.isArray(data?.items) || data.items.length > pageSize || typeof data.more !== 'boolean') throw Error()
  if (id && (data.items.length !== 1 || data.items[0]?.number !== id)) throw 404
  const rows: Item[] = data.items.map((raw: { reasons: Reason[]; hidden: boolean; reported?:boolean }) => {
    if (typeof raw.hidden !== 'boolean' || (!id && raw.hidden !== (status === 'hidden')) ||
        ((id || status === 'visible') && typeof raw.reported !== 'boolean') ||
        !Array.isArray(raw.reasons) || raw.reasons.length > 6 ||
        !raw.reasons.every(r => typeof r === 'string' && Object.hasOwn(reasons, r))) throw Error()
    return { ...entry(raw), hidden:raw.hidden, reported:raw.reported ?? (status === 'reported'), reasons: raw.reasons }
  })
  if (lifetime.signal.aborted) return
  if (id || exact.value || queue.value !== status) resetFilters()
  if (id || next !== page.value || status !== queue.value) chosen.value = undefined
  exact.value = id
  lookup.value = id ? String(id) : ''
  logOpen.value = false
  items.value = rows
  more.value = data.more
  queue.value = status
  page.value = next
}
function findPost() {
  const digits = lookup.value.trim().replace(/^#/, '')
  if (!/^[1-9]\d*$/.test(digits) || !Number.isSafeInteger(Number(digits))) {
    pending.value = undefined
    error.value = '请输入有效投稿编号，例如 #12。'
    return
  }
  run(() => load(queue.value, page.value, Number(digits)))
}
function login() {
  if (!origin || !trusted.value || !password.value || busy.value) return
  token = password.value.value.trim()
  password.value.value = ''
  if (!/^[!-~]{32,128}$/.test(token)) {
    token = ''
    error.value = '请输入 32–128 位可见 ASCII 字符的管理员令牌。'
    password.value.focus()
    return
  }
  run(async () => {
    try { await load('reported', 1) } catch (e) { clearSession(); throw e }
  })
}
function decide() {
  const decision = pending.value
  if (!decision || decision.number !== current.value?.number) return
  const adjacent = filtered.value[index.value + 1] ?? filtered.value[index.value - 1]
  run(async () => {
    await request('/moderation', decision)
    if (lifetime.signal.aborted) return
    history.value.unshift({ ...decision, time:new Date().toLocaleTimeString() })
    notice.value = `#${decision.number} · 已${actions[decision.action]}`
    emit('changed')
    if (!exact.value) chosen.value = adjacent?.number
    items.value = items.value?.filter(row => row.number !== decision.number)
    try {
      await load(queue.value, !exact.value && !items.value?.length && page.value > 1 ? page.value - 1 : page.value, exact.value)
    } catch (e) {
      if (e === 401) throw e
      error.value = '操作已成功，但列表刷新失败。请点「刷新」核对状态，无需重复操作。'
    }
  })
}
</script>

<template>
  <dialog ref="dialog" aria-labelledby="moderation-title" :class="{ wide: items }" @keydown.stop="navigate" @cancel.stop.prevent="cancel">
    <header class="row">
      <strong id="moderation-title">{{ target === undefined ? '公共区 · 管理面板' : `举报投稿 #${target}` }}</strong>
      <span class="spacer" />
      <button v-if="items" class="sm primary" :disabled="busy || saving" @click="storageOpen ? returnToReview() : openStorage()">{{ storageOpen ? '← 返回审核' : '图片管理' }}</button>
      <button v-if="items && !storageOpen" class="sm" :aria-expanded="appearance" @click="appearance=!appearance">界面偏好</button>
      <button v-if="items" class="sm ghost" @click="close">退出管理</button>
      <button class="ghost" aria-label="关闭" @click="close">✕</button>
    </header>
    <div class="site">服务站点　<bdi>{{ origin || '未配置' }}</bdi></div>
    <div v-if="target !== undefined">
      <p class="guide-note">核对投稿编号，选择一项原因后提交给管理员。仅提交编号和原因，原因会作为标签在 GitHub 公开。</p>
      <div class="choices">
        <label v-for="(text, key) in reasons" :key="key">
          <input v-model="reason" type="radio" name="report-reason" :value="key" :disabled="busy"> {{ text }}
        </label>
      </div>
      <div class="row"><span class="spacer" /><button @click="close">取消</button>
        <button class="primary" :disabled="busy" v-guide="{ reason: siteIssue || (reason ? '' : '请先选择一项举报原因。'), target: origin ? '.choices input' : '.site' }" @click="report">提交举报</button>
      </div>
    </div>
    <div v-else-if="!items">
      <p class="guide-note">审核举报或恢复投稿：先核对站点，勾选信任后输入本站管理员令牌。不要输入 GitHub 密钥。令牌仅在本窗口内使用，关闭即清除。</p>
      <label><input v-model="trusted" type="checkbox" :disabled="busy" v-guide="{ reason: siteIssue, target: '.site' }"> 我已核对并信任上方站点，同意发送令牌</label>
      <div class="row wrap auth">
        <input ref="password" type="password" autocomplete="off" spellcheck="false" aria-label="管理员令牌" placeholder="管理员令牌" :disabled="busy || !trusted" @keydown.enter.prevent="login">
        <button class="primary" :disabled="busy" v-guide="{ reason: siteIssue || (trusted ? '' : '请先核对站点，仅在信任时勾选同意。'), target: origin ? 'input[type=checkbox]' : '.site' }" @click="login">进入审核</button>
      </div>
    </div>
    <StoragePanel v-else-if="storageOpen" :request="request" :image="image" @saving="saving=$event" @changed="emit('changed')" />
    <template v-else>
      <div v-if="appearance" class="prefs row wrap">
        <label><input type="checkbox" v-model="view.compact"> 紧凑列表</label>
        <label class="ratio">列表宽度 {{ view.width }}% <input type="range" min="25" max="45" v-model.number="view.width"></label>
        <label>详情字号 {{ view.size }}% <input type="range" min="90" max="140" step="5" v-model.number="view.size"></label>
        <button class="sm" @click="view={ ...defaults }">恢复默认</button>
        <small>{{ storageWarning ? '无法保存，仅本次生效' : '仅在本机保存外观' }}</small>
      </div>
      <div class="row wrap">
        <button v-for="(label,key) in queues" :key="key" :aria-pressed="!logOpen && !exact && queue === key" :disabled="busy" @click="run(() => load(key, 1))">{{ label }}</button>
        <button :aria-pressed="logOpen" :disabled="busy" @click="logOpen = !logOpen">本次记录 · {{ history.length }}</button>
        <span class="spacer" />
        <form class="row" @submit.prevent="findPost">
          <input v-model="lookup" aria-label="投稿编号" placeholder="全站编号 #12" maxlength="17" size="13" :disabled="busy">
          <button :disabled="busy">查找</button>
        </form>
      </div>
    </template>
    <div v-if="busy || notice" role="status">{{ notice }} {{ busy ? '处理中…' : '' }}</div>
    <div v-if="error" role="alert">{{ error }}</div>
    <section v-if="items && !storageOpen && logOpen" class="feed">
      <p class="guide-note">仅记录本窗口内服务端已确认的操作，退出即清除。点击编号可核对当前状态。</p>
      <p v-if="!history.length">还没有处理过投稿。</p>
      <article v-for="(record,i) in history" :key="i" class="row wrap">
        <small>{{ record.time }}</small><strong>{{ actions[record.action] }}</strong>
        <button :disabled="busy" @click="run(() => load(queue,page,record.number))">#{{ record.number }} →</button>
      </article>
    </section>
    <template v-else-if="items && !storageOpen">
      <div class="row wrap filters">
        <button v-if="exact" :disabled="busy" @click="run(() => load(queue,page))">← 返回{{ queues[queue] }}</button>
        <template v-else>
          <input v-model="query" placeholder="本页标题、昵称、提示词" aria-label="本页关键词">
          <select v-model="category" aria-label="分级"><option value="">所有分级</option><option v-for="c in CATEGORIES" :key="c">{{ c }}</option></select>
          <select v-model="cause" aria-label="举报原因"><option value="">所有原因</option><option v-for="(text,key) in reasons" :key="key" :value="key">{{ text }}</option></select>
          <button class="ghost sm" @click="resetFilters">重置筛选</button>
        </template>
        <span class="spacer"/><button :disabled="busy" @click="run(() => load(queue,page,exact))">刷新</button>
      </div>
      <div class="workspace" :class="{ dense:view.compact }" :style="{ '--list-width':view.width+'%', '--detail-size':view.size+'%' }">
        <section class="listing">
          <small>{{ exact ? `编号查询 #${exact}` : `本页 ${filtered.length} / ${items.length} · 被举报 ${items.filter(x=>x.reported).length} · 合集 ${items.filter(x=>x.bundle).length}` }}</small>
          <div class="feed" :key="`${queue}-${page}-${exact}`">
            <button class="post" v-for="row in filtered" :key="row.number" :aria-pressed="current?.number === row.number" :disabled="busy" @click="chosen=row.number">
              <small>#{{ row.number }} · {{ row.category }} · {{ row.hidden ? '已隐藏' : row.reported ? '待审核' : '公开' }}</small>
              <b>{{ row.name }}</b><small>{{ row.nickname }} · {{ row.bundle ? `${row.bundle.length+1} 组合集` : '单组' }}</small>
            </button>
          </div>
          <div v-if="!exact" class="row wrap">
            <button :disabled="busy || page <= 1" @click="run(() => load(queue,page-1))">上一页</button>
            第 {{ page }} 页 <button :disabled="busy || !more || page >= 100" @click="run(() => load(queue,page+1))">下一页</button>
          </div>
        </section>
        <section v-if="current" class="inspector">
          <div class="row wrap" v-if="!exact">
            <small aria-live="polite">本页 {{ index+1 }} / {{ filtered.length }} · ↑ ↓ 切换</small><span class="spacer"/>
            <button class="sm" :disabled="busy || !!pending || index<=0" @click="move(-1)">上一条</button>
            <button class="sm" :disabled="busy || !!pending || index>=filtered.length-1" @click="move(1)">下一条</button>
          </div>
          <div class="feed" :key="current.number">
            <small>#{{ current.number }} · {{ current.nickname }} · {{ current.category }}</small>
            <h3>{{ current.name }}</h3>
            <p v-if="current.reasons.length" class="guide-note">举报原因：{{ current.reasons.map(r=>reasons[r]).join('、') }}</p>
            <AdminDetail :item="current" :image="image" />
          </div>
          <footer>
            <div v-if="pending && pending.number === current.number">
              <b>确认对 #{{ current.number }} 执行「{{ actions[pending.action] }}」？</b>
              <p>{{ pending.action === 'restore' ? '投稿将重新公开，并清除举报标签。' : pending.action === 'dismiss' ? '投稿保持公开，清除所有举报标签。' : '将从公共区移除并关闭 GitHub Issue，原帖在 GitHub 仍可访问。' }}</p>
              <button @click="pending=undefined">取消</button> <button class="primary" :disabled="busy" @click="decide">确认{{ actions[pending.action] }}</button>
            </div>
            <div v-else class="row wrap">
              <small>请核对内容和编号，操作需再次确认。</small><span class="spacer"/>
              <button v-if="current.hidden" :disabled="busy" @click="pending={number:current.number,action:'restore'}">恢复投稿</button>
              <template v-else>
                <button v-if="current.reported" :disabled="busy" @click="pending={number:current.number,action:'dismiss'}">驳回举报</button>
                <button class="danger" :disabled="busy" @click="pending={number:current.number,action:current.reported?'hide':'unlist'}">{{ current.reported ? '隐藏投稿' : '主动下架' }}</button>
              </template>
            </div>
          </footer>
        </section>
        <div v-else class="guide-note">{{ items.length ? '本页没有匹配的投稿，请重置筛选或翻页。' : more ? '本页没有有效投稿，请翻页。' : queue === 'reported' && !exact ? '本页没有待处理的举报。可切换到「公开投稿」主动巡查。' : '暂无投稿，请刷新或切换列表。' }}</div>
      </div>
    </template>
  </dialog>
</template>

<style scoped>
dialog { width:min(94vw,510px); max-height:90vh; background:var(--panel); color:var(--text); border:1px solid var(--border2); border-radius:18px; box-shadow:var(--shadow); padding:22px; overflow-wrap:anywhere; line-height:1.6 }
dialog::backdrop { background:#090617aa; backdrop-filter:blur(5px) }
dialog.wide[open] { display:flex; flex-direction:column; width:min(96vw,1160px); height:90vh }
.filters { margin:12px 0 }
.filters input { flex:1; min-width:150px }
.prefs { padding:10px; background:var(--bg); border-radius:10px; margin-bottom:10px }
.prefs label { display:flex; align-items:center; gap:6px; font-size:.88em }
.prefs input[type=range] { width:100px }
.workspace { display:grid; grid-template-columns:minmax(240px,var(--list-width)) minmax(0,1fr); grid-template-rows:100%; gap:16px; flex:1; min-height:310px }
.dense .post { padding:5px 8px; line-height:1.3; margin-bottom:3px }
.dense .post small:last-child { display:none }
.post[aria-pressed=true] { box-shadow:inset 3px 0 var(--accent) }
.inspector .feed { font-size:var(--detail-size) }
@media(max-width:760px) { .prefs .ratio { display:none } dialog.wide[open] { padding:12px } header { font-size:1em; flex-wrap:wrap } .listing .feed { flex:auto } .filters input { width:100% } }
.listing,.inspector { display:flex; flex-direction:column; min-width:0; gap:8px }
.inspector { background:var(--bg); padding:14px; border-radius:14px }
.post { width:100%; display:grid; white-space:normal; text-align:left; padding:10px; margin-bottom:6px; overflow-wrap:anywhere }
.post b { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
footer { border-top:1px solid var(--border); padding-top:10px }
@media(max-width:760px) { .workspace { display:flex; flex-direction:column; flex:none } .listing { max-height:260px } .inspector { min-height:360px } .inspector .feed { flex:auto } }
header { font-size:1.18em }
.site { margin:12px 0; background:var(--accent-soft); color:var(--accent); padding:9px 12px; border-radius:10px }
bdi { font-family:monospace; font-weight:bold }
.choices,.images { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,175px),1fr)); gap:10px; margin:14px 0 }
label { cursor:pointer }
.choices label, article { border:1px solid var(--border); padding:10px; border-radius:10px }
.choices label:has(:checked), button[aria-pressed=true] { border-color:var(--accent); background:var(--accent-soft) }
input { accent-color:var(--accent) }
.auth { margin-top:14px }
.auth input { flex:1 1 190px }
[role=alert] { color:var(--danger); margin-top:8px }
[role=status], summary { color:var(--accent); margin-top:8px }
.feed { flex:1; min-height:70px; overflow:auto; overscroll-behavior:contain; padding-right:6px }
article { background:var(--bg); margin-bottom:12px; padding:14px }
h3,p { margin:8px 0; font-size:1em }
small { color:var(--muted) }
summary { cursor:pointer; width:fit-content }
details { margin-bottom:10px }
.group { margin-top:12px; white-space:pre-wrap }
img { width:100%; max-height:45vh; object-fit:contain; border-radius:8px }
</style>
