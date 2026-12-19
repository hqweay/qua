/**
 * **图片属性（asset + 图片格式）的取值规则**（纯函数，不碰 DOM／模型）。
 *
 * 值走现有 `assetRefsOf` 读法：旧单值字符串读成一张，多张存数组；定义的基数决定
 * 值形状——单值永远只有一张（再加就是替换），多值按追加顺序去重。基数只能由用户在
 * 属性定义里显式改，值控件不得顺手改定义。
 */
import type { Cardinality } from '../../core/index.ts'
import { assetRefsOf, isImageAssetRow } from '../../core/index.ts'

export { isImageAssetRow }

export interface AssetGalleryValue {
  refs: string[]
  value: string | string[] | undefined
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

/** 拖拽重排：只在多值定义下生效；首枚位置变了，封面（读首张）随之改变。 */
export function assetGalleryMove(
  existing: unknown,
  from: number,
  to: number,
  cardinality: Cardinality,
): AssetGalleryValue {
  const refs = assetRefsOf(existing)
  if (cardinality !== 'many') return assetGalleryShape(refs, cardinality)
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from === to ||
    from < 0 ||
    to < 0 ||
    from >= refs.length ||
    to >= refs.length
  ) {
    return assetGalleryShape(refs, 'many')
  }
  const next = refs.slice()
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved!)
  return assetGalleryShape(next, 'many')
}
