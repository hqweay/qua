/**
 * **「把状态的变化表达成一批 op」的代数**：`diff`／`diffTouched`／`applyOps`／`replay`。
 *
 * ## 一句话
 *
 * 状态是日志的 fold。`op_log` 里的每一格都是**绝对写入**，所以
 * `replay(ops)` 能从空森林重建整库；数据库行只是这份 fold 的物化视图。
 *
 * ## 为什么一条 op 里可以带多个「块级格」
 *
 * `block.upsert{content, modified}` 本来就是一格账（一次改动只有一个时刻）。
 * 新块的 genesis 同理：`{parent, prev, created, modified, content}` 一次说全，
 * 省掉「位置一条、出生一条、正文一条」的三条账 —— 它们本来就是同一件事。
 * **属性与 annos 仍各走各的格**：把整袋属性塞进 genesis 会让「改一格」变成「写一整袋」，
 * 而那正是「同一个格两种地址」的老路。
 *
 * ## 四条必须成立的性质（`tests/kb-diff.test.ts` 与 `tests/kb-replay.test.ts` 逐条钉住）
 *
 * 1. **等式**：`apply(a, diff(a, b))` 与 `b` **逐字节相等**（键序也算，见 `forestFingerprint`）。
 * 2. **完备**：`diff(x, x) == []`（未变的不发 op）。
 * 3. **顺序**：发射序 ＝ 目标森林的**先序**（父 op 先于子 op）。
 * 4. **时刻**：`at` 从**目标**派生（不取 `Date.now()`）；同一次 diff 跑两次逐字节相同。
 *
 * ## 五条实现口径
 *
 * 1. **存在是一个格、三个值**：`block.exist{present|deleted|purged}`。
 *    软删／恢复与「撤销一次插入」的清除不再共用一个词。
 * 2. **派生格不进日志**：曾经有一格 `_queryResult`（那次查询的冻结结果）不投影，
 *    现在它**根本不在模型里**——结果按表面实例冻结，重开重算。
 *    `_deletedAt` 不走 `prop`（它是 `exist` 在内存里的表示）。
 * 3. **新块从 op 里生出来**：`applyOps` 遇到位置 op 时若块不存在，就按 op 里的
 *    `created`／`modified`／`content` 造一块，再挂上去。**不需要 `source` 快照**。
 * 4. **原地写格**：`applyOps` 不替换未动块的对象（索引存的是活引用）。
 * 5. **`diffTouched` 吃 tx 的 touched 表**：只比动过的块，成本与库体量无关；
 *    它是 `Tx` 的唯一 op 生产者（`kb/memory.ts`）。
 *
 * ⚠️ 本文件零 DOM、零持久化、零 store：它只吃森林与 op，所以能直接单测。
 */
import { DELETED_AT_PROP, type Block } from '../model/model.ts'
import { isValidOrd } from '../model/order.ts'
import { walkForest } from '../model/walk.ts'
import type { Anno } from '../model/runs.ts'
import { canCarryContent, isMathBlock, mathContentHasDisplay } from '../model/types.ts'
import { systemPropViolation } from '../props/system-props.ts'
import type { Op, ForestLookup, BlockPatch } from './types.ts'
import { validate } from './validate.ts'

/* ------------------------------------------------------------ 格与落点 */

/** 一块的**块级格**（位置另算；属性与 annos 各走各的 op） */
export type BlockCells = Pick<Block, 'content' | 'created' | 'modified' | 'props' | 'annos'>

/** 落点：父与前兄弟（`null` ＝ 顶层／该层第一个） */
export interface Placement {
  parent: string | null
  prev: string | null
  /** 兄弟顺序键（迁移期可选：旧路径只用 parent/prev 定位；新路径用它落库） */
  ord?: string
}

/**
 * tx 里「碰到一块之前」的快照。
 *
 * `children` 不是格：它只用来做两件事 —— `patch` 的「不许改子树」校验、
 * 以及失败回滚。位置另记在 `TouchedBlock.beforePlacement`，因为只有 `move` 需要它。
 */
export interface BeforeBlock {
  cells: BlockCells
  children: Block[]
}

/** `Tx` 出口要处理的一块：改前快照（新块为 `null`）＋ 改后落点（没动就不给） */
export interface TouchedBlock {
  block: Block
  before: BeforeBlock | null
  beforePlacement?: Placement
  afterPlacement?: Placement
  /** `tx.renameDef` 专用：字段定义的正文就是名字，允许整组替换这一条命名路径 */
  renameDef?: boolean
}

