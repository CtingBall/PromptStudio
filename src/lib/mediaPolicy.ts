import { bundleLimit, mediaBytes, mediaSide } from '../../community/protocol.ts'

export type ImageLimits = { maxSide: number; maxBytes: number }
export type MediaMode = boolean | ImageLimits
export const defaultLimits = { maxSide: mediaSide, maxBytes: mediaBytes }
export const uploadsPaused = '图片投稿已暂停，可发布纯文字。'
export const publishingPaused = '社区已暂停投稿。'

// An older /media endpoint can advertise storage without returning a policy.
export function readMediaPolicy(response?: { media?: number; policy?: Record<string, unknown> }) {
  const independent = response?.media === 1
  const p = independent ? response?.policy : undefined
  function limit(key: string, min: number, max: number, fallback = max) {
    const value = p?.[key]
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= min ? Math.min(value, max) : fallback
  }
  const media = independent ? {
    maxSide: limit('maxSide', 128, 4096, mediaSide),
    maxBytes: limit('maxBytes', 10000, 384000, mediaBytes),
  } : false as const
  return {
    enabled: p?.enabled !== false, uploads: p?.uploads !== false,
    maxImages: limit('maxImages', 1, 4), bundleLimit: limit('bundleLimit', 2, bundleLimit), media,
    description: media ? `独立存储 · 每张最长边 ${media.maxSide} 像素、最多 ${media.maxBytes / 1000} KB。` : '兼容模式 · 图文共享 64 KB。',
  }
}
