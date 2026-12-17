import test from 'node:test'
import assert from 'node:assert/strict'
import type { PromptSet, Region } from '../src/lib/types.ts'
import { makeShareCode, readShared } from '../src/lib/share.ts'

const g = globalThis as any
g.window ??= { addEventListener() {}, dispatchEvent() {}, setTimeout, clearTimeout }
g.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} }
const { doc, newSet, snapshot, restoreVersion } = await import('../src/lib/store.ts')
const { readFiles, applyImport, planImport, setKey } = await import('../src/lib/transfer.ts')
const box = (id: string, x = 0): Region => ({ id, x, y: 0, w: 0.5, h: 1, text: 'tree' })
const candidate = (set: PromptSet, images: Record<string, string> = {}) => ({ set, images, source: 'test', conflict: false, pick: true })

test('import preserves different layouts and empty drafts, skips empty text, and rechecks the selection', async () => {
  const s = newSet('first', 'tree')
  s.regions = [box('a')]
  doc.sets = [s]
  const other = { ...s, regions: [box('b', 0.5)] }
  const file = new File([JSON.stringify([other, other, newSet('draft'), newSet('other draft')])], 'backup.json')
  const { list, errors } = await readFiles([file, new File(['  '], 'empty.txt')])
  assert.equal(errors.length, 1)
  assert.equal(list.length, 4)
  assert.equal(list[0].dupOf, undefined)
  assert.ok(list[1].dupOf)
  list[0].pick = false
  assert.equal(planImport(list, 'copy')[1].action, 'add')
  assert.equal((await applyImport(list, {}, 'copy')).added.length, 3)
  assert.equal(new Set(doc.sets.map((s) => s.id)).size, 4)
})

test('explicit same-ID skip and overwrite precede prompt matching and update the batch index', async () => {
  const s = newSet('current', 'tree')
  doc.sets = [s]
  const backup = candidate({ ...s, name: 'backup', favorite: true })
  assert.equal((await applyImport([backup], {}, 'skip')).skipped, 1)
  assert.equal(doc.sets[0].name, 'current')
  assert.equal((await applyImport([backup], {}, 'overwrite')).added.length, 1)
  assert.equal(doc.sets[0].favorite, true)
  const changed = candidate({ ...newSet('replacement', 'rose'), id: s.id })
  const old = candidate(newSet('separate', 'tree'))
  assert.equal((await applyImport([changed, old], {}, 'overwrite')).added.length, 2)
  assert.equal(doc.sets.length, 2)
})

const deleted: string[] = []
let abortWrite = false
function fakeDb() {
  const transaction = () => {
    const tx: any = { objectStore: () => ({
      put: () => ({}), get: () => ({}), delete: (id: string) => { deleted.push(id); return {} },
    }) }
    queueMicrotask(() => abortWrite ? tx.onabort() : tx.oncomplete())
    return tx
  }
  const req: any = { result: { transaction } }
  queueMicrotask(() => req.onsuccess())
  return req
}

test('equivalent prompts still merge only distinct new pictures with fresh ids', async () => {
  const { imageCache } = await import('../src/lib/imagedb.ts')
  const prev = g.indexedDB
  g.indexedDB = { open: fakeDb }
  try {
    const s = newSet('original', 'tree, rose')
    s.shots = [{ id: 'original', at: 0 }]
    imageCache.original = 'data:image/png;base64,AAAA'
    doc.sets = [s]
    const copy = newSet('other', 'ROSE, tree')
    copy.shots = ['a', 'b', 'c'].map((id) => ({ id, at: 1 }))
    const data = 'data:image/png;base64,BBBB'
    const result = await applyImport([candidate(copy, { a: imageCache.original, b: data, c: data })], {}, 'copy')
    assert.equal(result.merged, 1)
    assert.equal(result.shotsAdded, 1)
    assert.equal(doc.sets[0].shots?.length, 2)
    const id = doc.sets[0].shots![1].id
    assert.notEqual(id, 'b')
    assert.equal(imageCache[id], data)
    delete imageCache[id]
  } finally { delete imageCache.original; g.indexedDB = prev }
})

