import { maxWithPreview, previewPrefix } from '../../community/protocol.ts'
import { makePreview, type Post } from './community.ts'
import { getImage } from './imagedb.ts'

// Keep null slots: missing photos must never shift the following group's image.
export async function prepareParts(ids: (string | null)[], post: Post, cover?: string, stale = () => false) {
  const partImages = Array<string | null>(ids.length).fill(null)
  const base = JSON.stringify({ ...post, preview: cover, partImages })
  let room = maxWithPreview - new TextEncoder().encode(base).length
  let remaining = ids.filter(Boolean).length
  for (const [i, id] of ids.entries()) {
    if (stale()) break
    if (!id) continue
    // Replace a JSON null with a quoted data URL, rounding base64 to whole blocks.
    const allowance = Math.floor((room / remaining-- + 2 - previewPrefix.length) / 4) * 3
    if (allowance < 32) continue
    try {
      const source = await getImage(id)
      if (!source || stale()) continue
      const image = await makePreview(source, allowance)
      room -= image.length - 2
      partImages[i] = image
    } catch { /* The caller counts and identifies any skipped images. */ }
  }
  return partImages
}
