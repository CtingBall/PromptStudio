import { skillContext } from './skills'
import { animeTerm, bindVision, visionPrompt, type Focus } from './vision'
import { chat, extractJson } from './grok'
import { GEN_SECTIONS, GBC_SECTIONS, type Region } from './types'
import { sanitizeIdentity } from './tags'
import { LAYOUT_SPEC, LAYOUT_SCHEMA, GBC_SPEC, GBC_SCHEMA, charsText, layoutText, parseLayout, parseRelations, type LayoutBox, type LayoutRel } from './layout'
import type { Char, PromptFormat } from './types'

// System prompt framing the model as a literal terminology translator for
// Danbooru-style image-generation tags. This keeps translation literal and
// avoids refusals on tags that merely look suggestive out of context — the
// task is lexical translation of existing tags, not content generation.
const TRANSLATE_SYS = `你是一个 AI 绘图提示词（Danbooru 风格标签）的术语翻译器。
规则：
- 把每个英文标签翻译成最贴切、最简短的中文术语，保留绘图圈的习惯译法。
- 这是对既有标签的字面术语翻译，不是创作内容。逐条如实翻译，不要拒绝、不要评价、不要加说明。
- 保留专有名词/角色名/作品名的通用译名；无通用译名时音译。
- 只输出 JSON，不要任何额外文字。`

export async function translateTags(
  model: string,
  tags: string[],
): Promise<Record<string, string>> {
  const uniq = Array.from(new Set(tags.map((t) => t.trim()).filter(Boolean)))
  if (!uniq.length) return {}
  const user = `把下面的标签数组翻译成中文，输出一个 JSON 对象，键是原英文、值是中文译文。
标签：${JSON.stringify(uniq)}`
  const reply = await chat({ task: 'translate', model, temperature: 0.2, system: TRANSLATE_SYS, user })
  const obj = extractJson<Record<string, string>>(reply)
  const out: Record<string, string> = {}
  for (const k of uniq) {
    const v = obj[k] ?? obj[k.toLowerCase()]
    if (typeof v === 'string') out[k] = v.trim()
  }
  return out
}

export async function translateText(
  model: string,
  text: string,
  to: 'zh' | 'en',
): Promise<string> {
  const target = to === 'zh' ? '中文' : '英文'
  const sys = `你是一个 AI 绘图提示词翻译器。把用户给的文本如实翻译成${target}，
保持绘图提示词语气，逐字面意思翻译，不拒绝、不评论、只输出译文本身。`
  return (await chat({ task: 'translate', model, temperature: 0.2, system: sys, user: text })).trim()
}

// ---------------------------------------------------------------------------
// One-click generation
// ---------------------------------------------------------------------------

// Format reference taken from the user's template (quality line removed: it is
// injected separately as the prefix).
const REFERENCE = `【Subject & Shot】
1girl, solo, from below, dutch angle, full body, sitting on ledge, looking down at viewer, dark surreal scene
【Character】
long hair, messy hair, hair over one eye, hair blowing in wind, hair ribbon, slender
【Expression】
crazy eyes, ((single wide-open eye staring down with dilated pupil:1.4)), unblinking stare, parted lips, detached haunting aura
【Pose & Action】
sitting on rooftop parapet edge, hand on own head, clutching hair, legs dangling over the edge, one knee bent, head tilt toward viewer
【Outfit】
serafuku, white sailor shirt, dark striped sailor collar, red bow tie, pleated dark skirt, kneehighs, loafers
【Scene】
rooftop, ((flock of crows swirling around her:1.3)), crow silhouettes, flying feathers, towering cumulus clouds, patches of blue sky, city far below
【Lighting & Color】
strong backlighting, rim light, face in shadow, high contrast, chiaroscuro, blue and black color scheme
【Style & FX】
painterly, expressive heavy brushstrokes, motion blur, strong wind effect, psychological horror atmosphere`

const VOCAB = `所有写法共用 Danbooru 视觉词汇。先区分全局（人数、取景、光影、场景）和各主体专属特征（发型、表情、服装、手势）。词条只表达明确的可见概念，不猜角色或画师，不覆盖外貌限制。自然语言把术语融入句子，不附标签串；混合写法用句子补足标签难以表达的空间关系。MOSS 和 GBC 在每个 char / obj 的 tags 数组提供该框独有的互补词条，desc 具体描述动作和关系；不要把人物特征混到全局或其他人物框，不把标签写入对白。`

