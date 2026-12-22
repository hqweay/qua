/**
 * 导轨的**跨段悬停**：同一条线被切成多段、分散在多行上，单段的 `:hover` 只能亮自己。
 * 给同 id 的所有可见段一起加 `.hot`，看起来才是「一整条线在响应」。
 *
 * 两个宿主共用这一份：编辑器（`editor-events`）与读态行投影（`renderBlockRows` 的卡片/导图/导出面）。
 * 后者没有编辑器事件表，只接点击不接悬停就会退化成「只亮被指着的那一段」。
 */
import { EDIT_ISLAND_ATTR } from './block-dom.ts'

/** 容器（或其祖先）所在的那座编辑岛；主编辑器不在岛里 ⇒ null。 */
function ownIslandOf(el: Element): Element | null {
  return el.closest(`[${EDIT_ISLAND_ATTR}]`)
}

/**
 * 给同一个祖先的**所有**导轨段点亮/熄灭。
 *
 * ⚠️ 只认**当前摆放**（同一座编辑岛）内的段：镜像岛与源同屏时两边挂着相同的块 id，
 *    不筛掉岛里的段，悬停源块的线会把下方镜像的线一起加粗（反之亦然）。
 */
export function setHotRail(root: HTMLElement, ancestorId: string, on: boolean): void {
  const own = ownIslandOf(root)
  for (const el of root.querySelectorAll<HTMLElement>(`[data-fold-line-for="${ancestorId}"]`)) {
    if (ownIslandOf(el) !== own) continue
    el.classList.toggle('hot', on)
  }
}

/**
 * 在 `root` 上绑定跨段悬停。只接 `root` 自己那座编辑岛里的段（别的岛的事件不投）。
 * 返回解绑函数。
 */
export function bindRailHot(root: HTMLElement): () => void {
  const own = ownIslandOf(root)
  const railAt = (target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof Element)) return null
    const rail = target.closest<HTMLElement>('[data-fold-line-for]')
    if (!rail?.dataset.foldLineFor) return null
    return ownIslandOf(rail) === own ? rail : null
  }
  const over = (e: Event): void => {
    const rail = railAt(e.target)
    if (rail) setHotRail(root, rail.dataset.foldLineFor!, true)
  }
  const out = (e: Event): void => {
    const rail = railAt(e.target)
    if (!rail) return
    const id = rail.dataset.foldLineFor!
    const next = (e as PointerEvent).relatedTarget
    const nextRail = next instanceof Element ? next.closest<HTMLElement>(`[data-fold-line-for="${id}"]`) : null
    // 移到同摆放的相邻段不清（否则跨行闪）；移进镜像/别的岛必须清掉本摆放的高亮
    if (nextRail && ownIslandOf(nextRail) === own) return
    setHotRail(root, id, false)
  }
  root.addEventListener('pointerover', over)
  root.addEventListener('pointerout', out)
  return () => {
    root.removeEventListener('pointerover', over)
    root.removeEventListener('pointerout', out)
  }
}
