import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import worker from '../community/worker.ts'
import gateway from '../community/gateway/public/_worker.js'
import { fixture } from './storageFixture.ts'
import { withImages } from '../community/d1Images.ts'
import { defaults, storeMedia } from '../community/media.ts'
import { mediaPost, previewPrefix } from '../community/protocol.ts'
import { mediaUrl, officialCommunity, sendPost, storageRequest } from '../src/lib/community.ts'

const allow = { limit: async () => ({ success: true }) }
const deny = { limit: async () => ({ success: false }) }
const config = {
  APP_ID: '123', INSTALLATION_ID: '321', REPO: 'test/demo', BOT: 'demo[bot]', ADMIN_TOKEN: 'mock-admin-'.repeat(4),
  APP_PRIVATE_KEY: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
  READ_LIMIT: allow, WRITE_LIMIT: allow,
}
const group = { name: 'garden', tags: [{ en: 'rose', weight: 1 }], negative: '' }
const post = { ...group, nickname: 'guest', category: 'SAFE' }
const repo = 'https://api.github.com/repos/test/demo'
const issue = {
  user: { login: config.BOT, type: 'Bot' }, repository_url: repo, number: 4, state: 'open', created_at: '2026-01-01T00:00:00Z',
  labels: ['prompt-studio', 'SAFE', 'unrelated'].map(name => ({ name })), body: '```json\n' + JSON.stringify(post) + '\n```',
}
function call(path: string, data?: unknown, token?: string, env = config): Promise<Response> {
  const headers = new Headers({ 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.4' })
  if (token) headers.set('Authorization', `Bearer ${token}`)
  const req = new Request('https://gateway.example' + path, {
    method: data === undefined ? 'GET' : 'POST', headers, body: JSON.stringify(data),
  })
  return gateway.fetch(req, { COMMUNITY: { fetch: (request: Request) => worker.fetch(request, env) } })
}
const review = (data: unknown) => call('/moderation', data, config.ADMIN_TOKEN)
const lookup = async () => (await call('/moderation?number=4', undefined, config.ADMIN_TOKEN)).json()
const unlist = { number: 4, action: 'unlist' }
const list = async (status = 'reported') => (await call(`/moderation?status=${status}`, undefined, config.ADMIN_TOKEN)).json()
const report = { number: 4, reason: 'spam' }
const img=previewPrefix+'UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoCAAIAAUAmJaACdLoB+AADsAD+8ut//NgVzXPv9//S4P0uD9Lg/9KQAAA='
test('official client and legacy gateway: media, private reads, filtering, wrapped mutations and rollback',async t=>{
  const env={...config,...fixture()}
  t.after(()=>env.sqlite.close())
  const storage=storageRequest(officialCommunity,'/storage?state=active&q=garden')
  assert.equal((await call(storage.path,undefined,undefined,env)).status,401)
  assert.equal((await call('/posts?op=storage',undefined,undefined,env)).status,400)
  assert.equal((await call('/posts?op=image&op=media',undefined,undefined,env)).status,400)
  const raw={...post,preview:img}
  assert.equal((await call('/posts?op=media',raw,undefined,env)).status,400)
  assert.equal((await call('/storage',{storage:{action:'maintain'}},config.ADMIN_TOKEN,env)).status,400)
  let row=structuredClone(issue)
  const remote=github(t,(_,method,data)=>{
    if(method==='POST') row={...row,body:data.body}
    return Response.json(row)
  })
  const fetchGithub=globalThis.fetch
  let writes=0,rollback=false
  t.mock.method(globalThis,'fetch',async (url:string,init:RequestInit)=>{
    if(!url.startsWith(officialCommunity)) return fetchGithub(url,init)
    assert.equal(url,officialCommunity+'/posts?op=media')
    if(init.method==='POST') {
      writes++
      const body=JSON.parse(String(init.body))
      assert.deepEqual(Object.keys(body),['mediaPost'])
      if(rollback) return call('/posts',body)
      return call('/posts?op=media',body,undefined,env)
    }
    return call('/posts?op=media',undefined,undefined,env)
  })
  assert.equal(await sendPost(officialCommunity,raw,true),4)
  const admin=(route:{path:string;body?:object})=>call(route.path,route.body,config.ADMIN_TOKEN,env)
  const {items}=await (await admin(storage)).json()
  assert.equal(items.length,1)
  const {id,images}=items[0]
  const path=mediaUrl(officialCommunity,images[0].path)!.slice(officialCommunity.length)
  assert.equal((await call(path,undefined,undefined,env)).status,200)
  const action=storageRequest(officialCommunity,'/storage',{action:'trash',targets:[{id,slot:0}],confirm:true})
  assert.equal((await admin(action)).status,200)
  assert.equal((await call(path,undefined,undefined,env)).status,404)
  const privateRoute=storageRequest(officialCommunity,`/storage/image?id=${id}&slot=0`)
  assert.equal((await call(privateRoute.path,undefined,undefined,env)).status,401)
  assert.equal((await admin(privateRoute)).status,200)
  rollback=true
  const before=remote.mock.callCount()
  await assert.rejects(sendPost(officialCommunity,raw,true))
  assert.equal(remote.mock.callCount(),before)
  assert.equal(writes,2)
})
test('D1 lifecycle: moderation, protected images, trash, restore, per-frame and scheduled permanent removal',async t=>{
  const env={...config,...fixture()}
  t.after(()=>env.sqlite.close())
  let row=structuredClone(issue)
  github(t,(_,method,data)=>{
    if (method==='POST') row.body=data.body
    if (method==='PATCH') row={...row,...data,labels:data.labels?.map((name:string)=>({name}))??row.labels}
    return Response.json(row)
  })
  const api=(path:string,data?:unknown)=>call(path,data,config.ADMIN_TOKEN,env)
  assert.equal((await call('/storage',undefined,undefined,env)).status,401)
  assert.equal((await api('/posts/media',{...post,preview:img,extras:[img]})).status,201)
  const dashboard=await (await api('/storage?q=garden&state=active')).json()
  assert.equal(dashboard.stats.images,2)
  const {id,images}=dashboard.items[0]
  assert.equal((await api('/storage',{action:'trash',targets:[{id},{id},{id}],confirm:true})).status,400)
  assert.equal(dashboard.stats.liveBytes,136)
  const task=(action:string,slot?:number)=>api('/storage',{action,targets:[{id,slot}],confirm:true})
  const photo=()=>api(images[0].path)
  const writes=()=>env.sqlite.prepare('SELECT total_changes() AS n').get()!.n
  const before=writes()
  assert.equal((await photo()).status,200)
  assert.equal(writes(),before)
  assert.equal((await api('/moderation',unlist)).status,200)
  assert.equal((await photo()).status,404)
  const privateUrl=`/storage/image?id=${id}&slot=0`
  assert.equal((await call(privateUrl,undefined,undefined,env)).status,401)
  assert.equal((await api(privateUrl)).status,200)
  assert.equal((await api('/moderation',restore)).status,200)
  assert.equal((await task('purge',0)).status,409)
  assert.equal((await task('trash',0)).status,200)
  assert.equal((await photo()).status,404)
  assert.equal((await api(images[1].path)).status,200)
  assert.equal((await task('restore',0)).status,200)
  assert.equal((await photo()).status,200)
  await task('trash',0)
  assert.equal((await task('purge',0)).status,200)
  assert.equal(env.files.size,1)
  assert.equal((await (await api('/storage')).json()).stats.liveBytes,68)
  assert.ok(!row.body.includes(images[0].path)&&row.body.includes(images[1].path))
  assert.equal((await task('trash')).status,200)
  assert.equal((await api('/moderation',restore)).status,409)
  assert.equal((await task('restore')).status,200)
  assert.equal(row.state,'closed')
  assert.equal((await task('show')).status,200)
  assert.equal(row.state,'open')
  await task('trash')
  await worker.scheduled({},env)
  assert.equal(env.files.size,1)
  env.sqlite.exec('UPDATE publications SET discarded=1')
  await worker.scheduled({},env)
  assert.equal(env.files.size,0)
  assert.match(row.body,/已删除/)
  assert.equal((await (await api('/storage')).json()).stats.bytes,0)
})
test('3 GB removes whole sparse bundle then single, retries interrupted shard deletion, preserves newer posts',async t=>{
  const index=fixture(),db=index.sqlite, shards=Array.from({length:9},()=>fixture('images.sql'))
  t.after(()=>[index,...shards].forEach(f=>f.sqlite.close()))
  const env=withImages({...config,DB:index.DB,MEDIA:undefined,...Object.fromEntries(shards.map((s,i)=>['IMG'+i,s.DB]))})
  const closed:number[]=[], bodies=new Map<number,string>()
  github(t,(url,method,data)=>{
    const number=Number(url.pathname.split('/').pop())
    if(method==='PATCH') {closed.push(number); bodies.set(number,data.body)}
    return Response.json({...issue,number,body:bodies.get(number),...data})
  })
  const urls:string[]=[]
  for(const n of [6,4,5]) {
    const input=n===4?{...post,firstName:'first',bundle:[group,group],preview:img,partImages:[img,null,img]}:{...post,preview:img,extras:[img]}
    const {manifest,id}=await storeMedia(env,mediaPost(input),defaults)
    bodies.set(n,'```json\n'+JSON.stringify(manifest)+'\n```')
    db.prepare("UPDATE publications SET state='active',number=?,created=? WHERE id=?").run(n,n,id)
    urls.push(manifest.preview!)
  }
  const size=()=>shards.reduce((s,f)=>s+Number(f.sqlite.prepare('SELECT bytes FROM usage').get()!.bytes),0)
  const bytes=size()/7
  assert.equal(bytes,68)
  assert.equal((await call(urls[0],undefined,undefined,env)).status,200)
  const run=()=>worker.scheduled({},env)
  db.exec('UPDATE publications SET bytes=3000000000-1-(SELECT sum(bytes) FROM publications WHERE number!=6) WHERE number=6')
  await run(); assert.deepEqual(closed,[])
  db.exec('UPDATE publications SET bytes=bytes+1 WHERE number=6')
  const broken={...env,MEDIA:{...env.MEDIA,async delete(){throw Error('interruption')}}}
  assert.equal((await call('/storage',{action:'maintain'},config.ADMIN_TOKEN,broken)).status,409)
  assert.equal((await call(urls[1],undefined,undefined,env)).status,404)
  assert.equal(db.prepare("SELECT count FROM counters WHERE name='attached'").get()!.count,3000000000)
  assert.deepEqual(closed,[4]); assert.equal(size(),7*bytes)
  await run(); await run(); assert.deepEqual(closed,[4]); assert.equal(size(),4*bytes)
  db.exec('UPDATE publications SET bytes=bytes+204 WHERE number=6')
  await run(); assert.deepEqual(closed,[4,5]); assert.equal(size(),2*bytes)
  for(const [i,url] of urls.entries()) assert.equal((await call(url,undefined,undefined,env)).status,i===0?200:404)
  const {logs}=await (await call('/storage',undefined,config.ADMIN_TOKEN,env)).json()
  assert.equal(logs.filter((l:any)=>l.action==='auto_purge').length,2)
})
test('policy cannot be bypassed by inline upload; missing and abandoned uploads are distinct from ambiguous writes',async t=>{
  const env={...config,...fixture()}
  t.after(()=>env.sqlite.close())
  const api=(path:string,data?:unknown)=>call(path,data,config.ADMIN_TOKEN,env)
  const save=(patch:object)=>api('/storage',{action:'policy',policy:{...defaults,...patch}})
  assert.equal((await save({warn:98,stop:98})).status,400)
  assert.equal((await save({budget:4000000001})).status,400)
  assert.equal((await save({uploads:false})).status,200)
  assert.equal((await api('/posts/preview',{...post,preview:img})).status,403)
  assert.equal((await api('/posts/media',{...post,preview:img})).status,403)
  assert.equal((await api('/posts',post)).status,429)
  const clean=mediaPost({...post,preview:img})
  const pending=await storeMedia(env,clean,defaults)
  await assert.rejects(storeMedia({...env,MEDIA:{...env.MEDIA,async put(){throw Error('interrupted')}}},clean,defaults))
  env.sqlite.exec('UPDATE publications SET created=1')
  await worker.scheduled({},env)
  const data=await (await api('/storage')).json()
  assert.equal(data.items.length,1)
  assert.equal(data.items[0].state,'pending')
  assert.equal(data.items[0].id,pending.id)
  let body=issue.body
  github(t,()=>Response.json({...issue,body}))
  const link=()=>api('/storage',{action:'attach',id:pending.id,number:4,confirm:true})
  assert.equal((await link()).status,409)
  body='```json\n'+JSON.stringify(pending.manifest)+'\n```'
  assert.equal((await link()).status,200)
  assert.equal((await link()).status,409)
  env.files.clear()
  await worker.scheduled({},env)
  assert.equal((await (await api('/storage?state=missing')).json()).stats.missing,1)
})
const hide = { number: 4, action: 'hide' }, restore = { number: 4, action: 'restore' }
function github(t: TestContext, handle: (url: URL, method: string, body: any) => Response) {
  return t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === 'https://api.github.com/app/installations/321/access_tokens') {
      return Response.json({ token: 'mock-app', expires_at: new Date(Date.now() + 3600000).toISOString() })
    }
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer mock-app')
    assert.doesNotMatch(JSON.stringify(init), /mock-admin|192\.0\.2\.4|reporter/)
    assert.ok(url.startsWith(repo + '/issues'))
    return handle(new URL(url), init.method!, init.body && JSON.parse(String(init.body)))
  })
}

