/**
 * **行 chrome 的点击意图**：把 `data-*` 契约解析成「这一次点想做什么」。
 *
 * 为什么要单独一份：同一颗折叠三角／状态方框会出现在正文编辑器和记录面（卡片）的
 * 读态里——两处各写一遍 `closest(...)` 的次序，迟早一处多接一种、另一处漏掉。
 * 这里只回答**意图**，不做动作：编辑器交给 `BlockEditor`，卡片交给命令/回调。
 *
 * 次序是语义（也是实测过的）：折叠 → 关闭态/开关 → 普通勾选框 → 取值菜单。
 * 「关闭态」先于「普通勾选」是因为 `data-closure-for` 的命中区可能同时带
 * `data-prop-for`（右/⌥ 点开菜单），而普通勾选框只带 `data-check-for`。
 */

export type RowAct =
  | { kind: 'fold'; blockId: string; el: HTMLElement }
  | { kind: 'group-fold'; blockId: string; el: HTMLElement }
  | { kind: 'closure'; blockId: string; propId?: string; menu: boolean; el: HTMLElement }
  | { kind: 'check'; blockId: string; propId: string; el: HTMLElement }
  | { kind: 'pick'; blockId: string; propId: string; el: HTMLElement }

/**
 * 从点击目标往外找第一条行 chrome 契约；没有就返回 `null`（归宿主自己的点击语义）。
 *
 * `altKey` 只影响关闭态：带 `data-prop-for` 的状态标记 ⌥+点是「选一个值」，
 * 普通点是 on/off 翻转（与编辑器同一条手势分工）。
 */
export function rowActFrom(target: EventTarget | null, altKey = false): RowAct | null {
  if (!(target instanceof Element)) return null

  const fold = target.closest<HTMLElement>('[data-fold-for]')
  if (fold?.dataset.foldFor) return { kind: 'fold', blockId: fold.dataset.foldFor, el: fold }

  // 可点导轨：折的是那一段祖先的**直接子块**（整组同向，见核心判据）
  const rail = target.closest<HTMLElement>('[data-fold-line-for]')
  if (rail?.dataset.foldLineFor) return { kind: 'group-fold', blockId: rail.dataset.foldLineFor, el: rail }

  const closure = target.closest<HTMLElement>('[data-closure-for]')
  if (closure?.dataset.closureFor) {
    const propId = closure.dataset.propId
    // 只有同时带 `data-prop-for` 的（状态标记）才有「其余状态」可挑；布尔开关只有两值
    const menu = altKey && Boolean(closure.dataset.propFor && propId)
    return { kind: 'closure', blockId: closure.dataset.closureFor, ...(propId ? { propId } : {}), menu, el: closure }
  }

  const check = target.closest<HTMLElement>('[data-check-for]')
  if (check?.dataset.checkFor && check.dataset.propId)
    return { kind: 'check', blockId: check.dataset.checkFor, propId: check.dataset.propId, el: check }

  const pick = target.closest<HTMLElement>('[data-prop-for]')
  if (pick?.dataset.propFor && pick.dataset.propId)
    return { kind: 'pick', blockId: pick.dataset.propFor, propId: pick.dataset.propId, el: pick }

  return null
}
