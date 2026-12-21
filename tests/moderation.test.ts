import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import worker from '../community/worker.ts'
import gateway from '../community/gateway/public/_worker.js'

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