test('review and report validation, CORS, limits and auth fail before any GitHub exchange', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.error())
  const cors = await worker.fetch(new Request('https://worker.example/moderation', { method: 'OPTIONS' }), config)
  assert.match(cors.headers.get('Access-Control-Allow-Headers')!, /Authorization/)
  assert.equal((await call('/moderation')).status, 401)
  assert.equal((await call('/moderation?number=4')).status, 401)
  assert.equal((await call('/moderation?status=visible')).status, 401)
  assert.equal((await call('/moderation', unlist)).status, 401)
  assert.equal((await call('/moderation', hide, 'wrong')).status, 401)
  assert.equal((await call('/moderation', hide, 'weak', { ...config, ADMIN_TOKEN: 'weak' })).status, 503)
  assert.equal((await call('/moderation', undefined, config.ADMIN_TOKEN, { ...config, READ_LIMIT: deny })).status, 429)
  assert.equal((await call('/reports', report, undefined, { ...config, WRITE_LIMIT: deny })).status, 429)
  assert.equal((await call('/reports')).status, 405)
  for (const patch of [{ number: -1 }, { number: '4' }, { number: 2.5 }, { reason: 'free text' }, { reason: ['spam'] }]) {
    assert.equal((await call('/reports', { ...report, ...patch })).status, 400)
  }
  assert.equal((await call('/reports', 'a'.repeat(1024))).status, 413)
  assert.equal((await review({ number: 4, action: 'delete' })).status, 400)
  for (const query of ['status=other', 'page=101', 'number=', 'number=0', 'number=-1', 'number=1.2',
    'number=4e2', 'number=9007199254740992', 'number=4&number=5']) {
    assert.equal((await call(`/moderation?${query}`, undefined, config.ADMIN_TOKEN)).status, 400)
  }
  assert.equal(mock.mock.callCount(), 0)
})