export function cellsOf(b: Block): BlockCells {
  return { content: b.content, created: b.created, modified: b.modified, props: b.props, annos: b.annos }
}

/** 值比较：数组/对象也比内容。键序不承载语义，但 `forestFingerprint` 会规范化。 */
function same(a: unknown, b: unknown): boolean {
  return Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b)
}

/**
 * op 里的属性值必须是**当时的快照**。
 *
 * `pendingOps` 会活到防抖窗口结束（250ms）；这段时间里调用方可以就地改属性数组
 * （`props.arr.push`，`patch` 是允许的）。只存引用的话，先落进队列的那条 op
 * 会被后来的就地修改改掉 —— 日志记的就不再是「当时是什么」。
 * 属性值都很小（id 列表／标量），深拷一次的代价远低于一条错账。
 *
 * 撤销条目的 cells 用的是同一个口径（`kb/scoped.ts`）：条目要活到下一次编辑之后，
 * 而块上的 `props`／`annos` 可以被就地改 —— 记引用就等于记了个「以后会变」的值。
 */
export function snapshotValue(v: unknown): unknown {
  if (v === null || typeof v !== 'object') return v
  return JSON.parse(JSON.stringify(v)) as unknown
}

/** 一块的「时刻」：`at` 从这个字段派生（不是 `Date.now()`，见文件头第 4 条） */
const stampOf = (b: Block): number => b.modified

function deletedAtOf(cells: Pick<Block, 'props'> | undefined): number | undefined {
  const v = cells?.props?.[DELETED_AT_PROP]
  return typeof v === 'number' ? v : undefined
}

/**
 * 哪些属性键**不是**普通 prop 格（各有各的地址）。
 *
 * 目前只有删除标记：它是 `block.exist` 在内存里的表示，不是「这一格的值」。
 * （曾经冻结的查询结果也在这里豁免；那一格已从模型里删掉——结果按表面实例冻结，
 * 不再经过 op。）
 */
function isPropCell(name: string): boolean {
  return name !== DELETED_AT_PROP
}

/* ------------------------------------------------------------ 生成 op */

/**
 * 落点的 wire 值：`parent`＋`prev` 是本地锚点，`ord` 是可合并的同步键。
 * 缺 `ord` 时不写这一格 —— 旧日志的字节形状保持不变。
 */
function placementValue(block: Block, placement: Placement): BlockPatch {
  return {
    parent: placement.parent,
    prev: placement.prev,
    ...(block.ord !== undefined ? { ord: block.ord } : {}),
  }
}

function positionOp(block: Block, placement: Placement): Op {
  return {
    e: 'block',
    id: block.id,
    op: 'upsert',
    value: placementValue(block, placement),
    at: stampOf(block),
  }
}

/**
 * 新块的**一条 genesis**：位置 ＋ 出生 ＋ 时刻 ＋ 正文。
 *
 * 属性与 annos 不在其中（各走各的格）。这条 op 让 `applyOps` 能在空森林里
 * 只凭它就把一块造出来 —— 不需要任何外部快照。
 */
function genesisOp(block: Block, placement: Placement): Op {
  return {
    e: 'block',
    id: block.id,
    op: 'upsert',
    value: {
      ...placementValue(block, placement),
      created: block.created,
      modified: block.modified,
      content: block.content,
    },
    at: stampOf(block),
  }
}

function existOp(id: string, before: number | undefined, after: number | undefined, stamp: number): Op | undefined {
  if (before === after) return undefined
  if (after !== undefined) return { e: 'block', id, op: 'exist', state: 'deleted', at: after }
  return { e: 'block', id, op: 'exist', state: 'present', at: stamp }
}

function propOps(id: string, before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined, stamp: number): Op[] {
  const out: Op[] = []
  const a = before ?? {}
  const b = after ?? {}
  for (const name of Object.keys(b)) {
    if (!isPropCell(name)) continue
    if (name in a && same(a[name], b[name])) continue
    /**
     * **系统键的值在发看点校验**：tx 里的任何属性写——`setProp`、各专用方法、
     * `patch` 的就地改——最终都从这里变成 op，在这里判一次就没有「哪条写路径忘了校验」
     * 这回事（完备性由构造保证的同一句话，也覆盖校验）。抛错走事务的逆序回滚；
     * `diff`（撤销）比的是两份合法状态，不会触发。
     */
    if (name.startsWith('_')) {
      const why = systemPropViolation(name, b[name])
      if (why) throw new Error(`kb: block "${id}": ${why}`)
    }
    out.push({ e: 'prop', block: id, name, op: 'set', value: snapshotValue(b[name]), at: stamp })
  }
  for (const name of Object.keys(a)) {
    if (!isPropCell(name)) continue
    if (name in b) continue
    out.push({ e: 'prop', block: id, name, op: 'delete', at: stamp })
  }
  return out
}