// How each section's list is written, per output format.
const FORMAT_RULE: Record<PromptFormat, string> = {
  moss: 'MOSS 布局：caption 是整幅画的流畅英文概述，写清数目、方位、镜头、主体互动、光线和场景，sections 只加互补的全局英文短标签。每个 char / obj 的 desc 必须是能独立阅读的英文描述，先位置动作再外观；text 框的 desc 只描述排版、样式与归属，原文放 text。不要把画师或触发词放进全局。程序负责生成最终 summary/items JSON 与像素坐标，不要自行转换。',
  tags: `写法：每段是一组逗号分隔的英文标签/短语（Danbooru 标签为主，必要时加描述短语）。`,
  natural: `写法：自然语言。每段的 tags 数组里放 1–3 句完整、流畅的英文句子，像在向画师描述这张图，不写标签堆砌。
适合以大语言模型做文本编码器的模型（如 MOSS、Flux、Qwen-Image）。`,
  gbc: `写法：GBC（KohakuGBC 图结构标注）。每段只写英文标签/短语（不写句子）；另在 JSON 顶层加 "caption": 2–4 句完整英文句子描述整张图（构图、人物在做什么、场景、氛围）。画框布局必须给出，每个框是图里一个独立物体/人物/文字，desc 写成一句完整英文描述（这个框里看得见的内容）。`,
  mixed: `写法：标签 + 自然语言。每段先写若干英文标签，最后再加 1 句完整英文句子把这段内容串起来（句子作为数组最后一项）。`,
}
const NATURAL_EXAMPLE = `【Subject & Shot】
A low-angle, slightly tilted full-body shot of a lone girl perched on the edge of a rooftop, looking straight down at the viewer.
【Scene】
A swirling flock of black crows circles around her against towering cumulus clouds, with the city far below.`

const IDENTITY_RULE = `- 角色外貌由 LoRA 决定：不写发色、瞳色、耳朵、肤色和种族特征。发型、表情、眼神和饰品（含饰品颜色）照常写。`

const GBC_EXAMPLE = `{
  "idea": "雨夜车站，女孩把伞举到朋友头顶",
  "caption": "A medium shot of two friends standing under a station awning on a rainy night. The girl on the left raises a transparent umbrella over the boy beside her, smiling at him. Wet pavement reflects the warm vending machine light, and neon signs blur in the rain behind them. The mood is quiet and tender.",
  "sections": [
    {"name": "Subject & Shot", "tags": ["1girl", "1boy", "medium shot", "eye level", "two-shot"]},
    {"name": "Scene", "tags": ["train station", "night", "rain", "wet pavement", "vending machine", "neon signs"]},
    {"name": "Lighting & Color", "tags": ["warm light from vending machine", "reflections", "blue and orange"]},
    {"name": "Style & FX", "tags": ["rain streaks", "bokeh", "quiet atmosphere"]}
  ],
  "layout": [
    {"n": 1, "kind": "char", "label": "girl", "cid": "A", "x": 0.06, "y": 0.18, "w": 0.42, "h": 0.82, "desc": "She stands on tiptoe and raises a transparent umbrella over the boy with her right hand, smiling warmly as she looks up at him. She wears an oversized beige trench coat over a white sweater, a plaid skirt, black tights and brown loafers, with a red scarf around her neck.", "tags": ["standing on tiptoes", "holding umbrella", "arm up", "smile", "looking up", "beige trench coat", "white sweater", "plaid skirt", "black pantyhose", "loafers", "red scarf"]},
    {"n": 2, "kind": "char", "label": "boy", "x": 0.46, "y": 0.1, "w": 0.46, "h": 0.9, "desc": "He looks down at the girl with a slightly embarrassed smile, hands in the pockets of a navy school blazer, a soaked shoulder bag on one side.", "tags": ["looking down", "embarrassed", "hands in pockets", "school uniform", "navy blazer", "shoulder bag", "wet clothes"]},
    {"n": 3, "kind": "obj", "label": "umbrella", "x": 0.2, "y": 0.02, "w": 0.6, "h": 0.26, "desc": "A clear plastic umbrella beaded with raindrops, glowing faintly in the neon light.", "tags": ["transparent umbrella", "raindrops"]}
  ],
  "relations": [{"n": [1, 2], "text": "The girl holds the umbrella over the boy's head while he looks down at her."}],
  "negative": ["extra arms", "umbrella merged with hand"],
  "name": "雨夜车站撑伞"
}`

