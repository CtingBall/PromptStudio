import { isRichPost, maxBytes, maxWithPreview, pageSize, publicPost, rating, type Entry } from './protocol.ts'
import { configured, github, type AppConfig } from './auth.ts'
import { checkAdmin, ClientError, fromApp, moderate, prefix, queue, readIssue, suffix } from './moderation.ts'

interface Limiter { limit(options: { key: string }): Promise<{ success: boolean }> }
interface Env extends AppConfig {
  ADMIN_TOKEN?: string
  READ_LIMIT: Limiter
  WRITE_LIMIT: Limiter
}

const headers = {
  'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Cache-Control': 'no-store',
}
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers })
const fail = (status: number, error: string) => reply({ error }, status)

async function readJson(req: Request, limit: number): Promise<unknown> {
  if (req.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') throw new ClientError(415, '仅支持 JSON')
  if (!req.body || Number(req.headers.get('content-length')) > limit) throw new ClientError(413, '请检查内容大小')
  const reader = req.body.getReader()
  const bytes = new Uint8Array(limit)
  let length = 0
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    if (length + value.length > limit) { await reader.cancel(); throw new ClientError(413, '内容过长') }
    bytes.set(value, length)
    length += value.length
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length))) }
  catch { throw new ClientError(400, '请检查 JSON 格式') }
}

async function publish(req: Request, env: Env, withPreview: boolean, rich: boolean) {
  const input = await readJson(req, withPreview || rich ? maxWithPreview : maxBytes)
  let post
  try { post = publicPost(input) }
  catch { return fail(400, '请检查昵称、标题、分级、提示词和返图') }
  if (!rich && (isRichPost(post) || !!post.preview !== withPreview)) return fail(400, '内容与发布接口不匹配')
  // One line of JSON inside a fenced block: no Markdown images, mentions or closing fences.
  const issue = await github(env, `/repos/${env.REPO}/issues`, {
    title: `[${post.category}] ${post.name.replace(/[@#\r\n]/g, ' ')}`,
    body: prefix + JSON.stringify(post) + suffix,
    labels: ['prompt-studio', post.category],
  })
  if (!fromApp(issue.user, env) || !Number.isSafeInteger(issue.number) || issue.number < 1) throw Error('Invalid issue')
  if (rich) return reply({ number: issue.number, rich: true }, 201)
  return reply(withPreview ? { number: issue.number, preview: 'webp' } : { number: issue.number }, 201)
}

import { bundleLimit } from './protocol.ts'
async function browse(url: URL, env: Env) {
  const params = url.searchParams
  const page = Number(params.get('page') ?? 1)
  const keyword = (params.get('q') ?? '').trim()
  let category
  try { category = params.get('category') === 'ALL' ? 'ALL' : rating(params.get('category') ?? 'SAFE') }
  catch { return fail(400, '无效分级') }
  if (!Number.isInteger(page) || page < 1 || page > 100 || !/^[\p{L}\p{N}\p{M} _.,()'-]{0,64}$/u.test(keyword)) {
    return fail(400, '请检查页码或搜索词（最多 64 字，不支持特殊符号）')
  }
  const from = params.get('from'), to = params.get('to')
  const validTime = (s: string | null) => s === null || (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s) &&
    Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s.replace('Z', '.000Z'))
  if (!validTime(from) || !validTime(to) || (from && to && from > to)) return fail(400, '请检查发布日期范围')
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
  const result = await github(env, `${path}?${query}`)
  const rows = search ? result.items : result
  if (!Array.isArray(rows)) throw Error('Invalid GitHub response')
  const items: Entry[] = []
  for (const row of rows) {
    const item = readIssue(row, env)
    if (!item?.visible || (category !== 'ALL' && item.post.category !== category)) continue
    const { post } = item
    if (post.bundle && post.bundle.length >= 12 && Number(params.get('bundleLimit')) < post.bundle.length + 1) continue
    if (params.get('rich') !== '1' && isRichPost(post)) {
      if (post.bundle) continue
      delete post.params
      delete post.extras
      delete post.firstName
      try { publicPost(post) } catch { continue } // Older clients cap plain text at 48 KB.
    }
    if (params.get('preview') !== 'webp') {
      delete post.preview
      delete post.extras
      delete post.partImages
    } else if (post.partImages && params.get('partImages') !== '1') {
      post.preview ??= post.partImages.find(img => img !== null) ?? undefined
      delete post.partImages
    }
    items.push(post)
  }
  const more = page < 100 && (search ? result.total_count > page * pageSize : rows.length === pageSize)
  return reply(dates ? { items, more, dateSearch: true } : { items, more })
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    const withPreview = url.pathname === '/posts/preview'
    const rich = url.pathname === '/posts/rich'
    const admin = url.pathname === '/moderation', report = url.pathname === '/reports'
    if (url.pathname !== '/posts' && !withPreview && !rich && !admin && !report) return fail(404, '未找到接口')
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers })
    if (!['GET', 'POST'].includes(req.method) || (report && req.method !== 'POST')) return fail(405, '不支持此操作')
    if (!configured(env)) return fail(503, '社区服务未配置')
    try {
      const writing = req.method === 'POST'
      const limiter = writing ? env.WRITE_LIMIT : env.READ_LIMIT
      const key = req.headers.get('CF-Connecting-IP') || 'local'
      if (!(await limiter.limit({ key })).success) return fail(429, '请求过于频繁，请稍后再试')
      if (admin) await checkAdmin(req, env.ADMIN_TOKEN)
      if (admin || report) {
        if (writing) return reply(await moderate(env, await readJson(req, 1024), report))
        return reply(await queue(env, url.searchParams))
      }
      if (writing) return await publish(req, env, withPreview, rich)
      if (rich) return reply({ rich: true, bundleLimit, partImages: true })
      return withPreview ? reply({ preview: 'webp' }) : await browse(url, env)
    } catch (e) {
      if (e instanceof ClientError) return fail(e.status, e.message)
      return fail(502, '社区服务暂不可用，请稍后再试')
    }
  },
}
