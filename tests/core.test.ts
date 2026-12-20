// Run: npm test  (Node 22.6+ built-in runner, TS stripped natively; no extra deps)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promptFormat, promptKey, parseOne, tagsFromPrompt, serializeTags, sanitizeIdentity, groupTags } from '../src/lib/tags.ts'
import { parseChars, parseLayout, charBoxDesc, textBoxDesc } from '../src/lib/layout.ts'
import { parseGenMeta } from '../src/lib/pngmeta.ts'
import { mossJson, gbcText } from '../src/lib/comfy.ts'
import { fmtDate } from '../src/lib/date.ts'
import { editedField } from '../src/lib/tags.ts'
import { applyFiling, filingSuggestion, draftKey, organizationKey } from '../src/lib/organize.ts'

test('leaving a tag untouched preserves original whitespace; stale input is ignored', () => {
  const caption = '  first line\n  second line  '
  assert.equal(editedField(caption, caption, caption), undefined)
  assert.equal(editedField('更新', '原译', '草稿'), undefined)
  assert.equal(editedField('原译', '原译', ' 新译 '), '新译')
  assert.equal(editedField(caption, caption, 'a\nb'), 'a\nb')
})

test('filing whitelists metadata, ignores model rewrites and preserves both prompts and layout', () => {
  const s: any = {name:'原名', tags:[{en:'a\nb',zh:'原译',weight:1.3,note:'备注',section:'Caption'}], negative:'bad hands', regions:[{text:'原框'}], category:'SFW', labels:['原标签']}
  const before = draftKey(s), key = organizationKey(s), original = s.tags
  const suggestion = filingSuggestion({name:'改名',tags:[],negative:'',regions:[],rating:'?',folder:' 场景 / 城市 ',labels:[{},'夜','夜','原标签']})
  assert.equal(organizationKey(s), key)
  applyFiling(s, suggestion)
  assert.equal(draftKey(s),before)
  assert.equal(s.tags,original)
  assert.notEqual(organizationKey(s),key)
  assert.deepEqual(s.labels,['原标签','夜'])
  assert.equal(s.category,'SFW')
  assert.equal(s.folder,'场景/城市')
  assert.throws(() => filingSuggestion({name:'只返回名字'}))
  s.tags[0].en = '用户新改动'
  assert.notEqual(draftKey(s),before)
})

const noZh = () => ''

test('parseOne weights', () => {
  assert.deepEqual(parseOne('tag'), { en: 'tag', weight: 1 })
  assert.deepEqual(parseOne('(tag:1.3)'), { en: 'tag', weight: 1.3 })
  assert.deepEqual(parseOne('((tag:1.4))'), { en: 'tag', weight: 1.4 })
  assert.equal(parseOne('((tag))').weight, 1.21)
  assert.equal(parseOne('[tag]').weight, 0.91)
})

test('sections round-trip', () => {
  const src = '【Subject & Shot】\n1girl, solo, (from below:1.2),\n【Outfit】\nserafuku, loafers.'
  const tags = tagsFromPrompt(src, noZh)
  assert.deepEqual(tags.map((t) => t.section), ['Subject & Shot', 'Subject & Shot', 'Subject & Shot', 'Outfit', 'Outfit'])
  assert.equal(tags[4].en, 'loafers')
  assert.equal(groupTags(tags).length, 2)
  assert.equal(serializeTags(tags, false), '1girl, solo, (from below:1.2), serafuku, loafers')
  assert.deepEqual(tagsFromPrompt(serializeTags(tags, true), noZh).map((t) => [t.en, t.weight, t.section]),
    tags.map((t) => [t.en, t.weight, t.section]))
})

test('identity filter', () => {
  assert.equal(sanitizeIdentity('red eyes'), null)
  assert.equal(sanitizeIdentity('fox ears'), null)
  assert.equal(sanitizeIdentity('heterochromia'), null)
  assert.equal(sanitizeIdentity('long black hair fluttering'), 'long hair fluttering')
  assert.equal(sanitizeIdentity('long hair'), 'long hair')
  assert.equal(sanitizeIdentity('black hair ribbon'), 'black hair ribbon')
  assert.equal(sanitizeIdentity('serafuku'), 'serafuku')
  assert.equal(sanitizeIdentity('silver-haired'), null)
})

test('parseChars', () => {
  const c = parseChars('花火=hanabi | 1girl | black frilled dress\n狐耳少女：sqxMOSS\n\n')
  assert.equal(c.length, 2)
  assert.deepEqual(c[0], { id: 'A', name: '花火', trigger: 'hanabi', guide: '1girl', outfit: 'black frilled dress' })
  assert.equal(c[1].trigger, 'sqxMOSS')
  assert.equal(c[1].guide, undefined)
})