test('overwrite preserves the previous set and image on abort or quota error, then collects after success', async () => {
  const prev = g.indexedDB, write = g.localStorage.setItem
  g.indexedDB = { open: fakeDb }
  const s = newSet('old', 'tree')
  s.shots = [{ id: 'old-image', at: 1 }]
  doc.sets = [s]
  const c = candidate({ ...s, name: 'new', shots: [{ id: 'incoming', at: 2 }] }, { incoming: 'data:image/png;base64,AAAA' })
  try {
    abortWrite = true
    await assert.rejects(applyImport([c], {}, 'overwrite'), /事务已取消/)
    abortWrite = false
    g.localStorage.setItem = () => { throw new Error('quota') }
    await assert.rejects(applyImport([c], {}, 'overwrite'), /quota/)
    assert.equal(doc.sets[0].name, 'old')
    assert.ok(!deleted.includes('old-image'))
    let saved = ''
    g.localStorage.setItem = (_: string, value: string) => { saved = value }
    await applyImport([c], {}, 'overwrite')
    assert.equal(JSON.parse(saved).sets[0].name, 'new')
    assert.ok(deleted.includes('old-image'))
  } finally { g.indexedDB = prev; g.localStorage.setItem = write; abortWrite = false }
})

test('full backups retain independent duplicates and missing pictures prevent download and version stamp', async () => {
  const prev = g.indexedDB, loc = g.location, dom = g.document, create = URL.createObjectURL
  const read = g.localStorage.getItem, write = g.localStorage.setItem
  g.indexedDB = { open: fakeDb }
  g.location = { protocol: 'https:' }
  let blob!: Blob, downloads = 0, stamped = false
  URL.createObjectURL = (b: Blob) => { blob = b; return 'blob:test' }
  g.document = { createElement: () => ({ click: () => downloads++ }) }
  try {
    const { backupAll, autoBackupOnUpdate } = await import('../src/lib/autobackup.ts')
    doc.sets = [newSet('one', 'tree'), newSet('two', 'tree')]
    await backupAll()
    const { list } = await readFiles([new File([blob], 'backup.json')])
    doc.sets = []
    assert.equal((await applyImport(list, {}, 'copy')).added.length, 2)
    assert.deepEqual(doc.sets.map(s => s.name).sort(), ['one', 'two'])
    doc.sets[0].shots = [{ id: 'missing', at: 0 }]
    g.localStorage.getItem = () => 'old'
    g.localStorage.setItem = () => { stamped = true }
    assert.match(await autoBackupOnUpdate(), /missing/)
    assert.equal(downloads, 1)
    assert.equal(stamped, false)
  } finally {
    g.indexedDB = prev; g.document = dom; g.location = loc; URL.createObjectURL = create
    g.localStorage.getItem = read; g.localStorage.setItem = write
  }
})

test('box-only history and rollback restore the layout, including a previously empty canvas', () => {
  const s = newSet('layout', 'tree')
  snapshot(s, 'empty')
  s.regions = [box('a'), box('b', 0.5)]
  s.canvas = { w: 800, h: 600 }
  s.relations = [{ ids: ['a', 'b'], text: 'beside' }]
  snapshot(s, 'boxes')
  s.regions[0].outfit = 'blue'
  snapshot(s, 'outfit')
  snapshot(s, 'same')
  assert.equal(s.history?.length, 3)
  restoreVersion(s, s.history![2])
  assert.equal(s.regions, undefined)
  assert.equal(s.canvas, undefined)
  assert.equal(s.relations, undefined)
  restoreVersion(s, s.history![0])
  assert.equal(s.regions?.[0].outfit, 'blue')
  assert.equal(s.relations?.[0].text, 'beside')
  restoreVersion(s, { name: 'legacy', at: 0, label: 'legacy', tags: [], negative: '' })
  assert.equal(s.regions, undefined)
  assert.equal(s.relations?.length, 0)
})

test('offline sharing retains outfits, guide and GBC endpoints while regenerating region ids', async () => {
  const s = newSet('layout', 'tree')
  s.canvas = { w: 1024, h: 768 }
  s.chars = [{ id: 'A', name: 'Alice', guide: 'curly hair', outfit: 'green' }]
  s.regions = [{ ...box('a'), kind: 'char', cid: 'A', outfit: 'blue', label: 'Alice', tags: 'smile' }, box('b', 0.5)]
  s.relations = [{ ids: ['b', 'a'], text: 'behind' }]
  const [v] = await readShared(await makeShareCode([s]))
  assert.notEqual(v.regions?.[0].id, 'a')
  assert.equal(setKey(v), setKey(s))
  const [plain] = await readShared(await makeShareCode([s], { regions: false, meta: false, zh: false }))
  assert.equal(plain.regions || plain.chars || plain.relations || plain.canvas, undefined)
})
