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

export interface GalleryDropRect {
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * 指针落在缩略图序列里的最终插入下标（`rects` 是当前 DOM 全序，`from` 是拖动源下标）。
 * 同一行按水平中线判前后，换行后按纵向位置判；返回值是移除源之后插回去的最终下标。
 */
export function galleryDropIndex(
  rects: readonly GalleryDropRect[],
  pointer: { x: number; y: number },
  from: number,
): number {
  const others = rects.filter((_, i) => i !== from)
  for (let i = 0; i < others.length; i++) {
    const r = others[i]!
    const withinRow = pointer.y >= r.top && pointer.y <= r.bottom
    if (withinRow ? pointer.x < r.left + (r.right - r.left) / 2 : pointer.y < r.top) return i
  }
  return others.length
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
