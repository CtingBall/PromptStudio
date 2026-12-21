import { test, type TestContext } from 'node:test'
import { generateKeyPairSync, verify } from 'node:crypto'
import assert from 'node:assert/strict'
import worker from '../community/worker.ts'
import gateway from '../community/gateway/public/_worker.js'
import { defaults, discover, publicationRange } from '../src/lib/discover.ts'
import { communityKey, communityOrigin, importPost, listPosts, makePreview, positive, publicPost, sendPost } from '../src/lib/community.ts'

const origin = 'https://worker.example'
import { officialCommunity } from '../src/lib/community.ts'
const prefix = 'data:image/webp;base64,'
const preview = prefix + 'UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoCAAIAAUAmJaACdLoB+AADsAD+8ut//NgVzXPv9//S4P0uD9Lg/9KQAAA='
const post = {
  nickname: '匿名画师-123', name: '花园', category: 'SAFE' as const,
  tags: [{ en: 'garden', weight: 1.2, section: 'Scene', zh: 'private', id: 'private', note: 'private' }],
  negative: 'rain', folder: 'private', shots: ['private'], history: ['private'], settings: { apiKey: 'private' },
}
const allow = { limit: async () => ({ success: true }) }
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const env = {
  REPO: 'test/demo', BOT: 'test-app[bot]', APP_ID: '123', INSTALLATION_ID: '456',
  APP_PRIVATE_KEY: keys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
  WRITE_LIMIT: allow, READ_LIMIT: allow,
}
const tokenUrl = 'https://api.github.com/app/installations/456/access_tokens'
const grant = () => ({
  token: 'mock-secret', expires_at: new Date(Date.now() + 3600000).toISOString(),
  repositories: [{ full_name: env.REPO }], permissions: { issues: 'write', metadata: 'read' },
})
function mockGitHub(t: TestContext, handle: (url: string, init: RequestInit) => Response) {
  return t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const auth = new Headers(init.headers).get('authorization')!
    assert.equal(init.redirect, 'manual')
    if (url === tokenUrl) {
      assert.equal(init.method, 'POST')
      assert.deepEqual(JSON.parse(String(init.body)), { repositories: ['demo'], permissions: { issues: 'write' } })
      assert.match(auth, /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/)
      const [header, payload, signature] = auth.slice(7).split('.')
      assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url').toString()), { alg: 'RS256', typ: 'JWT' })
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
      assert.equal(claims.iss, env.APP_ID)
      const now = Date.now() / 1000
      assert.ok(claims.iat <= now && claims.exp > now && claims.exp - claims.iat <= 600)
      assert.ok(verify('RSA-SHA256', Buffer.from(`${header}.${payload}`), keys.publicKey, Buffer.from(signature, 'base64url')))
      return Response.json(grant(), { status: 201 })
    }
    assert.equal(auth, 'Bearer mock-secret')
    return handle(url, init)
  })
}
const get = (query = '') => new Request(origin + '/posts' + query)
const write = (input: unknown, path = '') => new Request(origin + '/posts' + path, {
  method: 'POST', headers: { 'content-type': 'application/json', 'CF-Connecting-IP': '192.0.2.1' }, body: JSON.stringify(input),
})
const issue = {
  user: { login: env.BOT, type: 'Bot' }, state: 'open', repository_url: 'https://api.github.com/repos/test/demo',
  number: 4, created_at: '2026-01-01T00:00:00Z', labels: [{ name: 'prompt-studio' }, { name: 'SAFE' }],
  body: '```json\n' + JSON.stringify(post) + '\n```',
}

