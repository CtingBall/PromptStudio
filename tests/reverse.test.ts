import test from 'node:test'
import assert from 'node:assert/strict'
import { aiDraft, parseReverseMeta, readReverseFile } from '../src/lib/reverse.ts'
import { exifUserComment, metaOf } from '../src/lib/pngmeta.ts'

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
