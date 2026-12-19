/**
 * **图片属性（asset + 图片格式）的取值规则**（纯函数，不碰 DOM／模型）。
 *
 * 值走现有 `assetRefsOf` 读法：旧单值字符串读成一张，多张存数组；定义的基数决定
 * 值形状——单值永远只有一张（再加就是替换），多值按追加顺序去重。基数只能由用户在
 * 属性定义里显式改，值控件不得顺手改定义。
 */
import type { Cardinality, FieldRow } from '../../core/index.ts'
import { assetRefsOf } from '../../core/index.ts'

export interface AssetGalleryValue {
  refs: string[]
  value: string | string[] | undefined
}

/** `asset` 且图片格式（未写 `_format` 按该 kind 的缺省格式 image 解释） */
export function isImageAssetRow(row: Pick<FieldRow, 'kind' | 'format'>): boolean {
  return row.kind === 'asset' && (row.format === undefined || row.format === 'image')
}

function uniqueRefs(refs: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const ref of refs) {
    if (ref === '' || seen.has(ref)) continue
    seen.add(ref)
    out.push(ref)
  }
  return out
}

export function assetGalleryShape(refs: readonly string[], cardinality: Cardinality): AssetGalleryValue {
  const clean = uniqueRefs(refs)
  if (clean.length === 0) return { refs: [], value: undefined }
  if (cardinality === 'many') return { refs: clean, value: clean }
  return { refs: [clean[0]!], value: clean[0]! }
}

export function assetGalleryAppend(
  existing: unknown,
  added: readonly string[],
  cardinality: Cardinality,
): AssetGalleryValue {
  if (cardinality === 'many') return assetGalleryShape([...assetRefsOf(existing), ...added], 'many')
  const next = uniqueRefs(added)
  return assetGalleryShape(next.length > 0 ? next : assetRefsOf(existing), 'one')
}

export function assetGalleryRemove(
  existing: unknown,
  index: number,
  cardinality: Cardinality,
): AssetGalleryValue {
  const refs = assetRefsOf(existing)
  const next = refs.filter((_, i) => i !== index)
  return assetGalleryShape(next, cardinality)
}
