/**
 * **图片属性（asset + 图片格式）的多图取值规则**（纯函数，不碰 DOM／模型）。
 *
 * 一个图片属性可以有多张图，值仍走现有 `assetRefsOf` 读法：旧单值字符串读成一张，
 * 多张存数组；定义是单值还是多值决定数组形状何时落地。单值定义里追加到第二张时
 * 只返回 `promoteMany: true`，由调用方把定义切到多值——不发明第二套存储。
 */
import type { Cardinality, FieldRow } from '../../core/index.ts'
import { assetRefsOf } from '../../core/index.ts'

export interface AssetGalleryValue {
  refs: string[]
  value: string | string[] | undefined
  promoteMany: boolean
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
  if (clean.length === 0) return { refs: [], value: undefined, promoteMany: false }
  if (cardinality === 'many') return { refs: clean, value: clean, promoteMany: false }
  if (clean.length === 1) return { refs: clean, value: clean[0]!, promoteMany: false }
  return { refs: clean, value: clean, promoteMany: true }
}

export function assetGalleryAppend(
  existing: unknown,
  added: readonly string[],
  cardinality: Cardinality,
): AssetGalleryValue {
  return assetGalleryShape([...assetRefsOf(existing), ...added], cardinality)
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
