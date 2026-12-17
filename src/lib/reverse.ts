import { parseGenMeta, readPngText } from './pngmeta'
import type { GenResult } from './translate'

export interface ReverseDraft { name: string; positive: string; negative: string }

// Keep the local path free of model calls, even when metadata is missing or broken.
export async function readReverseFile(files: File[], preview: (file: File) => Promise<string>) {
  if (files.length !== 1) throw new Error('请一次选择一张图片')
  const file = files[0]
  if (!(file.type ? /^image\/(png|jpeg|webp)$/i.test(file.type) : /\.(png|jpe?g|webp)$/i.test(file.name))) {
    throw new Error('请选择 PNG、JPG 或 WebP 图片')
  }
  if (file.size > 32 * 1024 * 1024) throw new Error('图片过大，请选择不超过 32 MB 的图片')
  const image = await preview(file)
  if (!image.startsWith('data:image/jpeg;base64,')) throw new Error('图片解码失败，请更换图片')
  const meta = await readPngText(file).then(parseReverseMeta).catch(() => null)
  const draft: ReverseDraft = {
    name: file.name.replace(/\.[^.]+$/, '').trim() || '图片反推',
    positive: meta?.positive || '', negative: meta?.negative || '',
  }
  return { image, filename: file.name, draft, meta }
}

// Keep the reverse preview and the saved shot's metadata reader in sync.
export const parseReverseMeta = parseGenMeta

export function aiDraft(result: Pick<GenResult, 'name' | 'caption' | 'sections' | 'negative'>, fallback: string): ReverseDraft {
  const sections = [...result.sections]
  if (result.caption && !sections.some(s => s.name === 'Caption')) sections.unshift({ name: 'Caption', tags: [result.caption] })
  const positive = sections.filter(s => s.tags.some(t => t.trim())).map(s =>
    (s.name ? `【${s.name}】\n` : '') + s.tags.join(', ')).join(',\n')
  if (!positive) throw new Error('模型未返回提示词，请确认所选模型支持看图')
  return { name: result.name.trim() || fallback, positive, negative: result.negative.join(', ') }
}
