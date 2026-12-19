import test from 'node:test'
import assert from 'node:assert/strict'
import { aiDraft, parseReverseMeta, readReverseFile } from '../src/lib/reverse.ts'
import { exifUserComment, metaOf } from '../src/lib/pngmeta.ts'
import { animeTerm, bindVision, cropPlan } from '../src/lib/vision.ts'
import { copyLayout, copyPlain, roleSlots } from '../src/lib/copyRoles.ts'
import { mossJson, gbcText, regionsToElements } from '../src/lib/comfy.ts'

test('MOSS and Comfy keep complementary tags local and leave speech alone', () => {
  const box = { x: 0, y: 0, w: .5, h: .5 }
  const s: any = { regions: [
    { ...box, kind: 'char', text: 'She wears a red scarf.', tags: 'red_scarf, hair_ribbon, Hair Ribbon' },
    { ...box, kind: 'char', text: 'Waving', tags: 'sweatdrop' },
    { ...box, kind: 'text', text: '好！', tags: 'hair_ribbon' }] }
  const { summary, items } = JSON.parse(mossJson(s, '2girls'))
  assert.equal(summary.caption, '2girls')
  assert.deepEqual(items.map((i:any) => i.caption), ['She wears a red scarf. hair ribbon', 'Waving, sweatdrop', 'speech bubble'])
  assert.equal(items[2].text, '好！')
  assert.deepEqual(regionsToElements(s.regions).map(i => i.desc), items.map((i:any) => i.caption))
})

test('copy: preserve artist, summary, dialogue and coords; repeated roles follow identity not item order', () => {
  const box = { x: .1, y: .2, w: .3, h: .4, kind: 'char' }
  const s: any = { tags: [{ en: '角色1', weight: 1 }], chars: [{ id: 'A', trigger: 'old' }], regions: [
    { ...box, cid: 'B', text: '角色2, walks' }, { ...box, kind: 'text', text: '角色1', speaker: 'A' },
    { ...box, cid: 'A', text: 'old, looks up' }, { ...box, cid: 'B', text: 'smiles' }, { ...box, kind: 'obj', text: '角色1' }] }
  const original = JSON.stringify(s)
  const config = { enabled: true, plain: true, slots: ['new', 'b, ribbon'], presets: [] }
  assert.deepEqual(roleSlots(s), [1,-2,0,1,-2])
  const line = '<|artist|>fkey<|/artist|>'
  const out = mossJson(copyLayout(s, config), '角色1', line)
  assert.ok(out.startsWith(line + '\n'))
  const { summary, items } = JSON.parse(out.slice(line.length))
  const base = JSON.parse(mossJson(s, '角色1')).items
  assert.equal(summary.caption, '角色1'); assert.deepEqual(items[1], base[1]); assert.deepEqual(items[4], base[4])
  assert.deepEqual(items.map((i:any) => i.bbox), base.map((i:any) => i.bbox))
  assert.deepEqual([items[0].caption,items[2].caption,items[3].caption], ['b, ribbon, walks','new, looks up','b, ribbon, smiles'])
  assert.equal(copyPlain(s, config).tags[0].en, 'new')
  assert.match(gbcText(copyLayout(s, { ...config, gbc: 'tags' }, true)), /tags: new/)
  assert.equal(JSON.stringify(s), original)
})

test('vision: remap surviving references and reject uncertain speakers', () => {
  const result = bindVision({ boxes: [{n:2,cid:'A',label:'P1 girl'}, {n:4,speaker:'A',label:'P2 speech'}], relations: [{n:[2,4]}, {n:[1,2]}] } as any)
  assert.deepEqual(result.relations.map(r => r.n), [[1,2]])
  assert.equal(result.boxes[1].speaker, undefined)
  assert.equal(animeTerm('dutch_tilt'), 'dutch angle')
  assert.equal(animeTerm('>_<'), '>_<')
  assert.equal(cropPlan(800,2400).length,3)
  assert.equal(cropPlan(1200,1200).length,4)
})

const preview = async () => 'data:image/jpeg;base64,YQ=='
const encode = (text: string) => ({ class_type: 'CLIPTextEncode', inputs: { text } })