function annoOps(id: string, before: readonly Anno[] | undefined, after: readonly Anno[] | undefined, stamp: number): Op[] {
  const out: Op[] = []
  const a = new Map((before ?? []).map((x) => [x.id, x]))
  const b = new Map((after ?? []).map((x) => [x.id, x]))
  for (const [aid, anno] of b) {
    const old = a.get(aid)
    if (old && same(old, anno)) continue
    out.push({ e: 'anno', block: id, id: aid, op: 'set', value: anno, at: stamp })
  }
  for (const [aid, anno] of a) {
    if (b.has(aid)) continue
    out.push({ e: 'anno', block: id, id: aid, op: 'delete', value: anno, at: stamp })
  }
  return out
}

/** 新块：genesis ＋ 存在（若一开始就是软删） ＋ 属性 ＋ annos */
export function newBlockOps(block: Block, placement: Placement): Op[] {
  const out: Op[] = [genesisOp(block, placement)]
  const deleted = deletedAtOf(block)
  if (deleted !== undefined) {
    out.push({ e: 'block', id: block.id, op: 'exist', state: 'deleted', at: deleted })
  }
  out.push(...propOps(block.id, undefined, block.props, stampOf(block)))
  out.push(...annoOps(block.id, undefined, block.annos, stampOf(block)))
  return out
}

/** 已有块：位置（若动） ＋ 存在（若变） ＋ created/content/modified ＋ 属性 ＋ annos */
export function existingBlockOps(old: BlockCells, block: Block, placement?: Placement, renameDef = false): Op[] {
  const out: Op[] = []
  if (placement) out.push(positionOp(block, placement))

  const exist = existOp(block.id, deletedAtOf(old), deletedAtOf(block), stampOf(block))
  if (exist) out.push(exist)

  if (old.created !== block.created) {
    out.push({ e: 'block', id: block.id, op: 'upsert', value: { created: block.created }, at: stampOf(block) })
  }

  /**
   * **正文**：整组替换；时刻并进同一条 op（一次改动一条账）。
   * 只有时刻变了（例如属性写入顺带改了 `modified`）⇒ 单独一条 `{modified}`。
   */
  const contentChanged = !same(old.content, block.content)
  const timeChanged = old.modified !== block.modified
  if (contentChanged) {
    /**
     * **内容闸**：身份块（日记／字段定义／查询）与 `text:'readonly'` 类型的正文是
     * **名字或投影**，不是内容。判据只有一条（`canWriteText`），漏斗只有一处——
     * 全部内容写路径（打字、粘贴、锚文本、overlay 写回……）都经 `tx.patch` 走到这里，
     * 在发看点判一次，就没有「哪个程序化入口忘了判」这回事。
     * 判的是**改前**的属性袋：同一事务里「先摘身份再写字」也要拦。
     * 新块不走这里（`newBlockOps`——`mkBlock` 造出来的块还没有身份）。
     *
     */
    /**
     * 判据只有一份：`canCarryContent`。判的是**改前**的属性袋——同一事务里
     * 「先摘身份再写字」也要拦。`renameDef` 是字段定义改名路径，作为签名里的差异传入。
     */
    if (!canCarryContent({ ...block, props: old.props }, { allowPropDefRename: renameDef })) {
      throw new Error(`kb: block "${block.id}": content is protected (journal/prop-def/query/readonly text)`)
    }
    /**
     * 数学块只许动公式 run：文字输入在输入面已被 `isReadonlyBlock` 挡住，
     * 这里挡程序化路径（命令／合并／导入）把文字塞进同一块。允许旧块保留已有文字，
     * 只拒「新增」文字 run。
     */
    if (isMathBlock(block) && mathContentHasDisplay(block.content)) {
      throw new Error(`kb: block "${block.id}": math block content cannot carry a display MathRun`)
    }
    out.push({
      e: 'block',
      id: block.id,
      op: 'upsert',
      value: { content: block.content, ...(timeChanged ? { modified: block.modified } : {}) },
      at: stampOf(block),
    })
  } else if (timeChanged) {
    out.push({ e: 'block', id: block.id, op: 'upsert', value: { modified: block.modified }, at: stampOf(block) })
  }

  out.push(...propOps(block.id, old.props, block.props, stampOf(block)))
  out.push(...annoOps(block.id, old.annos, block.annos, stampOf(block)))
  return out
}

