<script setup lang="ts">
import { CATEGORIES, RATING_LABEL } from '../lib/types'
import type { GroupFilters } from '../lib/groupSearch'
import DateRange from './DateRange.vue'

defineProps<{ filters: GroupFilters; total: number; count: number; title: string }>()
</script>

<template>
  <div class="group-search">
    <div><h3>{{ title }}</h3><small>{{ count }} / {{ total }} 组</small></div>
    <div>
      <input v-model="filters.query" type="search" aria-label="搜索本地提示词组" placeholder="组名、日期、目录、标签或提示词" />
      <select v-model="filters.category" aria-label="筛选本地分级">
        <option value="">全部分级</option>
        <option v-for="c in CATEGORIES" :key="c" :value="c">{{ RATING_LABEL[c] }}</option>
      </select>
    </div>
    <DateRange label="创建" v-model:from="filters.dateFrom" v-model:to="filters.dateTo" />
    <slot />
    <small role="alert" v-if="filters.dateTo && filters.dateFrom > filters.dateTo">起始日期不能晚于结束日期。</small>
    <small v-else-if="!count">{{ total ? '没有匹配的组，请调整日期、关键词或分级。' : '本地还没有提示词组，请先创建或导入。' }}</small>
  </div>
</template>

<style scoped>
.group-search { display:grid; gap:10px; min-width:0; grid-template-columns:minmax(0,1fr) }
.group-search > div:not(.date-range) { display:flex; align-items:center; justify-content:space-between; gap:8px }
input, select { background:var(--bg); padding:.57em .72em; border-radius:9px }
input { flex:1; min-width:0 }
select { width:auto }
</style>
