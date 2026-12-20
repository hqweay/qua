/**
 * **追加根的退回判据**：新加的一批顶层根会不会让**已装行**变样。
 *
 * 只用于顶层追加（日记流下滚）：新块不可能成为已装块的后代；汇总（rollup）的域只有
 * 「宿主后代」与「透传引用门」两种——前者追加根碰不到，后者必然发出一条新块→旧宿主的
 * 引用边，被下面的 outgoing 判据拦下。身份块、跨旧新任何方向的引用边都会改已装行的
 * 跨块外观/计数，遇到就交给整页重算。
 */
import { hasIdentity, isJournalBlock, walkForest, type Block, type Index } from '../../core/index.ts'

export function appendTouchesExisting(
  index: Pick<Index, 'outgoing' | 'relations'>,
  roots: readonly Block[],
): boolean {
  const newIds = new Set<string>()
  const fresh: Block[] = []
  for (const root of roots) {
    walkForest(
      [root],
      (b) => {
        if (newIds.has(b.id)) return
        newIds.add(b.id)
        fresh.push(b)
      },
      { includeDeleted: true },
    )
  }
  for (const b of fresh) {
    if (!isJournalBlock(b) && hasIdentity(b)) return true
    for (const e of index.outgoing.get(b.id) ?? []) if (!newIds.has(e.to)) return true
  }
  for (const id of newIds) {
    for (const e of index.relations.get(id) ?? []) if (!newIds.has(e.from)) return true
  }
  return false
}
