import { createSurface } from '../surface/surface.ts'
import type { Constraint, Surface } from '../surface/types.ts'

/**
 * 两个 hover 反链面共用的浮面骨架：同样的高度/焦点/可拖、同样的指针持有者。
 * 内容、落位约束与各面自己的生命周期由调用方给；别再各抄一遍 holder 和 pointer 监听。
 */
export interface PeekSurfaceOpts {
  content: HTMLElement
  constraints: () => readonly Constraint[]
  title?: string
  anchorOwner?: () => HTMLElement | null
  onMoved: (x: number, y: number) => void
  onDismiss: () => void
  onPointerEnter?: () => void
  onPointerLeave?: () => void
}

export function createPeekSurface(opts: PeekSurfaceOpts): Surface {
  const surface = createSurface({
    content: opts.content,
    constraints: opts.constraints,
    anchorOwner: opts.anchorOwner,
    elevation: 1,
    focus: 'stack',
    draggable: true,
    title: opts.title ?? '',
    onMoved: opts.onMoved,
    onDismiss: opts.onDismiss,
  })
  // 打开那一刻指针就在锚点上（hover 入口）⇒ 至少一枚持有者，浮面才不会「没人要它」
  surface.holders.set('chip', 'pointer')
  surface.el.addEventListener('pointerenter', () => {
    opts.onPointerEnter?.()
    surface.holders.set('surface', 'pointer')
  })
  surface.el.addEventListener('pointerleave', () => {
    opts.onPointerLeave?.()
    surface.holders.release('surface')
  })
  return surface
}