/* ------------------------------------------------------------ 两份森林 */

/** 一份森林的扁平视图：块 id → 块，以及它的落点（父与前兄弟） */
interface Snapshot {
  /** 先序的块（含被软删的：它们在树上原位，只是不可见） */
  order: readonly Block[]
  byId: ReadonlyMap<string, Block>
  /** 块 id → 它的父（`null` ＝ 森林顶层） */
  parent: ReadonlyMap<string, string | null>
  /** 块 id → 它在该层的前兄弟（`null` ＝ 该层第一个） */
  prev: ReadonlyMap<string, string | null>
  /** 块 id → 它在树上（含被删的块） */
  inTree: ReadonlySet<string>
}

/**
 * 摊平一份森林。
 *
 * 走 `walkForest`（块树遍历的唯一入口，`arch-check [22]`）：它给的 `ctx.parent`／`ctx.index`
 * 就是落点要的原料。**含被删的块**：它们在树上原位，恢复路径要能看见。
 */
function snapshotOf(forest: readonly Block[]): Snapshot {
  const order: Block[] = []
  const byId = new Map<string, Block>()
  const parent = new Map<string, string | null>()
  const prev = new Map<string, string | null>()
  const inTree = new Set<string>()
  walkForest(
    forest,
    (b, ctx) => {
      order.push(b)
      byId.set(b.id, b)
      parent.set(b.id, ctx.parent?.id ?? null)
      const list = ctx.parent ? ctx.parent.children : forest
      prev.set(b.id, ctx.index === 0 ? null : (list[ctx.index - 1]?.id ?? null))
      inTree.add(b.id)
    },
    { includeDeleted: true },
  )
  return { order, byId, parent, prev, inTree }
}

/* ------------------------------------------------------------ diff */

/**
 * **把 `from → to` 表达成一批 op**（重放／整库对账用）。
 *
 * ⚠️ 撤销**不**走这里：它只比 `kb/scoped.ts` 的 touched 块（否则 ⌘Z 仍是 O(整库)）。
 *
 * @param from 起点森林（通常是「当前」）
 * @param to   终点森林
 */
export function diff(from: readonly Block[], to: readonly Block[]): Op[] {
  const a = snapshotOf(from)
  const b = snapshotOf(to)
  const ops: Op[] = []

  /**
   * **清除**（在 `from` 里、不在 `to` 里）：块从树上消失。
   *
   * 这与「软删」是两件事：软删是**留在原位、打标记**（可恢复）；清除是**真的不在树上**。
   * 撤销一次「插入块」要的是清除 —— 用软删会让回收站每撤一次新建就涨一条。
   *
   * ⚠️ **先发清除，再发目标先序**：否则「同一块先在 to 里、又在 from 里」这种
   *    不存在的形状会被后来的 op 覆盖掉。
   */
  for (const block of a.order) {
    if (b.inTree.has(block.id)) continue
    ops.push({ e: 'block', id: block.id, op: 'exist', state: 'purged', at: stampOf(block) })
  }

  /**
   * **按目标森林的先序发射**（父先于子）：一棵子树的 op 隐含「父在子前」这个拓扑序。
   * 用 `to` 的 `order` 而不是 `from` 的：目标才是「应该长成什么样」。
   */
  for (const block of b.order) {
    const old = a.byId.get(block.id)
    const placement: Placement = { parent: b.parent.get(block.id) ?? null, prev: b.prev.get(block.id) ?? null }

    if (!old) {
      ops.push(...newBlockOps(block, placement))
      continue
    }

    const moved =
      a.parent.get(block.id) !== placement.parent ||
      a.prev.get(block.id) !== placement.prev ||
      a.byId.get(block.id)?.ord !== block.ord
    ops.push(...existingBlockOps(old, block, moved ? placement : undefined))
  }

  return ops
}

/**
 * **tx 出口的唯一 op 生产者**：只比 `touched` 里那几块，成本与库体量无关。
 *
 * `touched` 的插入顺序就是输出顺序。`Tx.insert` 按子树先序登记，所以
 * **父 op 先于子 op** 这条性质由调用方保持；其它方法都只碰一块，顺序无歧义。
 */