test('parseLayout scales, clamps and filters', () => {
  const b = parseLayout([
    { n: 1, kind: 'char', cid: 'a', x: 100, y: 0, w: 400, h: 900, desc: 'standing' },
    { kind: 'text', x: 0.1, y: 0.1, w: 0.2, h: 0.1 },                 // text without text → dropped
    { kind: 'obj', x: 0, y: 0, w: 1, h: 1, desc: 'background' },       // full-canvas obj → dropped
    { kind: 'obj', x: 0.9, y: 0.9, w: 0.5, h: 0.5, desc: 'cat' },      // clamped to canvas
  ])
  assert.equal(b.length, 2)
  assert.equal(b[0].x, 0.1); assert.equal(b[0].cid, 'A')
  assert.ok(Math.abs(b[1].w - 0.1) < 1e-9)
})

test('char / text box descriptions', () => {
  const chars = parseChars('花火=hanabi | 1girl | black dress')
  const ch = { id: 'r1', x: 0, y: 0, w: 0.5, h: 1, text: 'hanabi, waving', kind: 'char' as const, cid: 'A' }
  assert.equal(charBoxDesc(ch, chars), 'hanabi, 1girl, wearing black dress, waving')
  const tx = { id: 'r2', x: 0, y: 0, w: 0.2, h: 0.1, text: 'Hi!', kind: 'text' as const, speaker: 'A', desc: 'speech bubble' }
  assert.equal(textBoxDesc(tx, [ch, tx], chars), 'speech bubble, spoken by the character in box 1 (hanabi)')
})

test('PNG params parsing (A1111)', () => {
  const m = parseGenMeta({ parameters: '1girl, solo\nNegative prompt: bad hands\nSteps: 28, Sampler: Euler' })
  assert.ok(m)
  assert.equal(m!.positive, '1girl, solo')
  assert.equal(m!.negative, 'bad hands')
})

test('MOSS JSON uses centered yxyx pixels', () => {
  const set: any = { canvas: { w: 1000, h: 1000 }, regions: [{ id: 'r', x: 0, y: 0, w: 0.5, h: 0.5, text: 'a cat' }] }
  const j = JSON.parse(mossJson(set, 'cap'))
  assert.equal(j.bbox_format, 'yxyx')
  assert.deepEqual(j.items[0].bbox, [-500, -500, 0, 0])
  assert.equal(mossJson(set, 'cap', '<|artist|>x<|/artist|>').split('\n')[0], '<|artist|>x<|/artist|>')
})

test('GBC soft text', () => {
  const set: any = { canvas: { w: 1000, h: 1000 }, chars: [{ id: 'A', name: '花火', trigger: 'hanabi' }],
    tags: [{ en: 'A girl waves.', zh: '', weight: 1, section: 'Caption' }, { en: '1girl', zh: '', weight: 1, section: 'Subject & Shot' }],
    regions: [{ id: 'r', x: 0, y: 0, w: 0.5, h: 1, text: 'waving', kind: 'char', cid: 'A' }] }
  const t = gbcText(set).split('\n')
  assert.equal(t[0], '<gbc bbox=yxyx space=abs_centralized canvas=1000x1000>')
  assert.equal(t[1], '# [image] A girl waves.')
  assert.equal(t[2], 'tags: 1girl')
  assert.equal(t[3], '- [hanabi] [-500,-500,500,0] waving')
  assert.equal(t[4], '  tags: hanabi')
})

test('GBC boxes: tags, duplicate labels, relations, tail', () => {
  const set: any = { canvas: { w: 1000, h: 1000 }, chars: [],
    tags: [{ en: 'Two cats.', zh: '', weight: 1, section: 'Caption' }, { en: 'night', zh: '', weight: 1.2, section: 'Scene' }],
    regions: [
      { id: 'a', x: 0, y: 0, w: 0.5, h: 0.5, text: 'A black cat.', kind: 'obj', label: 'cat', tags: 'black cat, sitting' },
      { id: 'b', x: 0.5, y: 0.5, w: 0.5, h: 0.5, text: 'A white cat.', kind: 'obj', label: 'cat', tags: 'white cat, Sitting, sitting' }],
    relations: [{ ids: ['a', 'b'], text: 'the black cat looks at the white cat' }, { ids: ['a', 'gone'], text: 'x' }] }
  const t = gbcText(set, 'masterpiece, recent, safe').split('\n')
  assert.equal(t[2], 'tags: (night:1.2)')
  assert.equal(t[3], '- [cat 1] [-500,-500,0,0] A black cat.')
  assert.equal(t[4], '  tags: black cat, sitting')
  assert.equal(t[6], '  tags: white cat, sitting')
  assert.equal(t[7], '- relation [cat 1] [cat 2]: the black cat looks at the white cat')
  assert.equal(t[8], 'masterpiece, recent, safe')
  assert.equal(t.length, 9)
})

