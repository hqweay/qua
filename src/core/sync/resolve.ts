/**
 * **冲突怎么解决**：一条冲突 → 一次决定 → 一笔本地写入。
 *
 * ## 一句话
 *
 * 冲突不是一种「功能」，是一次**决定**。所以这里只有两个纯函数：
 *   · `conflictKind`／`conflictActions` 回答「这一格能做什么」；
 *   · `applyResolution` 执行「选了什么」——写那一格（或不做改动），再摘掉那条条目。
 *
 * ## 为什么「解决」恒等于「摘掉那条 `#conflict:*` 条目」
 *
 * 冲突的落盘形状是每条一个格（`conflicts.ts`）：条目在，所有设备都看得见「这一格有两版」；
 * 条目没了，那次并发就被认定为已决。删除是**一次真正的本地写入**（版本取本地），
 * 跨设备删除因此走的是与普通属性删除完全相同的一条路——不需要第二套机制。
 *
 * ## 为什么「两个都留」是新建兄弟块
 *
 * 子块语义是「往这块里放东西」，读者会把另一版读成从属内容；兄弟位是「同一层的另一块」，
 * 与「两份都是独立内容」这个事实同形。只 `insert`、不 `move` ⇒ 原块的位置一个字节都不动。
 *
 * ## 为什么调用方要给落点
 *
 * `core` 不查树（`Tx` 也没有「读父」的口子）：`parentId` ＋ `index` 由装配层按
 * 当前森林算好传进来。core 只声明「在这一格插一块」，不猜「这一格在哪」。
 *
 * 零 DOM、零持久化：`applyResolution` 只经 `Tx` 声明写入，落盘／撤销／重画都在上层。
 */
import { CONFLICTS_PROP, mkBlock, writeBlockContent, type Block } from '../model/model.ts'
import { cloneRunsNewIds, type Run } from '../model/runs.ts'
import { canWriteText } from '../model/types.ts'
import type { Tx } from '../kb/types.ts'
import { entriesOf, conflictTag, type ConflictEntry } from './conflicts.ts'

/** 冲突的格属于哪一类——决定动作表，也决定浮层怎么读两版 */
export type ConflictKind = 'content' | 'prop' | 'exist' | 'struct'

/** 一次决定。`drop` 只对 `exist` 有意义：接受「那边删了」。 */
export type ConflictAction = 'keep' | 'take' | 'both' | 'drop'

/** 冲突格地址里 `#` 之后的部分（`content`／`p:_icon`／`exist`／`tag:xxx`） */
function fieldOf(cellKey: string): string {
  const hash = cellKey.indexOf('#')
  return hash < 0 ? '' : cellKey.slice(hash + 1)
}

/**
 * 这一格冲突属于哪一类。
 *
 * 判据只有格地址（`cells.ts` 的地址词汇）：正文／标量属性／存在／其余结构格。
 * 结构格（`place`／`created`／元素格）没有「两版可留」——位置与出生时刻不是内容，
 * 同一个地址只能有一个值。
 */
export function conflictKind(cellKey: string): ConflictKind {
  const field = fieldOf(cellKey)
  if (field === 'content') return 'content'
  if (field === 'exist') return 'exist'
  if (field.startsWith('p:')) return 'prop'
  return 'struct'
}

/** 属性格冲突的属性名；不是属性格 ⇒ `null` */
export function propNameOfCellKey(cellKey: string): string | null {
  const field = fieldOf(cellKey)
  return field.startsWith('p:') ? field.slice(2) : null
}

/**
 * 这一格此刻能选哪些动作（顺序即按钮顺序，第一个是默认）。
 *
 * 「改用另一版」只在**写路径允许**时出现：正文是名字／只读的块（日记、定义、查询…）
 * 给一颗按下去会被写路径静默拒掉的按钮，等于教用户「点了没反应」。
 * 「两个都留」同样要写正文，所以同一条闸。
 */