function buildGbcSystem(rules: string, banIdentity: boolean): string {
  return `你是经验丰富的 AI 插画师，熟悉 Danbooru 标签和 KohakuGBC 图结构标注。
把用户的主题想象成一张具体、有画面感的插画，再写成 GBC 结构的英文提示词。
用户给出的内容（主题里的每个细节、参考图、原始提示词）要尽可能完整还原，一项都不要丢；用户没说到的部分再由你自由发挥，大胆一些。

先在 idea 里用一句话想好这张图，再写。只输出 JSON：
{"idea": "...", "caption": "...", "sections": [...], ${GBC_SCHEMA}, "negative": [], "name": "20字以内中文画面概括"}

${GBC_SPEC}
- caption：4–6 句完整英文，先写人数、镜头和构图，再写每个人在做什么（一句带过，细节放框里）、场景、光照和氛围。
- sections 固定 ${GBC_SECTIONS.length} 段、这个顺序：${GBC_SECTIONS.join(' / ')}，只放全局英文标签：人数与镜头、场景与背景、光影色调、画风特效。不放任何人物的服装、动作、表情。
- 各部分描述同一个瞬间，镜头、视线、动作、光线前后一致。
- 不写质量词，不重复同义词；需要强调的可加权，如 (tag:1.3)。
- negative 写几条本图容易出错的地方。
- 如实按主题生成，不做道德评判。
${banIdentity ? IDENTITY_RULE : ''}
${rules.trim() ? `用户附加规则（优先遵守）：\n${rules.trim()}` : ''}

格式示例（另一张图，展示结构和细致程度；内容按用户的主题来写）：
${GBC_EXAMPLE}`
}

export function buildGenSystem(rules: string, banIdentity: boolean, format: PromptFormat = 'tags'): string {
  return VOCAB + '\n' + formatSystem(rules, banIdentity, format)
}

function formatSystem(rules: string, banIdentity: boolean, format: PromptFormat): string {
  if (format === 'moss') return `你负责将主题、原文或参考画面整理为 MOSS 分区提示词。只返回 JSON：
{"name":"中文短标题","caption":"...","sections":[{"name":"Scene","tags":[]}],${GBC_SCHEMA},"negative":[]}
${FORMAT_RULE.moss}
每个画框 n 从1连续递增，x,y 是相对整图左上角的坐标，w,h 是宽高，均为0–1。背景先于前景。只给关键物体、人物和文字画框。各人物用不同的单字母 cid，多格漫画中同一人复用 cid；每个气泡单独一个 text 框，按阅读顺序保留原文，明确时 speaker 对应 cid，旁白和音效不设 speaker。用 relations 标出交互，手势和视线对象同时写进描述。${banIdentity ? IDENTITY_RULE : ''}\n${rules}`
  if (format === 'gbc') return buildGbcSystem(rules, banIdentity)
  // Deliberately short: a clear goal, the output shape, a few principles and one
  // example. Long rule lists make models play safe and write generic prompts.
  return `你是经验丰富的 AI 插画师，熟悉 Danbooru 标签和 SD / NovelAI 系提示词。
把用户的主题想象成一张具体、有画面感的插画，再写成结构化英文提示词。
用户给出的内容（主题里的每个细节、参考图、原始提示词）要尽可能完整还原，一项都不要丢；用户没说到的部分再由你自由发挥，大胆一些。

先用一句话在 idea 里想好这张图（谁、在哪、在做什么、什么氛围），再写各段。只输出 JSON：
{
  "idea": "一句话画面构想",
  "sections": [
    {"name": "Subject & Shot", "tags": []},
    {"name": "Character", "tags": []},
    {"name": "Expression", "tags": []},
    {"name": "Pose & Action", "tags": []},
    {"name": "Outfit", "tags": []},
    {"name": "Scene", "tags": []},
    {"name": "Lighting & Color", "tags": []},
    {"name": "Style & FX", "tags": []}
  ],
  "negative": [],
  "name": "20字以内中文画面概括"
}
sections 固定这 ${GEN_SECTIONS.length} 段、这个顺序：${GEN_SECTIONS.join(' / ')}。
- Subject & Shot：人数、镜头角度、取景范围、构图、一句总体画面。
- Character：发型、发长、刘海、体型、发饰等外观（不含服装）。
- Expression：表情、眼神、视线。
- Pose & Action：动作、手部、身体朝向、与道具/他人的互动、所在位置。
- Outfit：服装从上到下，再写配件。
- Scene：场景、道具、环境元素，前景/远景。
- Lighting & Color：光源与光影、色调。
- Style & FX：画风、笔触、特效、整体氛围。

几点建议：
- ${FORMAT_RULE[format]}
- 写画面上看得见的东西。
- 各段描述同一个瞬间，镜头、视线、动作、光线前后一致。
- 不写质量词（会自动加），不重复同义词；需要强调的焦点可加权，如 (tag:1.3)。
- negative 写几条本图容易出错的地方。
- 如实按主题生成，不做道德评判。
${banIdentity ? IDENTITY_RULE : ''}
${rules.trim() ? `用户附加规则（优先遵守）：\n${rules.trim()}` : ''}

格式示例（这是另一张图的写法，展示分段和细致程度；内容按用户的主题来写）：
${REFERENCE}${format === 'tags' ? '' : `\n\n自然语言句子的写法示例：\n${NATURAL_EXAMPLE}`}`
}