test('parseGen GBC: box tags, relations, character sections move into the box', async () => {
  // translate.ts pulls in the browser store; give it a minimal window
  const g = globalThis as any
  const mem = new Map<string, string>()
  g.localStorage ??= { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => mem.set(k, v), removeItem: (k: string) => mem.delete(k) }
  g.window ??= { addEventListener() {}, dispatchEvent() {}, setTimeout, clearTimeout }
  const { parseGen } = await import('../src/lib/translate.ts')
  const reply = JSON.stringify({
    caption: 'A girl in the rain.',
    sections: [{ name: 'Scene', tags: ['rain'] }, { name: 'Outfit', tags: ['red coat'] }],
    layout: [{ n: 1, kind: 'char', cid: 'A', x: 0, y: 0, w: 1, h: 1, desc: 'She smiles.', tags: 'smile, umbrella' },
      { n: 2, kind: 'obj', label: 'umbrella', x: 0, y: 0, w: 0.5, h: 0.3, desc: 'A clear umbrella.' }],
    relations: [{ n: [1, 2], text: 'she holds the umbrella' }],
  })
  const r = parseGen(reply, false, true)
  assert.deepEqual(r.sections.map((s) => s.name), ['Scene'])
  assert.deepEqual(r.boxes[0].tags, ['smile', 'umbrella', 'red coat'])
  assert.equal(r.boxes[1].label, 'umbrella')
  assert.deepEqual(r.relations, [{ n: [1, 2], text: 'she holds the umbrella' }])
})

test('fmtDate', () => {
  assert.equal(fmtDate(new Date(2026, 10, 3, 9, 5).getTime()), '2026-11-03')
  assert.equal(fmtDate(new Date(2026, 10, 3, 9, 5).getTime(), true), '2026-11-03 09:05')
})

test('promptKey spots duplicates', () => {
  const a = tagsFromPrompt('1girl, (smile:1.2), Red  Dress', noZh)
  const b = tagsFromPrompt('【Outfit】\nred dress,\n【Subject】\n1girl, (smile:1.2)', noZh)
  assert.equal(promptKey(a, 'bad hands, blurry'), promptKey(b, 'blurry,bad hands'))
  assert.notEqual(promptKey(a), promptKey(tagsFromPrompt('1girl, smile, red dress', noZh)))
  assert.notEqual(promptKey(a, 'x'), promptKey(a, 'y'))
})

test('genInfo: A1111 model / loras / params', async () => {
  const { genInfo } = await import('../src/lib/pngmeta.ts')
  const i = genInfo('1girl, <lora:hanabi_v2:0.8>\nNegative prompt: bad\nSteps: 28, Sampler: Euler a, CFG scale: 5.5, Seed: 42, Size: 832x1216, Model: animagine-xl-4.0, Lora hashes: "hanabi_v2: abc, style: def"')!
  assert.equal(i.model, 'animagine-xl-4.0')
  assert.deepEqual(i.loras.map((l) => l.name), ['hanabi_v2', 'style'])
  assert.equal(i.loras[0].weight, 0.8)
  assert.equal(i.steps, 28); assert.equal(i.cfg, 5.5); assert.equal(i.seed, '42'); assert.equal(i.size, '832x1216')
})

test('genInfo: ComfyUI graph', async () => {
  const { genInfo } = await import('../src/lib/pngmeta.ts')
  const g = { 1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sdxl\\noob.safetensors' } },
    2: { class_type: 'LoraLoader', inputs: { lora_name: 'chars/sqx.safetensors', strength_model: 0.9, model: ['1', 0] } },
    3: { class_type: 'KSampler', inputs: { seed: 7, steps: 20, cfg: 4, sampler_name: 'euler', scheduler: 'normal', denoise: 1 } },
    4: { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1024 } } }
  const i = genInfo(JSON.stringify(g))!
  assert.equal(i.model, 'noob'); assert.equal(i.loras[0].name, 'sqx'); assert.equal(i.loras[0].weight, 0.9)
  assert.equal(i.steps, 20); assert.equal(i.seed, '7'); assert.equal(i.size, '1024x1024')
})