test('official feed can read without the gateway, retaining provenance, filters and cache isolation', async t => {
  const row = { ...issue, repository_url: 'https://api.github.com/repos/CtingBall/PromptStudio-Community', user: { login: 'promptstudio-community-ct[bot]', type: 'Bot' } }
  const rows = [row, issue, { ...row, state: 'closed' }, { ...row, labels: [...row.labels, { name: 'ps-hidden' }] }]
  const api: URL[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (!url.startsWith('https://api.github.com/')) throw Error('offline')
    assert.equal(init.credentials, 'omit')
    const target = new URL(url)
    api.push(target)
    return Response.json(target.pathname === '/search/issues' ? { items: rows, total_count: 21 } : rows)
  })
  const feed = await listPosts(officialCommunity,'SAFE')
  assert.deepEqual(feed.items.map(p => p.number), [4])
  assert.equal(api[0].searchParams.get('labels'), 'prompt-studio,SAFE')
  const previews: number[] = []
  const options = { preview: (p: typeof feed) => previews.push(p.items.length) }
  await listPosts(officialCommunity,'SAFE','',1,undefined,options)
  const result = await listPosts(officialCommunity,'SAFE','garden',2,{start:0,end:Infinity}, options)
  assert.equal(result.more,true)
  assert.match(api[2].searchParams.get('q')!, /label:SAFE created:>=1970-01-01T00:00:00Z in:title,body "garden"/)
  await assert.rejects(listPosts(origin,'SAFE','',1,undefined,options), /offline/)
  assert.deepEqual(previews,[1])
  assert.equal(api.length,3)
})

test('official feed aborts a stalled route after a valid alternative and never races a submission', async t => {
  let writes = 0, aborted = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'POST') { writes++; throw Error('offline') }
    if (url.startsWith(officialCommunity)) return Response.json({ items: [], more: false })
    return new Promise((_,reject) => init.signal!.addEventListener('abort', () => { aborted++; reject(Error('cancelled')) }))
  })
  const result = await listPosts(officialCommunity,'SAFE')
  assert.equal(result.via,'官方网关')
  assert.equal(aborted,1)
  await assert.rejects(sendPost(officialCommunity,post), /offline/)
  assert.equal(writes,1)
})

test('community imports preserve distinct sections, order and rating', () => {
  const a = importPost({ ...post, tags: [...post.tags, { en: 'sun', weight: 1 }] })
  const key = communityKey(a)
  assert.notEqual(key, communityKey({ ...a, category: 'NSFW' }))
  assert.notEqual(key, communityKey({ ...a, tags: [...a.tags].reverse() }))
  assert.notEqual(key, communityKey({ ...a, tags: a.tags.map(t => ({ ...t, section: 'Sky' })) }))
  assert.equal(key, communityKey({ ...a, id: 'other' }))
})

test('worker validates WebP container, frame dimensions, canonical encoding, byte limits and opt-in', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.error())
  const corrupt = (offset: number, value: number) => {
    const bytes = Buffer.from(preview.slice(prefix.length), 'base64')
    bytes.writeUInt16LE(value, offset)
    return prefix + bytes.toString('base64')
  }
  for (const value of [null, '', [preview], 'https://example.com', prefix + 'AAAA', preview + '\n', preview.replace('webp', 'png'),
    prefix + 'A'.repeat(40004), corrupt(0, 1), corrupt(4, 1), corrupt(12, 0), corrupt(16, 3), corrupt(20, 1),
    corrupt(23, 0), corrupt(26, 0), corrupt(28, 1281)]) {
    assert.throws(() => publicPost({ ...post, preview: value }))
    assert.equal((await worker.fetch(write({ ...post, preview: value }, '/preview'), env)).status, 400)
  }
  assert.equal((await worker.fetch(write({ ...post, preview }), env)).status, 400)
  assert.equal((await worker.fetch(write(post, '/preview'), env)).status, 400)
  assert.equal((await worker.fetch(write('x'.repeat(64000), '/preview'), env)).status, 413)
  await assert.rejects(makePreview('https://example.com/image.png'))
  assert.equal(upstream.mock.callCount(), 0)
})

