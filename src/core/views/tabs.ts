/**
 * **中心页签的导航落点判据**：一次中心导航到来时，当前激活页签该在原页签里换内容、
 * 该先离开（表面页签），还是该保持钉住而把目标落到别的页签。
 *
 * 为什么是纯函数：中心导航有页／日记／zoom／历史／删除换落点等多条入口，
 * 都在 `setActiveId` 这一处汇合；判据只有这一份，各入口不再自己判 pin。
 */
export interface CenterView {
  id: string
  feed?: boolean
}

/** 同一个视图的身份：块 id ＋ 形态（日记流／单日 / 普通块）；缺省 feed 视为 false */
export function sameCenterView(a: CenterView, b: CenterView): boolean {
  return a.id === b.id && (a.feed === true) === (b.feed === true)
}

export type ActiveCenterTab =
  | { kind: 'block'; activeId: string; feed: boolean; pinned: boolean }
  | { kind: 'surface'; pinned: boolean }

export type CenterNavPlan =
  /** 在当前页签里导航（未钉住；或钉住页签的目标就是它自己 ＝ 同块刷新/定位） */
  | 'current'
  /** 未钉住的表面页签是终点面：摘掉它，导航落到相邻页签再判 */
  | 'detach'
  /** 当前页签被钉住且目标不是它自己：原页签不动，目标切到已有页签或另开一张新页签 */
  | 'fork'

export function centerNavPlan(active: ActiveCenterTab, target: CenterView): CenterNavPlan {
  if (active.kind !== 'block') return active.pinned ? 'fork' : 'detach'
  if (!active.pinned) return 'current'
  return sameCenterView({ id: active.activeId, feed: active.feed }, target) ? 'current' : 'fork'
}
