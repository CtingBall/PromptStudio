import { isRichPost, maxBytes, maxWithPreview, pageSize, publicPost, type Entry } from './protocol.ts'
import { browseQuery } from './browse.ts'
import { mediaPath, mediaPost, validateMedia } from './protocol.ts'
import { attach, pathFor, projectFeed, publicPolicy, readMedia, storeMedia, type Storage } from './media.ts'
import { allowPublish, dashboard, maintain, manage, review } from './storage.ts'
import { withImages } from './d1Images.ts'
import { configured, github, type AppConfig } from './auth.ts'
import { checkAdmin, ClientError, fromApp, moderate, prefix, queue, readIssue, suffix } from './moderation.ts'

interface Limiter { limit(options: { key: string }): Promise<{ success: boolean }> }
interface Env extends AppConfig, Partial<Storage> {
  [key:`IMG${number}`]: Storage['DB'] | undefined
  MEDIA_LIMIT?: Limiter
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

function ready(env: Env): env is Env & Storage { return !!env.DB && !!env.MEDIA }
async function publish(req: Request, env: Env, withPreview: boolean, rich: boolean, media: boolean, wrapped:boolean) {
  const p = env.DB ? await publicPolicy(env.DB) : undefined
  if (env.DB && p) await allowPublish(env.DB,req.headers.get('CF-Connecting-IP')||'local',p)
  const payload = await readJson(req, media && p ? maxWithPreview + Math.max(p.bundleLimit+1,p.maxImages)*Math.ceil(p.maxBytes/3)*4 + 2048 : withPreview || rich ? maxWithPreview : maxBytes)
  const input = wrapped ? (payload as {mediaPost?:unknown})?.mediaPost : payload
  let post
  try { post = media ? mediaPost(input,p) : publicPost(input) }
  catch { return fail(400, '请检查昵称、标题、分级、提示词和返图') }
  let id: string | undefined
  if (p) {
    if ((post.bundle?.length??0)+1>p.bundleLimit || (post.extras?.length??0)+1>p.maxImages) return fail(400,'超过当前数量限制')
    if ((post.preview || post.partImages) && !p.uploads) return fail(403,'图片投稿已暂停，可发布纯文字')
    if (!media) {
      try { for (const src of [post.preview,...post.extras??[],...post.partImages??[]]) if (src) validateMedia(src,p) }
      catch { return fail(400,'图片超过当前限制') }
    }
  }
  if (media && ready(env) && p) {
    if (!post.preview && !post.partImages) return fail(400, '缺少返图')
    const saved=await storeMedia(env,post,p)
    post=saved.manifest
    id=saved.id
  } else if (!rich && (isRichPost(post) || !!post.preview !== withPreview)) return fail(400, '内容与发布接口不匹配')
  // One line of JSON inside a fenced block: no Markdown images, mentions or closing fences.
  const issue = await github(env, `/repos/${env.REPO}/issues`, {
    title: `[${post.category}] ${post.name.replace(/[@#\r\n]/g, ' ')}`,
    body: prefix + JSON.stringify(post) + suffix,
    labels: ['prompt-studio', post.category],
  })
  if (!fromApp(issue.user, env) || !Number.isSafeInteger(issue.number) || issue.number < 1) throw Error('Invalid issue')
  if (id && env.DB) await attach(env.DB,id,issue.number)
  if (media) return reply({ number: issue.number, media: 1 }, 201)
  if (rich) return reply({ number: issue.number, rich: true }, 201)
  return reply(withPreview ? { number: issue.number, preview: 'webp' } : { number: issue.number }, 201)
}

import { bundleLimit, needsHD } from './protocol.ts'
async function browse(url: URL, env: Env) {
  const params = url.searchParams
  const { page, category, dates, search, path } = browseQuery(params, env)
  const result = await github(env, path)
  const rows = search ? result.items : result
  if (!Array.isArray(rows)) throw Error('Invalid GitHub response')
  const items: Entry[] = []
  for (const row of rows) {
    const item = readIssue(row, env)
    if (!item?.visible || (category !== 'ALL' && item.post.category !== category)) continue
    const { post } = item
    const remote = [post.preview,...post.extras ?? [],...post.partImages ?? []].some(src => src && mediaPath.test(src))
    if (remote && env.DB && !await projectFeed(env.DB,post)) continue
    if (remote && (params.get('media') !== '1' || params.get('hd') !== '1' || params.get('rich') !== '1')) {
      delete post.preview
      delete post.extras
      delete post.partImages
      try { publicPost(post) } catch { continue }
    }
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
    // Older readers validate the entire page, so omit incompatible frames only.
    if (params.get('hd') !== '1') {
      if (post.preview && needsHD(post.preview)) delete post.preview
      if (post.extras) {
        const compatible = post.extras.filter(image => !needsHD(image))
        if (!post.preview && compatible.length) post.preview = compatible.shift()
        if (compatible.length) post.extras = compatible
        else delete post.extras
      }
      if (post.partImages) post.partImages = post.partImages.map(image => image && needsHD(image) ? null : image)
      try { publicPost(post) } catch { continue } // Removing extras may restore the plain-text limit.
    }
    items.push(post)
  }
  const more = page < 100 && (search ? result.total_count > page * pageSize : rows.length === pageSize)
  return reply(dates ? { items, more, dateSearch: true } : { items, more })
}

export default {
  async scheduled(_event: unknown,bindings:Env) { const env=withImages(bindings); if (ready(env)) await maintain(env) },
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    // Existing Pages deployments only forward /posts and /moderation. Normalize
    // before dispatch so authorization, rate limits and visibility stay identical.
    const ops=url.searchParams.getAll('op')
    if (ops.length) {
      if (ops.length!==1) return fail(400,'操作参数重复')
      const op=ops[0]
      if (url.pathname==='/posts' && op==='media') url.pathname='/posts/media'
      else if (url.pathname==='/posts' && op==='image') {
        const src=url.searchParams.get('src')??''
        if (!mediaPath.test(src)) return fail(400,'无效的图片路径')
        url.pathname=src
      } else if (url.pathname==='/moderation' && op==='storage') url.pathname='/storage'
      else if (url.pathname==='/moderation' && op==='image') url.pathname='/storage/image'
      else return fail(400,'不支持此操作')
      url.searchParams.delete('op')
    }
    const withPreview = url.pathname === '/posts/preview'
    const rich = url.pathname === '/posts/rich'
    const media = url.pathname === '/posts/media'
    const image = mediaPath.test(url.pathname)
    const admin = url.pathname === '/moderation', report = url.pathname === '/reports'
    const privateImage=url.pathname==='/storage/image', storage=url.pathname==='/storage'||privateImage
    if (url.pathname !== '/posts' && !withPreview && !rich && !admin && !report && !media && !image && !storage) return fail(404, '未找到接口')
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers })
    if (!['GET', 'POST'].includes(req.method) || (report && req.method !== 'POST')) return fail(405, '不支持此操作')
    if (!configured(env)) return fail(503, '社区服务未配置')
    try {
      env=withImages(env)
      const writing = req.method === 'POST'
      if ((env.MEDIA || env.DB) && !ready(env)) return fail(503,'图片存储配置不完整')
      if ((media || image || storage) && !ready(env)) return fail(404, '未启用图片存储')
      if ((image || privateImage) && writing) return fail(405, '仅支持读取图片')
      const limiter = image || privateImage ? env.MEDIA_LIMIT ?? env.READ_LIMIT : writing && (report || !env.DB) ? env.WRITE_LIMIT : env.READ_LIMIT
      const key = req.headers.get('CF-Connecting-IP') || 'local'
      if (!(await limiter.limit({ key })).success) return fail(429, '请求过于频繁，请稍后再试')
      if (admin || storage) await checkAdmin(req, env.ADMIN_TOKEN)
      if (storage && ready(env)) {
        if (privateImage) {
          const slot=url.searchParams.get('slot'), id=url.searchParams.get('id')||''
          if (!slot || !/^\d{1,2}$/.test(slot) || !/^[a-f0-9]{32}$/.test(id)) return fail(400,'无效的图片编号')
          return await readMedia(env,pathFor(id,Number(slot)),true) ?? fail(404,'返图不存在')
        }
        if (!writing) return reply(await dashboard(env.DB,url.searchParams))
        const payload=await readJson(req,8192)
        return reply(await manage(env,ops.length ? (payload as {storage?:unknown})?.storage : payload))
      }
      if (admin || report) {
        if (admin && writing && ready(env)) return reply(await review(env,await readJson(req,1024)))
        if (writing) return reply(await moderate(env, await readJson(req, 1024), report))
        return reply(await queue(env, url.searchParams))
      }
      if (image && ready(env)) return await readMedia(env, url.pathname) ?? fail(404,'返图不存在')
      if (writing) return await publish(req, env, withPreview, rich, media, !!ops.length)
      if (media && env.DB) return reply({ media: 1, ...(ops.length ? {transport:1} : {}),policy:await publicPolicy(env.DB) })
      if (rich) return reply({ rich: true, bundleLimit, partImages: true, hd: true })
      return withPreview ? reply({ preview: 'webp', hd: true }) : await browse(url, env)
    } catch (e) {
      if (e instanceof ClientError) return fail(e.status, e.message)
      return fail(502, '社区服务暂不可用，请稍后再试')
    }
  },
}