test('no labels or PATCH on PRs, foreign issues, malformed posts or mismatched IDs', async t => {
  let current: unknown
  github(t, (url, method) => {
    assert.equal(url.href, repo + '/issues/4')
    assert.equal(method, 'GET')
    return current ? Response.json(current) : new Response('private', { status: 404 })
  })
  assert.equal((await call('/reports', report)).status, 404)
  assert.deepEqual(await lookup(), { items: [], more: false })
  for (const patch of [{ user: { ...issue.user, type: 'User' } }, { user: { ...issue.user, login: 'other[bot]' } },
    { repository_url: repo + 'x' }, { pull_request: {} }, { body: 'bad' }, { number: 7 }, { labels: [] },
    { body: issue.body.replace('SAFE', 'NSFW') }]) {
    current = { ...issue, ...patch }
    assert.equal((await call('/reports', report)).status, 404)
    assert.equal((await review(hide)).status, 404)
    assert.equal((await review(unlist)).status, 404)
    assert.deepEqual(await lookup(), { items: [], more: false })
  }
  current = { ...issue, state: 'closed' }
  assert.deepEqual(await lookup(), { items: [], more: false })
  assert.equal((await review(unlist)).status, 409)
  assert.equal((await review(restore)).status, 409)
})

test('visible queue includes reports; exact lookup follows unlist and restore through the gateway', async t => {
  let row = structuredClone(issue)
  const flagged = { ...issue, number: 5, labels: [...issue.labels, { name: 'ps-reported' }, { name: 'ps-report-spam' }] }
  github(t, (url, method, body) => {
    if (url.search) {
      assert.equal(method, 'GET')
      const params = url.searchParams
      assert.equal(params.get('creator'), config.BOT)
      assert.equal(params.get('state'), 'open')
      assert.equal(params.get('labels'), 'prompt-studio')
      assert.equal(params.get('page'), '2')
      return Response.json([row, flagged, { ...issue, state: 'closed' }, { ...issue, pull_request: {} },
        ...Array(6).fill({ ...issue, labels: [...issue.labels, { name: 'ps-hidden' }] })])
    }
    assert.equal(url.href, repo + '/issues/4')
    if (method === 'GET') return Response.json(row)
    assert.equal(method, 'PATCH')
    row = { ...row, ...body, labels: body.labels.map((name: string) => ({ name })) }
    return Response.json(row)
  })
  const page = await list('visible&page=2')
  assert.equal(page.more, true)
  assert.deepEqual(page.items.map(({ number, hidden, reported, reasons }) => [number, hidden, reported, reasons]),
    [[4, false, false, []], [5, false, true, ['spam']]])
  assert.deepEqual(await lookup(), { items: [page.items[0]], more: false })
  assert.equal((await review(unlist)).status, 200)
  assert.deepEqual(row, { ...issue, state: 'closed', labels: [...issue.labels, { name: 'ps-hidden' }] })
  assert.deepEqual(await lookup(), { items: [{ ...page.items[0], hidden: true }], more: false })
  assert.equal((await review(unlist)).status, 409)
  assert.equal((await review(restore)).status, 200)
  assert.deepEqual(row, issue)
})