test('preview publishing checks support before sharing, uses a separate route and requires confirmation', async t => {
  let supported = false, confirmed = false
  const mock = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === origin + '/posts/preview') {
      if (init.method !== 'POST') {
        assert.equal(init.body, undefined)
        return supported ? Response.json({ preview: 'webp' }) : new Response(null, { status: 404 })
      }
      assert.ok(supported)
      assert.doesNotMatch(String(init.body), /private/)
      assert.equal(JSON.parse(String(init.body)).preview, preview)
      return Response.json({ number: 5, preview: confirmed ? 'webp' : undefined })
    }
    assert.equal(new URL(url).searchParams.get('preview'), 'webp')
    return Response.json({ items: [{ ...post, number: 5, created: issue.created_at, preview }], more: false })
  })
  const payload = { ...post, preview }
  await assert.rejects(sendPost(origin, payload), /尚不支持返图/)
  assert.equal(mock.mock.callCount(), 1)
  supported = true
  await assert.rejects(sendPost(origin, payload), /未能确认/)
  confirmed = true
  assert.equal(await sendPost(origin, payload), 5)
  assert.equal((await listPosts(origin)).items[0].preview, preview)
  assert.ok(!('preview' in importPost(payload)))
})

test('preview posts round-trip via Issues; older readers receive only text', async t => {
  let body = ''
  const upstream = mockGitHub(t, (_, init) => {
    if (init.method !== 'POST') return Response.json([{ ...issue, body }, issue])
    body = JSON.parse(String(init.body)).body
    return Response.json(issue)
  })
  const config = { ...env }
  const viaGateway = (req: Request) => gateway.fetch(req, { COMMUNITY: { fetch: (r: Request) => worker.fetch(r, config) } })
  assert.equal((await viaGateway(get('/other'))).status, 404)
  assert.deepEqual(await (await viaGateway(get('/preview'))).json(), { preview: 'webp', hd: true })
  assert.equal(upstream.mock.callCount(), 0)
  const result = await viaGateway(write({ ...post, preview }, '/preview'))
  assert.deepEqual(await result.json(), { number: 4, preview: 'webp' })
  assert.ok(body.includes(preview))
  assert.doesNotMatch(body, /private/)
  const oldFeed = await (await worker.fetch(get(), config)).json()
  assert.equal(oldFeed.items.length, 2)
  assert.doesNotMatch(JSON.stringify(oldFeed), /preview/)
  const feed = await (await worker.fetch(get('?preview=webp'), config)).json()
  assert.equal(feed.items[0].preview, preview)
  assert.equal(feed.items[1].preview, undefined)
  const hd = Buffer.from(preview.slice(prefix.length), 'base64')
  hd.writeUInt16LE(1280, 26)
  const large = prefix + hd.toString('base64')
  assert.equal((await viaGateway(write({ ...post, preview: large }, '/preview'))).status, 201)
  const legacy = await (await viaGateway(get('?preview=webp'))).json()
  assert.equal(legacy.items.length, 2)
  assert.equal(legacy.items[0].preview, undefined)
  assert.equal((await (await viaGateway(get('?preview=webp&hd=1'))).json()).items[0].preview, large)
})

test('public projection and fresh imports exclude private fields', () => {
  assert.doesNotMatch(JSON.stringify(publicPost(post)), /private/)
  const a = importPost(post), b = importPost(post)
  assert.notEqual(a.id, b.id)
  assert.notEqual(a.tags[0].id, b.tags[0].id)
  assert.equal(a.tags[0].zh, '')
  assert.equal(a.tags[0].weight, 1.2)
  assert.match(positive(post), /garden/)
  for (const patch of [{ tags: [] }, { category: 'ALL' }, { nickname: '@bot' }, { name: {} }, { tags: [{ en: 'x', weight: -1 }] }]) {
    assert.throws(() => publicPost({ ...post, ...patch }))
  }
  assert.throws(() => communityOrigin('http://external.example'))
  assert.throws(() => communityOrigin('https://user:pass@external.example'))
})

test('client sends a credentialless allowlisted request and filters unsafe responses', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    if (init.method === 'POST') {
      assert.equal(url, origin + '/posts')
      assert.doesNotMatch(String(init.body), /private/)
      return Response.json({ number: 7 })
    }
    assert.equal(new URL(url).searchParams.get('category'), 'SAFE')
    const item = { ...post, number: 7, created: issue.created_at }
    return Response.json({ items: [item, { ...item, category: 'NSFW' }], more: false })
  })
  assert.equal(await sendPost(origin, post), 7)
  const feed = await listPosts(origin, 'SAFE')
  assert.equal(feed.items.length, 1)
  assert.doesNotMatch(JSON.stringify(feed), /private/)
})

