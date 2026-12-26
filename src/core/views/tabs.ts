/**
 * **中心页签的导航落点判据**：一次中心导航到来时，当前激活页签该在原页签里换内容、
 * 还是该保持钉住而把目标落到别的页签。
 *
 * 为什么是纯函数：中心导航有页／日记／zoom／历史／删除换落点等多条入口，
 * 都在 `setActiveId` 这一处汇合；判据只有这一份，各入口不再自己判 pin。
 */
import type { SurfacePlaceState, SurfaceRef } from './surface.ts'
import { surfaceRefKey } from './surface.ts'

export interface CenterView {
  id: string
  feed?: boolean
}

/**
 * **一个 tab 停在哪**：块视图、系统面，或空白页签（还没去任何地方）。
 * tab 的当前位置与前进/后退栈里的落点都是它；面内位置（设置哪一节、搜索词…）
 * 随落点一起带走——历史点是快照，不是面的现态。
 */
export type CenterPlace =
  | { kind: 'block'; id: string; feed: boolean }
  | { kind: 'surface'; ref: SurfaceRef; state?: SurfacePlaceState }
  | { kind: 'blank' }

/** 两个落点是不是同一处（面内位置不参与：同处切换只更新位置，不算一次导航） */
export function sameCenterPlace(a: CenterPlace, b: CenterPlace): boolean {
  if (a.kind === 'block' && b.kind === 'block') return sameCenterView(a, b)
  if (a.kind === 'surface' && b.kind === 'surface') return surfaceRefKey(a.ref) === surfaceRefKey(b.ref)
  return a.kind === b.kind
}

/** 同一个视图的身份：块 id ＋ 形态（日记流／单日 / 普通块）；缺省 feed 视为 false */
export function sameCenterView(a: CenterView, b: CenterView): boolean {
  return a.id === b.id && (a.feed === true) === (b.feed === true)
}

export type ActiveCenterTab =
  | { kind: 'block'; activeId: string; feed: boolean; pinned: boolean }
  | { kind: 'surface'; pinned: boolean }
  /** 空白页签：没有内容、没有状态，只是一个还没去任何地方的落点 */
  | { kind: 'blank' }

export type CenterNavPlan =
  /** 在当前页签里导航（未钉住；或钉住页签的目标就是它自己 ＝ 同块刷新/定位） */
  | 'current'
  /** 空白页签没有状态：目标直接占用这一格（把空白换成目标视图，不另开也不丢弃） */
  | 'replace'
  /** 当前页签被钉住且目标不是它自己：原页签不动，目标切到已有页签或另开一张新页签 */
  | 'fork'

export function centerNavPlan(active: ActiveCenterTab, target: CenterView): CenterNavPlan {
  if (active.kind === 'blank') return 'replace'
  // 面也是位置：未钉住的页签在它里面换到块 ⇒ 普通导航（面进后退栈），不是摘掉页签
  if (active.kind === 'surface') return active.pinned ? 'fork' : 'current'
  if (!active.pinned) return 'current'
  return sameCenterView({ id: active.activeId, feed: active.feed }, target) ? 'current' : 'fork'
}

export type TabDropPlace = 'before' | 'after'

/**
 * 页签拖动排序的纯顺序计算：把 draggedId 摘出后按 before/after 落在线性顺序里。
 * 目标/源不存在或拖到自己 ⇒ 原顺序不变（返回新数组，不改输入）。
 */
export function reorderTabIds(
  ids: readonly string[],
  draggedId: string,
  targetId: string,
  place: TabDropPlace,
): string[] {
  if (draggedId === targetId || !ids.includes(draggedId) || !ids.includes(targetId)) return [...ids]
  const next = ids.filter((id) => id !== draggedId)
  const targetAt = next.indexOf(targetId)
  const at = place === 'before' ? targetAt : targetAt + 1
  next.splice(at, 0, draggedId)
  return next
}
