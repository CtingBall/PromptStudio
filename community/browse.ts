import { rating, pageSize } from './protocol.ts'
import { ClientError } from './moderation.ts'

// Keep the direct public reader and the gateway on identical pages and filters.
export function browseQuery(params: URLSearchParams, env: { BOT: string; REPO: string }) {
  const page = Number(params.get('page') ?? 1)
  const keyword = (params.get('q') ?? '').trim()
  let category
  try { category = params.get('category') === 'ALL' ? 'ALL' : rating(params.get('category') ?? 'SAFE') }
  catch { throw new ClientError(400, '无效分级') }
  if (!Number.isInteger(page) || page < 1 || page > 100 || !/^[\p{L}\p{N}\p{M} _.,()'-]{0,64}$/u.test(keyword)) {
    throw new ClientError(400, '请检查页码或搜索词（最多 64 字，不支持特殊符号）')
  }
  const from = params.get('from'), to = params.get('to')
  const validTime = (s: string | null) => s === null || (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s) &&
    Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s.replace('Z', '.000Z'))
  if (!validTime(from) || !validTime(to) || (from && to && from > to)) throw new ClientError(400, '请检查发布日期范围')
  const dates = from && to ? ` created:${from}..${to}` : from ? ` created:>=${from}` : to ? ` created:<=${to}` : ''
  const search = !!(keyword || dates)
  const query = new URLSearchParams({ page: String(page), per_page: String(pageSize), sort: 'created', [search ? 'order' : 'direction']: 'desc' })
  let path
  if (search) {
    const slug = env.BOT.slice(0, -'[bot]'.length)
    const facet = category === 'ALL' ? '' : ` label:${category}`
    const text = keyword ? ` in:title,body "${keyword}"` : ''
    query.set('q', `repo:${env.REPO} is:issue is:open author:app/${slug} label:prompt-studio${facet}${dates}${text}`)
    path = '/search/issues'
  } else {
    query.set('creator', env.BOT)
    query.set('labels', category === 'ALL' ? 'prompt-studio' : `prompt-studio,${category}`)
    query.set('state', 'open')
    path = `/repos/${env.REPO}/issues`
  }
  return { page, category, dates, search, path: `${path}?${query}` }
}
