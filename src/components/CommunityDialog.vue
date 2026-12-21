<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { CATEGORIES, RATING_LABEL, type Category, type PromptSet } from '../lib/types'
import { doc } from '../lib/store'
import { communityKey, communityOrigin, importPost, listPosts, positive, type Feed } from '../lib/community'
import { defaults, discover, publicationRange, pack, unpack, albumView, assignWork, shelfStore, workId, type Work, type Album } from '../lib/discover'
import { folio } from '../lib/folio'
import CommunityPublish from './CommunityPublish.vue'
import PublishBundle from './PublishBundle.vue'
import DateRange from './DateRange.vue'
import ModerationPanel from './ModerationPanel.vue'
import { members, parameters, workCover, wordCount, ShelfConflict } from '../lib/discover'
const moderation = ref<number>()
const publishingBundle = ref(false)
function switchForm() {
  if (!leave()) return
  dirty.value = false
  publishingBundle.value = !publishingBundle.value
}

const props = defineProps<{ current?: PromptSet; startPublish?: boolean }>()
const emit = defineEmits<{ close: []; select: [id: string]; toast: [msg: string] }>()
const storageKey = 'ps-community-origin'
import { mediaUrl, officialCommunity as official } from '../lib/community'
const picture = (src?: string) => mediaUrl(endpoint.value,src)
const endpoint = ref<string>(localStorage.getItem(storageKey) || import.meta.env.VITE_COMMUNITY_URL || official)
const address = ref(endpoint.value)
const dialog = ref<HTMLDialogElement>()
const scroll = ref<HTMLElement>()
const back = ref<HTMLButtonElement>()
const tabs = ['发现', '主题合集', '我的收藏', '发布当前组', '连接设置'] as const
type Tab = typeof tabs[number]
const tab = ref<Tab>(props.startPublish ? '发布当前组' : '发现')
const receipt = ref<{number:number; category:Category}>()
const home = computed(() => tab.value === '发现')
const headings: Record<Tab, [string, string]> = {
  '发现': ['灵感画廊', 'DISCOVER'], '主题合集': ['主题合集', 'COLLECTIONS'],
  '我的收藏': ['我的收藏', 'LIBRARY'], '发布当前组': ['发布作品', 'PUBLISH'], '连接设置': ['连接设置', 'CONNECTION']
}
const browsing = computed(() => tab.value !== '发布当前组' && tab.value !== '连接设置')
const spotlight = ref(4)
const featured = computed(() => folio[spotlight.value])
const showFilters = ref(false)
const series = [...new Set(folio.map(p => p.collection))].map(name => ({ name, works: folio.filter(p => p.collection === name) }))
const album = ref('')
const filters = ref(defaults())
const extraCount = computed(() => [filters.value.negative, filters.value.weighted, filters.value.dateFrom || filters.value.dateTo].filter(Boolean).length)
const range = computed(() => publicationRange(filters.value))
const invalidDates = computed(() => !(range.value.start <= range.value.end))
const localDates = ref(false)
const search = ref('')
const dense = ref(false)
function mosaic(p: Work) {
  return p.bundle && !p.preview ? (p.partImages ?? []).filter((src): src is string => !!src).slice(0,4) : []
}
const busy = ref(false)
const dirty = ref(false)
const loading = ref(false)
const error = ref('')
const connectionError = ref('')
const addressIssue = computed(() => {
  try { communityOrigin(address.value.trim()); return '' } catch { return '请填写可信的 HTTPS 服务根地址，不含路径、账号或参数。' }
})
const page = ref(0)
const feed = ref<Feed>({ items: [], more: false })
const shelf = ref<Work[]>([])
const shelfKey = computed(() => 'ps-shelf:' + endpoint.value)
const saved = computed(() => new Set(shelf.value.map(workId)))
const toast = ref('')
let timer: ReturnType<typeof setTimeout>
function notify(message: string) {
  clearTimeout(timer)
  toast.value = message
  timer = setTimeout(() => toast.value = '', 2900)
}
const shelfReady = ref(false)
const albums = ref<Album[]>([])
const folder = ref('')
const personal = computed(() => {
  const index = new Map(shelf.value.map(p => [workId(p),p]))
  return albums.value.map(a => albumView(a,index,filters.value.category))
})
const active = computed(() => personal.value.find(a => a.id === folder.value))
const editor = ref<HTMLDialogElement>()
const editing = ref<'新建合集'|'重命名'|'整理到合集'>('新建合集')
const name = ref('')
const choices = ref<string[]>([])
const hint = ref('')
function edit(mode: typeof editing.value) {
  editing.value = mode
  name.value = mode === '重命名' ? active.value?.name || '' : ''
  choices.value = albums.value.filter(a => selected.value && a.ids.includes(workId(selected.value))).map(a => a.id)
  hint.value = ''
  editor.value?.showModal()
}
let lastShelf: string | null = null
async function restore() {
  const key = shelfKey.value
  shelfReady.value = false
  shelf.value = []
  albums.value = []
  try {
    const raw = await shelfStore(key)
    if (key !== shelfKey.value) return
    const data = unpack(raw, folio)
    lastShelf = raw
    shelf.value = data.items
    albums.value = data.albums
    shelfReady.value = true
  }
  catch { notify('无法读取本地收藏') }
}
async function commit(items: Work[], groups: Album[], message: string) {
  if (!shelfReady.value) return false
  const key = shelfKey.value
  shelfReady.value = false
  try {
    const next = pack(items,groups)
    await shelfStore(key, next, lastShelf)
    if (key !== shelfKey.value) return false
    lastShelf = next
    shelf.value = items
    albums.value = groups
    shelfReady.value = true
    notify(message)
    return true
  } catch (e) {
    if (key !== shelfKey.value) return false
    if (e instanceof ShelfConflict) {
      editor.value?.close()
      await restore()
      if (shelfReady.value) notify('其他窗口已更改收藏，已刷新，请重新操作')
      return false
    }
    shelfReady.value = true
    hint.value = '保存失败，请检查本机存储空间'; notify(hint.value); return false
  }
}
async function toggle(p: Work) {
  const id = workId(p)
  if (!saved.value.has(id)) return commit([p,...shelf.value], albums.value, '已收藏到本机')
  const count = albums.value.filter(a => a.ids.includes(id)).length
  if (count && !confirm(`取消收藏也会从 ${count} 个合集中移除这组作品。继续吗？`)) return
  if (await commit(shelf.value.filter(v => workId(v) !== id), assignWork(albums.value,id,[]), '已取消收藏')) {
    if (tab.value === '我的收藏' && selected.value && workId(selected.value) === id) exitReader()
  }
}
async function submitAlbum() {
  const title = name.value.trim()
  const rename = editing.value === '重命名'
  const organize = editing.value === '整理到合集'
  if (!title && !organize) { hint.value='请输入合集名'; return }
  if (title && albums.value.some(a => (!rename || a.id !== folder.value) && a.name.toLowerCase() === title.toLowerCase())) {
    hint.value='已有同名合集'; return
  }
  const id = rename ? folder.value : crypto.randomUUID()
  let groups = albums.value.slice()
  let items = shelf.value
  if (rename) groups = groups.map(a => a.id === id ? {...a,name:title} : a)
  else if (title) groups.unshift({ id, name:title, ids:[] })
  if (organize && selected.value) {
    const key = workId(selected.value)
    const destinations = title ? [...choices.value,id] : choices.value
    groups = assignWork(groups,key,destinations)
    if (!saved.value.has(key)) items = [selected.value,...items]
  }
  if (await commit(items,groups,organize ? '已保存到我的收藏' : '合集已保存')) {
    editor.value?.close()
    if (!organize) folder.value=id
    else if (position.value < 0) exitReader()
  }
}
async function removeAlbum() {
  if (confirm('只删除合集，保留所有收藏作品。继续吗？') && await commit(shelf.value,albums.value.filter(a=>a.id!==folder.value),'合集已删除')) folder.value=''
}
function cover(p: Work) {
  const id = workId(p)
  return commit(shelf.value, albums.value.map(a => a.id === folder.value ? {...a,ids:[id,...a.ids.filter(k=>k!==id)]} : a),'已设为当前分级封面')
}
const works = computed(() => {
  const f = filters.value
  if (tab.value === '我的收藏') return discover(active.value?.items ?? shelf.value, f)
  if (tab.value === '主题合集') return discover(folio.filter(p => !album.value || p.collection === album.value), f)
  // GitHub handles the full text search for remote posts; only apply facets locally.
  return discover(feed.value.items, { ...f, query: '' })
})
const publishedWork = computed(() => works.value.find(p => p.number && p.number === receipt.value?.number))
function excerpt(p: Work) {
  const subject = p.tags.filter(t => !/^(masterpiece|best quality|ultra[- ]detailed|high quality|8k|4k)$/i.test(t.en))
  return (subject.length ? subject : p.tags).slice(0,3).map(t => t.en).join(' / ')
}
const hero = computed(() => tab.value === '主题合集' && !album.value && !filters.value.query)
let sequence = 0
let pending: AbortController | undefined
const route = ref('')
async function load(more = false) {
  pending?.abort()
  pending = new AbortController()
  if (!more) route.value = ''
  const request = ++sequence
  const target = more ? page.value + 1 : 1
  if (!more) { feed.value = { items: [], more: false }; page.value = 0; localDates.value = false }
  error.value = ''
  if (invalidDates.value) { loading.value = false; return }
  loading.value = true
  try {
    const res = await listPosts(endpoint.value, filters.value.category, filters.value.query, target, range.value, {
      signal: pending.signal,
      preview(snapshot) {
        if (request !== sequence || more) return
        feed.value = { items: snapshot.items, more: false }
        route.value = '上次浏览'
      },
    })
    if (request !== sequence) return
    route.value = res.via || ''
    localDates.value = !!res.localDates
    const previous = more ? feed.value.items : []
    const known = new Set(previous.map(workId))
    feed.value = { items: [...previous, ...res.items.filter(p => !known.has(workId(p)))], more: res.more }
    page.value = target
  } catch (e) { if (request === sequence) error.value = (e as Error).message }
  finally { if (request === sequence) loading.value = false }
}
function runSearch() {
  filters.value.query = search.value.trim()
  if (home.value) load()
  scroll.value?.scrollTo(0,0)
}
function clearDates() {
  filters.value.dateFrom = filters.value.dateTo = ''
  runSearch()
}
function reset() {
  filters.value = defaults()
  search.value = album.value = ''
  runSearch()
}
function leave() { return !busy.value && (!dirty.value || window.confirm('离开将丢弃本次投稿草稿，确定离开吗？')) }
function go(t: Tab, collection = '') {
  if (!leave()) return
  dirty.value = false
  sequence++
  pending?.abort()
  loading.value = false
  tab.value = t
  showFilters.value = false
  publishingBundle.value = false
  folder.value = ''
  connectionError.value = ''
  address.value = endpoint.value
  reset()
  album.value = collection
  nextTick(() => dialog.value?.focus())
}
function connect(url: string) {
  try {
    const origin = communityOrigin(url.trim())
    localStorage.setItem(storageKey, origin)
    endpoint.value = origin
    receipt.value = undefined
    restore()
    go('发现')
  } catch (e) { connectionError.value = (e as Error).message }
}
function published(number: number, category: Category) {
  dirty.value = busy.value = false
  receipt.value = {number, category}
  go('发现')
}
const selected = ref<Work>()
const spread = ref<HTMLElement>()
const frame = ref(0)
const part = ref(0)
const inside = ref(false)
const wall = ref<HTMLElement>()
const directory = computed(() => !!selected.value?.bundle && !inside.value)
const pictures = computed(() => {
  const p = selected.value
  if (p?.bundle) return [directory.value ? p.preview : group.value.preview]
  return p?.preview ? [p.preview,...p.extras ?? []] : [p?.art]
})
const groups = computed(() => selected.value ? members(selected.value) : [])
const group = computed(() => groups.value[part.value])
const specs = computed(() => selected.value ? parameters(selected.value) : [])
function slide(step:number) {
  frame.value = (frame.value + step + pictures.value.length) % pictures.value.length
}
const zoom = ref(false)
const raw = ref(false)
const position = computed(() => works.value.findIndex(p => selected.value && workId(p) === workId(selected.value)))
const index = computed(() => inside.value ? part.value : position.value)
const total = computed(() => inside.value ? groups.value.length : works.value.length)
let returnTo: HTMLElement | null
function open(p: Work) {
  if (!selected.value) returnTo = document.activeElement as HTMLElement
  selected.value = p
  inside.value = false
  frame.value = part.value = 0
  nextTick(() => { spread.value?.scrollTo(0,0); back.value?.focus() })
}
function openPart(i: number) {
  if (!groups.value[i]) return
  part.value = i
  inside.value = true
  frame.value = 0
  nextTick(() => { spread.value?.scrollTo(0,0); back.value?.focus() })
}
function move(step: number) {
  if (inside.value) return openPart(part.value + step)
  const p = works.value[position.value + step]
  if (p) open(p)
}
function exitReader() {
  inside.value = zoom.value = false
  selected.value = undefined
  nextTick(() => (returnTo?.isConnected ? returnTo : dialog.value)?.focus({ preventScroll: true }))
}
function close() {
  if (zoom.value) zoom.value = false
  else if (inside.value) {
    inside.value = false
    nextTick(() => wall.value?.querySelectorAll<HTMLButtonElement>('.tile')[part.value]?.focus())
  } else if (selected.value) exitReader()
  else if (leave()) emit('close')
}
function key(e: KeyboardEvent) {
  if (!selected.value || editor.value?.open || e.altKey || e.ctrlKey || e.metaKey || e.target instanceof HTMLSelectElement) return
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault()
    const step = e.key === 'ArrowLeft' ? -1 : 1
    if (pictures.value.length > 1) slide(step)
    else if (!zoom.value) move(step)
  }
}
async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); notify('已复制到剪贴板') }
  catch { notify('复制失败，请选中文字手动复制') }
}
const resultGroups = computed(() => works.value.flatMap(members))
function batch(items: Work[]) {
  const known = new Set(doc.sets.filter(s => !s.regions?.length && !s.chars?.length).map(communityKey))
  const additions = items.map(importPost).filter(s => {
    const key = communityKey(s)
    if (known.has(key)) return false
    known.add(key)
    return true
  })
  if (!additions.length) return notify('当前结果已全部在本地库中')
  if (!confirm(`导入 ${additions.length} 组提示词（含所选合集全部内容）？跳过 ${items.length-additions.length} 组重复项，不含图片和生成参数。`)) return
  doc.sets.unshift(...additions)
  notify(`已导入 ${additions.length} 组提示词`)
}
function take(post: Work) {
  const set = importPost(post)
  const id = communityKey(set)
  const existing = doc.sets.find(s => !s.regions?.length && !s.chars?.length && communityKey(s) === id)
  if (!existing) doc.sets.unshift(set)
  emit('select', existing?.id ?? set.id)
  emit('toast', existing ? '已打开本地相同提示词' : '已导入社区提示词')
  emit('close')
}
watch(filters, () => scroll.value?.scrollTo(0,0), { deep: true })
onMounted(() => { dialog.value?.showModal(); restore(); if (home.value) load() })
onUnmounted(() => { clearTimeout(timer); sequence++; pending?.abort() })
</script>