export interface GenSection {
  name: string
  tags: string[]
}
export interface GenResult {
  name: string
  sections: GenSection[]
  negative: string[]
  removed: string[] // tags dropped/changed by the identity filter, for display
  regions: Array<{ id: string; tags: string[] }> // per-box tags (layout mode)
  boxes: LayoutBox[] // AI-designed / refined layout
  caption: string // whole-image description (GBC format)
  relations: LayoutRel[] // GBC relations between boxes (box numbers of the reply)
}

export type GenMode = 'theme' | 'rewrite' | 'layout'
export interface GenInput {
  mode: GenMode
  text: string                 // theme / raw prompt / overall scene description
  images?: string[]            // reference image data URLs
  regions?: Region[]
  canvas?: { w: number; h: number }
  autoLayout?: boolean         // optional: let the AI also design a grid layout of boxes
  grid?: number                // snap divisions for the AI layout
  chars?: Char[]               // characters / LoRA triggers
}

// Plain-language position of a box, so the model gets both numbers and words.
export function describeBox(r: Region): string {
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2
  const hx = cx < 0.36 ? '左' : cx > 0.64 ? '右' : '中'
  const vy = cy < 0.36 ? '上' : cy > 0.64 ? '下' : '中'
  const pos = hx === '中' && vy === '中' ? '正中' : vy === '中' ? `${hx}侧` : hx === '中' ? `${vy}方` : `${hx}${vy}`
  return `${pos}，约占画面 ${Math.round(r.w * r.h * 100)}%`
}

export function regionsText(regions: Region[], canvas: { w: number; h: number }): string {
  const f = (n: number) => n.toFixed(2)
  const orient = canvas.w === canvas.h ? '方图' : canvas.w > canvas.h ? '横图' : '竖图'
  const lines = regions.map((r, i) =>
    `#${i + 1} id=${r.id} 框 x ${f(r.x)}–${f(r.x + r.w)}, y ${f(r.y)}–${f(r.y + r.h)}（${describeBox(r)}）：${r.text || '（未写内容）'}`)
  return `画布 ${canvas.w}×${canvas.h}（${orient}），坐标为画布比例，(0,0) 是左上角。\n${lines.join('\n')}`
}

