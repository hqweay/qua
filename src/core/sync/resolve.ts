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
import { ALIASES_PROP, CONFLICTS_PROP, DELETED_AT_PROP, LISTS_PROP, isDeleted, mkBlock, writeBlockContent, type Block } from '../model/model.ts'
import { cloneRunsNewIds, type Run } from '../model/runs.ts'
import { canWriteText } from '../model/types.ts'
import type { Tx } from '../kb/types.ts'
import { entriesOf, conflictTag, type ConflictEntry } from './conflicts.ts'

/** 冲突的格属于哪一类——决定动作表，也决定浮层怎么读两版 */
export type ConflictKind = 'content' | 'prop' | 'exist' | 'struct'

/** 一次决定。`flip` 只对 `exist` 有意义：把「这块在不在」翻到另一边。 */
export type ConflictAction = 'keep' | 'take' | 'both' | 'flip'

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
 *
 * `exist` 是「同意现状 / 翻转现状」两选一，**动作标识不随状态变**（`flip` 一个词）：
 * 块的此刻状态（在不在）决定的是它的**文案**，不是它的标识。用 `drop`／`restore`
 * 两个词会让「此刻能不能恢复」漏进动作表——而那正是界面层才该知道的事。
 */
export function conflictActions(kind: ConflictKind, canWrite: boolean): ConflictAction[] {
  if (kind === 'content') return canWrite ? ['keep', 'take', 'both'] : ['keep']
  if (kind === 'prop') return ['keep', 'take']
  if (kind === 'exist') return ['keep', 'flip']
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

/**
 * **「两个都留」时复制哪些属性**：原块的数据属性，去掉地址／身份／行为／冲突／删除态。
 *
 * 为什么不能整袋搬：`_aliases`／`_lists`／`_date`／`_kind` 是**身份**（页／标签／日记／字段定义），
 * 复制它们会造出第二个同名地址或第二个日记天；`_automation` 复制会让同一条规则跑两遍。
 * 其余（图标、颜色、类型、标签归属、自定义属性、视图配置、身体如 `_code`）是这一块的数据，
 * 两份内容版本理应各自带着它们——用户看到的「属性没保留」就是漏了这一半。
 */
const FORK_SKIP_PROPS = new Set<string>([
  ALIASES_PROP,
  LISTS_PROP,
  DELETED_AT_PROP,
  CONFLICTS_PROP,
  '_date',
  '_kind',
  '_automation',
])

/** 供「两个都留」造新块：数据属性的**深拷贝**（两块不能共享同一个数组/对象） */
export function forkPropsOf(block: Block): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(block.props ?? {})) {
    if (FORK_SKIP_PROPS.has(name)) continue
    out[name] = structuredClone(value)
  }
  return out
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
   * **软删的块要先恢复，才写得了它的格**。
   *
   * `Tx` 的每个方法都按「可见块」查（`require` 找不到软删块就抛）——这是对的：
   * 写路径不该对着一个看不见的块干活。但冲突条目恰恰会挂在软删块上（一边删、
   * 一边改），于是「摘条目」这一步在那种块上必然抛错。
   *
   * 处理：进门先记下它原本删没删，删了就 `restore`；动作跑完如果**用户没要求它留下**
   * （`flip` 的目标就是删除），再按意图落回删除态。这样写路径始终只见可见块，
   * 而「用户看到的结果」不受影响。
   */
  const wasDeleted = isDeleted(block)
  if (wasDeleted) tx.restore(block.id)

  /**
   * **先摘条目，再做动作**：`flip` 可能把块软删，之后再往它身上写属性是在碰一个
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
    tx.insert(mkBlock(cloneRunsNewIds(next.runs), { props: forkPropsOf(block) }), req.place.parentId, req.place.index)
  } else if (action === 'flip') {
    /**
     * **把「这块在不在」翻到另一边**。
     *
     * 一边删、一边改时，两个动作是「同意现状」与「翻转现状」——不是「保持删除／删除」
     * （原先写成 `drop: tx.remove()` 是错的：块已经删了，再删一次等于用户没有出路，
     * 另一方那份编辑就永久锁在冲突条目里）。
     *
     * 方向**由块此刻的状态决定，不由冲突记录里的输家值决定**：合并之后赢家已经生效，
     * `block` 是合并后的样子；输家值只说明「另一边是什么」，不说明「现在是什么」。
     */
    if (!wasDeleted) tx.remove(block.id)
    // wasDeleted ⇒ 上面已经 restore 过，目标就是「让它回来」，不必再动
    return
  }

  /**
   * 进门恢复过、而这次动作不涉及「在不在」⇒ 用户没要求它留下，落回删除态。
   *
   * `keep` 在 `exist` 冲突上表示「同意现状」，而现状就是「已删除」；其余动作
   * （正文/属性的 take、both）在软删块上只可能来自同一个 exist 冲突——
   * 让块凭空复活会是一次用户没做的结构改动。
   */
  if (wasDeleted) tx.remove(block.id)
}
