<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { publicNickname } from '../../community/protocol'
import { pinName, pinnedName } from '../lib/community'
const props = defineProps<{ endpoint:string; name:string; locked:boolean }>()
const saved = ref(pinnedName(props.endpoint))
const error = ref('')
const nameIssue = computed(() => {
  try { publicNickname(props.name); return '' } catch (e) { return (e as Error).message }
})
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
    <button v-if="!saved || saved !== name.trim()" type="button" :disabled="locked" v-guide="{ reason: nameIssue, target: '[aria-label=匿名昵称]' }" @click="save(name)">{{ saved ? '替换固定昵称' : '固定昵称' }}</button>
    <button v-if="saved" type="button" :disabled="locked" @click="save(null)">取消固定</button>
    <small>{{ saved ? `下次使用：${saved}` : '固定后下次沿用，否则随机' }}（仅本机本站点）</small>
    <small v-if="error" role="alert">{{ error }}</small>
  </div>
</template>
<style scoped>.pin{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:8px 0;color:var(--muted)}[role=alert]{color:var(--danger)}</style>