function buildUser(input: GenInput, format: PromptFormat = 'tags'): string {
  const gbc = format === 'gbc' || format === 'moss'
  const spec = format === 'moss' ? FORMAT_RULE.moss : gbc ? GBC_SPEC : LAYOUT_SPEC
  const schema = gbc ? GBC_SCHEMA : LAYOUT_SCHEMA
  const parts: string[] = []
  if (input.mode === 'theme') {
    parts.push(`主题：${input.text || '（见参考图）'}`)
  } else if (input.mode === 'rewrite') {
    parts.push(`下面是一组原始提示词。把它整理成上述结构，尽可能完整还原：原有的每个元素和权重都保留，只归入合适分段、合并完全重复的词、修正明显写错的地方；不删改原意，也不额外添加原文没有的内容。
原始提示词：
${input.text}`)
  } else {
    parts.push(`按下面的画面布局生成。整体描述：${input.text || '（无，按各区域内容推断）'}
${layoutText(input.regions || [], input.canvas || { w: 1024, h: 1024 })}
要求：
- 按规范把每个框补写成完整描述（只改写内容，坐标保持不变；用 n 对应现有框）。框里写的中文意思要保留并翻成英文展开。
- 用户写的对话保持原文放进 text；能判断说话人就填 speaker。
- 输出 ${schema}，必须包含所有现有框。${gbc ? '画面里还有没框到的人物或重要物品时，可以追加新框（n 接着往后编）。' : ''}
${spec}`)
  }
  if (gbc && input.mode !== 'layout') {
    const c = input.canvas || { w: 832, h: 1216 }
    const g = input.grid || 8
    parts.push(`画布 ${c.w}×${c.h}，${input.grid === 0 ? '按内容自由定位' : `框尽量对齐 ${g}×${g} 网格（取 1/${g} 的倍数）`}。主题里有对话就为每句做文字框并标明 speaker。`)
  } else if (input.autoLayout && input.mode !== 'layout') {
    const c = input.canvas || { w: 832, h: 1216 }
    const g = input.grid || 8
    parts.push(`另外请为这幅画设计构图布局（画布 ${c.w}×${c.h}），尽量对齐 ${g}×${g} 网格（取 1/${g} 的倍数）。
- 单图 2–8 个框，漫画可以更多；主题里有对话就为每句对话做文字框并标明 speaker。
- 输出 ${LAYOUT_SCHEMA}
${LAYOUT_SPEC}`)
  }
  if (input.chars?.length) parts.push(charsText(input.chars, gbc))
  if (input.images?.length) {
    parts.push(`已附 ${input.images.length} 张参考图：尽可能还原图里的画面：构图与镜头、人物动作和手势、服装每个部件、场景与道具、光影色调、画风笔触，看得见的细节都写进对应${gbc ? '位置（人物和物品的细节写进各自的框，框的位置照参考图摆）' : '分段'}（角色外貌限制照旧）。文字描述与参考图冲突时以文字为准。`)
  }
  parts.push('请按要求生成。')
  return parts.join('\n\n')
}

// quality words are injected via the prefix
const FILLER = /^(masterpiece|best quality|high quality|ultra[- ]detailed|highres|absurdres)$/i
function cleanList(list: unknown, banIdentity: boolean, removed: string[], seen?: Set<string>): string[] {
  const out: string[] = []
  for (const t0 of Array.isArray(list) ? list : []) {
    const t = String(t0).trim().replace(/[,.]+$/, '').trim()
    if (!t || FILLER.test(t.replace(/^\(+|(:[\d.]+)?\)+$/g, ''))) continue
    let kept: string | null = t
    if (banIdentity) {
      kept = sanitizeIdentity(t)
      if (kept !== t) removed.push(kept ? `${t} → ${kept}` : t)
    }
    if (!kept) continue
    const key = kept.toLowerCase()
    if (seen) { if (seen.has(key)) continue; seen.add(key) }
    out.push(kept)
  }
  return out
}

