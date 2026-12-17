import { github, GitHubNotFound, type AppConfig } from './auth.ts'
import { entry, pageSize } from './protocol.ts'

const reasons = ['spam', 'rating', 'privacy', 'abuse', 'copyright', 'other']
const reasonLabel = (reason: string) => `ps-report-${reason}`
const reported = 'ps-reported', hidden = 'ps-hidden'
export const prefix = '```json\n', suffix = '\n```'

export class ClientError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

export async function checkAdmin(req: Request, token?: string) {
  if (!token || !/^[!-~]{32,128}$/.test(token)) throw new ClientError(503, '审核服务未配置')
  const actual = req.headers.get('Authorization') || ''
  const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  const [a, b] = await Promise.all([digest(actual), digest(`Bearer ${token}`)])
  let diff = 0
  for (let i = 0; i < a.length; ++i) diff |= a[i] ^ b[i]
  if (diff) throw new ClientError(401, '请检查管理员令牌')
}

type Author = { type?: string, login?: string } | null
export function fromApp(user: Author, env: AppConfig) {
  return user?.type === 'Bot' && user.login?.toLowerCase() === env.BOT.toLowerCase()
}

interface Issue {
  user: Author; state: string; repository_url: string; pull_request?: unknown
  number: number; created_at: string; body: string; labels: { name: string }[]
}

// Use the same provenance and content checks for feeds, review and every mutation.
export function readIssue(row: Issue, env: AppConfig) {
  try {
    if (row.pull_request || !fromApp(row.user, env) || row.repository_url !== `https://api.github.com/repos/${env.REPO}` ||
        !['open', 'closed'].includes(row.state)) return
    const labels = row.labels.map(l => l.name)
    if (!labels.includes('prompt-studio') || labels.some(l => typeof l !== 'string')) return
    const body = row.body.replace(/\r\n/g, '\n').trim()
    if (!body.startsWith(prefix) || !body.endsWith(suffix)) return
    const post = entry({ ...JSON.parse(body.slice(prefix.length, -suffix.length)), number: row.number, created: row.created_at })
    if (!labels.includes(post.category)) return
    return { post, labels, visible: row.state === 'open' && !labels.includes(hidden),
      hidden: row.state === 'closed' && labels.includes(hidden), reported: labels.includes(reported) }
  } catch { return } // Invalid or manually edited issue.
}

export async function queue(env: AppConfig, params: URLSearchParams) {
  const status = params.get('status') ?? 'reported', page = Number(params.get('page') ?? 1)
  if (!['reported', 'hidden'].includes(status) || !Number.isInteger(page) || page < 1 || page > 100) {
    throw new ClientError(400, '请检查审核状态和页码')
  }
  const closed = status === 'hidden'
  const query = new URLSearchParams({ creator: env.BOT, state: closed ? 'closed' : 'open',
    labels: `prompt-studio,${closed ? hidden : reported}`, sort: 'updated', direction: 'desc', page: String(page), per_page: String(pageSize) })
  const rows = await github(env, `/repos/${env.REPO}/issues?${query}`)
  if (!Array.isArray(rows) || rows.length > pageSize) throw Error('Invalid GitHub response')
  const items = []
  for (const row of rows) {
    const item = readIssue(row, env)
    if (!item || !(closed ? item.hidden : item.visible && item.reported)) continue
    items.push({ ...item.post, hidden: item.hidden, reasons: reasons.filter(r => item.labels.includes(reasonLabel(r))) })
  }
  return { items, more: page < 100 && rows.length === pageSize }
}

export async function moderate(env: AppConfig, data: unknown, report: boolean) {
  const { number, reason, action } = (data ?? {}) as Record<string, unknown>
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1 ||
      (report ? typeof reason !== 'string' || !reasons.includes(reason) :
        typeof action !== 'string' || !['hide', 'restore', 'dismiss'].includes(action))) {
    throw new ClientError(400, '请检查帖子编号、举报原因或审核操作')
  }
  const path = `/repos/${env.REPO}/issues/${number}`
  const missing = new ClientError(404, '找不到社区帖子')
  const row = await github(env, path).catch(e => { throw e instanceof GitHubNotFound ? missing : e })
  const item = readIssue(row, env)
  if (!item || item.post.number !== number) throw missing
  const conflict = new ClientError(409, '帖子状态已变化，请刷新')
  if (report) {
    if (!item.visible) throw conflict
    // Add, never replace: concurrent reports cannot erase labels or reopen an issue.
    const labels = [reported, reasonLabel(String(reason))]
    if (!labels.every(l => item.labels.includes(l))) {
      const added = await github(env, `${path}/labels`, { labels })
      if (!Array.isArray(added) || !labels.every(l => added.some(x => x.name === l))) throw Error('Missing report labels')
    }
  } else {
    if (action === 'restore' ? !item.hidden : !item.visible || !item.reported) throw conflict
    const hide = action === 'hide'
    const labels = item.labels.filter(l => l !== reported && l !== hidden && (hide || !reasons.some(r => reasonLabel(r) === l)))
    if (hide) labels.push(hidden)
    // Dismissing a report must never reopen a concurrently closed issue.
    const change = action === 'dismiss' ? { labels } : { labels, state: hide ? 'closed' : 'open' }
    const updated = readIssue(await github(env, path, change, 'PATCH'), env)
    if (!updated || updated.post.number !== number || updated.reported || !(hide ? updated.hidden : updated.visible) ||
        (!hide && reasons.some(r => updated.labels.includes(reasonLabel(r))))) throw Error('Issue update not confirmed')
  }
  return { ok: true }
}