test('anonymous reports merge as labels, dismiss clears them, hide and restore move between queues', async t => {
  let row = structuredClone(issue), adds = 0
  github(t, (url, method, body) => {
    if (method === 'GET') {
      if (!url.search) return Response.json(row)
      const params = url.searchParams
      if (params.get('sort') === 'updated') {
        assert.equal(params.get('labels'), `prompt-studio,ps-${params.get('state') === 'open' ? 'reported' : 'hidden'}`)
        assert.equal(params.get('creator'), config.BOT)
      }
      return Response.json([row, { ...row, pull_request: {} }])
    }
    if (method === 'POST') {
      assert.equal(url.href, repo + '/issues/4/labels')
      assert.deepEqual(Object.keys(body), ['labels'])
      assert.equal(body.labels[0], 'ps-reported')
      for (const name of body.labels) if (!row.labels.some(l => l.name === name)) row.labels.push({ name })
      ++adds
      return Response.json(row.labels)
    }
    assert.equal(method, 'PATCH')
    assert.equal(url.href, repo + '/issues/4')
    row = { ...row, ...body, labels: body.labels.map((name: string) => ({ name })) }
    return Response.json(row)
  })
  assert.equal((await review(hide)).status, 409)
  for (const reason of ['spam', 'spam', 'privacy']) {
    assert.deepEqual(await (await call('/reports', { ...report, reason, action: 'hide', reporter: 'reporter' })).json(), { ok: true })
  }
  assert.equal(adds, 2)
  assert.equal((await review(unlist)).status, 409)
  assert.equal((await list()).items[0].reported, true)
  assert.deepEqual((await list()).items[0].reasons, ['spam', 'privacy'])
  assert.doesNotMatch(await (await call('/posts')).text(), /privacy|spam/)
  assert.equal((await review({ number: 4, action: 'dismiss' })).status, 200)
  assert.deepEqual(row, issue)
  assert.equal((await list()).items.length, 0)
  await call('/reports', report)
  assert.equal((await review(hide)).status, 200)
  assert.equal(row.state, 'closed')
  assert.equal((await list()).items.length, 0)
  assert.equal((await list('hidden')).items[0].hidden, true)
  assert.equal((await list('hidden')).items[0].reported, false)
  assert.equal((await (await call('/posts')).json()).items.length, 0)
  assert.equal((await call('/reports', report)).status, 409)
  assert.equal((await review(restore)).status, 200)
  assert.deepEqual(row, issue)
  assert.equal((await (await call('/posts')).json()).items.length, 1)
})

