import { test } from 'node:test'
import assert from 'node:assert/strict'
import { members, parameters, publicationRange } from '../src/lib/discover.ts'
import { defaults, discover, readShelf, workId, type Work, pack, unpack, albumView, assignWork } from '../src/lib/discover.ts'

const first: Work = { name:'春', nickname:'A', tags:[{en:'cherry',weight:1}], negative:'', category:'SAFE', art:'local.svg', collection:'四季' }
const post: Work = { name:'云', nickname:'B', tags:[{en:'Cloud',weight:1.2, section:'天空'}, {en:'blue',weight:1}], negative:'blur', category:'SAFE', number:1, created:'2026-12-17' }
const items: Work[] = [first,post,{...post,category:'NSFW',number:2}]
test('按本地发布日期含首尾筛选；支持单端、同日、反向、清除和组合检索', () => {
  const dateFrom = '2026-03-08', dateTo = dateFrom
  const start = new Date(2026,2,8).getTime(), next = new Date(2026,2,9).getTime()
  assert.deepEqual(publicationRange({ dateFrom, dateTo }), { start, end: next - 1 })
  const dated = [start - 1, start, next - 1, next].map((ms,i) => ({ ...post, number:i+1, created:new Date(ms).toISOString() }))
  const all = [first,...dated]
  assert.deepEqual(discover(all, { ...defaults(), dateFrom, dateTo, query:'cloud', weighted:true }), dated.slice(1,3))
  assert.deepEqual(discover(all, { ...defaults(), dateFrom }), dated.slice(1))
  assert.deepEqual(discover(all, { ...defaults(), dateTo }), dated.slice(0,3))
  assert.deepEqual(discover(all, { ...defaults(), dateFrom, dateTo:'2026-03-07' }), [])
  assert.deepEqual(discover(all, defaults()), all)
})
test('合集目录与收藏往返：保留顺序和分级，允许按第二组内容检索',()=>{
  const rich = {...post,firstName:'天光',bundle:[{name:'雨夜',negative:'fog',tags:[{en:'rain',weight:1}]}]}
  const restored = unpack(pack([rich],[]),[]).items
  assert.equal(discover(restored,{...defaults(),query:'rain',format:'bundle'}).length,1)
  assert.deepEqual(members(restored[0]).map(m=>[m.name,m.category]),[['天光','SAFE'],['雨夜','SAFE']])
  assert.equal(discover(restored,{...defaults(),query:'rain',weighted:true}).length,0)
})
test('参数展示保留零与长种子',()=>{
  const params={cfg:0,seed:'12345678901234567890',width:512,height:768}
  assert.deepEqual(parameters({...post,params}),[['CFG','0'],['分辨率','512 × 768'],['种子',params.seed]])
})
test('legacy snapshots migrate without copying art and allow multiple memberships',()=>{
  const old = unpack(JSON.stringify([workId(first),post]),[first])
  assert.equal(old.items.length,2)
  const groups = assignWork(['a','b'].map(id=>({id,name:id,ids:[]})),workId(first),['a','b'])
  const raw = pack(old.items,groups)
  assert.ok(!raw.includes('local.svg'))
  const next = unpack(raw,[first])
  assert.deepEqual(next.albums,groups)
  assert.deepEqual(assignWork(groups,workId(first),['b']).map(a=>a.ids.length),[0,1])
})
test('album cover and count never expose a different rating',()=>{
  const index = new Map(items.map(p=>[workId(p),p]))
  const a = {id:'example',name:'A',ids:items.map(workId)}
  assert.equal(albumView(a,index,'SAFE').cover,first.art)
  assert.equal(albumView(a,index,'NSFW').cover,undefined)
  assert.equal(albumView(a,index,'SFW').items.length,0)
})
test('discover: rating enforced across search and stacked filters', () => {
  assert.deepEqual(discover(items, defaults()), items)
  assert.deepEqual(discover(items,{...defaults(),category:'SAFE'}), [first,post])
  for (const query of ['cloud','天空','blur','B']) assert.deepEqual(discover(items,{...defaults(),query,negative:true,weighted:true}),[post,items[2]])
  assert.deepEqual(discover(items,{...defaults(),query:'四季'}),[first])
  assert.deepEqual(discover(items,{...defaults(),category:'NSFW'}),[items[2]])
})
test('discover: distinguish sample art, real previews and text without changing input order', () => {
  assert.deepEqual(discover(items,{...defaults(),format:'text'}),[post,items[2]])
  assert.deepEqual(discover(items,{...defaults(),format:'art'}),[first])
  assert.deepEqual(discover(items,{...defaults(),format:'shot'}),[])
  assert.deepEqual(discover(items,{...defaults(),order:'long'}),[post,items[2],first])
  assert.equal(items[0],first)
})
test('shelf: resolve art locally and discard remote art fields', () => {
  const stored = JSON.stringify([workId(first),{...post,art:'https://example.com/image'}])
  const result = readShelf(stored,[first])
  assert.equal(result[0],first)
  assert.equal(result[1].art,undefined)
  assert.equal(workId(result[1]),'post:1')
  assert.throws(()=>readShelf('[{}]',[]))
})
