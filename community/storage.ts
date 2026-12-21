import { github, type AppConfig } from './auth.ts'
import { ClientError, lookup, moderate, prefix, suffix } from './moderation.ts'
import { audit, defaults, filterFrames, keyFor, pathFor, policy, sql, type Database, type Policy, type Storage } from './media.ts'
import { mapFrames } from './protocol.ts'

type Service = AppConfig & Storage
type Publication = {id:string,number:number|null,state:string,created:number,discarded:number|null,name:string,nickname:string,category:string}
type Frame = {id:string,slot:number,bytes:number,discarded:number|null,missing:number}
const invalid=()=>new ClientError(400,'请检查管理操作、策略参数和确认状态')
const conflict=()=>new ClientError(409,'状态已变化或操作尚未完成，请刷新后核对')
const hour=3600000
const recycleAt=3_000_000_000
const liveBytes=`SELECT count FROM counters WHERE name='attached'`

function validate(input:unknown) {
  const p=input as Policy
  const ranges={maxSide:[128,4096],maxBytes:[10000,384000],maxImages:[1,4],bundleLimit:[2,50],
    retentionDays:[1,365],orphanHours:[1,720],budget:[1000000,4000000000],warn:[1,99],stop:[2,100],perMinute:[1,20]}
  if (!p || typeof p.enabled!=='boolean' || typeof p.uploads!=='boolean' || p.warn>=p.stop ||
      Object.keys(p).some(k=>!Object.hasOwn(defaults,k))) throw invalid()
  for (const key of Object.keys(ranges) as (keyof typeof ranges)[]) {
    const [min,max]=ranges[key]
    if (!Number.isSafeInteger(p[key]) || p[key]<min || p[key]>max) throw invalid()
  }
  return p
}
export async function allowPublish(db:Database,key:string,p:Policy) {
  if (!p.enabled) throw new ClientError(403,'社区已暂停投稿')
  const minute=Math.floor(Date.now()/60000)
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(`${minute}:${key}`))
  const client=Array.from(new Uint8Array(digest)).join('.')
  const row=await sql(db,`INSERT INTO throttle VALUES(?,?,1) ON CONFLICT(client) DO UPDATE SET count=count+1 RETURNING count`,client,minute).first<{count:number}>()
  if (!row || row.count>p.perMinute) throw new ClientError(429,'投稿过于频繁，请稍后再试')
}
export async function dashboard(db:Database,params:URLSearchParams) {
  const page=Number(params.get('page')??1), state=params.get('state')||'all'
  const conditions:string[]=[], args:unknown[]=[]
  if (!Number.isInteger(page)||page<1||page>1000000) throw invalid()
  if (state==='missing') conditions.push('EXISTS(SELECT 1 FROM frames f WHERE f.id=p.id AND missing=1)')
  else if (state==='trash') conditions.push("(state='trash' OR EXISTS(SELECT 1 FROM frames f WHERE f.id=p.id AND discarded IS NOT NULL))")
  else if (state!=='all') { conditions.push('state=?');args.push(state) }
  const q=params.get('q')?.trim(),category=params.get('category')
  if (q) { conditions.push("(instr(lower(name||' '||nickname),lower(?)) OR CAST(number AS TEXT)=?)");args.push(q,q.replace(/^#/,'')) }
  if (category && category!=='ALL') { conditions.push('category=?');args.push(category) }
  for (const key of ['from','to']) {
    const value=params.get(key)
    if (!value) continue
    const date=Date.parse(value+'T00:00:00Z')
    if (!Number.isFinite(date)) throw invalid()
    conditions.push(key==='from'?'created>=?':'created<?'); args.push(date+(key==='to'?24*hour:0))
  }
  const list=(await sql(db,`SELECT id,number,name,nickname,category,state,created,discarded FROM publications p
    ${conditions.length?'WHERE '+conditions.join(' AND '):''} ORDER BY created DESC,id LIMIT 13 OFFSET ?`,...args,(page-1)*12).all<Publication>()).results
  const rows=list.slice(0,12)
  const frames=(await sql(db,'SELECT * FROM frames WHERE id IN (SELECT value FROM json_each(?)) ORDER BY slot',JSON.stringify(rows.map(r=>r.id))).all<Frame>()).results
  const items=rows.map(r=>({...r,images:frames.filter(f=>f.id===r.id).map(f=>({...f,path:pathFor(f.id,f.slot),state:f.discarded?'trash':f.missing?'missing':'active'}))}))
  const stats=await sql(db,`SELECT (${liveBytes}) liveBytes,(SELECT coalesce(sum(bytes),0) FROM publications) bytes,count(*) images,
    coalesce(sum(CASE WHEN p.state='trash' OR f.discarded IS NOT NULL THEN f.bytes ELSE 0 END),0) trashBytes,
    coalesce(sum(p.state='orphan'),0) orphans,coalesce(sum(missing),0) missing,coalesce(sum(created>=?),0) today,
    coalesce((SELECT count FROM counters WHERE name='writes'),0) writes
    FROM frames f JOIN publications p USING(id)`,Math.floor(Date.now()/(24*hour))*24*hour).first()
  const logs=(await sql(db,'SELECT * FROM audit ORDER BY at DESC,rowid DESC LIMIT 100').all()).results
  return {stats,policy:await policy(db),logs,items,more:list.length>12}
}

// Serialize mutations per publication. The lease expires if the Worker is interrupted.
async function locked(env:Service,id:string,fn:(p:Publication)=>Promise<void>) {
  const now=Date.now(), lease=now+10*60000
  const p=await sql(env.DB,'UPDATE publications SET locked=? WHERE id=? AND locked<? RETURNING *',lease,id,now).first<Publication>()
  if (!p) throw conflict()
  try { await fn(p) } finally { await sql(env.DB,'UPDATE publications SET locked=0 WHERE id=? AND locked=?',id,lease).run() }
}
async function visibility(env:Service,p:Publication,show:boolean,expected?:string) {
  if (!p.number || !['active','hidden'].includes(p.state)) throw conflict()
  const item=await lookup(env,p.number)
  if (!item || (!item.visible&&!item.hidden)) throw conflict()
  const action=show?'restore':item.reported?'hide':'unlist'
  if (expected && expected!==action) throw conflict()
  // Fail closed across services: revoke before hiding, reopen only after GitHub confirms.
  if (!show) await sql(env.DB,"UPDATE publications SET state='hidden' WHERE id=?",p.id).run()
  if (item.visible!==show) await moderate(env,{number:p.number,action},false)
  await env.DB.batch([sql(env.DB,'UPDATE publications SET state=? WHERE id=?',show?'active':'hidden',p.id),audit(env.DB,action,`#${p.number}`)])
}
export async function review(env:Service,data:unknown) {
  const {number,action}=(data??{}) as {number:number,action:string}
  if (!Number.isSafeInteger(number)||!['hide','unlist','restore','dismiss'].includes(action)) throw invalid()
  const p=await sql(env.DB,'SELECT id FROM publications WHERE number=?',number).first<Publication>()
  if (p && action!=='dismiss') await locked(env,p.id,r=>visibility(env,r,action==='restore',action))
  else { await moderate(env,data,false); await audit(env.DB,action,`#${number}`).run() }
  return {ok:true}
}
async function purge(env:Service,p:Publication,frame?:Frame) {
  const db=env.DB, number=p.number
  if (frame ? !frame.discarded : !['trash','orphan','purging'].includes(p.state)) throw conflict()
  if (number) {
    const path=`/repos/${env.REPO}/issues/${number}`
    const item=await lookup(env,number)
    if (!frame) {
      const marker=`[已删除] ${p.id}`
      if (item?.hidden || (item?.visible && p.state==='purging')) {
        if (p.state==='purging') {
          const paths:string[]=[]
          mapFrames(item.post,src=>{paths.push(src);return src})
          if (!paths.length || paths.some(s=>!s.startsWith(`/media/${p.id}/`))) throw conflict()
        }
        const result=await github(env,path,{body:marker,title:'[已删除]',state:'closed'},'PATCH')
        if (result.body!==marker || result.state!=='closed') throw conflict()
      } else if (item || (await github(env,path)).body!==marker) throw conflict()
    } else {
      if (!item) throw conflict()
      const {number:_,created:__,...post}=item.post
      filterFrames(post,s=>s!==pathFor(p.id,frame.slot))
      const body=prefix+JSON.stringify(post)+suffix
      if ((await github(env,path,{body},'PATCH')).body!==body) throw conflict()
    }
  }
  const slots=frame?[frame]:(await sql(db,'SELECT slot FROM frames WHERE id=?',p.id).all<Frame>()).results
  if (slots.length) await env.MEDIA.delete(slots.map(f=>keyFor(p.id,f.slot)))
  const changes=frame?[sql(db,'DELETE FROM frames WHERE id=? AND slot=?',p.id,frame.slot),sql(db,'UPDATE publications SET bytes=bytes-? WHERE id=?',frame.bytes,p.id)]:[sql(db,'DELETE FROM publications WHERE id=?',p.id)]
  await db.batch([...changes,audit(db,p.state==='purging'?'auto_purge':'purge',`${number?'#'+number:p.id}${frame?'/'+frame.slot:''}`)])
}
type Target={id:string,slot?:number}
async function mutate(env:Service,action:string,{id,slot}:Target,cutoff?:number) {
  const db=env.DB
  await locked(env,id,async p=>{
    if (p.state==='purging' || p.state==='pending' || (p.state==='orphan' && !cutoff)) throw conflict()
    const f=slot===undefined?undefined:await sql(db,'SELECT * FROM frames WHERE id=? AND slot=?',id,slot).first<Frame>()
    if (slot!==undefined && (!f || !p.number || p.state==='trash')) throw conflict()
    if (action==='purge') {
      const since=f?f.discarded:p.state==='orphan'?p.created:p.discarded
      if (!since || (cutoff && since>cutoff)) throw conflict()
      return purge(env,p,f??undefined)
    }
    if (!p.number) throw conflict()
    if (action==='hide'||action==='show') {
      if (f) throw invalid()
      return visibility(env,p,action==='show')
    }
    const trash=action==='trash'
    if (trash===!!(f?f.discarded:p.discarded)) throw conflict()
    if (!f && trash) await visibility(env,p,false)
    const when=trash?Date.now():null
    await db.batch([f?sql(db,'UPDATE frames SET discarded=? WHERE id=? AND slot=?',when,id,f.slot):
      sql(db,'UPDATE publications SET state=?,discarded=? WHERE id=?',trash?'trash':'hidden',when,id),audit(db,action,`#${p.number}${f?'/'+f.slot:''}`)])
  })
}
async function recycleOldest(env:Service) {
  const db=env.DB
  const oldest=()=>sql(db,`SELECT coalesce(
    (SELECT id FROM publications WHERE state='purging' ORDER BY created,number LIMIT 1),
    CASE WHEN (${liveBytes})>=? THEN (SELECT id FROM publications WHERE state='active'
      AND number IS NOT NULL AND bytes>0 ORDER BY created,number LIMIT 1) END) id`,recycleAt).first<Target>()
  // Two full 9-shard deletes must fit within the free invocation budget.
  for (let i=0;i<2;i++) {
    const row=await oldest()
    if (!row?.id) return i>0
    try {
      await locked(env,row.id,async post=>{
        if (!['active','purging'].includes(post.state) || (await oldest())?.id!==post.id) throw conflict()
        if (post.state==='active') await sql(db,"UPDATE publications SET state='purging' WHERE id=?",post.id).run()
        await purge(env,{...post,state:'purging'})
      })
    } catch { await audit(db,'cleanup_failed',row.id).run(); return i===0?'failed':'partial' }
  }
  return true
}
export async function maintain(env:Service) {
  const db=env.DB, p=await policy(db), now=Date.now(), cutoff=now-p.retentionDays*24*hour, stale=now-p.orphanHours*hour
  await sql(db,'DELETE FROM throttle WHERE minute<?',Math.floor(now/60000)-1).run()
  const recycled=await recycleOldest(env)
  if (recycled===true) return true
  if (recycled==='partial') return false
  // A blocked GitHub edit must not starve expired orphans. Skip the frame scan
  // on failure to leave enough subrequests for one complete nine-shard delete.
  const due=(await sql(db,`SELECT id,NULL slot,state FROM publications WHERE (state='trash' AND discarded<=?) OR (state='orphan' AND created<=?)
    UNION ALL SELECT id,slot,state FROM frames JOIN publications USING(id) WHERE frames.discarded<=? AND state IN ('active','hidden') LIMIT 1`,cutoff,stale,cutoff).all<Target & {state:string}>()).results
  for (const row of due) {
    try { await mutate(env,'purge',{id:row.id,slot:row.slot??undefined},row.state==='orphan'?stale:cutoff) }
    catch { await audit(db,'cleanup_failed',row.id).run(); return false }
  }
  if (recycled==='failed') return false
  const frames=(await sql(db,`SELECT id,slot FROM frames JOIN publications USING(id) WHERE state IN ('active','hidden') ORDER BY checked LIMIT 6`).all<Frame>()).results
  for (const f of frames) {
    const head=await env.MEDIA.head(keyFor(f.id,f.slot))
    await sql(db,'UPDATE frames SET checked=?,missing=? WHERE id=? AND slot=?',now,head?0:1,f.id,f.slot).run()
  }
  await audit(db,'maintain',`检查 ${frames.length} 张`).run()
  return true
}
export async function manage(env:Service,input:unknown) {
  const {action,targets,confirm,policy:next}=(input??{}) as {action:string,targets:Target[],confirm:boolean,policy:Policy}
  if (action==='attach') {
    const {id,number} = input as {id:string,number:number}
    if (confirm!==true || typeof id!=='string' || !/^[a-f0-9]{32}$/.test(id) || !Number.isSafeInteger(number) || number<1) throw invalid()
    await locked(env,id,async p=>{
      if (p.state!=='pending' || p.number) throw conflict()
      const item=await lookup(env,number)
      if (!item || (!item.visible&&!item.hidden) || item.post.name!==p.name || item.post.nickname!==p.nickname || item.post.category!==p.category) throw conflict()
      const frames=(await sql(env.DB,'SELECT slot FROM frames WHERE id=? ORDER BY slot',id).all<Frame>()).results
      const paths:string[]=[]
      mapFrames(item.post,src=>{ paths.push(src); return src })
      if (!paths.length || frames.length!==paths.length || frames.some((f,i)=>paths[i]!==pathFor(id,f.slot))) throw conflict()
      await env.DB.batch([sql(env.DB,"UPDATE publications SET state=?,number=? WHERE id=? AND state='pending'",item.visible?'active':'hidden',number,id),audit(env.DB,'attach',`#${number}`)])
    })
  } else if (action==='policy') {
    await env.DB.batch([sql(env.DB,'INSERT OR REPLACE INTO settings VALUES(1,?)',JSON.stringify(validate(next))),audit(env.DB,'policy',JSON.stringify(next))])
  } else if (action==='maintain') {
    if (!await maintain(env)) throw new ClientError(409,'维护未完成，请查看清理失败日志，核对后重试')
  }
  else {
    if (!['hide','show','trash','restore','purge'].includes(action)||confirm!==true||!Array.isArray(targets)||!targets.length||targets.length>2||
      targets.some(t=>!t||typeof t.id!=='string'||!/^[a-f0-9]{32}$/.test(t.id)||(t.slot!==undefined&&(!Number.isInteger(t.slot)||t.slot<0||t.slot>50)))) throw invalid()
    for (const target of targets) await mutate(env,action,target)
  }
  return {ok:true}
}