test('worker posts via fixed GitHub repository only; strips private extras, headers and upstream data', async t => {
  let submitted = ''
  mockGitHub(t, (url, init) => {
    assert.equal(url, 'https://api.github.com/repos/test/demo/issues')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer mock-secret')
    assert.equal(init.method, 'POST')
    submitted = String(init.body)
    assert.deepEqual(JSON.parse(submitted).labels, ['prompt-studio', 'SAFE'])
    return Response.json({ number: 12, user: issue.user, extra: 'private' })
  })
  const response = await worker.fetch(write({ ...post, negative: 'rain\n```\n@name' }), { ...env })
  assert.equal(response.status, 201)
  assert.deepEqual(await response.json(), { number: 12 })
  assert.equal(JSON.parse(submitted).body.split('\n').length, 3)
  assert.doesNotMatch(submitted, /private|192\.0\.2\.1|mock-secret/)
})

test('worker defaults SAFE; ignores wrong author, repository, rating, closed, PR and invalid content', async t => {
  mockGitHub(t, url => {
    assert.equal(new URL(url).searchParams.get('labels'), 'prompt-studio,SAFE')
    assert.equal(new URL(url).searchParams.get('creator'), env.BOT)
    return Response.json([issue, ...[{ user: { login: 'other[bot]', type: 'Bot' } }, { user: { login: env.BOT, type: 'User' } },
      { repository_url: '' }, { state: 'closed' },
      { pull_request: {} }, { labels: [] }, { body: 'bad' }, { body: issue.body.replace('SAFE', 'NSFW') }].map(fields => ({ ...issue, ...fields }))])
  })
  const data = await (await worker.fetch(get(), { ...env })).json()
  assert.equal(data.items.length, 1)
  assert.equal(data.items[0].category, 'SAFE')
  assert.doesNotMatch(JSON.stringify(data), /private/)
})

test('ALL includes all valid ratings in repository order but is not a publishing category', async t => {
  mockGitHub(t, url => {
    assert.equal(new URL(url).searchParams.get('labels'), 'prompt-studio')
    return Response.json(['SFW','NSFW','SAFE'].map((c,i)=>({...issue,number:5-i,labels:JSON.parse(JSON.stringify(issue.labels).replace('SAFE',c)),body:issue.body.replace('SAFE',c)})))
  })
  const data = await (await worker.fetch(get('?category=ALL'), {...env})).json()
  assert.deepEqual(data.items.map(p=>p.category),['SFW','NSFW','SAFE'])
  assert.equal((await worker.fetch(write({...post, category:'ALL'}),env)).status,400)
})

test('search is paginated and scoped; invalid qualifiers, size and category rejected', async t => {
  const upstream = mockGitHub(t, url => {
    const params = new URL(url).searchParams
    assert.equal(params.get('page'), '2')
    assert.match(params.get('q')!, /repo:test\/demo .*author:app\/test-app .*label:SFW .*"garden"/)
    return Response.json({ total_count: 21, items: [] })
  })
  assert.equal((await (await worker.fetch(get('?category=SFW&q=garden&page=2'), { ...env })).json()).more, true)
  for (const q of ['?q=repo:other', '?page=101', '?category=INVALID']) assert.equal((await worker.fetch(get(q), env)).status, 400)
  assert.equal((await worker.fetch(write({ ...post, category: null }), env)).status, 400)
  assert.equal((await worker.fetch(write('x'.repeat(50000)), env)).status, 413)
  assert.equal(upstream.mock.callCount(), 2)
})

test('日期搜索与分级、关键词、分页联动；单边范围也走 GitHub 搜索', async t => {
  const from = '2025-12-31T16:00:00Z', to = '2026-01-01T15:59:59Z'
  const queries: string[] = []
  mockGitHub(t, url => {
    const { pathname, searchParams } = new URL(url)
    assert.equal(pathname, '/search/issues')
    assert.equal(searchParams.get('page'), '2')
    queries.push(searchParams.get('q')!)
    return Response.json({ items:[issue], total_count:21 })
  })
  for (const filter of [`from=${from}&to=${to}&q=garden`, `from=${from}`, `to=${to}`]) {
    const data = await (await worker.fetch(get(`?page=2&category=SAFE&${filter}`), env)).json()
    assert.equal(data.dateSearch, true)
    assert.equal(data.more, true)
    assert.equal(data.items.length, 1)
  }
  assert.ok(queries[0].includes(`label:SAFE created:${from}..${to} in:title,body "garden"`))
  assert.ok(queries[1].endsWith(`created:>=${from}`))
  assert.ok(queries[2].endsWith(`created:<=${to}`))
  for (const filter of [`from=${to}&to=${from}`, 'from=2026-02-30T00:00:00Z', `to=${to}%20label:test`]) {
    assert.equal((await worker.fetch(get('?' + filter), env)).status, 400)
  }
})