test('rich route round-trips bundles, params and extra previews; legacy routes never truncate collections', async t => {
  const preview = 'data:image/webp;base64,UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoCAAIAAUAmJaACdLoB+AADsAD+8ut//NgVzXPv9//S4P0uD9Lg/9KQAAA='
  const rich = { ...post, params: { steps: 20 }, preview, extras: [preview] }
  const bundle = { ...post, firstName: 'first', bundle: [group] }
  const rows: unknown[] = []
  github(t, (_, method, body) => {
    if (method === 'GET') return Response.json(rows)
    rows.push({ ...issue, body: body.body })
    return Response.json(issue)
  })
  assert.deepEqual(await (await call('/posts/rich')).json(), { rich: true, bundleLimit: 50, partImages: true, hd: true })
  assert.equal((await call('/posts/rich', 'x'.repeat(64000))).status, 413)
  assert.equal((await call('/posts', bundle)).status, 400)
  assert.equal((await call('/posts/preview', rich)).status, 400)
  for (const payload of [rich, bundle]) {
    assert.deepEqual(await (await call('/posts/rich', payload)).json(), { number: 4, rich: true })
  }
  const old = await (await call('/posts?preview=webp')).json()
  assert.equal(old.items.length, 1)
  assert.equal(old.items[0].preview, preview)
  assert.doesNotMatch(JSON.stringify(old), /extras|params|bundle|firstName/)
  assert.doesNotMatch(await (await call('/posts?rich=1')).text(), /preview|extras/)
  const feed = await (await call('/posts?preview=webp&rich=1')).json()
  assert.deepEqual(feed.items[0].extras, [preview])
  assert.deepEqual(feed.items[0].params, rich.params)
  assert.deepEqual(feed.items[1].bundle, [group])
  assert.equal(feed.items[1].firstName, 'first')
  assert.equal((await call('/posts/rich', {...bundle, bundle:Array(49).fill(group)})).status,201)
  assert.equal((await (await call('/posts?rich=1')).json()).items.length,2)
  assert.equal((await (await call('/posts?rich=1&bundleLimit=50')).json()).items[2].bundle.length,49)
  assert.equal((await call('/posts/rich', {...bundle, partImages:[null,preview]})).status,201)
  const parts = await (await call('/posts?rich=1&preview=webp&partImages=1')).json()
  assert.deepEqual(parts.items[2].partImages,[null,preview])
  assert.equal((await (await call('/posts?rich=1&preview=webp')).json()).items[2].preview,preview)
  assert.doesNotMatch(await (await call('/posts?rich=1')).text(), /partImages/)
})
