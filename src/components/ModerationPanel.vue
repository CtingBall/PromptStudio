<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { communityOrigin } from '../lib/community'
import { entry, pageSize, type Entry } from '../../community/protocol.ts'

const props = defineProps<{ endpoint: string; number?: number }>()
const emit = defineEmits<{ close: []; changed: []; toast: [msg: string] }>()
const reasons = { spam: '垃圾广告', rating: '分级不符', privacy: '泄露隐私', abuse: '恶意骚扰', copyright: '侵犯版权', other: '其他违规' }
const actions = { hide: '隐藏投稿', restore: '恢复投稿', dismiss: '驳回举报' }
type Reason = keyof typeof reasons
type Action = keyof typeof actions
type Queue = 'reported' | 'hidden'
type Item = Entry & { reasons: Reason[] }
const dialog = ref<HTMLDialogElement>()
const password = ref<HTMLInputElement>()
const trusted = ref(false)
const reason = ref<Reason>()
const queue = ref<Queue>('reported'), page = ref(1), more = ref(false)
const items = shallowRef<Item[]>()
const pending = ref<{ number: number; action: Action }>()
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
async function request(path: string, body?: object) {
  const headers = new Headers()
  if (target === undefined) headers.set('Authorization', 'Bearer ' + token)
  if (body) headers.set('Content-Type', 'application/json')
  const response = await fetch(origin + path, {
    method: body ? 'POST' : 'GET', body: JSON.stringify(body), headers,
    credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
    signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(18000)]),
  })
  if (response.status === 401) clearSession()
  if (!response.ok) throw response.status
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
async function load(status: Queue, next: number) {
  const data = await request(`/moderation?status=${status}&page=${next}`)
  if (!Array.isArray(data?.items) || data.items.length > pageSize || typeof data.more !== 'boolean') throw Error()
  const rows = data.items.map((raw: { reasons: Reason[]; hidden: boolean }) => {
    if (raw.hidden !== (status === 'hidden') || !Array.isArray(raw.reasons) || raw.reasons.length > 6 ||
        !raw.reasons.every(r => typeof r === 'string' && Object.hasOwn(reasons, r))) throw Error()
    return { ...entry(raw), reasons: raw.reasons }
  })
  items.value = rows
  more.value = data.more
  queue.value = status
  page.value = next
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
  if (!decision) return
  run(async () => {
    await request('/moderation', decision)
    notice.value = `#${decision.number} · 已${actions[decision.action]}`
    emit('changed')
    items.value = items.value?.filter(row => row.number !== decision.number)
    await load(queue.value, !items.value?.length && page.value > 1 ? page.value - 1 : page.value)
  })
}
</script>

<template>
  <dialog ref="dialog" aria-labelledby="moderation-title" :class="{ wide: items }" @keydown.stop @cancel.stop.prevent="close">
    <header class="row">
      <strong id="moderation-title">{{ target === undefined ? '公共区审核' : `举报投稿 #${target}` }}</strong>
      <span class="spacer" />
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
    <template v-else>
      <div class="row wrap">
        <button :aria-pressed="queue === 'reported'" :disabled="busy" @click="run(() => load('reported', 1))">待审核</button>
        <button :aria-pressed="queue === 'hidden'" :disabled="busy" @click="run(() => load('hidden', 1))">已隐藏</button>
        <span class="spacer" />
        <button :disabled="busy" @click="run(() => load(queue, page))">刷新</button>
        <button :disabled="busy || page <= 1" @click="run(() => load(queue, page - 1))">上一页</button>
        {{ page }}
        <button :disabled="busy || !more || page >= 100" @click="run(() => load(queue, page + 1))">下一页</button>
      </div>
      <p class="muted">内容可能敏感。隐藏会关闭 GitHub Issue，但原帖仍公开；恢复或驳回会清除举报标签。</p>
    </template>
    <div v-if="busy || notice" role="status">{{ notice }} {{ busy ? '处理中…' : '' }}</div>
    <div v-if="error" role="alert">{{ error }}</div>
    <div v-if="items" :key="`${queue}-${page}`" class="feed">
      <p v-if="!items.length" class="muted">本页没有投稿。</p>
      <article v-for="item in items" :key="item.number">
        <div class="row wrap"><small>#{{ item.number }} · {{ item.category }} · {{ item.nickname }}</small>
          <span v-for="code in item.reasons" :key="code" class="badge">{{ reasons[code] }}</span>
        </div>
        <h3>{{ item.name }}</h3>
        <details>
          <summary>查看内容{{ item.preview ? '及返图' : '' }}</summary>
          <div v-if="item.preview" class="images">
            <img v-for="(src, i) in [item.preview, ...item.extras || []]" :key="i" :src="src" :alt="`返图 ${i + 1}`" loading="lazy">
          </div>
          <div class="row wrap"><small v-for="(value, field) in item.params" :key="field">{{ field }}: {{ value }}</small></div>
          <div v-for="(group, i) in [item, ...item.bundle || []]" :key="i" class="group">
            <b v-if="item.bundle">{{ i ? group.name : item.firstName }}</b>
            <div>{{ group.tags.map(t => `${t.section ? `[${t.section}] ` : ''}${t.en}${t.weight === 1 ? '' : ':' + t.weight}`).join(', ') }}</div>
            <div v-if="group.negative" class="muted">负面词：{{ group.negative }}</div>
          </div>
        </details>
        <div v-if="pending?.number === item.number" class="row wrap">
          确认对 #{{ item.number }} 执行「{{ actions[pending.action] }}」？<span class="spacer" />
          <button @click="pending = undefined">取消</button><button class="primary" @click="decide">确认</button>
        </div>
        <div v-else class="row wrap">
          <span class="spacer" />
          <button v-if="queue === 'hidden'" :disabled="busy" @click="pending = { number: item.number, action: 'restore' }">恢复投稿</button>
          <template v-else>
            <button :disabled="busy" @click="pending = { number: item.number, action: 'dismiss' }">驳回举报</button>
            <button class="danger" :disabled="busy" @click="pending = { number: item.number, action: 'hide' }">隐藏投稿</button>
          </template>
        </div>
      </article>
    </div>
  </dialog>
</template>

<style scoped>
dialog { width:min(94vw,510px); max-height:90vh; background:var(--panel); color:var(--text); border:1px solid var(--border2); border-radius:18px; box-shadow:var(--shadow); padding:22px; overflow-wrap:anywhere; line-height:1.6 }
dialog::backdrop { background:#090617aa; backdrop-filter:blur(5px) }
dialog.wide[open] { display:flex; flex-direction:column; width:min(94vw,830px); height:86vh }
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
.feed { flex:1 0 130px; overflow:auto; overscroll-behavior:contain; padding-right:6px }
article { background:var(--bg); margin-bottom:12px; padding:14px }
h3,p { margin:8px 0; font-size:1em }
small { color:var(--muted) }
summary { cursor:pointer; width:fit-content }
details { margin-bottom:10px }
.group { margin-top:12px; white-space:pre-wrap }
img { width:100%; max-height:45vh; object-fit:contain; border-radius:8px }
</style>