export function diffTouched(touched: Iterable<TouchedBlock>): Op[] {
  const ops: Op[] = []
  for (const t of touched) {
    if (t.before === null) {
      if (!t.afterPlacement) throw new Error(`kb: new block "${t.block.id}" has no placement`)
      ops.push(...newBlockOps(t.block, t.afterPlacement))
      continue
    }
    const moved =
      t.beforePlacement !== undefined &&
      t.afterPlacement !== undefined &&
      (t.beforePlacement.parent !== t.afterPlacement.parent ||
        t.beforePlacement.prev !== t.afterPlacement.prev ||
        t.beforePlacement.ord !== t.block.ord)
    ops.push(...existingBlockOps(t.before.cells, t.block, moved ? t.afterPlacement : undefined, t.renameDef === true))
  }
  return ops
}

/* ------------------------------------------------------------ apply / replay */

/**
 * **把 op 应用到一片森林**（`diff` 的逆运算，也是 `replay` 的解释器）。
 *
 * 1. **原地写格、保持未动块的对象身份**。索引存的是块的**活引用**；
 *    若这里替换块对象（CoW／`JSON.parse`），索引会静默失效 —— 它手里那批对象当场过期，
 *    而没有任何一层会报错。所以「换一片森林」不是这个函数做的事。
 * 2. **新块从 op 里生出来**：位置 op 若带 `created`／`modified`／`content`（genesis），
 *    就直接造一块；不再需要 `source` 快照。
 * 3. **父必须先出现**：op 流按目标先序发射；父不在树上是**日志残缺**，
 *    抛错而不是静默落到顶层（静默会让一棵子树长到错的地方，且不报错）。
 *
 * @param forest 要改的森林（原地改）
 * @param ops    `diff`／`diffTouched` 的输出，或 `op_log` 里的历史
 * @param lookup 可选的按 id 读面（**含软删**）。给了就只按批里出现的 id 问，
 *               不再摊平整库 —— 撤销一次单块编辑的 ⌘Z 靠它从 O(整库) 变成 O(动过的块)。
 *               必须是**同一份森林**的索引；批内新建的块由本地表接住，不依赖它。
 */
export function applyOps(forest: Block[], ops: readonly Op[], lookup?: ForestLookup): void {
  /**
   * **收端门**：这批 op 先验再吃，违规抛错、森林一个字节不动（校验只读）。
   *
   * 本地 tx 产出的 op 在发看点已经验过（`propOps`／正文闸），这里拦的是
   * **不是本地产出的流**——撤销/回放的日志（`store.undo`）、将来的远端 op 流。
   * 同一个函数（`validate`）服务两条路：发侧拦「这次能不能写」，收端拦「这批能不能应用」。
   */
  const violations = validate(forest, ops, lookup)
  if (violations.length > 0) {
    const v = violations[0]!
    throw new Error(`kb: op batch rejected at #${v.index} (${v.blockId ?? '—'}): ${v.reason}`)
  }

  /**
   * **空森林 ⇒ 走构建器**：`replay` 与「从日志重建整库」都从这里过。
   *
   * 为什么单独一条路：逐条 `findAnywhere` ＋ `splice` 在 50,000 块的 genesis 上是
   * O(n²)（实测 82.7s）。构建器维护 `id → 父`、`父 → 子列表`、`父 → 最后一个孩子` 三张表，
   * 新块按 `prev` 追加是 O(1)；只有真正的「插到中间」才 `findIndex`。
   * 它写出的仍是同一批 `byId` 里的块与同一套格，不是第二份语义。
   */
  if (forest.length === 0) {
    buildFromEmpty(forest, ops)
    return
  }

  /**
   * **批内的三张本地表**（只在有 lookup 时用）：索引是**批前**的快照，
   * 不知道这一批刚造了谁、刚把谁挪到哪、刚清了谁。
   */
  const local: BatchLocal | undefined = lookup
    ? { lookup, created: new Map(), placed: new Map(), purged: new Set() }
    : undefined

  /** ① **清除**：块从树上消失（与软删是两件事）。 */
  for (const op of ops) {
    if (op.e !== 'block' || op.op !== 'exist' || op.state !== 'purged') continue
    removeFromTree(forest, op.id, local)
    local?.purged.add(op.id)
  }

  /** ② **位置与 genesis**：按 op 顺序逐条落（同父多条时，后一条依赖前一条已就位）。 */
  for (const op of ops) {
    if (op.e !== 'block' || op.op !== 'upsert' || op.value.parent === undefined) continue
    let block = blockInBatch(forest, op.id, local)
    if (!block) {
      const created = op.value.created ?? 0
      block = {
        id: op.id,
        content: op.value.content ?? [],
        children: [],
        created,
        modified: op.value.modified ?? created,
      }
      local?.created.set(block.id, block)
    }
    if (op.value.created !== undefined) block.created = op.value.created
    if (op.value.content !== undefined) block.content = op.value.content
    if (op.value.modified !== undefined) block.modified = op.value.modified
    placeAt(forest, block, op.value.parent, op.value.prev ?? null, op.value.ord, local)
  }

  /** ③ **格**：正文／出生／时刻／属性／annos／存在（原地写，对象身份不变）。 */
  const byId = new Map<string, Block>()
  if (local) {
    // 只收这一批 op 点到的 id：不做整库遍历，正是作用域收窄的意义
    for (const op of ops) {
      const id = op.e === 'block' ? op.id : op.block
      if (byId.has(id)) continue
      const b = blockInBatch(forest, id, local)
      if (b) byId.set(id, b)
    }
  } else {
    walkForest(forest, (b) => void byId.set(b.id, b), { includeDeleted: true })
  }
  for (const op of ops) {
    if (op.e === 'block' && op.op === 'exist' && op.state === 'purged') continue
    applyCellOp(op, byId)
  }
}