<template>
  <dialog ref="dialog" class="museum" aria-label="公共区" @cancel.prevent="close" @keydown.stop="key">
    <div class="shell" :inert="!!selected">
      <aside class="gallery-nav">
        <div class="signature flexline"><img src="/art/avatar-sm.webp" alt=""/><strong>公共区<small>CHINATSU</small></strong></div>
        <nav aria-label="画廊导航">
          <button v-for="(t,i) in tabs.slice(0,3)" :key="t" :aria-pressed="tab === t" :disabled="busy" @click="go(t)">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <g v-if="i===0"><circle cx="12" cy="12" r="9"/><path d="m16 8-2.5 5.5L8 16l2.5-5.5z"/></g>
              <path v-else-if="i===1" d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"/>
              <path v-else d="M12 21 3.5 12C-2 4 8 0 12 6c4-6 14-2 8.5 6Z"/>
            </svg>{{ t }}
          </button>
        </nav>
        <button class="primary publish" :disabled="busy" @click="tab === '发布当前组' ? go('发现') : go('发布当前组')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="tab === '发布当前组' ? 'M20 12H4m7-7-7 7 7 7' : 'M12 4v16M4 12h16'"/></svg>{{ tab === '发布当前组' ? '返回发现' : '发布作品' }}
        </button>
        <span class="spacer"/>
        <button class="plain utility" :disabled="busy" aria-label="管理面板" title="管理公开投稿和举报，需要本站管理员令牌" @click="moderation=0">
          <svg viewBox="0 0 24 24"><path d="m12 2 8 3v6q0 7-8 11-8-4-8-11V5zM8 12l3 3 5-6"/></svg><span>管理面板</span>
        </button>
        <button class="plain utility" :disabled="busy" title="连接设置" aria-label="连接设置" :aria-pressed="tab==='连接设置'" @click="go('连接设置')">
          <svg viewBox="0 0 24 24"><path d="M3 7h5m4 0h9M3 17h10m4 0h4"/><circle cx="10" cy="7" r="2.5"/><circle cx="15" cy="17" r="2.5"/></svg><span>连接设置</span>
        </button>
      </aside>
      <header class="mast flexline">
        <h2>{{ headings[tab][0] }}</h2><small class="folio-label">{{ headings[tab][1] }}</small>
        <span class="spacer"/>
        <form v-if="browsing" class="find flexline" role="search" @submit.prevent="runSearch">
          <input type="search" v-model="search" maxlength="64" placeholder="搜索标题、昵称、提示词" aria-label="搜索公共区" @input="!search && filters.query && runSearch()" />
          <button class="plain" aria-label="搜索" title="搜索"><svg viewBox="0 0 24 24"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg></button>
        </form>
        <button class="plain exit" aria-label="关闭公共区" :disabled="busy" @click="close"><svg viewBox="0 0 24 24"><path d="m5 5 14 14M5 19 19 5"/></svg></button>
      </header>
      <div ref="scroll" class="stage">
        <template v-if="tab === '发布当前组'">
          <div class="modes flexline"><button :aria-pressed="!publishingBundle" :disabled="busy" @click="publishingBundle && switchForm()">单组作品</button><button :aria-pressed="publishingBundle" :disabled="busy" @click="!publishingBundle && switchForm()">公开合集</button></div>
          <component :is="publishingBundle ? PublishBundle : CommunityPublish" :key="endpoint" :current="current" :endpoint="endpoint" @busy="busy = $event" @dirty="dirty = $event" @published="published" />
        </template>
        <form v-else-if="tab === '连接设置'" class="config" @submit.prevent="connect(address)">
          <small class="folio-label">COMMUNITY</small><h2>社区站点</h2><p>仅连接可信的社区服务。服务方可看到 IP 和搜索词，投稿会公开至 GitHub。切换地址后，本机收藏按站点独立显示。</p>
          <p class="guide-note">官方站浏览时自动择快，可能直接向 GitHub 请求作品和搜索结果。投稿、举报与审核仅发往已保存的站点。自建站不切换线路。</p>
          <input v-model="address" aria-label="社区地址" placeholder="https://…" />
          <p role="alert">{{ connectionError }}</p><button class="primary" v-guide="{ reason: addressIssue, target: '.config input' }">保存并连接</button> <button type="button" @click="connect(official)">恢复官方</button>
          <hr/><button type="button" @click="moderation=0">内容审核 · 管理员</button>
        </form>
        <template v-else>
          <section v-if="home && !filters.query" class="spotlight" aria-label="编辑部精选">
            <button class="feature" @click="go('主题合集', featured.collection)">
              <img :key="featured.name" :src="featured.art" alt=""/>
              <span class="caption"><small>编辑部精选　/　{{ featured.collection }}</small><b>{{ featured.name }}</b><span>{{ featured.intro }}</span><em>浏览系列　↗</em></span>
            </button>
            <div class="markers flexline"><button v-for="(p,i) in folio" :key="p.name" :title="p.name" :aria-label="`展示${p.name}`" :aria-pressed="spotlight===i" @click="spotlight=i" /></div>
          </section>
          <div v-if="hero" class="triptych">
            <button v-for="(s,i) in series" :key="s.name" @click="go('主题合集', s.name)">
              <img :src="s.works[0].art" alt="" />
              <span class="caption"><small>VOL. 0{{ i+1 }}　/　插画合集</small><b>{{ s.name }}</b></span>
              <span class="launch">↗</span>
            </button>
          </div>
          <div v-if="!home" class="intro">
            <div v-if="tab === '主题合集'" class="flexline wrap"><button :aria-pressed="!album" @click="album=''">全部系列</button><button v-for="s in series" :key="s.name" :aria-pressed="album === s.name" @click="album=s.name">{{ s.name }} · {{ s.works.length }}</button></div>
            <template v-else>
              <div class="albums">
                <button :aria-pressed="!folder" @click="folder=''">♥　全部收藏</button>
                <button v-for="a in personal" :key="a.id" :aria-pressed="folder===a.id" @click="folder=a.id">
                  <img v-if="a.cover" :src="picture(a.cover)" alt=""/><span v-else>▤</span><b>{{ a.name }}</b><small>{{ a.items.length }} 组</small>
                </button>
                <button :disabled="!shelfReady" @click="edit('新建合集')">＋ 新建合集</button>
              </div>
              <div class="flexline wrap muted">仅本机 · 封面与数量按分级显示 · 在作品详情中整理合集
                <template v-if="active"><button class="plain" @click="edit('重命名')">重命名</button><button class="plain danger" @click="removeAlbum">删除合集</button></template>
              </div>
            </template>
          </div>
          <form class="tools flexline wrap" @submit.prevent="runSearch">
            <strong>{{ home ? '社区投稿' : tab==='主题合集' ? '系列作品' : '收藏作品' }}</strong>
            <select v-if="tab !== '主题合集'" v-model="filters.category" aria-label="分级筛选" @change="runSearch"><option value="ALL">全部分级</option><option v-for="c in CATEGORIES" :key="c" :value="c">{{ RATING_LABEL[c] }}</option></select>
            <select v-if="tab !== '主题合集'" v-model="filters.format" aria-label="作品形式"><option value="">全部形式</option><option value="bundle">公开合集</option><option value="multi">多图作品</option><option value="params">含生成参数</option><option value="shot">仅返图</option><option v-if="!home" value="art">合集插画</option><option value="text">纯文字</option></select>
            <span class="spacer"/>
            <select v-model="filters.order" aria-label="排序"><option value="">默认排序</option><option value="visual">有图优先</option><option value="long">词条从多到少</option><option value="short">词条从少到多</option></select>
            <button class="refine flexline" type="button" :aria-expanded="showFilters" aria-controls="gallery-facets" :class="{ applied: extraCount }" @click="showFilters=!showFilters">
              <svg viewBox="0 0 24 24"><path d="M3 5h18M6 12h12M10 19h4"/></svg>筛选{{ extraCount ? ` · ${extraCount}` : '' }}
            </button>
            <button class="plain" type="button" :aria-pressed="dense" title="切换卡片密度" aria-label="紧凑画廊" @click="dense=!dense"><svg viewBox="0 0 24 24"><path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"/></svg></button>
            <div v-show="showFilters" id="gallery-facets" class="dates flexline wrap">
              <button type="button" :aria-pressed="filters.negative" @click="filters.negative = !filters.negative">含负面词</button>
              <button type="button" :aria-pressed="filters.weighted" @click="filters.weighted = !filters.weighted">含权重</button>
              <template v-if="tab !== '主题合集'">
              <DateRange label="发布" v-model:from="filters.dateFrom" v-model:to="filters.dateTo" @change="runSearch" />
              <span class="muted">本地时间 · 含首尾两天，可只选一端</span>
              </template>
            </div>
          </form>
          <div v-if="invalidDates" role="alert">起始日期不能晚于结束日期。<button class="plain" @click="clearDates">清除日期</button></div>
          <div class="status flexline wrap"><span role="status">{{ loading ? '正在更新…' : `${works.length} 组` }} {{ home ? ` · ${route || (endpoint === official ? '官方公共区' : endpoint)} · 已载入 ${feed.items.length} 篇投稿` : '' }}</span>
            <span v-if="home && localDates && feed.more">此站仅按已载入内容筛选日期，可继续加载更早投稿</span>
            <span v-else-if="home && feed.more">形式、词条筛选和排序仅作用于已载入内容</span>
            <span class="spacer"/><button class="plain reset-filters" @click="reset">重置筛选</button><button v-if="home" class="plain" :disabled="loading" @click="runSearch">↻ 刷新</button>
            <button v-else v-guide="{ reason: works.length ? '' : tab === '我的收藏' && !shelf.length ? '请先到发现页点爱心收藏作品。' : '没有可导入的结果，请重置筛选或切换合集。', target: tab === '我的收藏' && !shelf.length ? 'nav button' : '.reset-filters' }" @click="works.length && batch(resultGroups)">导入当前结果 · {{ resultGroups.length }} 组</button>
          </div>
          <p v-if="home && error" role="alert">社区暂时不可用：{{ error }} <button @click="load(page > 0)">重试</button></p>
          <p v-if="home && receipt" class="flexline wrap" role="status">已发布 #{{ receipt.number }} · {{ RATING_LABEL[receipt.category] }}
            <button v-if="publishedWork" @click="open(publishedWork)">查看刚发布的作品</button>
            <button v-else :disabled="loading" @click="reset">{{ loading ? '正在同步…' : '当前列表未显示，重置并刷新' }}</button>
            <button class="plain" aria-label="关闭发布提示" @click="receipt=undefined">✕</button>
          </p>
          <div class="tiles" :class="{ dense }" :aria-busy="home && loading">
            <template v-if="home && loading && !works.length">
              <div v-for="n in 6" :key="n" class="skeleton" aria-hidden="true"><span class="cover"/><i/><i/></div>
            </template>
            <article v-for="p in works" :key="workId(p)">
              <button class="tile" :title="`查看 ${p.name} · 复制或导入提示词`" @click="open(p)">
                <span class="cover">
                  <span v-if="mosaic(p).length === 4" class="mosaic"><img v-for="(src,i) in mosaic(p)" :key="i" :src="picture(src)" alt="" loading="lazy"/></span>
                  <img v-else-if="workCover(p)" :src="picture(workCover(p))" :alt="p.name" loading="lazy" decoding="async"/>
                  <span v-else class="typecover" :style="{ '--h': ((p.number || 1)*73+115)%360 }"><i aria-hidden="true">Aa</i><span>{{ excerpt(p) }}</span></span>
                  <small>{{ p.bundle ? `公开合集 · ${p.bundle.length+1} 组` : p.art ? p.collection + ' · 插画' : p.extras ? `返图 · ${p.extras.length+1} 张` : p.preview ? '返图' : '纯文字' }}{{ p.params ? ' · 参数' : '' }}</small>
                </span>
                <span class="info"><b>{{ p.name }}</b><small v-if="p.number" :data-rating="p.category">{{ RATING_LABEL[p.category] }}</small>
                  <span>{{ p.nickname }}</span><span>{{ p.number ? `#${p.number} · ` : '' }}{{ wordCount(p) }} 词</span>
                </span>
              </button>
              <button class="heart" :disabled="!shelfReady" :aria-label="saved.has(workId(p)) ? '取消收藏' : '收藏'" :aria-pressed="saved.has(workId(p))" @click="toggle(p)"><svg viewBox="0 0 24 24"><path d="M12 21 3.5 12C-2 4 8 0 12 6c4-6 14-2 8.5 6Z"/></svg></button>
            </article>
          </div>
          <div v-if="!works.length && !invalidDates && !(home && (loading || error))" class="empty">
            <svg viewBox="0 0 84 64" aria-hidden="true"><path d="m12 44-5-31 45-8 1 6M21 17h54v39H21zM22 50l15-15 9 8 13-13 15 15"/><circle cx="34" cy="28" r="4"/></svg>
            <h2>{{ tab === '我的收藏' && !shelf.length ? '还没有收藏' : home && feed.more ? '已载入的投稿中暂无匹配作品' : '当前条件下没有作品' }}</h2>
            <p>{{ tab === '我的收藏' && !shelf.length ? '点画面右上角的爱心，留下喜欢的提示词。' : home && feed.more ? '继续加载更多投稿，或调整筛选条件。' : '试试其他日期、分级或关键词。' }}</p>
            <button v-if="tab === '我的收藏' && !shelf.length" class="primary" @click="go('发现')">浏览全部分级投稿</button>
            <button v-else @click="reset">重置筛选</button>
          </div>
          <div v-if="home && feed.more" class="more"><button :disabled="loading" @click="load(true)">{{ loading ? '载入中…' : '加载更多投稿 ↓' }}</button></div>
        </template>
      </div>
    </div>
    <div v-if="selected" class="reader" :inert="zoom">
      <div class="mast flexline"><button ref="back" class="plain flexline" @click="close"><svg viewBox="0 0 24 24"><path d="M20 12H4m7-7-7 7 7 7"/></svg>返回{{ inside ? '合集' : tab }}</button><span class="spacer"/><button :disabled="index <= 0" aria-label="上一组" @click="move(-1)">←</button><span aria-live="polite">{{ index + 1 }} / {{ total }}</span><button :disabled="index+1 >= total" aria-label="下一组" @click="move(1)">→</button></div>
      <section v-if="selected.bundle" v-show="directory" :key="workId(selected)" ref="wall" class="bundle-wall">
        <header class="flexline wrap">
          <button v-if="selected.preview" class="jacket" aria-label="放大合集封面" @click="zoom=true"><img :src="picture(selected.preview)" alt="独立合集封面"/></button>
          <div class="bundle-title"><small>公开合集 · {{ groups.length }} 组 · {{ RATING_LABEL[selected.category] }}</small><h2>{{ selected.name }}</h2><span class="muted">{{ selected.nickname }} · #{{ selected.number }} {{ selected.created ? ' · ' + new Date(selected.created).toLocaleDateString() : '' }}</span></div>
          <div class="flexline wrap">
            <button v-if="selected.number" class="plain" @click="moderation=selected.number">举报</button>
            <button :disabled="!shelfReady" :aria-pressed="saved.has(workId(selected))" @click="toggle(selected)">{{ saved.has(workId(selected)) ? '♥ 已收藏' : '♡ 收藏合集' }}</button>
            <button :disabled="!shelfReady" @click="edit('整理到合集')">整理到合集</button>
            <button v-if="active" :disabled="!shelfReady" @click="cover(selected)">设为封面</button>
            <button class="primary" @click="batch(groups)">整套导入</button>
          </div>
        </header>
        <div class="tiles" :class="{ dense }">
          <article v-for="(m,i) in groups" :key="i">
            <button class="tile" :title="m.name" @click="openPart(i)">
              <span class="cover">
                <img v-if="m.preview" :src="picture(m.preview)" alt="" loading="lazy"/>
                <span v-else class="typecover" :style="{ '--h': (i*73+115)%360 }"><i aria-hidden="true">Aa</i><span>{{ excerpt(m) }}</span></span>
                <small>{{ i+1 }} / {{ groups.length }} · {{ m.preview ? '返图' : '纯文字' }}</small>
              </span>
              <span class="info"><b>{{ m.name }}</b><span>{{ m.tags.length }} 词</span></span>
            </button>
          </article>
        </div>
      </section>
      <div v-if="!directory" ref="spread" class="spread">
        <div v-if="pictures[frame]" class="reel">
          <button class="plate" aria-label="放大预览" @click="zoom=true"><img :src="picture(pictures[frame])" :alt="group.name" @error="notify('返图暂时无法加载，提示词仍可查看')"/><small>{{ selected.art ? '合集插画 · 非模型实测' : '作者返图 · 压缩预览' }}　⤢</small></button>
          <div v-if="pictures.length>1" class="film flexline"><button aria-label="上一张" @click="slide(-1)">‹</button><button v-for="(src,i) in pictures" :key="i" :aria-pressed="frame===i" @click="frame=i"><img :src="picture(src)" :alt="`第 ${i+1} 张`"/></button><button aria-label="下一张" @click="slide(1)">›</button></div>
        </div>
        <div v-else class="paper" :key="`text-${part}`"><small class="folio-label">PROMPT　/　{{ group.tags.length }} 词</small><h2>{{ group.name }}</h2><p>{{ positive(group) }}</p></div>
        <div class="notes"><div :key="`${workId(selected)}-${part}`" class="sheet">
          <div class="byline flexline"><small>{{ selected.collection || '#' + selected.number }}　/　{{ RATING_LABEL[selected.category] }}</small><span class="spacer"/><button v-if="selected.number" class="plain" @click="moderation=selected.number">举报</button></div>
          <p v-if="inside" class="muted">{{ selected.name }}</p>
          <h2>{{ group.name }}</h2><span class="muted">{{ selected.nickname }} {{ selected.created ? ' · ' + new Date(selected.created).toLocaleDateString() : '' }}</span>
          <p v-if="selected.intro">{{ selected.intro }}</p>
          <template v-if="specs.length"><strong>生成参数 · 作者填写</strong><dl class="specs"><div v-for="[k,v] in specs" :key="k"><dt>{{ k }}</dt><dd>{{ v }}</dd></div></dl></template>
          <div class="word-heading flexline wrap"><strong>正面词 · {{ group.tags.length }}</strong><span class="spacer"/><button class="plain" @click="raw=!raw">{{ raw ? '分段' : '原文' }}</button><button @click="copy(positive(group))">复制正面词</button></div>
          <p v-if="raw">{{ positive(group) }}</p>
          <div v-else class="tokens"><template v-for="(t,i) in group.tags" :key="i"><b v-if="t.section !== group.tags[i-1]?.section">{{ t.section || '未分段' }}</b><span>{{ t.en }} <em v-if="t.weight !== 1">×{{ t.weight }}</em></span></template></div>
          <template v-if="group.negative"><div class="flexline"><strong>负面词</strong><span class="spacer"/><button @click="copy(group.negative)">复制负面词</button></div><p>{{ group.negative }}</p></template>
        </div>
        <div class="actions flexline wrap"><button :disabled="!shelfReady" :aria-pressed="saved.has(workId(selected))" @click="toggle(selected)">{{ saved.has(workId(selected)) ? '♥ 已收藏' : '♡ 收藏' }}{{ inside ? '合集' : '' }}</button><button v-if="!inside" :disabled="!shelfReady" @click="edit('整理到合集')">整理到合集</button><button v-if="active && !inside" :disabled="!shelfReady" @click="cover(selected)">设为封面</button><button class="primary" @click="take(group)">{{ selected.bundle ? '仅导入当前组' : '导入提示词' }}</button></div></div>
      </div>
    </div>
    <div v-if="zoom && selected" class="zoomed"><button aria-label="关闭大图" @click="zoom=false"><img :src="picture(pictures[frame])" :alt="selected.name"/></button><div class="flexline modes"><button v-if="pictures.length>1" @click="slide(-1)">上一张</button>{{ frame+1 }} / {{ pictures.length }}<button v-if="pictures.length>1" @click="slide(1)">下一张</button><button @click="zoom=false">关闭</button></div></div>
    <ModerationPanel v-if="moderation!==undefined" :endpoint="endpoint" :number="moderation || undefined" @toast="notify" @close="moderation=undefined" @changed="load()"/>
    <div v-if="toast" role="status" class="notice">{{ toast }}</div>
    <dialog ref="editor" class="album-editor" aria-labelledby="album-label" @cancel.stop @keydown.stop>
      <form @submit.prevent="submitAlbum">
        <h2 id="album-label">{{ editing }}</h2>
        <template v-if="editing==='整理到合集'">
          <p>可多选。取消勾选只移出合集，作品仍在收藏中。</p>
          <label v-for="a in albums" :key="a.id"><input type="checkbox" v-model="choices" :value="a.id"/> {{ a.name }}</label>
        </template>
        <p class="guide-note">{{ editing === '整理到合集' ? '勾选已有合集或输入新合集名。全部取消且留空时，仅保留在全部收藏中。' : '填写不重复的合集名并保存，仅在本机收藏中生效。' }}</p>
        <input autofocus v-model="name" maxlength="32" aria-label="合集名称" :placeholder="editing==='整理到合集' ? '也可输入新合集名（选填）' : '输入合集名'" />
        <p v-if="hint" role="alert">{{ hint }}</p>
        <div class="flexline"><span class="spacer"/><button type="button" @click="editor?.close()">取消</button><button class="primary" :disabled="!shelfReady" v-guide="{ reason: editing !== '整理到合集' && !name.trim() ? '请先填写合集名称。' : '', target: '[aria-label=合集名称]' }">保存</button></div>
      </form>
    </dialog>
  </dialog>
</template>
<style scoped src="./CommunityGallery.css"></style>
