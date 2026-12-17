import { entry, maxBytes, pageSize, publicPost, rating, type Entry } from './protocol.ts'
import { configured, github, type AppConfig } from './auth.ts'

interface Limiter { limit(options: { key: string }): Promise<{ success: boolean }> }
interface Env extends AppConfig {
  READ_LIMIT: Limiter
  WRITE_LIMIT: Limiter
}

const headers = {
  'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type', 'Cache-Control': 'no-store',
}
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers })
const fail = (status: number, error: string) => reply({ error }, status)
const prefix = '```json\n'
const suffix = '\n```'

function fromApp(user: { type?: string, login?: string } | null, env: Env) {
  return user?.type === 'Bot' && user.login?.toLowerCase() === env.BOT.toLowerCase()
}

async function publish(req: Request, env: Env) {
  if (req.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return fail(415, '仅支持 JSON')
  if (!req.body || Number(req.headers.get('content-length')) > maxBytes) return fail(413, '请检查内容大小')
  const reader = req.body.getReader()
  const bytes = new Uint8Array(maxBytes)
  let length = 0
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    if (length + value.length > maxBytes) { await reader.cancel(); return fail(413, '内容过长') }
    bytes.set(value, length)
    length += value.length
  }
  let post
  try { post = publicPost(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)))) }
  catch { return fail(400, '请检查昵称、标题、分级和提示词内容') }
  // One line of JSON inside a fenced block: no Markdown images, mentions or closing fences.
  const issue = await github(env, `/repos/${env.REPO}/issues`, {
    title: `[${post.category}] ${post.name.replace(/[@#\r\n]/g, ' ')}`,
    body: prefix + JSON.stringify(post) + suffix,
    labels: ['prompt-studio', post.category],
  })
  if (!fromApp(issue.user, env) || !Number.isSafeInteger(issue.number) || issue.number < 1) throw Error('Invalid issue')
  return reply({ number: issue.number }, 201)
}

async function browse(url: URL, env: Env) {
  const params = url.searchParams
  const page = Number(params.get('page') ?? 1)
  const keyword = (params.get('q') ?? '').trim()
  let category
  try { category = rating(params.get('category') ?? 'SAFE') }
  catch { return fail(400, '无效分级') }
  if (!Number.isInteger(page) || page < 1 || page > 100 || !/^[\p{L}\p{N}\p{M} _.,()'-]{0,64}$/u.test(keyword)) {
    return fail(400, '请检查页码或搜索词（最多 64 字，不支持特殊符号）')
  }
  const query = new URLSearchParams({ page: String(page), per_page: String(pageSize), sort: 'created', direction: 'desc' })
  let path
  if (keyword) {
    const slug = env.BOT.slice(0, -'[bot]'.length)
    query.set('q', `repo:${env.REPO} is:issue is:open author:app/${slug} label:prompt-studio label:${category} in:title,body "${keyword}"`)
    path = '/search/issues'
  } else {
    query.set('creator', env.BOT)
    query.set('labels', `prompt-studio,${category}`)
    query.set('state', 'open')
    path = `/repos/${env.REPO}/issues`
  }
  const result = await github(env, `${path}?${query}`)
  const rows = keyword ? result.items : result
  if (!Array.isArray(rows)) throw Error('Invalid GitHub response')
  const items: Entry[] = []
  for (const row of rows) {
    try {
      if (row.pull_request || row.state !== 'open' || !fromApp(row.user, env) ||
          row.repository_url !== `https://api.github.com/repos/${env.REPO}` ||
          !row.labels.some((l: { name: string }) => l.name === 'prompt-studio') ||
          !row.labels.some((l: { name: string }) => l.name === category)) continue
      const body = row.body.replace(/\r\n/g, '\n').trim()
      if (!body.startsWith(prefix) || !body.endsWith(suffix)) continue
      const post = publicPost(JSON.parse(body.slice(prefix.length, -suffix.length)))
      if (post.category === category) items.push(entry({ ...post, number: row.number, created: row.created_at }))
    } catch { /* Ignore malformed or manually edited issues. */ }
  }
  return reply({ items, more: page < 100 && (keyword ? result.total_count > page * pageSize : rows.length === pageSize) })
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    if (url.pathname !== '/posts') return fail(404, '未找到接口')
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers })
    if (!['GET', 'POST'].includes(req.method)) return fail(405, '不支持此操作')
    if (!configured(env)) return fail(503, '社区服务未配置')
    try {
      const writing = req.method === 'POST'
      const limiter = writing ? env.WRITE_LIMIT : env.READ_LIMIT
      const key = req.headers.get('CF-Connecting-IP') || 'local'
      if (!(await limiter.limit({ key })).success) return fail(429, '请求过于频繁，请稍后再试')
      return await (writing ? publish(req, env) : browse(url, env))
    } catch { return fail(502, '社区服务暂不可用，请稍后再试') }
  },
}
