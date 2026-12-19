<script setup lang="ts">
import { computed, ref } from 'vue'
import { copyLayout, copyPlain, roleKey, roleSlots, type CopyRoles } from '../lib/copyRoles'
import { gbcText, mossJson } from '../lib/comfy'
import { promptText, settings } from '../lib/store'
import type { PromptSet } from '../lib/types'
const props = defineProps<{ set: PromptSet; config: CopyRoles }>()
const emit = defineEmits<{ close: []; save: [value: CopyRoles] }>()
const draft = ref<CopyRoles>(JSON.parse(JSON.stringify(props.config)))
const name = ref(''), error = ref('')
const slots = computed(() => roleSlots(props.set))
const mode = ref(slots.value.some(n => n >= 0) ? 'MOSS' : '普通')
const letter = (i: number) => String.fromCharCode(65 + i)
const preview = computed(() => {
  const s = props.set, d = draft.value
  if (mode.value === '普通') return promptText(copyPlain(s, d), true)
  if (mode.value === 'GBC') return gbcText(copyLayout(s, d, true), settings().gbcTail)
  return mossJson(copyLayout(s, d), promptText(s, false), settings().firstLine)
})
function preset() {
  const n = name.value.trim(), list = draft.value.presets
  if (!n) return
  const old = list.find(p => p.name === n)
  if (old && !confirm('覆盖同名组合？')) return
  if (old) old.slots = [...draft.value.slots]
  else list.push({ name: n, slots: [...draft.value.slots] })
  name.value = ''
}
function save() {
  try { localStorage.setItem(roleKey, JSON.stringify(draft.value)) }
  catch { error.value = '本机保存失败，请检查存储空间'; return }
  emit('save', draft.value)
}
</script>
<template>
  <div class="modal-mask" @keydown.stop @keydown.esc="emit('close')">
    <section class="modal roles" role="dialog" aria-label="复制时的角色触发词">
      <h3>复制时的角色触发词</h3>
      <label><input type="checkbox" v-model="draft.enabled" /> 本机全局启用 · 直到手动切换</label>
      <p class="guide-note">只影响主编辑器复制，不改原稿、分享或 AI 输入。优先认框内开头的角色1 / Character A，再按人物 ID，未编号的按人物框顺序补空位。留空沿用原词。</p>
      <div v-for="(_, i) in draft.slots" :key="i" class="row">
        <label :for="'role-'+i">{{ letter(i) }} · 角色{{ i+1 }}</label>
        <input :id="'role-'+i" v-model="draft.slots[i]" placeholder="触发词，可用逗号添加固定特征" />
        <button v-if="i" @click="[draft.slots[i-1], draft.slots[i]] = [draft.slots[i], draft.slots[i-1]]" title="与上一位互换">↑↓</button>
        <button @click="draft.slots[i] = ''">清空</button>
      </div>
      <div class="row">
        <button :disabled="draft.slots.length >= 26" @click="draft.slots.push('')">＋ 角色</button>
        <input v-model="name" placeholder="常用组合名" maxlength="40" />
        <button :disabled="!name.trim()" @click="preset">记为组合</button>
      </div>
      <div class="row" v-for="(p,i) in draft.presets" :key="i">
        <button @click="draft.slots = [...p.slots]; draft.enabled = true">使用 · {{ p.name }}</button>
        <button @click="draft.presets.splice(i,1)">移除</button>
      </div>
      <div class="row">GBC 写入位置
        <select v-model="draft.gbc"><option value="both">描述和局部标签</option><option value="desc">仅描述</option><option value="tags">仅局部标签</option></select>
      </div>
      <label><input v-model="draft.plain" type="checkbox" /> 普通正向也替换占位词或插入角色段；无标记时仅前置 A</label>
      <div class="row">复制预览
        <button v-for="m in ['MOSS','GBC','普通']" :key="m" :class="{ primary: mode === m }" @click="mode = m">{{ m }}</button>
      </div>
      <small v-if="mode !== '普通'">{{ slots.map((n,i) => n >= 0 ? `框${i+1} → ${n < 26 ? letter(n) : '未分配'}${draft.enabled && draft.slots[n]?.trim() ? '' : '（原样）'}` : '').filter(Boolean).join(' · ') || '没有人物框，布局不注入；可改用普通正向。' }}</small>
      <textarea readonly rows="7" :value="preview" aria-label="角色复制预览" />
      <p v-if="error" role="alert">{{ error }}</p>
      <div class="row"><span class="spacer" /><button @click="emit('close')">取消</button><button class="primary" @click="save">保存并沿用</button></div>
    </section>
  </div>
</template>
<style scoped>
.roles { width: min(660px,94vw); overflow: auto; max-height: 90vh; }
.roles > * { margin: 9px 0; }
.roles .row { flex-wrap: wrap; }
.roles input:not([type=checkbox]) { flex: 1; min-width: 100px; }
.roles textarea { width: 100%; }
</style>
