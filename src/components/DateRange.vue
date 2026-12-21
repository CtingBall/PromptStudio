<script setup lang="ts">
defineProps<{ label: string }>()
const emit = defineEmits<{ change: [] }>()
const from = defineModel<string>('from', { required: true })
const to = defineModel<string>('to', { required: true })
function clear() {
  from.value = to.value = ''
  emit('change')
}
</script>

<template>
  <div class="date-range">
    <span>{{ label }}日期</span>
    <input type="date" :aria-label="label + '起始日期'" v-model="from" @change="emit('change')" />
    <span>至</span>
    <input type="date" :aria-label="label + '结束日期'" v-model="to" @change="emit('change')" />
    <button type="button" class="plain" v-if="from || to" @click="clear">清除日期</button>
  </div>
</template>

<style scoped>
.date-range { display:flex; flex-wrap:wrap; align-items:center; gap:6px; min-width:0 }
.date-range input { width:136px; max-width:100%; padding:5px }
.date-range button { padding:3px 7px; font-size:12px }
</style>