export function conflictActions(kind: ConflictKind, canWrite: boolean): ConflictAction[] {
  if (kind === 'content') return canWrite ? ['keep', 'take', 'both'] : ['keep']
  if (kind === 'prop') return ['keep', 'take']
  if (kind === 'exist') return ['keep', 'drop']
  return ['keep']
}

/** 一条冲突能不能在界面上解决（有些格只给「保留当前」） */
export function isActionable(kind: ConflictKind, canWrite: boolean): boolean {
  return conflictActions(kind, canWrite).length > 1
}

/** 输家那一版若是正文：取出 run 序列（形状不对 ⇒ `null`，调用方按不可用处理） */
export function contentOf(entry: ConflictEntry): { runs: readonly Run[]; modified: number } | null {
  const v = entry.value
  if (v === null || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (!Array.isArray(o.runs)) return null
  return { runs: o.runs as Run[], modified: typeof o.modified === 'number' ? o.modified : 0 }
}

/** 「两个都留」的落点：由装配层按当前森林算好 */
export interface SiblingPlace {
  parentId: string | null
  /** 新块插在这里（原块之后） */
  index: number
}

export interface ResolutionRequest {
  /** 冲突所在的块（调用方现取；本函数不查库） */
  block: Block
  entry: ConflictEntry
  action: ConflictAction
  /** `both` 的落点；其余动作不需要 */
  place?: SiblingPlace
}

/**
 * 执行一次决定：写那一格（或不写），再摘掉这条条目。
 *
 * 每一步都只经 `Tx` 声明——撤销、落盘、索引、重画全走上层那一条路，
 * 这里不出现第二套写路径。
 *
 * @returns 这一笔是否真的动了模型（`keep` 也算：摘条目就是一次写入）
 */
export function applyResolution(tx: Tx, req: ResolutionRequest): void {
  const { block, entry, action } = req
  const kind = conflictKind(entry.cellKey)
  if (!conflictActions(kind, canWriteText(block)).includes(action)) {
    throw new Error(`sync: action "${action}" is not available for ${kind} conflict ${entry.cellKey}`)
  }

  /**
   * **先摘条目，再做动作**：`drop` 会把块软删，之后再往它身上写属性是在碰一个
   * 已经「不在可见树里」的块——顺序换过来就没有这个形状。整笔在同一事务里，
   * 中途抛错照常整批回滚。
   */
  const tag = conflictTag(entry)
  const rest = entriesOf(block).filter((e) => conflictTag(e) !== tag)
  if (rest.length === 0) tx.clearProp(block.id, CONFLICTS_PROP)
  else tx.setProp(block.id, CONFLICTS_PROP, rest)

  if (action === 'take') {
    if (kind === 'content') {
      const next = contentOf(entry)
      if (!next) throw new Error(`sync: content conflict ${entry.cellKey} has no runs`)
      tx.patch(block.id, (b) => {
        writeBlockContent(b, next.runs)
        b.modified = Date.now()
      })
    } else if (kind === 'prop') {
      const name = propNameOfCellKey(entry.cellKey)
      if (name === null) throw new Error(`sync: bad prop cell ${entry.cellKey}`)
      if (entry.value === undefined) tx.clearProp(block.id, name)
      else tx.setProp(block.id, name, entry.value)
    }
  } else if (action === 'both') {
    const next = contentOf(entry)
    if (!next) throw new Error(`sync: content conflict ${entry.cellKey} has no runs`)
    if (!req.place) throw new Error('sync: "both" needs a sibling place')
    // 原子发新 id：两台同时点「都留」时，两枚同名引用仍是两个独立的行内原子
    tx.insert(mkBlock(cloneRunsNewIds(next.runs)), req.place.parentId, req.place.index)
  } else if (action === 'drop') {
    // 接受「那边删了」：块带着子树原位软删（可恢复），条目已先摘掉
    tx.remove(block.id)
  }
}