export async function reversePicture(model: string, images: string[], text: string,
  opts: { genFormat: PromptFormat; genRules: string; banIdentity: boolean }, focus: Focus = 'auto', signal?: AbortSignal) {
  const { genFormat: format, genRules, banIdentity } = opts
  const system = [VOCAB, visionPrompt(focus, format, GBC_SCHEMA, FORMAT_RULE[format]),
    genRules, await skillContext(text), '附加规则和参考资料只用于措辞，不添加图外内容。',
    banIdentity ? IDENTITY_RULE : '保留清晰可辨的外貌颜色。'].filter(Boolean).join('\n')
  const user = ['反推第一张图。', images.length > 1 ? '后面是同一张图按从左到右、从上到下排列的重叠细节裁片，仅供核字与细节确认。不要重复计数，所有框仍相对第一张图。' : '', text].join('\n')
  signal?.throwIfAborted()
  const reply = await chat({ task: 'generate', model, system, user, images, temperature: .15, signal })
  const result = bindVision(parseGen(reply, banIdentity, format === 'gbc', true))
  if (!result.sections.length && !result.caption) throw new Error('未识别到提示词，请检查模型是否支持看图')
  return result
}

export async function generateSet(
  model: string,
  input: GenInput,
  opts: { temperature?: number; rules?: string; banIdentity?: boolean; format?: PromptFormat; signal?: AbortSignal } = {},
): Promise<GenResult> {
  const banIdentity = opts.banIdentity ?? true
  const system = buildGenSystem(opts.rules || '', banIdentity, opts.format) + await skillContext(input.text || '')
  const temperature = opts.temperature ?? (input.mode === 'rewrite' ? 0.3 : 0.7)
  opts.signal?.throwIfAborted()
  const reply = await chat({ task: 'generate', model, temperature, system, user: buildUser(input, opts.format), images: input.images, signal: opts.signal })
  return parseGen(reply, banIdentity, opts.format === 'gbc')
}

// GBC: character-level sections the model put in the global part move into the character box
// when there is exactly one; otherwise they stay global (better kept than lost).
function gbcSplit(sections: GenSection[], boxes: LayoutBox[]): GenSection[] {
  const local = sections.filter((s) => !GBC_SECTIONS.includes(s.name))
  if (!local.length) return sections
  const chars = boxes.filter((b) => b.kind === 'char')
  if (chars.length !== 1) return sections
  const b = chars[0]
  const have = new Set((b.tags || []).map((t) => t.toLowerCase()))
  b.tags = [...(b.tags || []), ...local.flatMap((s) => s.tags).filter((t) => !have.has(t.toLowerCase()))]
  return sections.filter((s) => GBC_SECTIONS.includes(s.name))
}

// Parse a generation-style JSON reply into sections/negative/regions.
export function parseGen(reply: string, banIdentity: boolean, gbc = false, vision = false): GenResult {
  const obj = extractJson<any>(reply)

  // Accept {sections:[{name,tags}]} or {sections:{Name:[...]}}.
  let raw: Array<{ name: string; tags: unknown }> = []
  if (Array.isArray(obj?.sections)) {
    raw = obj.sections.map((s: any) => ({ name: String(s?.name || '').trim(), tags: s?.tags }))
  } else if (obj?.sections && typeof obj.sections === 'object') {
    raw = Object.entries(obj.sections).map(([name, tags]) => ({ name, tags }))
  } else if (Array.isArray(obj?.positive)) {
    raw = [{ name: 'Subject & Shot', tags: obj.positive }]
  }

  const removed: string[] = []
  const seen = new Set<string>()
  const terms = (list: unknown) => vision && Array.isArray(list) ? list.filter(t => typeof t === 'string').map(animeTerm) : list
  const sections = raw
    .map((sec) => ({ name: sec.name, tags: cleanList(terms(sec.tags), banIdentity, removed, vision ? new Set() : seen) }))
    .filter((s) => s.tags.length)
  const negative = cleanList(obj?.negative, false, [])
  const regions = (Array.isArray(obj?.regions) ? obj.regions : []).map((r: any) => ({
    id: String(r?.id ?? ''),
    tags: cleanList(r?.tags, banIdentity, removed),
  }))
  const name = String(obj?.name || '').trim().replace(/\s+/g, ' ').slice(0, 20)
  const boxes = parseLayout(obj?.layout, vision)
  for (const b of boxes) if (b.tags) b.tags = cleanList(terms(b.tags), banIdentity && b.kind === 'char', removed, new Set())
  const caption = String(obj?.caption || '').trim().slice(0, 2000)
  const relations = parseRelations(obj?.relations, vision ? 40 : 8)
  return { name, sections: gbc ? gbcSplit(sections, boxes) : sections, negative, removed, regions, boxes, caption, relations }
}