test('promptFormat guesses writing style', () => {
  const t = (en: string, section?: string) => ({ en, section })
  assert.equal(promptFormat([t('1girl'), t('solo')]), 'tags')
  assert.equal(promptFormat([t('A girl stands on the rooftop at dusk, wind in her hair.')]), 'natural')
  assert.equal(promptFormat([t('1girl'), t('solo'), t('masterpiece'), t('she is looking back over her shoulder')]), 'mixed')
  assert.equal(promptFormat([t('a quiet street', 'Caption'), t('1girl')]), 'gbc')
})

test('exif UserComment (JPEG)', async () => {
  const { exifUserComment } = await import('../src/lib/pngmeta.ts')
  const text = 'a cat\nSteps: 20'
  const uc = [...Buffer.from('UNICODE\0'), ...Buffer.from(text, 'utf16le').swap16()]
  // TIFF LE: header, IFD0 with ExifIFD pointer, Exif IFD with UserComment
  const tiff: number[] = [0x49, 0x49, 42, 0, 8, 0, 0, 0]
  const w16 = (v: number) => [v & 255, v >> 8], w32 = (v: number) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24]
  tiff.push(...w16(1), ...w16(0x8769), ...w16(4), ...w32(1), ...w32(26), ...w32(0))        // IFD0 @8 → exif @26
  tiff.push(...w16(1), ...w16(0x9286), ...w16(7), ...w32(uc.length), ...w32(44), ...w32(0)) // exif IFD @26 → data @44
  tiff.push(...uc)
  const app1 = [...Buffer.from('Exif\0\0'), ...tiff]
  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 255, ...app1, 0xff, 0xd9])
  assert.equal(exifUserComment(jpg), text)
})

test('civitai query / url', async () => {
  const { civitaiQuery, civitaiUrl, genInfo } = await import('../src/lib/pngmeta.ts')
  assert.equal(civitaiQuery('hanabi_v2-000012'), 'hanabi')
  assert.equal(civitaiQuery('animagineXL_v31_fp16'), 'animagineXL')
  assert.match(civitaiUrl({ name: 'x', hash: 'abcdef1234', site: 'red' }), /^https:\/\/civitai\.red\/search\/models\?query=abcdef1234$/)
  assert.equal(civitaiUrl({ name: 'x', site: 'blue', links: { x: 'https://civitai.com/models/1' } }), 'https://civitai.com/models/1')
  const i = genInfo('a\nSteps: 20, Model hash: 1a2b3c4d5e, Model: foo, Lora hashes: "bar: 9f8e7d6c5b4a"')!
  assert.equal(i.modelHash, '1a2b3c4d5e'); assert.equal(i.loras[0].hash, '9f8e7d6c5b4a')
})

test('set status: new → seen → copied → shot', async () => {
  const { setStatus, markSeen, markCopied } = await import('../src/lib/usage')
  const s: any = { id: 'x', name: 'n', tags: [], negative: '', createdAt: 0, updatedAt: 0 }
  assert.equal(setStatus(s), 'new')
  markSeen(s); assert.equal(setStatus(s), 'seen')
  const seen = s.seenAt; markSeen(s); assert.equal(s.seenAt, seen)
  markCopied(s); assert.equal(setStatus(s), 'copied')
  s.shots = [{ id: 'i', at: 1 }]; assert.equal(setStatus(s), 'shot')
})

test('explorer selection: click / ctrl / shift / keyboard / freeName', async () => {
  const { useSelection, freeName, FK, isFolderKey, folderOf } = await import('../src/lib/explorer.ts')
  const items = ['f:a', 's1', 's2', 's3', 's4']
  const S = useSelection(() => items)
  const k = (shift = false, ctrl = false) => ({ shiftKey: shift, ctrlKey: ctrl, metaKey: false })
  assert.equal(S.click(k(), 's1'), true)
  assert.deepEqual(S.sel.value, ['s1'])
  S.click(k(true), 's3')
  assert.deepEqual(S.sel.value, ['s1', 's2', 's3'])
  S.click(k(false, true), 's2')
  assert.deepEqual(S.sel.value, ['s1', 's3'])
  S.click(k(true, true), 's4')            // ctrl+shift adds a range from the anchor (s2)
  assert.deepEqual(S.sel.value, ['s1', 's3', 's2', 's4'])
  S.click(k(), 's2'); S.move(1, true); S.move(1, true)
  assert.deepEqual(S.sel.value, ['s2', 's3', 's4'])
  S.move(-1e9, false)
  assert.deepEqual(S.sel.value, ['f:a'])
  S.all(); assert.equal(S.sel.value.length, 5)
  assert.equal(freeName(['新建文件夹', 'x/新建文件夹'], ''), '新建文件夹 (2)')
  assert.equal(freeName(['新建文件夹'], 'x'), '新建文件夹')
  assert.ok(isFolderKey(FK + 'a/b') && folderOf(FK + 'a/b') === 'a/b')
})
