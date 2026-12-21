// Run with miniflare 5 and esbuild on NODE_PATH. No Cloudflare account or external requests.
const { Miniflare, Response, convertV4MiniflareOptions } = require('miniflare')
const { buildSync } = require('esbuild')
const { generateKeyPairSync } = require('node:crypto')
const { readFileSync } = require('node:fs')
const assert = require('node:assert/strict')
const path = require('node:path')
const root = path.resolve(__dirname, '../community')
const names = ['DB', ...Array.from({length:9},(_,i)=>`IMG${i}`)]
const script = buildSync({ stdin: { contents: `import worker from './worker.ts';
  const limit = async () => ({success:true});
  export default {fetch(req,env){
    if(!['/posts','/posts/preview','/posts/rich','/moderation','/reports'].includes(new URL(req.url).pathname)) return new Response(null,{status:404});
    return worker.fetch(req,{...env,READ_LIMIT:{limit},WRITE_LIMIT:{limit}})
  }}`,
  resolveDir:root }, bundle:true, format:'esm', write:false }).outputFiles[0].text
const token = 'local-only-'.repeat(4)
let issue
const mf = new Miniflare(convertV4MiniflareOptions({workers:[{name:'community',modules:true,script,compatibilityDate:'2025-05-01',d1Databases:names,
  bindings:{ADMIN_TOKEN:token,APP_ID:'123',INSTALLATION_ID:'321',REPO:'test/demo',BOT:'demo[bot]',
    APP_PRIVATE_KEY:generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs8'}).toString()},
  outboundService:async req=>{
    const url = new URL(req.url)
    assert.equal(url.host,'api.github.com')
    if(url.pathname.endsWith('/access_tokens')) return Response.json({token:'local',expires_at:new Date(Date.now()+3600000).toISOString()})
    assert.match(url.pathname,/^\/repos\/test\/demo\/issues(\/4)?$/)
    if(req.method==='POST') {
      const data=await req.json()
      issue={...data,labels:data.labels.map(name=>({name})),number:4,user:{type:'Bot',login:'demo[bot]'},
        repository_url:'https://api.github.com/repos/test/demo',state:'open',created_at:new Date().toISOString()}
    } else if(req.method==='PATCH') Object.assign(issue,await req.json())
    return Response.json(issue)
  }}]}))
async function run(){
  const dbs=await Promise.all(names.map(name=>mf.getD1Database(name)))
  for(const [i,db] of dbs.entries()) {
    const schema=readFileSync(path.join(root,i?'images.sql':'schema.sql'),'utf8')
    const statements=schema.replace(/--[^\n]*/g,'').match(/CREATE TRIGGER[^]*?END;|[^;\s][^;]*;/g)
    await db.batch(statements.map(s=>db.prepare(s)))
  }
  const send=(route,data)=>mf.dispatchFetch('https://test.invalid'+route,{method:data?'POST':'GET',
    headers:{'content-type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(data)})
  const frame=process.argv[2]?readFileSync(process.argv[2]):Buffer.alloc(192000,17)
  if(!process.argv[2]) {
    Buffer.from('UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoCAAIAAUAmJaACdLoB+AADsAD+8ut//NgVzXPv9//S4P0uD9Lg/9KQAAA=','base64').copy(frame)
    frame.writeUInt32LE(frame.length-8,4);frame.writeUInt32LE(frame.length-20,16)
  }
  const img='data:image/webp;base64,'+frame.toString('base64')
  const group={name:'garden',tags:[{en:'rose',weight:1}],negative:''}
  assert.equal((await send('/posts/media')).status,404)
  assert.equal((await (await send('/posts?op=media')).json()).transport,1)
  const result=await send('/posts?op=media',{mediaPost:{...group,nickname:'guest',category:'SAFE',firstName:'one',bundle:Array(49).fill(group),preview:img,partImages:Array(50).fill(img)}})
  assert.equal(result.status,201,await result.text())
  const usage=()=>Promise.all(dbs.slice(1).map(db=>db.prepare('SELECT bytes FROM usage').first('bytes')))
  const sizes=await usage()
  assert.equal(sizes.reduce((a,b)=>a+b),51*frame.length)
  assert.ok(sizes.every(n=>n>=5*frame.length))
  const storage='/moderation?op=storage'
  const image=src=>'/posts?op=image&src='+encodeURIComponent(src)
  const {items,stats}=await (await send(storage)).json()
  assert.equal(stats.liveBytes,51*frame.length)
  assert.equal(items[0].images.length,51)
  for(const {path} of items[0].images) assert.deepEqual(Buffer.from(await (await send(image(path))).arrayBuffer()),frame)
  await dbs[0].prepare('UPDATE publications SET bytes=3000000000').run()
  const cleaned=await send(storage,{storage:{action:'maintain'}})
  assert.equal(cleaned.status,200,await cleaned.text())
  assert.equal(issue.state,'closed')
  assert.ok((await usage()).every(n=>n===0))
  assert.equal((await send(image(items[0].images[0].path))).status,404)
  assert.equal((await (await send(storage)).json()).stats.liveBytes,0)
  console.log(`workerd: legacy gateway, 51 x ${frame.length} bytes, nine shards, byte-for-byte reads and purge OK`)
}
run().finally(()=>mf.dispose()).catch(e=>{console.error(e); process.exitCode=1})