/** `applyOps` 的批内本地表（lookup 是批前快照；见调用处的说明） */
interface BatchLocal {
  lookup: ForestLookup
  /** 这一批新建的块（genesis 造出来的） */
  created: Map<string, Block>
  /** 这一批里落过位的块 → 父 id（`null` ＝ 顶层） */
  placed: Map<string, string | null>
  /** 这一批里被清除的块 */
  purged: Set<string>
}

/** 批内的块：先看新建，再看（没被清除的）索引 */
function blockInBatch(forest: readonly Block[], id: string, local: BatchLocal | undefined): Block | undefined {
  if (!local) return findAnywhere(forest, id)
  const fresh = local.created.get(id)
  if (fresh) return fresh
  if (local.purged.has(id)) return undefined
  return local.lookup.get(id)
}

/**
 * **空森林构建器**：新块的 genesis 按 `prev` 追加 O(1)，最后一次性物化 `children`。
 *
 * 口径与 `applyOps` 的增量路径完全相同：位置 op 才造块／挂树；`purged` 先退场；
 * 其余格走同一个 `applyCellOp`。差别只有「怎么把块挂上去」这一层数据结构。
 */
function buildFromEmpty(forest: Block[], ops: readonly Op[]): void {
  const byId = new Map<string, Block>()
  const parentOf = new Map<string, string | null>()
  const kids = new Map<string | null, Block[]>()
  const lastOf = new Map<string | null, string | null>()

  const detach = (id: string): void => {
    if (!parentOf.has(id)) return
    const parent = parentOf.get(id)!
    const list = kids.get(parent)
    if (list) {
      const i = list.findIndex((b) => b.id === id)
      if (i >= 0) list.splice(i, 1)
      lastOf.set(parent, list.at(-1)?.id ?? null)
    }
    parentOf.delete(id)
  }

  const attach = (block: Block, parent: string | null, prev: string | null, ord?: string): void => {
    if (parent !== null && !byId.has(parent)) {
      throw new Error(`kb: replay: missing parent "${parent}" for block "${block.id}"`)
    }
    detach(block.id)
    const list = kids.get(parent) ?? []
    kids.set(parent, list)
    if (isValidOrd(ord) && list.every((s) => isValidOrd(s.ord))) {
      // 可合并落点：按 (ord,id) 插入，与本地兄弟集的内容无关
      block.ord = ord
      let i = 0
      while (i < list.length && comparePlacement(list[i]!.ord, list[i]!.id, ord, block.id) < 0) i++
      list.splice(i, 0, block)
    } else {
      if (isValidOrd(ord)) block.ord = ord
      if (prev === null) {
        list.unshift(block)
      } else if (lastOf.get(parent) === prev) {
        // 目标先序里「接在最后一个孩子后面」是最常见的一支：O(1)
        list.push(block)
      } else {
        const i = list.findIndex((x) => x.id === prev)
        if (i < 0) list.unshift(block)
        else list.splice(i + 1, 0, block)
      }
    }
    lastOf.set(parent, list.at(-1)?.id ?? null)
    parentOf.set(block.id, parent)
  }

  /**
   * **按日志顺序走一遍**：清除、位置、格都在同一条流里。
   *
   * 不能像增量路径那样「先把所有 purge 跑完，再挂所有位置」：完整日志里
   * 「先插入、后撤销」的 purge 出现在 position 之后；先跑 purge 会让它扑空，
   * 块又被后面的 position 造出来 ⇒ 撤销掉的块在重放里复活。
   */
  for (const op of ops) {
    if (op.e === 'block' && op.op === 'exist' && op.state === 'purged') {
      detach(op.id)
      byId.delete(op.id)
      continue
    }
    if (op.e === 'block' && op.op === 'upsert' && op.value.parent !== undefined) {
      let block = byId.get(op.id)
      if (!block) {
        const created = op.value.created ?? 0
        block = {
          id: op.id,
          content: op.value.content ?? [],
          children: [],
          created,
          modified: op.value.modified ?? created,
        }
        byId.set(op.id, block)
      }
      if (op.value.created !== undefined) block.created = op.value.created
      if (op.value.content !== undefined) block.content = op.value.content
      if (op.value.modified !== undefined) block.modified = op.value.modified
      attach(block, op.value.parent, op.value.prev ?? null, op.value.ord)
      continue
    }
    applyCellOp(op, byId)
  }

  /** ④ 物化：把「父 → 子列表」写回块；根列表写回 `forest`。 */
  for (const [parent, list] of kids) {
    if (parent === null) continue
    const p = byId.get(parent)
    if (p) p.children = list
  }
  forest.push(...(kids.get(null) ?? []))
}