test('reverse: local PNG text is editable independently of the source metadata', async () => {
  const data = Buffer.from('parameters\0雪山\nNegative prompt: fog\nSteps: 20')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const file = new File([Uint8Array.of(137,80,78,71,13,10,26,10), len, 'tEXt', data, Buffer.alloc(4)], 'winter.png')
  const local = await readReverseFile([file], preview)
  assert.deepEqual(local.draft, { name: 'winter', positive: '雪山', negative: 'fog' })
  local.draft.positive = 'edited'
  assert.equal(local.meta?.positive, '雪山')
  assert.equal(local.meta?.params, 'Steps: 20')
})

test('reverse: missing or broken metadata yields a blank local draft', async () => {
  const local = await readReverseFile([new File([], 'example.jpg')], preview)
  assert.equal(local.meta, null)
  assert.equal(local.draft.positive, '')
  assert.equal(parseReverseMeta({ prompt: '{' }), null)
})

test('reverse: reject unsupported, oversized, multiple and undecodable files', async () => {
  const file = new File([], 'example.png')
  await assert.rejects(readReverseFile([file, file], preview), /一张/)
  await assert.rejects(readReverseFile([new File([], 'other.txt')], preview), /PNG/)
  await assert.rejects(readReverseFile([{ name: 'big.webp', size: 33554433 } as File], preview), /32 MB/)
  await assert.rejects(readReverseFile([file], async () => 'data:,'), /解码失败/)
})

test('reverse: use sampler links rather than node order, also when reopening a shot', () => {
  const graph = { 1: encode('unused'), 2: encode('bad'), 3: encode('good'),
    4: { class_type: 'KSamplerAdvanced', inputs: { positive: ['3', 0], negative: ['2', 0] } } }
  const prompt = JSON.stringify(graph)
  const meta = parseReverseMeta({ prompt })!
  assert.equal(meta.positive, 'good')
  assert.equal(meta.negative, 'bad')
  assert.deepEqual(metaOf(meta.raw), meta)
})

test('reverse: follow conditioning outputs, never use disconnected text on a cycle', () => {
  const graph = { 1: encode('bad'), 2: encode('good'),
    3: { class_type: 'ControlNetApplyAdvanced', inputs: { positive: ['2', 0], negative: ['1', 0] } },
    4: { class_type: 'KSampler', inputs: { positive: ['3', 0], negative: ['3', 1] } } }
  const read = () => parseReverseMeta({ prompt: JSON.stringify(graph) })
  assert.equal(read()?.positive, 'good')
  assert.equal(read()?.negative, 'bad')
  graph[3].inputs.positive = ['3', 0]
  assert.equal(read(), null)
})

test('reverse: NovelAI comment preserves negative prompt on reopen', () => {
  const meta = parseReverseMeta({ Comment: JSON.stringify({ prompt: 'water', uc: 'noise' }) })!
  assert.equal(meta.positive, 'water')
  assert.equal(metaOf(meta.raw)?.negative, 'noise')
})

test('reverse: WebP odd-sized chunk padding, unsigned lengths and EXIF bounds', () => {
  const tiff = Buffer.alloc(55)
  tiff.set([73,73,42,0,8,0,0,0,1,0,105,135,4,0,1,0,0,0,26])
  tiff.set([1,0,134,146,7,0,11,0,0,0,44], 26)
  tiff.write('ASCII\0\0\0cat', 44)
  const webp = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8 '), Buffer.from([1,0,0,0,1,0]),
    Buffer.from('EXIF'), Buffer.from([55,0,0,0]), tiff, Buffer.alloc(1)])
  webp.writeUInt32LE(webp.length - 8, 4)
  assert.equal(exifUserComment(webp), 'cat')
  webp.writeUInt32LE(54, 26)
  assert.equal(exifUserComment(webp), '')
  webp.writeUInt32LE(0x80000000, 16)
  assert.equal(exifUserComment(webp), '')
})

test('reverse: AI drafts retain sections and caption, refuse empty results', () => {
  const result = { name: '', caption: 'A cloud', sections: [{ name: 'Light', tags: ['sun', 'rays'] }], negative: ['fog'] }
  assert.deepEqual(aiDraft(result, 'fallback'), { name: 'fallback', positive: '【Caption】\nA cloud,\n【Light】\nsun, rays', negative: 'fog' })
  assert.throws(() => aiDraft({ ...result, caption: '', sections: [] }, 'fallback'), /未返回提示词/)
})
