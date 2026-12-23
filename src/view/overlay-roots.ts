/**
 * 浮层根登记表：说明层（data-tip / 提及提示 / 备注 hover）据此知道「最上层交互面是谁」。
 *
 * 为什么需要：说明层的层级（`--ui-z-tip`）高于所有菜单／浮层／抽屉——这是为了让浮层
 * 内部的说明（菜单行的 ⓘ）能浮在浮层之上。代价是：一个没被收掉的旧说明会盖在新开的
 * 浮层上。所以每个挂到 body 的浮层根创建（或从隐藏变为显示）时登记一次：
 * 登记即通知说明层收掉旧说明；浮层开着时，说明层也只允许指向最上层浮层内部的目标。
 *
 * 最上层按 z-index 现算（同档取后登记者，即后创建的层），不维护第二份层级表。
 */
const roots = new Set<HTMLElement>()
const listeners = new Set<() => void>()

export function registerOverlayRoot(el: HTMLElement): void {
  // 没人问「谁在最上层」时，只靠查询时清理会让关掉的浮层整棵留在内存里：新浮层登记时顺手清一遍
  for (const old of [...roots]) if (!old.isConnected) roots.delete(old)
  roots.add(el)
  for (const fn of [...listeners]) fn()
}

export function onOverlayRootOpen(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

/** 浮层开始退场（加了 is-out，但节点还在动画）：让依赖「谁在最上层」的读者重算 */
export function notifyOverlayRootsChanged(): void {
  for (const fn of [...listeners]) fn()
}

export function topOverlayRoot(): HTMLElement | null {
  let top: HTMLElement | null = null
  let topZ = -Infinity
  for (const el of [...roots]) {
    if (!el.isConnected || el.classList.contains('is-out')) {
      roots.delete(el)
      continue
    }
    if (el.getClientRects().length === 0) continue
    const z = Number.parseFloat(getComputedStyle(el).zIndex)
    if (!Number.isFinite(z)) continue
    if (z >= topZ) {
      topZ = z
      top = el
    }
  }
  return top
}
