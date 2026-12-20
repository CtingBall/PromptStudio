<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { folio } from '../lib/folio'
import Icon from './Icon.vue'

defineProps<{ version: string }>()
const emit = defineEmits<{ shown: []; close: [community: boolean] }>()
const dialog = ref<HTMLDialogElement>()
onMounted(() => {
  dialog.value!.showModal()
  emit('shown')
})
</script>

<template>
  <dialog ref="dialog" aria-labelledby="release-title" @keydown.stop @close="emit('close', dialog?.returnValue === 'community')"
    @click.self="dialog?.close()">
    <div class="page">
      <header>
        <div class="byline"><img src="/art/avatar-sm.webp" alt="" /> 千夏绘卷 · 版本公告 <b>V{{ version }}</b></div>
        <button class="dismiss" aria-label="关闭公告" @click="dialog?.close()">×</button>
      </header>
      <div class="story">
        <h2 id="release-title">整理分级，保留原稿</h2>
        <p>自动分级整理先显示预览，确认后只更新分级、文件夹和组标签。单组与批量整理都保留组名和提示词。</p>
        <div class="prints">
          <figure v-for="work in folio.slice(0, 3)" :key="work.name">
            <img :src="work.art" alt="" />
            <figcaption>{{ work.name }}</figcaption>
          </figure>
        </div>
        <div class="features">
          <div>
            <strong><Icon name="search" />按发布日期找作品</strong>
            <p>在公共区的发现和我的收藏中，按本地日期筛选作品。可只选起始或结束日期，也可叠加关键词和分级。</p>
          </div>
          <div>
            <strong><Icon name="picture" />编辑器换新</strong>
            <p>四套主题更新配色与细节。诊断和整理与改写操作分开，减少误触。</p>
          </div>
        </div>
        <p class="recap"><b>原文保护</b> 修复编辑译文时英文换行被合并的问题。AI 改写期间若原稿有变，旧结果不会覆盖新内容。</p>
      </div>
      <footer>
        <button class="ghost" @click="dialog?.close()">继续创作</button>
        <button class="primary big" @click="dialog?.close('community')">去公共区看看　→</button>
      </footer>
    </div>
  </dialog>
</template>

<style scoped>
dialog { width: min(720px, 94vw); max-width: none; max-height: none; padding: 0; border: 1px solid var(--border);
  border-radius: 22px; color: var(--text); background: var(--panel); box-shadow: 0 24px 100px #08031280; }
dialog::backdrop { background: #090518aa; backdrop-filter: blur(6px); }
.page { --pad: clamp(16px, 4vw, 32px); display: flex; flex-direction: column; max-height: 94dvh;
  background: radial-gradient(ellipse at top right, var(--accent-soft), transparent 60%); }
header, footer, .byline, strong { display: flex; align-items: center; gap: 10px; }
header { justify-content: space-between; padding: 15px var(--pad) 10px; }
.byline { font-size: .9em; font-weight: 600; }
.byline img, .dismiss { width: 32px; height: 32px; border-radius: 50%; }
.byline b { background: var(--accent-soft); padding: 3px 9px; border-radius: 12px; font-size: .92em; }
.dismiss { padding: 0; font-size: 20px; flex: none; }
.story { padding: 0 var(--pad) 18px; overflow: auto; overscroll-behavior: contain; }
h2 { font-size: clamp(22px, 4vw, 31px); margin: 5px 0; letter-spacing: .02em; }
p { color: var(--muted); line-height: 1.65; margin: 4px 0 0; }
.prints { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 18px 0; }
figure { position: relative; height: clamp(120px, 29vh, 255px); margin: 0; border-radius: 14px; overflow: hidden; background: var(--panel2); }
figure img { width: 100%; height: 100%; object-fit: cover; }
figcaption { position: absolute; inset: auto 0 0; padding: 36px 12px 12px; font-size: .9em; color: white;
  background: linear-gradient(transparent, #0f091be6); }
.features { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; }
.features p { font-size: .95em; }
.recap { margin-top: 16px; border-top: 1px dashed var(--border); padding-top: 12px; font-size: .88em; }
.recap b { color: var(--text); margin-right: 8px; }
footer { justify-content: flex-end; padding: 13px var(--pad); border-top: 1px solid var(--border); }
@media (max-width: 520px) {
  .features { grid-template-columns: 1fr; gap: 12px; }
  .prints { gap: 5px; }
  figure { height: 34vw; }
  figcaption { padding: 24px 5px 6px; font-size: .78em; }
  footer, .byline { font-size: 12px; gap: 5px; }
}
</style>
