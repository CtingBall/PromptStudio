<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { AdminImage, type ImageLoader } from './AdminDetail.vue'
import { CATEGORIES } from '../lib/types'
import type { Policy } from '../../community/media.ts'

const props = defineProps<{
  request:(path:string, body?:object, signal?:AbortSignal) => Promise<unknown>
  image:ImageLoader
}>()
const emit = defineEmits<{ changed:[]; saving:[boolean] }>()
const tabs = { wall:'图片墙', policy:'存储策略', logs:'操作日志' }
const states = { all:'全部', active:'公开', hidden:'已隐藏', trash:'回收站', orphan:'孤立', missing:'缺失', pending:'待核对', purging:'自动清理中' }
const actions = { hide:'隐藏', show:'重新公开', trash:'移入回收站', restore:'还原', purge:'永久删除' }
const logNames:Record<string,string> = { ...actions, auto_purge:'3 GB 自动永久清理', restore:'恢复', publish:'发布', unlist:'主动下架', dismiss:'驳回举报', policy:'调整策略', maintain:'执行维护', cleanup_failed:'清理失败', attach:'关联投稿' }
const fields = [
  ['maxSide','图片长边（px）',128,4096], ['maxBytes','单张上限（字节）',10000,384000],
  ['maxImages','单组返图上限（张）',1,4], ['bundleLimit','合集组数上限',2,50], ['perMinute','每分钟投稿次数',1,20],
  ['retentionDays','回收站保留（天）',1,365], ['orphanHours','孤立资源保留（小时）',1,720],
  ['budget','存储预算（字节）',1000000,4000000000], ['warn','预警线（%）',1,99], ['stop','停止收图（%）',2,100],
] as const
type State = keyof typeof states
type Action = keyof typeof actions
type Frame = { slot:number; bytes:number; width:number; height:number; groupName:string; checked:number; missing:number; discarded:number|null }
type Post = { id:string; number:number|null; name:string; nickname:string; category:string; created:number; discarded:number|null; state:Exclude<State,'all'|'missing'>; images:Frame[] }
type Dashboard = {
  stats:Record<'bytes'|'images'|'today'|'trashBytes'|'orphans'|'missing'|'writes', number> & {liveBytes?:number}
  items:Post[]; policy:Policy; more:boolean; logs:{at:number;action:string;target:string}[]
}
type Choice = { post:Post; frame?:Frame }
const data = shallowRef<Dashboard>()
const draft = ref<Policy>()
const tab = ref<keyof typeof tabs>('wall')
const empty = { q:'', category:'', from:'', to:'' }
const form = ref({...empty}), applied = ref({...empty})
const page = ref(1), state = ref<State>('all'), busy = ref(false), error = ref(''), notice = ref('')
const selected = shallowRef<Choice[]>([]), viewing = shallowRef<Choice>()
const viewer = ref<HTMLDialogElement>(), confirmBox = ref<HTMLDialogElement>()
const confirmation = shallowRef<{title:string; note:string; details:string[]; body:object}>()
const postNumbers = ref<Record<string,string>>({}), groupFilter = ref(''), logFilter = ref('')
const lifetime = new AbortController()
const pct = computed(() => data.value ? 100*data.value.stats.bytes/data.value.policy.budget : 0)
const logs = computed(() => data.value?.logs.filter(l => [l.target,l.action,logNames[l.action]].join(' ').toLowerCase().includes(logFilter.value.trim().toLowerCase())))
const dirty = computed(() => !!draft.value && JSON.stringify(draft.value)!==JSON.stringify(data.value?.policy))
const wall = ref<HTMLElement>()
const posts = computed(() => (data.value?.items ?? []).map(post => {
  const term = groupFilter.value.trim().toLowerCase()
  const frames = post.images.filter(f => (!term || f.groupName.toLowerCase().includes(term)) &&
    (state.value!=='trash' || post.state==='trash' || f.discarded) && (state.value!=='missing' || f.missing))
  return { post, frames }
}).filter(({frames}) => !groupFilter.value.trim() || frames.length))
function size(bytes:number) {
  const i = bytes ? Math.min(4,Math.floor(Math.log10(bytes)/3)) : 0
  return `${Number((bytes/1000**i).toFixed(2))} ${['B','KB','MB','GB','TB'][i]}`
}
const time = (at:number) => at ? new Date(at).toLocaleString('zh-CN',{hour12:false}) : '尚未检查'
const path = (p:Post,f:Frame) => `/media/${p.id}/${f.slot}.webp`
function describe(e:unknown) {
  if (e===404) return '此站点未启用图片存储或接口版本过旧。可返回审核管理原有投稿。'
  if (e===409) return '状态或关联信息不一致，请刷新核对。'
  if (e===429) return '请求过于频繁，请稍后再试。'
  if (e===400) return '请求无效，请检查填写的参数。'
  return '无法获取结果，请检查网络和站点配置。'
}
async function fetchPage(next:number, filter:State, values:typeof empty) {
  const params = new URLSearchParams({...values, state:filter, page:String(next)})
  const result = await props.request('/storage?'+params,undefined,lifetime.signal) as Dashboard
  if (!result?.stats || !result.policy || !Array.isArray(result.logs) || !Array.isArray(result.items) ||
      result.items.some(p=>!/^[a-f0-9]{32}$/.test(p.id) || !Array.isArray(p.images))) throw Error()
  if (lifetime.signal.aborted) return
  if (!dirty.value) draft.value = {...result.policy}
  data.value = result
  page.value = next
  state.value = filter
  applied.value = {...values}
  form.value = {...values}
  selected.value = []
  postNumbers.value = {}
  groupFilter.value = ''
  if (wall.value) wall.value.scrollTop = 0
}
async function load(next = page.value, filter = state.value, values = applied.value) {
  if (busy.value) return
  error.value = notice.value = ''
  if (values.from && values.to && values.from>values.to) { error.value='开始日期不能晚于结束日期。'; return }
  busy.value = true
  try { await fetchPage(next,filter,values) }
  catch (e) { error.value = describe(e) }
  finally { busy.value = false }
}
onMounted(() => load())
onBeforeUnmount(() => lifetime.abort())
function canChoose(post:Post, frame?:Frame) {
  if (!post.number || busy.value) return false
  if (post.state==='trash') return !frame
  if (post.state!=='active' && post.state!=='hidden') return false
  return !!frame || state.value!=='trash'
}
const matches = (a:Choice, p:Post, f?:Frame) => a.post.id===p.id && a.frame?.slot===f?.slot
const checked = (p:Post, f?:Frame) => selected.value.some(a=>matches(a,p,f))
function toggle(post:Post, frame?:Frame) {
  const next = selected.value.filter(a => a.post.id!==post.id || (frame && a.frame && a.frame.slot!==frame.slot))
  if (!checked(post,frame)) next.push({post,frame})
  if (next.length<=20) selected.value = next
}
function selectPage() {
  selected.value = posts.value.filter(({post})=>canChoose(post)).map(({post})=>({post}))
}
function valid(action:Action) {
  return selected.value.length>0 && selected.value.length<=20 && selected.value.every(({post,frame}) => {
    if (action==='hide' || action==='show') return !frame && post.state===(action==='hide'?'active':'hidden')
    const trash = frame ? !!frame.discarded : post.state==='trash'
    return action==='trash' ? !trash : trash
  })
}
function ask(title:string, note:string, body:object, details:string[] = []) {
  confirmation.value = { title,note,body,details }
  nextTick(() => confirmBox.value?.showModal())
}
function batch(action:Action) {
  if (!valid(action)) return
  const notes = {
    hide:'整帖将从公共区隐藏，GitHub 记录仍可访问。', show:'投稿将恢复公开，并清除举报标签。',
    trash:`整帖操作包含全部子图；单张操作保留其余内容。保留 ${data.value?.policy.retentionDays} 天后可被自动清理。`,
    restore:'整帖还原后仍为隐藏，需另行公开。单图还原后跟随所属投稿的可见性。',
    purge:'不可撤销！将删除存储对象并更新 GitHub 正文。整帖操作还会移除提示词和全部子图。',
  }
  const targets = selected.value.map(({post,frame})=>({id:post.id,slot:frame?.slot}))
  const details = selected.value.map(({post,frame})=>`#${post.number} ${post.name} · ${frame ? `单图 [${frame.slot}] ${frame.groupName}` : `整帖（${post.images.length} 张图）`}`)
  ask(`${actions[action]} · ${targets.length} 项`, notes[action], {action,targets,confirm:true}, details)
}
function maintain() {
  const p = data.value!.policy
  ask('执行维护', `已关联图片达到 3 GB 时永久清理最早的公开带图投稿（单组或整个合集，最多 2 帖）。已回收满 ${p.retentionDays} 天或孤立满 ${p.orphanHours} 小时的资源也将分批永久删除，无法撤销。`, {action:'maintain'})
}
function savePolicy() {
  const p = draft.value!
  if (p.warn>=p.stop) { error.value='预警线必须低于停止收图线。'; return }
  const prev = data.value!.policy
  const details = fields.flatMap(([k,label])=>p[k]===prev[k]?[]:[`${label}：${prev[k]} → ${p[k]}`])
  for (const k of ['enabled','uploads'] as const) if (p[k]!==prev[k]) details.push(`${k==='enabled'?'投稿':'收图'}：${p[k]?'开启':'关闭'}`)
  ask('保存全站策略', '将覆盖站点当前策略。缩短保留期会影响已回收和孤立的内容。', {action:'policy',policy:{...p}},details)
}
function attach(post:Post) {
  const number = Number(postNumbers.value[post.id]?.trim().replace(/^#/,''))
  if (!Number.isSafeInteger(number) || number<1) return
  ask(`关联投稿 #${number}`, '服务端将核对来源、图片清单、标题、昵称和分级。匹配后将关联至该投稿。', {action:'attach',id:post.id,number,confirm:true}, [post.name,post.nickname,post.id])
}
async function submit() {
  const decision = confirmation.value
  if (!decision || busy.value) return
  confirmBox.value?.close()
  busy.value = true
  emit('saving',true)
  error.value = notice.value = ''
  try {
    const body = decision.body as {targets?:unknown[]}
    if (body.targets) {
      const targets = body.targets
      for (let i=0;i<targets.length;i+=2) {
        if (lifetime.signal.aborted) return
        notice.value = `已完成 ${i} / ${targets.length} 项，正在处理下一批…`
        await props.request('/storage',{...body,targets:targets.slice(i,i+2)},lifetime.signal)
      }
    } else await props.request('/storage',body,lifetime.signal)
    if (lifetime.signal.aborted) return
    notice.value = `${decision.title} · 操作已完成`
    if (tab.value==='policy') draft.value = undefined
  } catch (e) {
    notice.value = ''
    error.value = `${describe(e)} 部分操作可能已生效，请核对日志后再试。`
  } finally {
    if (!lifetime.signal.aborted) {
      selected.value = []
      emit('changed')
      try { await fetchPage(page.value,state.value,applied.value) }
      catch { data.value = undefined; error.value += ' 刷新失败，请重新加载。' }
      busy.value = false
      emit('saving',false)
    }
  }
}
function preview(post:Post,frame:Frame) {
  viewing.value = {post,frame}
  nextTick(() => viewer.value?.showModal())
}
</script>

<template>
  <section class="storage">
    <nav class="row wrap">
      <button v-for="(label,key) in tabs" :key="key" :aria-pressed="tab===key" :disabled="busy" @click="tab=key">{{ label }}{{ key==='policy' && dirty?' *':'' }}</button>
      <span class="spacer"/>
      <button :disabled="busy || !data" @click="maintain">检查与清理</button>
      <button :disabled="busy" @click="load()">刷新</button>
    </nav>
    <div v-if="busy || notice" role="status">{{ notice }} {{ busy ? '处理中…' : '' }}</div>
    <div v-if="error" role="alert">{{ error }}</div>
    <template v-if="data">
      <div class="summary">
        <div class="meter" :class="{ warning:pct>=data.policy.warn }">
          <b>{{ size(data.stats.bytes) }} / {{ size(data.policy.budget) }} · {{ pct.toFixed(1) }}%</b>
          <progress :value="pct" max="100" aria-label="已用存储"/>
          {{ !data.policy.enabled?'投稿已停':!data.policy.uploads || pct>=data.policy.stop?'收图已停':pct>=data.policy.warn?'容量预警':'正常收图' }} · {{ data.policy.stop }}% 停收
        </div>
        <div>图片总数 / 今日新增（UTC）<b>{{ data.stats.images }} / {{ data.stats.today }}</b></div>
        <div>回收站<b>{{ size(data.stats.trashBytes) }}</b></div>
        <div>孤立 / 缺失<b>{{ data.stats.orphans }} / {{ data.stats.missing }}</b></div>
        <div>累计上传图片<b>{{ data.stats.writes }} 张</b></div>
      </div>
      <p v-if="data.stats.liveBytes != null">已关联图片 {{ size(data.stats.liveBytes) }} / 3 GB（含隐藏、回收站）· 达到 3 GB 后，每轮按发布时间永久清理最早的公开带图投稿，最多 2 帖，低于阈值即停。单组及合集均整帖删除，含封面和全部返图，不进回收站。</p>
      <template v-if="tab==='wall'">
        <form class="row wrap" @submit.prevent="load(1,state,form)">
          <input v-model="form.q" class="search" placeholder="标题、昵称或 #编号" aria-label="图片库检索" maxlength="120">
          <select v-model="form.category" aria-label="分级"><option value="">全部分级</option><option v-for="c in CATEGORIES" :key="c">{{ c }}</option></select>
          <label>UTC <input v-model="form.from" type="date" aria-label="开始日期"></label>至<input v-model="form.to" type="date" aria-label="结束日期">
          <button :disabled="busy">筛选</button><button type="button" :disabled="busy" @click="load(1,'all',empty)">重置</button>
        </form>
        <div class="row wrap">
          <button v-for="(label,key) in states" :key="key" class="sm" :aria-pressed="state===key" :disabled="busy" @click="load(1,key,form)">{{ label }}</button>
          <span class="spacer"/><input v-model="groupFilter" placeholder="本页按组名筛图" aria-label="按组名筛图" size="14" @input="selected=[]">
        </div>
        <div class="row wrap toolbar">
          <button v-if="!selected.length" class="sm" :disabled="busy || !!groupFilter || !posts.some(({post})=>canChoose(post))" @click="selectPage">选本页整帖</button>
          <button v-else class="sm" @click="selected=[]">清空 {{ selected.length }}/20</button>
          <button v-for="(label,key) in actions" :key="key" class="sm" :class="{danger:key==='purge'}" :disabled="busy || !valid(key)" @click="batch(key)">{{ label }}</button>
          <span class="spacer"/><button class="sm" :disabled="busy || page<=1" @click="load(page-1)">上一页</button>{{ page }}<button class="sm" :disabled="busy || !data.more" @click="load(page+1)">下一页</button>
        </div>
        <div ref="wall" class="scroll">
          <small>{{ state==='trash' ? '整帖回收时只可操作整帖，其余仅列已回收单图。' : state==='orphan' ? '上传未完成的孤立资源会在保留期后自动清理。' : state==='pending' ? '提交结果待核对，不会自动清理。核实 GitHub 投稿编号后可关联。' : state==='missing' ? '上次检查未找到对象；可执行维护，分批复查。' : '仅列本站图片库投稿。勾选整帖将包含全部子图；同帖改选单图会取消整帖选择。' }}</small>
          <p v-if="!posts.length">没有匹配的资源，试试重置筛选或翻页。</p>
          <article v-for="{post,frames} in posts" :key="post.id" :class="{picked:checked(post)}">
            <div class="row wrap">
              <label v-if="canChoose(post)"><input type="checkbox" :disabled="selected.length>=20 && !selected.some(a=>a.post.id===post.id)" :checked="checked(post)" @change="toggle(post)"> 整帖</label>
              <strong><bdi>{{ post.number ? `#${post.number}` : '' }} {{ post.name }}</bdi></strong>
              <span>{{ states[post.state] }} · {{ post.category }} · <bdi>{{ post.nickname }}</bdi></span>
              <span class="spacer"/><small>{{ frames.length }}/{{ post.images.length }} 张 · {{ post.discarded ? '回收于 '+time(post.discarded) : time(post.created) }}</small>
            </div>
            <details><summary>{{ post.state==='pending'?'关联 GitHub 投稿':'存储编号' }} · {{ post.id }}</summary>
              <form v-if="post.state==='pending'" class="row wrap" @submit.prevent="attach(post)">
                <input v-model="postNumbers[post.id]" placeholder="GitHub 投稿编号" aria-label="待关联编号" required pattern="#?[1-9][0-9]{0,14}"><button :disabled="busy">核对并关联</button>
              </form>
              <small v-else>本帖共 {{ post.images.length }} 张 · {{ size(post.images.reduce((n,f)=>n+f.bytes,0)) }}</small>
            </details>
            <div class="tiles">
              <div v-for="f in frames" :key="f.slot" class="tile" :class="{picked:checked(post,f)}">
                <button class="picture" :aria-label="`查看 ${f.groupName} [${f.slot}]`" @click="preview(post,f)">
                  <span v-if="f.missing">对象缺失</span>
                  <AdminImage v-else :src="path(post,f)" :alt="f.groupName" :image="image"/>
                </button>
                <label><input v-if="canChoose(post,f)" type="checkbox" :disabled="selected.length>=20 && !checked(post,f)" :checked="checked(post,f)" @change="toggle(post,f)"> [{{ f.slot }}] <bdi>{{ f.groupName }}</bdi></label>
                <small>{{ f.width }}×{{ f.height }} · {{ size(f.bytes) }}</small>
                <small v-if="f.discarded" class="warning">回收于 {{ time(f.discarded) }}</small>
              </div>
            </div>
          </article>
        </div>
      </template>
      <form v-else-if="tab==='policy' && draft" class="scroll" @submit.prevent="savePolicy">
        <fieldset :disabled="busy">
        <div class="row wrap">
          <label><input v-model="draft.enabled" type="checkbox"> 允许投稿</label>
          <label><input v-model="draft.uploads" type="checkbox"> 允许上传图片</label>
        </div>
        <p>达到预警线后在此提示；达到停止线后仅允许纯文字投稿。预算按十进制字节计算，包含回收站和未关联资源。</p>
        <div class="settings">
          <label v-for="[key,label,min,max] in fields" :key="key">{{ label }}
            <input v-model.number="draft[key]" type="number" required :min="min" :max="max" step="1">
            <small>{{ min }} – {{ max }} {{ key==='budget' && draft.budget>0 ? ` · ${size(draft.budget)}` : '' }}</small>
          </label>
        </div>
        <p>定期维护将永久删除超过保留期的资源；待核对的投稿除外。离开图片管理会丢弃未保存的更改。</p>
        <button type="button" :disabled="busy || !dirty" @click="draft={...data.policy}">放弃修改</button>
        <button class="primary" :disabled="busy || !dirty">保存策略</button>
        </fieldset>
      </form>
      <template v-else-if="tab==='logs'">
        <div class="row wrap"><input v-model="logFilter" placeholder="筛选操作或编号" aria-label="筛选操作日志"><small>服务器最近 {{ data.logs.length }} 条 · 本地时间 · 编号后 / 表示图片槽位</small></div>
        <div class="scroll">
          <p v-if="!logs?.length">暂无匹配记录。</p>
          <div v-for="(log,i) in logs" :key="i" class="record"><time>{{ time(log.at) }}</time><b>{{ logNames[log.action] || log.action }}</b><bdi>{{ log.target }}</bdi></div>
        </div>
      </template>
    </template>
    <dialog ref="viewer" aria-label="查看返图" @close="viewing=undefined">
      <template v-if="viewing?.frame">
        <div class="row wrap"><strong>{{ viewing.post.name }} · {{ viewing.frame.groupName }}</strong><span class="spacer"/><button @click="viewer?.close()">关闭预览</button></div>
        <AdminImage class="large" :src="path(viewing.post,viewing.frame)" :alt="viewing.frame.groupName" :image="image" />
        <small>{{ viewing.frame.width }}×{{ viewing.frame.height }} · {{ size(viewing.frame.bytes) }} · 检查：{{ time(viewing.frame.checked) }} · {{ path(viewing.post,viewing.frame) }}</small>
      </template>
    </dialog>
    <dialog ref="confirmBox" aria-label="确认管理操作" @close="confirmation=undefined">
      <template v-if="confirmation">
        <strong>{{ confirmation.title }}</strong><p>{{ confirmation.note }}</p>
        <ul v-if="confirmation.details.length"><li v-for="(line,i) in confirmation.details" :key="i"><bdi>{{ line }}</bdi></li></ul>
        <div class="row"><button autofocus @click="confirmBox?.close()">取消</button><span class="spacer"/><button class="primary" :disabled="busy" @click="submit">确认执行</button></div>
      </template>
    </dialog>
  </section>
</template>

<style scoped>
.storage { display:flex; flex-direction:column; gap:10px; flex:1; min-height:420px; font-size:.94em; font-variant-numeric:tabular-nums }
.scroll { flex:1; min-height:130px; overflow:auto; overscroll-behavior:contain; scrollbar-gutter:stable; padding-right:5px; user-select:text }
.summary { display:grid; grid-template-columns:1.45fr 1.2fr repeat(3,1fr); gap:8px; font-size:.9em; color:var(--muted) }
.summary div,.toolbar,.tile,.settings label { background:var(--bg); padding:8px 12px; border-radius:10px }
.summary b { display:block; color:var(--text); font-size:1.2em }
.meter progress { display:block; width:100%; height:6px; accent-color:var(--accent); margin:4px 0 }
.warning progress { accent-color:var(--danger) }
.meter b { font-size:1em }
.warning,[role=alert],.danger:enabled { color:var(--danger) }
[role=status],summary { color:var(--accent) }
summary,label { cursor:pointer }
summary,small { font-size:.88em }
small,time { color:var(--muted) }
.search { flex:1; min-width:140px }
article,.tile { border:1px solid var(--border); border-radius:12px; padding:10px; margin-top:8px }
.tiles,.settings { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(170px,100%),1fr)); gap:8px }
.tile { min-width:0; display:flex; flex-direction:column; padding:6px; gap:4px }
.picture { width:100%; aspect-ratio:1.4; display:grid; place-items:center; overflow:hidden; padding:0; white-space:normal; background:var(--panel); grid-template-rows:minmax(0,1fr) }
.picture .admin-image { width:100%; height:100%; display:grid; place-items:center; grid-template-rows:minmax(0,1fr) }
.picture :deep(img) { width:100%; height:100%; object-fit:contain; min-width:0 }
.picked,button[aria-pressed=true] { border-color:var(--accent); background:var(--accent-soft) }
.settings { grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr)) }
fieldset { min-width:0; padding:0; border:none }
.settings input { display:block; width:100%; margin:5px 0 }
.record { display:grid; grid-template-columns:12em 7em 1fr; border-bottom:1px solid var(--border); padding:10px 4px; gap:8px }
dialog { color:var(--text); background:var(--panel); box-shadow:var(--shadow); border:1px solid var(--border); border-radius:16px; width:min(500px,90vw); max-height:86vh; user-select:text; overflow-wrap:anywhere }
dialog::backdrop { background:#080719aa }
dialog:has(.large) { width:min(960px,90vw) }
.large { display:grid; place-items:center; margin:10px 0; min-height:160px }
.large :deep(img) { max-width:100%; max-height:65vh; border-radius:8px }
ul { max-height:40vh; overflow:auto; padding-left:20px }
@media(max-width:850px),(max-height:700px) {
  .storage { flex:none; min-height:0 }
  .summary { grid-template-columns:repeat(auto-fit,minmax(140px,1fr)) }
  .scroll { flex:auto; overflow:visible }
  .toolbar { position:sticky; top:0; z-index:1; border:1px solid var(--border2) }
  .record { display:flex; flex-wrap:wrap }
}
</style>
