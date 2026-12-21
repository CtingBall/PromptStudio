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
        <h2 id="release-title">发布作品时，也能按日期找组了</h2>
        <p>发布单组或合集时，直接搜「12月21日」「12-21」或「2026-12-21」。每个候选组都会显示创建日期，方便核对。</p>
        <div class="prints">
          <figure v-for="work in folio.slice(0, 3)" :key="work.name">
            <img :src="work.art" alt="" />
            <figcaption>{{ work.name }}</figcaption>
          </figure>
        </div>
        <div class="features">
          <div>
            <strong><Icon name="search" />组合筛选</strong>
            <p>选择创建日期范围，再加关键词和分级。只选起始或结束日期也可以，清除日期会保留其他条件。</p>
          </div>
          <div>
            <strong><Icon name="picture" />和素材库一样搜</strong>
            <p>除了组名、目录、标签和提示词，现在也能搜区域文本，以及返图中记录的模型和 LoRA 名称。</p>
          </div>
        </div>
        <p class="recap"><b>连接说明</b> 浏览官方站时，GitHub 可能直接收到你的 IP 和搜索词。自建站只连接你设置的地址。</p>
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
