<script setup lang="ts">
import { burst } from '../lib/fx'
// Step-by-step guided tour. Shown on first launch and once after each tour version bump.
// Steps with `at` spotlight the element marked data-tour="<at>".
import { ref, computed, onMounted, onBeforeUnmount, nextTick, watch } from 'vue'
import Icon from './Icon.vue'

const emit = defineEmits<{ (e: 'close'): void; (e: 'manual'): void }>()
interface Step { title: string; text: string; icon: string; at?: string; art?: string }
const STEPS: Step[] = [
  { title: '欢迎来到千夏绘卷！', icon: 'sakura', art: '/art/welcome.webp',
    text: '我是看板娘千夏～这里是管理 AI 绘画提示词的地方：写标签、自动翻译、一键生成、画框布局、保存返图，一站搞定。花一分钟跟我走一遍吧！' },
  { title: '认识功能栏', icon: 'compass', at: 'rail',
    text: '用「导出」保存提示词组，「导入」恢复备份，「分享」生成分享码。遇到灰色操作按钮也可以点一下，看看还缺哪一步。' },
  { title: '按需连接 AI', icon: 'gear', at: 'settings',
    text: '手写和整理提示词不需要 AI。要翻译或生成，先填可信服务的 API 地址、Key 和模型名，再点「测试连接」。看图另需支持图片的模型。' },
  { title: '从图片找回提示词', icon: 'camera', at: 'reverse',
    text: '选择原图，先读图内参数；没有参数时，可用看图模型推测画面描述。AI 反推不一定能还原原词。' },
  { title: '浏览与发布作品', icon: 'speech', at: 'community',
    text: '在公共区浏览他人的作品。要投稿，先打开自己的提示词组，点「发布作品」，预览并确认没有私人信息再发布。' },
  { title: '一键生成提示词', icon: 'sparkles', at: 'gen',
    text: '用一句话描述想要的画面，或者丢一张参考图，AI 会写出完整的提示词组（标签 / 自然语言 / 标签+自然语言 / GBC 都行）。先在「设置」里填好 API。' },
  { title: '提示词库', icon: 'bookmark', at: 'library',
    text: '所有提示词组都在这里，用法和资源管理器一样：Ctrl / Shift 多选、空白处拖动框选、右键菜单、F2 重命名、Ctrl+X/V 移动，还能新建空文件夹。每组前面的小圆点告诉你它的状态。' },
  { title: '跑过没有？一眼看清', icon: 'rocket', at: 'status',
    text: '🆕 未看：新生成还没打开 · 👀 看过：打开过 · 🚀 跑过：复制过提示词去出图 · 🖼 已出图：传了返图。点这些按钮就能只看某一种状态。' },
  { title: '先打开一组提示词', icon: 'tag', at: 'empty',
    text: '在提示词库里选一组，或点「新建空白组」手动写标签，不用接 AI。打开后就能编辑、复制和保存返图，再点「教程」可以查看这些操作。' },
  { title: '编辑标签', icon: 'tag', at: 'editor',
    text: '输入 cat, sunset 后按回车，或点「编辑原文」粘贴整段。双击改词，＋/− 调权重。点「批量编辑」后可扫选多个标签一起改。' },
  { title: '给画面安排位置', icon: 'ruler', at: 'layout',
    text: '要指定角色或文字的位置，点「画框布局」，在画布上拖出区域，按编号填写内容，再按模型选择 MOSS JSON、GBC 或 ComfyUI 工作流。' },
  { title: '复制去跑图', icon: 'clipboard', at: 'copy',
    text: '点「复制提示词」保留分段，或点「单行」去掉标题。填过负向提示词后，可用「正负向」一起复制，再粘到绘图工具。' },
  { title: '返图和 AI 工具', icon: 'picture', at: 'aside',
    text: '出图后把图片拖进右侧「返图」，就会标成「已出图」，还能读出图里的参数。AI 工具可以按一句话修改提示词、看图点评。' },
  { title: '准备好啦！', icon: 'party', art: '/art/done.webp',
    text: '想看更详细的说明，随时点功能栏的「教程」重新看这段引导，或者打开「手册」。祝你出图愉快～' },
]
function target(at?: string) {
  if (!at) return null
  const el = document.querySelector<HTMLElement>(`[data-tour="${at}"]`)
  return el?.getClientRects().length ? el : null
}
// Build the dots and navigation from the same set of mounted, visible targets.
const steps = ref(STEPS)
const i = ref(0)
const step = computed(() => steps.value[i.value])
const box = ref<{ x: number; y: number; w: number; h: number } | null>(null)
function locate() {
  const el = target(step.value.at)
  if (!el) { box.value = null; return }
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  const r = el.getBoundingClientRect()
  box.value = { x: r.left - 6, y: r.top - 6, w: r.width + 12, h: r.height + 12 }
}
watch(i, () => nextTick(locate))
onMounted(() => {
  steps.value = STEPS.filter(s => !s.at || target(s.at))
  window.addEventListener('resize', locate)
  window.addEventListener('keydown', key)
})
onBeforeUnmount(() => { window.removeEventListener('resize', locate); window.removeEventListener('keydown', key) })
function go(d: number) {
  const n = i.value + d
  if (n < 0) return
  if (n >= steps.value.length) {
    burst({ x: innerWidth / 2, y: innerHeight / 2 }, 24)
    return emit('close')
  }
  i.value = n
}
function key(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close')
  else if (e.key === 'ArrowRight' || e.key === 'Enter') go(1)
  else if (e.key === 'ArrowLeft') go(-1)
}
// card sits beside the spotlight when there is one, centred otherwise
const cardStyle = computed(() => {
  const b = box.value
  if (!b) return {}
  const vw = window.innerWidth, vh = window.innerHeight, W = Math.min(380, vw - 24)
  let left = b.x + b.w + 16
  if (left + W > vw - 12) left = b.x - W - 16
  const stacked = left < 12
  if (stacked) left = Math.min(vw - W - 12, Math.max(12, b.x))
  const top = Math.max(12, Math.min(vh - 300, stacked ? b.y + b.h + 12 : b.y))
  return { left: left + 'px', top: top + 'px', maxHeight: (vh - top - 12) + 'px', transform: 'none' }
})
</script>

