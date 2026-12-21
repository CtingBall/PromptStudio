import { sql, type Database, type MediaBucket } from './media.ts'

type Shards = Partial<Record<`IMG${number}`,Database>>
// Preserve binding identity for the GitHub installation cache without retaining request I/O.
const adapted = new WeakMap<Shards,Shards>()
// Stable routing: a publication's consecutive slots spread across all nine DBs.
export function withImages<T extends Shards & { MEDIA?:MediaBucket }>(env:T):T {
  if (env.MEDIA) return env
  const cached=adapted.get(env)
  if (cached) return cached as T
  const dbs=Array.from({length:9},(_,i)=>env[`IMG${i}`])
  if (!dbs.some(Boolean)) return env
  if (dbs.some(db=>!db)) throw Error('Incomplete image database bindings')
  function shard(key:string) {
    const match=/^posts\/([a-f0-9]{32})\/(\d+)\.webp$/.exec(key)
    if (!match) throw Error('Invalid image key')
    return dbs[(parseInt(match[1].slice(0,8),16)+Number(match[2]))%9]!
  }
  function groups<T extends {key:string}>(items:T[]) {
    const result=new Map<Database,T[]>()
    for (const item of items) {
      const db=shard(item.key)
      if (!result.has(db)) result.set(db,[])
      result.get(db)!.push(item)
    }
    return result
  }
  const bucket:MediaBucket={
    async put(key,data){ await this.putMany!([{key,data}]) },
    async putMany(items) {
      for (const [db,rows] of groups(items)) {
        // One SQL statement per shard; cap payload even at 384 KB/frame.
        for(let i=0;i<rows.length;i+=4) {
          const chunk=rows.slice(i,i+4)
          await sql(db,`INSERT INTO images(key,data) VALUES ${chunk.map(()=>'(?,?)').join(',')}`,
            ...chunk.flatMap(r=>[r.key,r.data.buffer])).run()
        }
      }
    },
    async head(key){ return sql(shard(key),'SELECT 1 FROM images WHERE key=?',key).first() },
    async get(key){
      const row=await sql(shard(key),'SELECT data FROM images WHERE key=?',key).first<{data:number[]|ArrayBuffer}>()
      return row ? {body:new Response(new Uint8Array(row.data)).body!} : null
    },
    async delete(keys){
      for(const [db,rows] of groups(keys.map(key=>({key}))))
        await sql(db,'DELETE FROM images WHERE key IN (SELECT value FROM json_each(?))',JSON.stringify(rows.map(r=>r.key))).run()
    },
  }
  const result={...env,MEDIA:bucket}
  adapted.set(env,result)
  return result
}