/** 一格的解释器（`applyOps` 与 `buildFromEmpty` 共用）：位置由调用方处理。 */
function applyCellOp(op: Op, byId: ReadonlyMap<string, Block>): void {
  if (op.e === 'prop') {
    const block = byId.get(op.block)
    if (!block) return
    const props = { ...(block.props ?? {}) }
    if (op.op === 'delete') delete props[op.name]
    else props[op.name] = op.value
    // 属性袋不留空壳：`{}` 与「没有属性」是两种东西
    if (Object.keys(props).length === 0) delete block.props
    else block.props = props
    return
  }
  if (op.e === 'anno') {
    const block = byId.get(op.block)
    if (!block) return
    const list = [...(block.annos ?? [])]
    const i = list.findIndex((x) => x.id === op.id)
    if (op.op === 'delete') {
      if (i >= 0) list.splice(i, 1)
    } else if (i >= 0 && op.value) list[i] = op.value
    else if (op.value) list.push(op.value)
    block.annos = list.length === 0 ? undefined : list
    return
  }
  if (op.e !== 'block') return

  const block = byId.get(op.id)
  if (!block) return
  if (op.op === 'exist') {
    if (op.state === 'purged') return
    const props = { ...(block.props ?? {}) }
    if (op.state === 'deleted') props[DELETED_AT_PROP] = op.at
    else delete props[DELETED_AT_PROP]
    if (Object.keys(props).length === 0) delete block.props
    else block.props = props
    return
  }
  if (op.value.created !== undefined) block.created = op.value.created
  if (op.value.content !== undefined) block.content = op.value.content
  if (op.value.modified !== undefined) block.modified = op.value.modified
}

/** **从空森林重放整条日志。** `replay(log)` 与当前状态逐字节相等，是「日志完整」的定义。 */
export function replay(ops: readonly Op[]): Block[] {
  const forest: Block[] = []
  applyOps(forest, ops)
  return forest
}

/* ------------------------------------------------------------ 小工具 */

/** 含被删块的遍历找块（可见遍历看不见软删的块） */
function findAnywhere(forest: readonly Block[], id: string): Block | undefined {
  let hit: Block | undefined
  walkForest(
    forest,
    (b) => {
      if (b.id !== id) return
      hit = b
      return false
    },
    { includeDeleted: true },
  )
  return hit
}

/**
 * 从树上摘掉一块（不管它在哪一层、是不是被软删的）。
 *
 * ⚠️ 走 `walkForest`（块树遍历的唯一入口，`arch-check [22]`）：自己不递归 `children`。
 *    先试顶层，再逐层试 —— 两次都只「找容器」，不边遍历边改结构。
 *
 * 给了批内本地表时走 O(1)/O(子块数) 的路径：父从表里拿，直接 `splice`。
 * 找不到（批内新建后又被挪、或 lookup 与森林不同步）⇒ 退回全树找。
 */
function removeFromTree(forest: Block[], id: string, local?: BatchLocal): void {
  if (local) {
    const parentId = local.placed.has(id) ? local.placed.get(id)! : local.lookup.parentOf(id)
    const parent = parentId === null ? null : (local.created.get(parentId) ?? local.lookup.get(parentId))
    const siblings = parent ? parent.children : forest
    const i = siblings.findIndex((b) => b.id === id)
    if (i >= 0) {
      siblings.splice(i, 1)
      return
    }
  }
  const detach = (children: Block[]): boolean => {
    const i = children.findIndex((b) => b.id === id)
    if (i < 0) return false
    children.splice(i, 1)
    return true
  }
  if (detach(forest)) return
  walkForest(
    forest,
    (b) => {
      if (detach(b.children)) return false
    },
    { includeDeleted: true },
  )
}

