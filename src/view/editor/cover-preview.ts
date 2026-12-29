/**
 * **封面拖拽预览**：值控件只上报意图，预览覆盖与「谁负责重画」都归封面层。
 *
 * 覆盖按块存一份（块 id → { 来源属性 id, 首图引用 }），只在根行封面绑定到同一格
 * 属性时生效；读取仍走 `coverDisplayOf`（把覆盖当作首枚引用注入），调用方不摸 DOM。
 * 结束／取消由值控件调 `previewCover(..., undefined)` 清掉，订阅者重画这一行。
 */
import { coverConfigOf, coverDisplayOf, type Block, type CoverDisplay } from '../../core/index.ts'
import type { AssetView } from '../../core/infra/assets.ts'

interface CoverPreview {
  propId: string
  ref: string
}

const previews = new Map<string, CoverPreview>()
const listeners = new Set<(blockId: string, propId: string) => void>()

/** 注册预览变更的订阅者（视图层用它局部重画这一块的封面）；返回退订。 */
export function onCoverPreviewChange(fn: (blockId: string, propId: string) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/**
 * **值控件唯一入口**：上报某个块当前拖拽预览的首图；`ref` 省略＝结束／取消预览。
 * 同一块同一属性同一张图重复上报是空操作，不触发重画。
 */
export function previewCover(blockId: string, propId: string, ref?: string): void {
  if (!blockId) return
  const current = previews.get(blockId)
  if (ref !== undefined && ref !== '') {
    if (current && current.propId === propId && current.ref === ref) return
    previews.set(blockId, { propId, ref })
    emit(blockId, propId)
    return
  }
  if (!current || current.propId !== propId) return
  previews.delete(blockId)
  emit(blockId, propId)
}

/** 这一块、这一属性此刻的预览首图（没有覆盖返回 undefined）。 */
export function coverPreviewRefOf(blockId: string, propId: string): string | undefined {
  const current = previews.get(blockId)
  return current && current.propId === propId ? current.ref : undefined
}

/** 渲染／估高共用的读法：把临时预览注入封面判据，不另写一套解析。 */
export function coverDisplayForView(
  block: Block,
  find: (id: string) => Block | undefined,
  refView: (ref: string) => AssetView,
  automaticProp = '',
): CoverDisplay {
  const propId = coverConfigOf(block)?.prop ?? automaticProp
  const preview = propId ? coverPreviewRefOf(block.id, propId) : undefined
  return coverDisplayOf(block, find, refView, preview, automaticProp)
}

function emit(blockId: string, propId: string): void {
  for (const fn of listeners) fn(blockId, propId)
}
