import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isRichPost, maxWithPreview, previewPrefix, publicPost } from '../community/protocol.ts'
import { importPost, legacyPreviews, listPosts, makePreview, sendPost } from '../src/lib/community.ts'
import { defaults, discover, members, workCover, parameters } from '../src/lib/discover.ts'
import { prepareParts } from '../src/lib/partImages.ts'
import { imageCache } from '../src/lib/imagedb.ts'

const origin = 'https://worker.example'
const preview = previewPrefix + 'UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoCAAIAAUAmJaACdLoB+AADsAD+8ut//NgVzXPv9//S4P0uD9Lg/9KQAAA='
const group = { name: '夜色', tags: [{ en: 'moon', weight: 1, id: 'private' }], negative: 'day', shots: ['private'] }
const post = { ...group, nickname: '画师', category: 'SAFE' as const }
const params = { model: 'Model', sampler: 'Euler', steps: 25, cfg: 4.5, width: 1024, height: 768, seed: '18446744073709551615' }
const rich = { ...post, name: '合集', firstName: '月光', bundle: [group], preview, extras: [preview], params }

test('rich projection preserves large seeds and group order, excluding local and nested fields', () => {
  const clean = publicPost({ ...rich, params: { ...params, token: 'private' }, bundle: [{ ...group, bundle: ['private'] }, { ...group, name: '清晨' }] })
  assert.deepEqual(clean.params, params)
  assert.deepEqual(clean.bundle?.map(g => g.name), ['夜色', '清晨'])
  assert.doesNotMatch(JSON.stringify(clean), /private/)
  assert.deepEqual(publicPost(clean), clean)
  assert.equal(importPost(clean).name, '月光')
  assert.equal(isRichPost(post), false)
  assert.equal(isRichPost({ ...post, preview }), false)
  for (const fields of [{ params }, { preview, extras: Array(3).fill(preview) }, { firstName: 'A', bundle: Array(49).fill(group) }]) {
    assert.equal(isRichPost(publicPost({ ...post, ...fields })), true)
  }
})

test('reject invalid parameters, orphaned fields, malformed images and invalid nested groups', () => {
  for (const params of [null, [], {}, { model: ' ' }, { sampler: 'x'.repeat(81) }, { seed: 42 }, { seed: '1e3' },
    { seed: '1'.repeat(21) }, { steps: 0 }, { steps: 1001 }, { width: 2.5 }, { height: 65537 }, { cfg: NaN }, { cfg: 101 }, { cfg: '3' }]) {
    assert.throws(() => publicPost({ ...post, params }))
  }
  for (const patch of [{ preview: undefined }, { extras: [] }, { extras: Array(4).fill(preview) }, { extras: [preview, 'https://example.com'] },
    { firstName: '' }, { firstName: undefined }, { bundle: undefined }, { bundle: [] }, { bundle: Array(50).fill(group) },
    { bundle: [{ ...group, tags: [] }] }, { bundle: [{ ...group, negative: null }] }, { bundle: [{ ...group, tags: [{ en: 'x', weight: 9 }] }] }]) {
    assert.throws(() => publicPost({ ...rich, ...patch }))
  }
})

test('mixed bundles keep text slots and use the first available photo for discovery', () => {
  const mixed = publicPost({ ...post, firstName:'a', bundle:[group,group], partImages:[null,preview,null] })
  assert.deepEqual(members(mixed).map(m => m.preview), [undefined,preview,undefined])
  assert.equal(workCover(mixed),preview)
  assert.deepEqual(discover([mixed], {...defaults(),format:'text'}),[])
  assert.deepEqual(publicPost(mixed),mixed)
  for (const partImages of [[preview], [null,'https://example.org',null], [preview,null,null,null]])
    assert.throws(() => publicPost({...mixed,partImages}))
  assert.throws(() => publicPost({...post,partImages:[preview]}))
})

test('bundle imports do not reapply the plain upload limit; sorting uses all groups', () => {
  const large = publicPost({ ...post, firstName:'a', bundle:[{...group,tags:Array(7).fill({en:'x'.repeat(7000),weight:1})}] })
  assert.equal(importPost(members(large)[1]).tags.length,7)
  const small = publicPost({...post,tags:[...post.tags,...post.tags]})
  assert.equal(discover([small,large],{...defaults(),order:'long'})[0],large)
  assert.deepEqual(parameters({...small,params:{height:720}}),[['高度','720']])
})