<template>
  <div class="tour">
    <svg class="tour-mask" width="100%" height="100%" @click="go(1)">
      <defs>
        <mask id="tour-hole">
          <rect width="100%" height="100%" fill="white" />
          <rect v-if="box" :x="box.x" :y="box.y" :width="box.w" :height="box.h" rx="14" fill="black" />
        </mask>
      </defs>
      <rect width="100%" height="100%" fill="rgba(8,4,16,.62)" mask="url(#tour-hole)" />
    </svg>
    <div v-if="box" class="tour-ring" :style="{ left: box.x + 'px', top: box.y + 'px', width: box.w + 'px', height: box.h + 'px' }" />
    <div :key="i" :class="['tour-card', { center: !box }]" :style="cardStyle">
      <img v-if="step.art" :src="step.art" class="tour-art" alt="" />
      <div class="tour-title"><Icon :name="step.icon" :size="26" /><b>{{ step.title }}</b></div>
      <p>{{ step.text }}</p>
      <div class="tour-dots"><span v-for="(item, k) in steps" :key="k" :title="item.title" :class="{ on: k === i }" @click="i = k" /></div>
      <div class="row wrap">
        <button class="ghost sm" @click="emit('close')">跳过</button>
        <button v-if="i === steps.length - 1" class="ghost sm" @click="emit('manual'); emit('close')"><Icon name="book" /> 打开手册</button>
        <span class="spacer" />
        <button v-if="i" class="sm" @click="go(-1)">上一步</button>
        <button class="primary sm" @click="go(1)">{{ i === steps.length - 1 ? '开始使用' : '下一步' }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tour { position: fixed; inset: 0; z-index: 200; }
.tour-mask { position: absolute; inset: 0; }
.tour-ring { position: absolute; border-radius: 14px; border: 2px solid var(--accent); pointer-events: none;
  box-shadow: 0 0 0 4px var(--accent-soft), 0 0 24px var(--accent); transition: all .25s ease; animation: tour-pulse 1.6s infinite; }
@keyframes tour-pulse { 50% { box-shadow: 0 0 0 8px var(--accent-soft), 0 0 30px var(--accent); } }
.tour-card { position: absolute; width: 380px; max-width: calc(100vw - 24px); background: var(--panel); color: var(--text);
  border: 1px solid var(--border2); border-radius: 18px; padding: 16px 18px; box-shadow: var(--shadow); transition: all .25s ease; }
.tour-card { animation: tour-in .3s cubic-bezier(.3,1.4,.5,1); max-height: calc(100vh - 24px); overflow: auto; }
@keyframes tour-in { from { opacity: 0; margin-top: 10px } }
.tour-card.center { left: 50%; top: 50%; transform: translate(-50%, -50%); width: 520px; }
.tour-art { width: 100%; border-radius: 12px; margin-bottom: 10px; display: block; max-height: 300px; object-fit: cover; }
.tour-title { display: flex; align-items: center; gap: 8px; font-size: 1.1em; }
.tour-card p { line-height: 1.65; margin: 8px 0 12px; color: var(--text); }
.tour-dots { display: flex; gap: 6px; margin-bottom: 12px; }
.tour-dots span { width: 8px; height: 8px; border-radius: 4px; background: var(--border2); cursor: pointer; transition: all .2s; }
.tour-dots span.on { width: 22px; background: var(--grad); }
</style>