/**
 * `(ord,id)` 比较：缺 `ord` 的旧块用 id 兜底（与读路径同一口径），混排也确定。
 */
function comparePlacement(aOrd: string | undefined, aId: string, bOrd: string | undefined, bId: string): number {
  const ao = aOrd ?? aId
  const bo = bOrd ?? bId
  if (ao !== bo) return ao < bo ? -1 : 1
  return aId < bId ? -1 : aId > bId ? 1 : 0
}

/**
 * 把块放到 `(parentId, ord)`（有 ord）或 `(parentId, prev)`（旧日志）这个位置。
 *
 * - **父不存在** ⇒ 抛错：完整日志里父一定先于子；静默落到顶层会把子树挂错地方，且不报错。
 * - **整层都有 ord** ⇒ 按 `(ord,id)` 落位：同一条 op 带到不同兄弟集上，键位置不变。
 * - **无 ord，前兄弟不存在** ⇒ 落该层首位：这是 `BlockPatch.prev` 写明的确定性兜底
 *   （软删不搬位置，所以被删的前兄弟仍是合法锚点；只有 purge 或缺口会让它消失）。
 *
 * ⚠️ 遍历一律走 `walkForest`（块树遍历的唯一入口，`arch-check [22]`）——
 *    这里要「改树」，所以先把「摘掉」与「找落点」拆成两次走，中间不改结构。
 */
function placeAt(
  forest: Block[],
  block: Block,
  parentId: string | null,
  prev: string | null,
  ord: string | undefined,
  local?: BatchLocal,
): void {
  // 先摘（同一层内换位时，不摘会让下标算错）
  removeFromTree(forest, block.id, local)

  const parent = parentId === null ? null : (local?.created.get(parentId) ?? local?.lookup.get(parentId) ?? findAnywhere(forest, parentId))
  if (parentId !== null && !parent) {
    throw new Error(`kb: replay: missing parent "${parentId}" for block "${block.id}"`)
  }
  const siblings: Block[] = parent ? parent.children : forest

  // 只有整层都有非空 ord 时它才是合法的顺序键；混着缺键的旧层仍以 prev 为准，
  // 但回退分支仍须同步 op 携带的有效 ord，避免块保留旧位置的过期键
  if (isValidOrd(ord) && siblings.every((s) => isValidOrd(s.ord))) {
    // 可合并落点：按 (ord,id) 插入；本地兄弟集不同也落到同一个键位置
    block.ord = ord
    let i = 0
    while (i < siblings.length && comparePlacement(siblings[i]!.ord, siblings[i]!.id, ord, block.id) < 0) i++
    siblings.splice(i, 0, block)
  } else {
    if (isValidOrd(ord)) block.ord = ord
    if (prev === null) {
      siblings.unshift(block)
    } else {
      const i = siblings.findIndex((b) => b.id === prev)
      // 前兄弟不在了 ⇒ 落该层首位，与 `BlockPatch.prev` 同一条口径
      siblings.splice(i < 0 ? 0 : i + 1, 0, block)
    }
  }
  local?.placed.set(block.id, parentId)
}

/* ------------------------------------------------------------ 断言用 */

/** 递归把对象键排序（数组顺序保留：数组是内容，对象键序不是） */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical)
  if (v !== null && typeof v === 'object') {
    const src = v as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(src).sort()) out[k] = canonical(src[k])
    return out
  }
  return v
}

/**
 * 供断言用：一份森林的可比较投影。
 *
 * 先序 ＋ 规范化键序，所以「从日志重放」与「直接构造」可以逐字节比 ——
 * 即使两条路径给属性键的插入顺序不同（键序不是语义）。
 */
export function forestFingerprint(forest: readonly Block[]): string {
  const out: unknown[] = []
  // `ord`（兄弟链的字符串序）是渲染/装载用的顺序元数据：先序已由 children 数组承载，
  // 从日志重放不重算它。比较状态时整棵树都不比这一格，否则「只凭日志」会被一个可再生的键打红。
  walkForest(forest, (b) => void out.push(canonical(b)), { includeDeleted: true })
  return JSON.stringify(out, (key, value) => (key === 'ord' ? undefined : value))
}
