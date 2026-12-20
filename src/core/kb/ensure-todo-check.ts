/**
 * 「勾选」词汇的事务内按需物化（与 `ensureTaskStatusInTx` 同一条纪律）。
 *
 * 普通清单项不要求用户先建属性：第一次斜杠插入、Markdown 粘贴或机器接口写入清单项时，
 * 定义块必须与清单项同笔落在森林顶层——否则 gutter 认不出属性，方框不出现，
 * 数据落入「值在、定义不在」的半批。定义块是用户词汇，之后可改名、配可见性，也可删。
 *
 * ⚠️ 判存在含软删：确定性 id 的旧块仍在树上时不插第二份；软删态不自动复活（恢复是回收站路径）。
 */
import { isDeleted, type Block } from '../model/model.ts'
import { walkForest } from '../model/walk.ts'
import { isChecklistBlock, TODO_CHECK_PROP_ID } from '../props/props.ts'
import { todoCheckVocabulary } from '../fixtures/todo-check-vocabulary.ts'
import type { Tx } from './types.ts'

function findByIdInclDeleted(forest: readonly Block[], id: string): Block | undefined {
  let found: Block | undefined
  walkForest(
    forest,
    (b) => {
      if (b.id !== id) return
      found = b
      return false
    },
    { includeDeleted: true },
  )
  return found
}

/** 勾选定义是否在回收站：调用方在写前判断，软删期间不自动复活也不插第二份 */
export function todoCheckTrashed(forest: readonly Block[]): boolean {
  const def = findByIdInclDeleted(forest, TODO_CHECK_PROP_ID)
  return def !== undefined && isDeleted(def)
}

/**
 * 保证勾选定义在森林顶层。返回 `false` 表示定义在回收站（原样不动，调用方拒绝本次落笔）。
 * 已在且活着 ⇒ 一条 op 都不发；缺定义 ⇒ 同笔插入一条。
 */
export function ensureTodoCheckInTx(forest: readonly Block[], tx: Tx): boolean {
  const def = findByIdInclDeleted(forest, TODO_CHECK_PROP_ID)
  if (def) return !isDeleted(def)
  tx.insert(todoCheckVocabulary(), null, forest.length)
  return true
}

/** 一批待插入块里有没有清单项（模板/批量落笔是否要同笔物化定义）。 */
export function hasChecklistBlock(roots: readonly Block[]): boolean {
  let found = false
  walkForest(roots, (b) => {
    if (!isChecklistBlock(b)) return
    found = true
    return false
  })
  return found
}
