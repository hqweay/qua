/**
 * **一次 store 变更的可缩小范围摘要**：动过哪些块、树结构有没有变。
 *
 * 订阅者拿到的就是这两格；把它做成独立模块，是为了让去抖合并与「只动自己」
 * 判据只有一份实现——SQL 块、Widget、视图宿主都按同一句话回答，
 * 而不是各自在下沉回调里写一遍 `ids.every(...)`。
 */
export interface ChangeScope {
  /** 这一次动过的块；缺省＝整库通知（换库/全量重载），不能按 id 缩小 */
  ids?: readonly string[]
  structural?: boolean
}

/** 去抖窗口内合并几次变更：一次拿不到 id 集就不能再按 id 缩小 */
export function mergeChangeScopes(prev: ChangeScope | null, next: ChangeScope): ChangeScope {
  if (prev === null) {
    return {
      ...(next.ids !== undefined ? { ids: [...next.ids] } : {}),
      ...(next.structural === true ? { structural: true } : {}),
    }
  }
  const ids = prev.ids === undefined || next.ids === undefined ? undefined : [...new Set([...prev.ids, ...next.ids])]
  return {
    ...(ids !== undefined ? { ids } : {}),
    ...(prev.structural === true || next.structural === true ? { structural: true } : {}),
  }
}

/**
 * 只动了自己这一块、且不是结构变化。
 *
 * 自己的正文/标题改动不等同于自己的配置或库数据变了：调用方应重读自己的配置
 * （源/视图/代码），配置没变就不重查、不重挂。
 */
export function isSelfOnlyChange(change: ChangeScope, blockId: string): boolean {
  if (change.structural === true) return false
  if (change.ids === undefined || change.ids.length === 0) return false
  return change.ids.every((id) => id === blockId)
}
