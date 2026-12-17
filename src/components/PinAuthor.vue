<script setup lang="ts">
import { ref, watch } from 'vue'
import { pinName, pinnedName } from '../lib/community'
const props = defineProps<{ endpoint:string; name:string; locked:boolean }>()
const saved = ref(pinnedName(props.endpoint))
const error = ref('')
watch(() => props.name, () => error.value = '')
function save(value:string|null) {
  try {
    pinName(props.endpoint,value)
    saved.value = pinnedName(props.endpoint)
    error.value = ''
  } catch (e) { error.value = (e as Error).message }
}
</script>
<template>
  <div class="pin">
    <button v-if="!saved || saved !== name.trim()" type="button" :disabled="locked" @click="save(name)">{{ saved ? '替换固定昵称' : '固定昵称' }}</button>
    <button v-if="saved" type="button" :disabled="locked" @click="save(null)">取消固定</button>
    <small>{{ saved ? `下次使用：${saved}` : '未固定 · 下次随机' }}（仅本机本站点）</small>
    <small v-if="error" role="alert">{{ error }}</small>
  </div>
</template>
<style scoped>.pin{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:8px 0;color:var(--muted)}[role=alert]{color:var(--danger)}</style>