test('rich post size counts UTF-8 JSON bytes including every group and preview', () => {
  const payload = { ...rich, tags: Array(8).fill({ en: '月'.repeat(2500), weight: 1 }), negative: '' }
  const room = maxWithPreview - Buffer.byteLength(JSON.stringify(publicPost(payload)))
  payload.negative = 'a'.repeat(room)
  assert.equal(Buffer.byteLength(JSON.stringify(publicPost(payload))), 64000)
  assert.throws(() => publicPost({ ...payload, negative: payload.negative + 'a' }), /64 KB/)
})

test('preview compression enforces the binary budget before base64 encoding', async () => {
  const bytes = Buffer.from(preview.slice(previewPrefix.length), 'base64')
  const canvas = {
    getContext: () => ({ fillRect() {}, drawImage() {} }),
    toBlob: (callback: (blob: Blob) => void) => callback(new Blob([bytes], { type: 'image/webp' })),
  }
  const previous = ['Image', 'document'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  Object.assign(globalThis, {
    Image: class { naturalWidth = 2; naturalHeight = 2; async decode() {} },
    document: { createElement: () => canvas },
  })
  try {
    assert.equal(await makePreview(preview, bytes.length), preview)
    imageCache.sample = preview
    imageCache.broken = 'bad'
    const mixed = publicPost({ ...post, firstName:'a', bundle:[group,group] })
    assert.deepEqual(await prepareParts(['broken',null,'sample'], mixed), [null,null,preview])
    assert.deepEqual(await prepareParts(['sample',null,null], mixed, undefined, () => true), [null,null,null])
    await assert.rejects(makePreview(preview, bytes.length - 1), /压缩/)
    await assert.rejects(makePreview(preview, NaN), /空间不足/)
  } finally {
    delete imageCache.sample
    delete imageCache.broken
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('HD uses available space, keeps quality at smaller budgets and adapts to legacy workers', async () => {
  const bytes = Buffer.from(preview.slice(previewPrefix.length), 'base64')
  const qualities: number[] = []
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({ fillRect() {}, drawImage() {} }),
    toBlob(callback: (blob: Blob) => void, type: string, quality: number) {
      qualities.push(quality)
      const frame = Buffer.alloc(Math.max(bytes.length, 2 * Math.round(this.width * this.height * quality / 32)))
      bytes.copy(frame)
      frame.writeUInt32LE(frame.length - 8, 4)
      frame.writeUInt32LE(frame.length - 20, 16)
      frame.writeUInt16LE(this.width, 26)
      frame.writeUInt16LE(this.height, 28)
      callback(new Blob([frame], { type }))
    },
  }
  const previous = ['Image', 'document'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  Object.assign(globalThis, {
    Image: class { naturalWidth = 2048; naturalHeight = 1024; async decode() {} },
    document: { createElement: () => canvas },
  })
  try {
    const hd = await makePreview(preview, 47000)
    assert.equal(canvas.width, 1280)
    assert.ok(hd.length > 56000 && hd.length < 63000)
    const legacy = await legacyPreviews(publicPost({ ...post, preview: hd }))
    assert.equal(canvas.width, 640)
    assert.ok(legacy.preview!.length <= 40000 + previewPrefix.length)
    const small = await makePreview(preview, 11000)
    assert.ok(canvas.width < 1280 && canvas.width > 480)
    assert.ok(Buffer.from(small.slice(previewPrefix.length), 'base64').length <= 11000)
    assert.ok(Math.min(...qualities) >= .78)
  } finally {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('rich publication probes without a body, never downgrades and requires explicit confirmation', async t => {
  let support = false, confirmed = false, writes = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, origin + '/posts/rich')
    assert.equal(init.credentials, 'omit')
    if (init.method === 'GET') {
      assert.equal(init.body, undefined)
      return Response.json(support ? { rich: true } : { preview: 'webp' })
    }
    assert.equal(init.method, 'POST')
    assert.equal(init.body, JSON.stringify(publicPost(rich)))
    writes++
    return Response.json({ number: 5, rich: confirmed })
  })
  await assert.rejects(sendPost(origin, rich), /尚不支持/)
  assert.equal(writes, 0)
  support = true
  await assert.rejects(sendPost(origin, rich), /未能确认/)
  confirmed = true
  assert.equal(await sendPost(origin, rich), 5)
  assert.equal(writes, 2)
})

test('list requests both capabilities and accepts mixed legacy and rich entries', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const query = new URL(url).searchParams
    assert.equal(query.get('preview'), 'webp')
    assert.equal(query.get('rich'), '1')
    return Response.json({ items: [post, rich].map((item, i) => ({ ...item, number: i + 1, created: '2026-01-01' })), more: false })
  })
  const { items } = await listPosts(origin)
  assert.deepEqual(items.map(isRichPost), [false, true])
  assert.deepEqual(items[1].extras, [preview])
  assert.deepEqual(items[1].params, params)
})
