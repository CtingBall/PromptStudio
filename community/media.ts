import { mapFrames, mediaPath, previewPrefix, type Post, type Entry } from './protocol.ts'
import { ClientError } from './moderation.ts'

export interface MediaBucket {
  putMany?(items:{key:string,data:Uint8Array}[]):Promise<void>
  put(key: string, data: Uint8Array): Promise<unknown>
  head(key: string): Promise<unknown>
  get(key: string): Promise<{ body: ReadableStream } | null>
  delete(keys: string[]): Promise<void>
}
interface Statement {
  bind(...args: unknown[]): Statement
  first<T>(): Promise<T|null>
  all<T>(): Promise<{results:T[]}>
  run(): Promise<{meta:{changes:number}}>
}
export interface Database { prepare(sql:string): Statement; batch(statements:Statement[]):Promise<unknown> }
export interface Storage { DB: Database; MEDIA: MediaBucket }
export function sql(db:Database, text:string, ...args:unknown[]) {
  return args.length ? db.prepare(text).bind(...args) : db.prepare(text)
}
export function audit(db:Database, action:string, target:string) {
  return sql(db,'INSERT INTO audit VALUES(?,?,?)',Date.now(),action,target)
}
export function count(db:Database, name:string, n=1) {
  return sql(db,'INSERT INTO counters VALUES(?,?) ON CONFLICT(name) DO UPDATE SET count=count+excluded.count',name,n)
}
export const defaults = { enabled:true, uploads:true, maxSide:2048, maxBytes:192000, maxImages:4, bundleLimit:50,
  retentionDays:7, orphanHours:48, budget:4000000000, warn:75, stop:100, perMinute:2 }
export type Policy = typeof defaults
export async function policy(db:Database):Promise<Policy> {
  const row = await sql(db,'SELECT policy FROM settings WHERE id=1').first<{policy:string}>()
  return row ? JSON.parse(row.policy) : {...defaults}
}
export async function publicPolicy(db:Database) {
  const p = await policy(db)
  const {bytes} = (await sql(db,"SELECT count bytes FROM counters WHERE name='reserved'").first<{bytes:number}>())!
  return {...p, uploads:p.uploads && bytes < p.budget*p.stop/100}
}
export const pathFor = (id:string,slot:number) => `/media/${id}/${slot}.webp`
export const keyFor = (id:string,slot:number) => `posts/${id}/${slot}.webp`
export async function storeMedia({DB:db,MEDIA:bucket}:Storage, post:Post, p:Policy) {
  const id = crypto.randomUUID().replaceAll('-', '')
  const groups = [post.firstName,...post.bundle?.map(g=>g.name) ?? []]
  const names = post.partImages?.flatMap((src,i)=>src ? [groups[i]] : []) ?? []
  if (post.preview) names.unshift(post.bundle ? '独立封面' : post.name)
  const images:string[] = []
  let total = 0
  const manifest = mapFrames(post,(src,i)=>{ images.push(src); return pathFor(id,i) })
  const rows = images.map((src,slot)=>{
    const head = atob(src.slice(previewPrefix.length,previewPrefix.length+40))
    const bytes = (src.length-previewPrefix.length)*3/4 - (src.endsWith('==')?2:src.endsWith('=')?1:0)
    total += bytes
    const dimension = (i:number)=>head.charCodeAt(i)+256*head.charCodeAt(i+1)
    return {slot,bytes,width:dimension(26),height:dimension(28),groupName:names[slot] ?? post.name}
  })
  if (!total) throw new ClientError(400,'缺少返图')
  // Reserve capacity atomically before writing any shard. Failed uploads remain private.
  const reserve = await sql(db,`INSERT INTO publications(id,name,nickname,category,created,state,bytes)
    SELECT ?,?,?,?,?,'orphan',? WHERE (SELECT count FROM counters WHERE name='reserved')+? <= ?`,
    id,post.name,post.nickname,post.category,Date.now(),total,total,Math.floor(p.budget*p.stop/100)).run()
  if (!reserve.meta.changes) throw new ClientError(409,'图片空间不足，可改为纯文字投稿')
  await sql(db,`INSERT INTO frames(id,slot,bytes,width,height,groupName)
    SELECT ?,value->>'slot',value->>'bytes',value->>'width',value->>'height',value->>'groupName' FROM json_each(?)`,id,JSON.stringify(rows)).run()
  const objects=images.map((src,i)=>{
      const raw = atob(src.slice(previewPrefix.length))
      const data = new Uint8Array(raw.length)
      for (let j=0;j<raw.length;j++) data[j]=raw.charCodeAt(j)
      return {key:keyFor(id,i),data}
  })
  if (bucket.putMany) await bucket.putMany(objects)
  else for (const {key,data} of objects) await bucket.put(key,data)
  // Never auto-delete once GitHub could have accepted a request, even on timeout.
  const pending=await sql(db,"UPDATE publications SET state='pending' WHERE id=? AND state='orphan' AND locked=0",id).run()
  if (!pending.meta.changes) throw new ClientError(409,'图片上传状态已变化，已停止投稿')
  await count(db,'writes',images.length).run()
  return {manifest,id}
}
export async function attach(db:Database,id:string,number:number) {
  await db.batch([sql(db,"UPDATE publications SET number=?,state='active' WHERE id=? AND state='pending'",number,id),audit(db,'publish',`#${number}`)])
}
export async function readMedia({DB:db,MEDIA:bucket}:Storage,path:string,admin=false) {
  if (!mediaPath.test(path)) return
  const [,,id,file] = path.split('/')
  const slot = parseInt(file,10)
  const row = await sql(db,`SELECT 1 FROM publications p JOIN frames f USING(id) WHERE id=? AND slot=?
    ${admin ? '' : "AND p.state='active' AND f.discarded IS NULL AND f.missing=0"}`,id,slot).first()
  if (!row) return
  const object = await bucket.get(keyFor(id,slot))
  if (!object) { await sql(db,'UPDATE frames SET missing=1 WHERE id=? AND slot=?',id,slot).run(); return }
  return new Response(object.body,{headers:{'Content-Type':'image/webp','X-Content-Type-Options':'nosniff',
    'Access-Control-Allow-Origin':'*','Cache-Control':'private, no-store'}})
}
// Filter removed frames without shifting sparse bundle positions or losing the remaining cover.
export function filterFrames(post:Post, keep:(src:string)=>boolean) {
  const [first,...rest] = [post.preview,...post.extras ?? []].filter((s):s is string=>!!s && keep(s))
  if (first) post.preview=first
  else delete post.preview
  if (rest.length) post.extras=rest
  else delete post.extras
  if (post.partImages) {
    post.partImages=post.partImages.map(s=>s && keep(s) ? s : null)
    if (!post.partImages.some(Boolean)) delete post.partImages
  }
}
export async function projectFeed(db:Database,post:Entry) {
  const rows = (await sql(db,`SELECT p.id,p.state,f.slot FROM publications p LEFT JOIN frames f ON p.id=f.id AND f.discarded IS NULL AND f.missing=0 WHERE p.number=?`,post.number).all<{id:string,state:string,slot:number|null}>()).results
  if (!rows.length || rows[0].state!=='active') return false
  const live = new Set(rows.flatMap(r=>r.slot===null ? [] : [pathFor(r.id,r.slot)]))
  filterFrames(post,s=>!mediaPath.test(s)||live.has(s))
  return true
}
