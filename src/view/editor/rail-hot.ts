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
 * 给同一个祖先的**所有**导轨段点亮/熄灭（含折叠动画里跨空档的接线段）。
 *
 * ⚠️ 只认**当前摆放**（同一座编辑岛）内的段：镜像岛与源同屏时两边挂着相同的块 id，
 *    不筛掉岛里的段，悬停源块的线会把下方镜像的线一起加粗（反之亦然）。
 */
export function setHotRail(root: HTMLElement, ancestorId: string, on: boolean): void {
  const own = ownIslandOf(root)
  for (const el of root.querySelectorAll<HTMLElement>(
    `[data-fold-line-for="${ancestorId}"], [data-fold-bridge-for="${ancestorId}"]`,
  )) {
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
  let hotId: string | null = null
  const railAt = (target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof Element)) return null
    const rail = target.closest<HTMLElement>('[data-fold-line-for]')
    if (!rail?.dataset.foldLineFor) return null
    return ownIslandOf(rail) === own ? rail : null
  }
  const apply = (id: string | null): void => {
    // 同一条线的不同段之间来回：只补新段，别先熄再亮
    if (id === hotId) {
      if (id) setHotRail(root, id, true)
      return
    }
    if (hotId) setHotRail(root, hotId, false)
    hotId = id
    if (id) setHotRail(root, id, true)
  }
  const over = (e: Event): void => {
    const rail = railAt(e.target)
    if (rail) apply(rail.dataset.foldLineFor!)
  }
  const out = (e: Event): void => {
    const rail = railAt(e.target)
    if (!rail) return
    const id = rail.dataset.foldLineFor!
    const next = (e as PointerEvent).relatedTarget
    const nextRail = next instanceof Element ? next.closest<HTMLElement>(`[data-fold-line-for="${id}"]`) : null
    // 移到同摆放的相邻段不清（否则跨行闪）；移进镜像/别的岛必须清掉本摆放的高亮
    if (nextRail && ownIslandOf(nextRail) === own) return
    if (hotId === id) apply(null)
  }
  /**
   * 折叠/展开会重建这一列上的行：旧节点被换掉、新节点没有 hover 态，指针没动时
   * 浏览器也不一定补发 pointerover ⇒ 同一条线的新段掉回细线，看起来像闪一下。
   * 行被增删时把当前高亮补到新段上（含动画期间跨空档的接线段），微任务内完成、同帧生效。
   */
  const observer = new MutationObserver(() => {
    if (hotId) setHotRail(root, hotId, true)
  })
  observer.observe(root, { childList: true, subtree: true })
  root.addEventListener('pointerover', over)
  root.addEventListener('pointerout', out)
  return () => {
    observer.disconnect()
    root.removeEventListener('pointerover', over)
    root.removeEventListener('pointerout', out)
    if (hotId) setHotRail(root, hotId, false)
  }
}