test('旧站点按本地日界线逐页筛选，首屏无结果仍可翻页，清除日期后不传范围', async t => {
  const filters = { ...defaults(), dateFrom:'2026-01-01', dateTo:'2026-01-01' }
  const range = publicationRange(filters)
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const params = new URL(url).searchParams
    if (!params.get('q')) {
      assert.ok(!params.has('from') && !params.has('to'))
      return Response.json({ items:[], more:false })
    }
    assert.equal(params.get('q'), 'garden')
    assert.equal(Date.parse(params.get('from')!), range.start)
    assert.equal(Date.parse(params.get('to')!), range.end - 999)
    const more = params.get('page') === '1'
    const created = new Date(more ? range.end + 1 : range.start).toISOString()
    return Response.json({ items:[{ ...post, number:more ? 2 : 1, created }], more })
  })
  const a = await listPosts(origin, 'SAFE', 'garden', 1, range)
  assert.ok(a.localDates && a.more)
  assert.deepEqual(discover(a.items, filters), [])
  const b = await listPosts(origin, 'SAFE', 'garden', 2, range)
  assert.equal(b.more, false)
  assert.deepEqual(discover([...a.items,...b.items], filters), b.items)
  assert.deepEqual(await listPosts(origin, 'ALL', '', 1, publicationRange(defaults())), { items:[], more:false })
})

test('invalid configuration and broad or expired grants never reach Issues', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({ ...grant(), repositories: [] }))
  for (const patch of [{ APP_ID: '' }, { INSTALLATION_ID: 'x' }, { BOT: 'user' }, { APP_PRIVATE_KEY: '' }, { REPO: 'a/..' }]) {
    assert.equal((await worker.fetch(get(), { ...env, ...patch })).status, 503)
  }
  assert.equal(upstream.mock.callCount(), 0)
  for (const patch of [{ repositories: [] }, { permissions: { issues: 'write', contents: 'read' } }, { expires_at: '2001-01-01' }]) {
    upstream.mock.mockImplementation(async () => Response.json({ ...grant(), ...patch }))
    assert.equal((await worker.fetch(get(), { ...env })).status, 502)
  }
  assert.equal(upstream.mock.callCount(), 3)
})

test('reuse valid grants, evict on 401 without retrying writes, reject wrong app', async t => {
  const config = { ...env }
  let calls = 0
  const upstream = mockGitHub(t, () => {
    if (++calls === 1) return Response.json([])
    if (calls === 2) return new Response('mock-secret', { status: 401 })
    return Response.json({ number: 4, user: { login: 'other[bot]', type: 'Bot' } })
  })
  assert.equal((await worker.fetch(get(), config)).status, 200)
  assert.equal((await worker.fetch(write(post), config)).status, 502)
  assert.equal(upstream.mock.callCount(), 3)
  assert.equal((await worker.fetch(write(post), config)).status, 502)
  assert.equal(upstream.mock.callCount(), 5)
})

test('rate limiting precedes GitHub calls and errors never leak upstream details', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response('mock-secret', { status: 403 }))
  const denied = { limit: async ({ key }: { key: string }) => ({ success: key !== '192.0.2.1' }) }
  assert.equal((await worker.fetch(write(post), { ...env, WRITE_LIMIT: denied })).status, 429)
  assert.equal(upstream.mock.callCount(), 0)
  const failed = await worker.fetch(get(), env)
  assert.equal(failed.status, 502)
  assert.doesNotMatch(await failed.text(), /mock-secret/)
})
