/**
 * **阶段 1（整库在内存）的接库实现**：把「整片森林」收进一个对象，
 * 读写都经它走，从而让读面只有一个入口、写面只有一个事务。
 *
 * 三条实现取舍，都是**为将来换实现留的位**，不是现在就需要的复杂度：
 *
 * 1. **读面只转调 `core/` 的纯函数**（`findInForest`／`fieldRows`／`gutterFieldsFor`／
 *    `tagsOf`／`findByAlias`／`runQuery`／`backrefsOf`）。派生逻辑一旦在这里重写一遍，
 *    就会有两份「这条属性该不该显示」「这个标签算不算成员」的答案 —— 而它们能不一致。
 * 2. **写面先把内存改完，再产出 op**：`tx` 成功才交付 `{ ops, changes, undo }`；
 *    失败按回滚日志整批恢复。不做逆 op：逆 op 是「同一件事的第二个正确性来源」，
 *    早晚与正路径分叉。撤销条目存的是**状态**（前态／后态），不是「怎么退回去」。
 * 3. **结构不作 diff**：`patch` 只看正文、改动时刻与属性；子树变化一律抛错，逼调用方显式
 *    `insert`／`move`／`remove`。结构若靠 diff 猜，删掉的整棵后代就会凭空消失
 *    —— 不报错，只是数据少了一截。
 *
 * ⚠️ 本文件零 DOM、零持久化：op 只是被**算出来**，谁来落盘由上层决定。
 */
import { backrefBlocks, backrefsOf, type BackrefBlock, type BackrefSource } from '../relations/backrefs.ts'
import type { RelationEdge } from '../relations/relations.ts'
import { aliasesOf, DELETED_AT_PROP, LOOK_PROP, isDeleted, isPropDefBlock, writeBlockContent, type Block } from '../model/model.ts'
import { findInForest } from '../model/tree.ts'
import { insertAtWithReport, normalizeSubtreeOrds, removeAt, type OrdChange } from '../model/order.ts'
import { walkForest } from '../model/walk.ts'
import { findTagByName, tagsOf as tagsOfBlock } from '../identity/tags.ts'
import { findJournalDay } from '../identity/journal.ts'
import { blockIdByAlias, blockMatchesSpec, ensureIndexLists, indexPathOf, liveRollupFace, openQuerySession, relationsFrom, relationsTo, type QuerySession } from '../infra/index-port.ts'
import {
  declaredFields,
  fieldRowsWithParent,
  gutterFieldsFor,
  readField,
  type FieldRow,
  type FieldTable,
  type GutterField,
  type RowDerive,
  setValue,
  clearValue,
} from '../props/props.ts'
import { displayDeriveOf, queryLimitOf, type QueryContext, type QueryHit, type QuerySpec } from '../query/query.ts'
import { queryBaseSpec, querySessionKey, touchQueryLru } from '../query/session-key.ts'
import type { AssetKind } from '../infra/assets.ts'
import type { BlockStore, DeriveStamp } from '../model/store.ts'
import { changesOf } from './changes.ts'
import { followCards } from '../cards/follow.ts'
import { applyOps, cellsOf, diffTouched, type BeforeBlock, type Placement, type TouchedBlock } from './diff.ts'
import { captureOf } from './scoped.ts'
import type { UndoCapture } from './scoped.ts'
import type { AliasState, KbClient, Op, PathEntry, Tx, TxOpts, TxOrigin, TxResult } from './types.ts'
import { textRuns, type Anno } from '../model/runs.ts'
import { settleEmbedLook } from '../views/embed.ts'
import { AliasClaimError } from './unsupported.ts'

/** 按含**被删块**的遍历找块（可见遍历看不见它们；恢复路径用） */
function findIncludingDeleted(forest: readonly Block[], id: string): Block | undefined {
  let hit: Block | undefined
  walkForest(
    forest,
    (b) => {
      if (b.id === id) {
        hit = b
        return false
      }
    },
    { includeDeleted: true },
  )
  return hit
}

/** 一层的兄弟列表；`null` 父 ⇒ 森林顶层 */
function siblings(store: BlockStore, parentId: string | null): Block[] | undefined {
  if (parentId === null) return store.blocks
  // 同 `get`：索引优先，miss 退回遍历（批内刚建出来的父块还不在索引里）
  const p = store.find(parentId) ?? findInForest(store.blocks, parentId)
  return p?.children
}

/**
 * `Tx.move` 的**源父**兄弟列表：含软删的父也要能摘（从被删祖先下把子块拖出来）。
 * 目标父仍走可见 `siblings`——不能把块搬进删除态父里。
 */
function sourceSiblings(store: BlockStore, parentId: string | null): Block[] | undefined {
  if (parentId === null) return store.blocks
  const p = store.undoLookup().get(parentId) ?? findInForest(store.blocks, parentId)
  return p?.children
}

/** 子树里的全部块（先序，**含自身**）—— 成环检查用 */
function subtreeIds(block: Block): string[] {
  const out: string[] = []
  walkForest([block], (b) => {
    out.push(b.id)
  })
  return out
}

/** 深拷贝（活动对象之间共享引用：改内存不能改到快照里那份） */
function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

export class MemoryKb implements KbClient {
  private readonly store: BlockStore
  private readonly now: () => number
  /**
   * **事件引擎的注入口**（277 三口之外的第四口）：tx 成功出口、diffTouched 之前调一次，
   * 拿同一个事务句柄写。`kb` 不认识规则——reactor 由装配层注入（core 不反向依赖引擎）。
   *
   * ⚠️ reactor **不许抛**：它在用户写的事务里，抛出会整笔回滚用户的输入。
   *    引擎自己兜住每条规则的失败（预检＋捕获）。
   */
  private reactor: ((ctx: { tx: Tx; initial: readonly TouchedBlock[]; origin: TxOrigin }) => { ran?: number; failed?: number } | void) | null = null
  /**
   * `{asset}` 谓词的读面（资产 hash → 身体能力）。资产表不在块森林里，core 不能自己读，
   * 由装配层注入；缺省＝不知道（条件不命中，不冒充「不是书」）。
   */
  private assetKindOf: ((hash: string) => AssetKind | null) | null = null
  /** 面板/gutter 的行派生缓存（含汇总求值器；按结构/属性修订号与索引身份失效） */
  private rowDeriveCache: { stamp: DeriveStamp; derive: RowDerive } | null = null
  /**
   * 同一份条件/上下文的求值会话：跨页 `matchIds`/分页复用 q／env／matcher；
   * 结构、属性、内容或索引换了一代就丢弃，只有工作集装载变化时刷新环境。
   * 最多留 8 份，多个查询栏/派生面板交替调用不会互相冲刷。
   */
  private readonly querySessions = new Map<string, {
    stamp: DeriveStamp
    revision: number
    host?: Block
    assetKindOf: MemoryKb['assetKindOf']
    session: QuerySession
  }>()

  constructor(store: BlockStore, opts: { now?: () => number } = {}) {
    this.store = store
    // 时间注入只为让「op 带 at」可断言；默认就是墙钟
    this.now = opts.now ?? (() => Date.now())
  }

  setReactor(fn: ((ctx: { tx: Tx; initial: readonly TouchedBlock[]; origin: TxOrigin }) => { ran?: number; failed?: number } | void) | null): void {
    this.reactor = fn
  }

  /** 注入 `{asset}` 的读面（装配层把资产索引接进来；与 `setReactor`／`setCatalog` 同一条缝） */
  setAssetKindOf(fn: ((hash: string) => AssetKind | null) | null): void {
    this.assetKindOf = fn
    this.querySessions.clear()
  }

  /**
   * 喂 catalog 摘要（全库的地址表与日记日期）。摘要住 store 上（编辑器/命令/读门面
   * 共同持有的唯一对象）；门面只是转发，见 `BlockStore.setCatalog`。
   */
  setCatalog(
    catalog: {
      journals: readonly { id: string; date: string; deleted: number | null }[]
      dateRefs?: readonly { from_id: string; date: string }[]
    } | null,
  ): void {
    this.store.setCatalog(catalog)
  }

  /* ------------------------------------------------------------ 读面 */

  /**
   * 按 id 取块：**先走索引（O(1)），miss 才退回全树可见遍历**。
   *
   * 为什么不能只信索引：事务是「先改内存、出口才修补索引」——同一笔里刚插入的块
   * 还不在索引表里。为什么不能只走遍历：`Tx` 的每个方法都 `require` 一次，
   * 而一次按键改的是第几块由用户决定（100k 库改中间一块 ≈ 1ms，全花在这次遍历上）。
   */
  get(id: string): Block | undefined {
    return this.store.find(id) ?? findInForest(this.store.blocks, id)
  }

  /**
   * **含软删的读**：`undoLookup` 是「在树上（含软删）就返回」的那一份（与 ⌘Z 同一个读面）。
   *
   * 为什么不走 `findInForest` 兜底：它用 `walkForest` 的默认口径——**跳过软删块**，
   * 于是回收站里的块永远读不到（实测：软删块不在 `store.index.blocks` 里，
   * 回退遍历也看不见 ⇒ `get` 返回 undefined，回收站行的冲突浮层因此拿到空数组）。
   */
  getIncludingDeleted(id: string): Block | undefined {
    return this.store.undoLookup().get(id)
  }

  isLoaded(id: string): boolean {
    return this.store.isLoaded(id)
  }

  get partial(): boolean {
    return this.store.partial
  }

  children(id: string): readonly Block[] {
    return this.get(id)?.children ?? []
  }

  roots(): readonly Block[] {
    return this.store.blocks
  }

  /** 内存文档的修订号：任何写入递增；派生事实据此失效，不必逐写路径挂钩 */
  revision(): number {
    return this.store.revision
  }

  /** 属性写入的修订号：值/别名/露面等 prop op 才递增；纯正文编辑不会让选项事实失效 */
  propsRevision(): number {
    return this.store.propsRevision
  }

  parentOf(id: string): Block | undefined {
    const parentId = this.store.index.parentOf.get(id)
    if (parentId === undefined || parentId === null) return undefined
    return this.store.index.blocks.get(parentId)
  }

  pathOf(id: string): readonly Block[] {
    return indexPathOf(this.store.index, id)
  }

  /**
   * 按地址找块 —— **走索引**（`aliases` 表），不遍历森林。
   *
   * 与 `findByAlias` 同一条口径（规范化同一份、先序第一个赢）；差别只在成本：
   * 遍历是 O(整库)（50000 块 ≈ 1.1ms），而 `@` 补全每敲一个字都要问一次。
   *
   * ⚠️ 索引里存的是 **id**：拿块要再 `find(id)` —— 索引的块表是活引用，但
   *    「地址 → id」这一格是快照，改名/删块由 `refreshTagsClaim`／`applyBlockDelete` 修补。
   */
  resolveAlias(name: string): Block | undefined {
    const id = this.aliasTargetId(name)
    return id === undefined ? undefined : this.store.find(id)
  }

  /**
   * **这个名字现在归谁**（只回答 id）。
   *
   * 创建路径的防重判据：`#名字`／`[[名字]]` 在本地 miss 时，先问这一格——
   * 名字可能属于一个还没装载的块，把「未加载」当「不存在」去新建就是第二个同名身份。
   * 「没问过」与「没有」的区分见 `aliasState`（判据住 store）。
   */
  aliasTargetId(name: string): string | undefined {
    return this.store.aliasTargetId(name)
  }

  /** 三态归属：`owned`／`absent`（问过了）／`unchecked`（还没问） */
  aliasState(name: string): AliasState {
    return this.store.aliasState(name)
  }

  /** 名字的永久占用者（含软删块）；活动查找仍走 `aliasState`。 */
  aliasClaimState(name: string): AliasState {
    return this.store.aliasClaimState(name)
  }

  /** 去库里核定这批名字（创建入口在开事务之前调一次） */
  prepareAlias(names: readonly string[]): Promise<void> {
    return this.store.prepareAlias(names)
  }

  /** 按 id 把块装进工作集（装载口归宿主，这里只转发；整库模式同步回调） */
  ensureLoaded(ids: readonly string[], then: () => void): void {
    this.store.ensureLoaded(ids, then)
  }

  /** 单块轻装（只装块自己的行；转发给 store 的 bare 装载口） */
  ensureBlockLoaded(ids: readonly string[], then: () => void): void {
    this.store.ensureBlockLoaded(ids, then)
  }

  allPaths(): readonly PathEntry[] {
    // 只收真的能用 `[[名字]]` 指到的（先序第一个认领者）；**走索引**，不逐块 `findByAlias`
    // （后者是 O(整库)，10,000 块时会退化成 O(n²)：实测 12.4s）
    const out: PathEntry[] = []
    walkForest(this.store.blocks, (b) => {
      const name = aliasesOf(b)[0]
      if (name !== undefined && blockIdByAlias(this.store.index, name) === b.id) out.push({ name, block: b })
    })
    return out
  }

  /**
   * 面板/gutter 的行派生（**必须带汇总求值器**）：读门面是这两个面的唯一读入口，
   * 裸 `fieldTableOf` 会让 `_rollup` 读成「有这一栏、值不可用」——屏幕上就是「—」。
   * 按 store 的 `deriveStamp` 缓存：与渲染批的 `RowDerive` 同一条失效判据。
   */
  private rowDeriveForDisplay(): RowDerive {
    const store = this.store
    const cached = this.rowDeriveCache
    if (cached && store.matchesDeriveStamp(cached.stamp)) return cached.derive
    const index = store.index
    const derive = displayDeriveOf(store.blocks, index.blocks, undefined, liveRollupFace(store))
    this.rowDeriveCache = { stamp: store.deriveStamp(), derive }
    return derive
  }

  fieldsOf(id: string): readonly FieldRow[] {
    const b = this.get(id)
    if (!b) return []
    // 面板与属性行同一口径：父块声明了 `_childProps` ⇒ 面板里也见得到（否则点了那行没处聚焦）
    return fieldRowsWithParent(b, this.store.blocks, this.parentOf(id) ?? null, this.store.index.blocks, this.rowDeriveForDisplay())
  }

  /**
   * 派生读面走与面板/gutter 同一份缓存表（`rowDeriveForDisplay`，已注入汇总求值器）：
   * 记录层排序读公式/汇总靠这一格现算，不另建表、不用裸 `fieldTableOf`。
   */
  readFieldOf(block: Block, key: string): unknown {
    const { fields } = this.rowDeriveForDisplay()
    const read = readField(block, key, fields)
    return read.declared ? read.value : undefined
  }

  /** 与 `readFieldOf` 同一份缓存表（含汇总求值器）；只读不改，调用方要变体自己浅拷贝。 */
  fieldTableOf(): FieldTable {
    return this.rowDeriveForDisplay().fields
  }

  gutterFieldsOf(ids: readonly string[]): Map<string, GutterField[]> {
    const blocks = ids.map((id) => this.get(id)).filter((b): b is Block => b !== undefined)
    return gutterFieldsFor(blocks, this.store.blocks, this.rowDeriveForDisplay())
  }

  tagsOf(id: string): readonly Block[] {
    const b = this.get(id)
    return b ? tagsOfBlock(b, this.store.blocks) : []
  }

  propDefs(): readonly Block[] {
    // **库里的定义块**（引擎合成定义不进：它不是库对象，没有定义页；
    // 重名校验、新建集合、清单都以这一份为准）。行构造处的 defs 表吃
    // `allPropDefs`（含引擎），两份清单各自回答自己的问题。
    return this.indexLists().propDefs
  }

  declaredFieldsOf(id: string): readonly Block[] {
    const b = this.get(id)
    return b ? declaredFields(b, this.store.blocks) : []
  }

  pages(): readonly Block[] {
    return this.indexLists().pages
  }

  tags(): readonly Block[] {
    return this.indexLists().tags
  }

  automations(): readonly Block[] {
    return this.indexLists().automations
  }

  trash(): readonly Block[] {
    return this.indexLists().trash
  }

  /** 派生全局列表的缓存入口（见 `ensureIndexLists`：按 op 标脏、读时重建） */
  private indexLists() {
    return ensureIndexLists(this.store.index, this.store.blocks)
  }

  purgeTrash(ids: readonly string[]): readonly Op[] {
    /**
     * 按**含被删块**的读面找（可见遍历看不见它们）。只认带删除标记的块：
     * 回收站列的就是这些；没带标记的 id（活动块）不在这里清——清它该先删进回收站。
     */
    const lookup = this.store.undoLookup()
    /** 已发过 op 的块：嵌套条目（子树里另有带标记的后代）不重复发 */
    const covered = new Set<string>()
    const ops: Op[] = []
    for (const id of ids) {
      const root = lookup.get(id)
      if (!root || !isDeleted(root) || covered.has(id)) continue
      /**
       * 每条根的**整棵子树**都要一条 op（含不带标记的后代）——清除按结构级联，
       * 子块若没有自己的账，重放时它就是「挂在已消失的父下」的孤儿。
       * 子先于父（与撤销捕获的清除序同一纪律）：父先退场，子块的落点就补不回来了。
       */
      const subtree: Block[] = []
      walkForest(
        [root],
        (b) => {
          subtree.push(b)
        },
        { includeDeleted: true },
      )
      for (let i = subtree.length - 1; i >= 0; i--) {
        const b = subtree[i]!
        if (covered.has(b.id)) continue
        covered.add(b.id)
        ops.push({ e: 'block', id: b.id, op: 'exist', state: 'purged', at: this.now() })
      }
    }
    if (ops.length === 0) return []

    /**
     * 与撤销/重做同形（不进 `Tx`，见 `KbClient.purgeTrash` 的说明）：
     * 原地应用、出口宣布（索引按 op 修补、订阅者按 op 重画），
     * op 交调用方落盘。`source` 不传：这不是某台编辑器的编辑，所有视图都该跟。
     */
    applyOps(this.store.blocks, ops, lookup)
    this.store.apply(ops)
    this.querySessions.clear()
    return ops
  }

  findTag(name: string): Block | undefined {
    return findTagByName(this.store.blocks, name)
  }

  journalDay(date: string): Block | undefined {
    // catalog 在场 ⇒ 按 catalog 的日期表找 id（工作集外的天没有索引答案）
    const rec = this.store.journalRecord(date)
    if (rec) return this.store.find(rec.id) ?? this.store.index.all.get(rec.id)
    return findJournalDay(this.store.blocks, date)
  }

  /**
   * 库里存在哪几天（升序）。
   *
   * catalog 在场 ⇒ catalog 的日期表（工作集只有当前窗口，索引表答不了全库）；
   * 不在场（整库模式）⇒ 走索引的 `journals` 表，不是遍历森林：日历一屏要问几十天。
   */
  journalDates(): readonly string[] {
    return this.store.journalDates()
  }

  /** 真正写过内容的天（日历圆点口径）：与 `journalDates` 同一份存储口径，只多问一句子树有没有内容。 */
  journalWrittenDates(): readonly string[] {
    return this.store.journalWrittenDates()
  }

  journalFeedEntries() {
    return this.store.journalFeedEntries()
  }

  /**
   * **这一天在库里的记录**（含软删）：创建路径的防重判据。
   * 判据住 store（catalog 摘要在它身上），见 `BlockStore.journalRecord`。
   */
  journalRecord(date: string): { id: string; deleted: number | null } | undefined {
    return this.store.journalRecord(date)
  }

  annosOf(id: string): readonly Anno[] {
    return this.get(id)?.annos ?? []
  }

  /** 子树读全了没有（工作集装载的导航门禁；整库模式恒真） */
  childrenKnown(id: string): boolean {
    return this.store.childrenKnown(id)
  }

  /** 打开这一块前要不要补子树读（四条打开入口共用的唯一判据） */
  needsDoc(id: string): boolean {
    return this.store.partial && (!this.store.isLoaded(id) || !this.store.childrenKnown(id))
  }

  query(
    spec: QuerySpec,
    opts: { selfId?: string; host?: Block; excludeIds?: readonly string[]; today?: string } = {},
  ): QueryHit[] {
    const hits = this.sessionEntry(spec, opts).session.query()
    const cap = queryLimitOf(spec.limit)
    return cap === Infinity ? hits : hits.slice(0, cap)
  }

  matchIds(
    spec: QuerySpec,
    ids: Iterable<string>,
    opts: { selfId?: string; host?: Block; excludeIds?: readonly string[]; today?: string } = {},
  ): QueryHit[] {
    const hits = this.sessionEntry(spec, opts).session.matchIds(ids)
    const cap = queryLimitOf(spec.limit)
    return cap === Infinity ? hits : hits.slice(0, cap)
  }

  queryPage(
    spec: QuerySpec,
    opts: { selfId?: string; host?: Block; excludeIds?: readonly string[]; today?: string } = {},
    after: string | null = null,
    limit = 80,
  ): { hits: QueryHit[]; next: string | null } {
    const entry = this.sessionEntry(spec, opts)
    const scopeKey = `${entry.key}#${String(queryLimitOf(spec.limit))}`
    return entry.session.page(spec, after, limit, scopeKey)
  }

  /** 同一条件/上下文复用一份会话；只在结构/属性/索引换代时重建，装载变化时刷新 */
  private sessionEntry(
    spec: QuerySpec,
    opts: { selfId?: string; host?: Block; excludeIds?: readonly string[]; today?: string },
  ): { session: QuerySession; key: string } {
    const stamp = this.store.deriveStamp()
    const base = queryBaseSpec(spec)
    const ctx: QueryContext = {
      ...(opts.selfId !== undefined ? { selfId: opts.selfId } : {}),
      ...(opts.excludeIds !== undefined ? { excludeIds: opts.excludeIds } : {}),
      ...(opts.today !== undefined ? { today: opts.today } : {}),
    }
    const key = querySessionKey(base, ctx, opts.host?.id)
    const cached = this.querySessions.get(key)
    if (
      cached !== undefined &&
      cached.stamp.structureRev === stamp.structureRev &&
      cached.stamp.propsRev === stamp.propsRev &&
      cached.stamp.index === stamp.index &&
      cached.revision === this.store.revision &&
      cached.host === opts.host &&
      cached.assetKindOf === this.assetKindOf
    ) {
      if (cached.stamp.loadRev !== stamp.loadRev) {
        cached.session.refresh()
        cached.stamp = stamp
      }
      touchQueryLru(this.querySessions, key, cached)
      return { session: cached.session, key }
    }
    const session = openQuerySession(this.store.index, this.store.blocks, base, {
      ...opts,
      ...(this.assetKindOf ? { assetKindOf: this.assetKindOf } : {}),
    })
    touchQueryLru(this.querySessions, key, {
      stamp,
      revision: this.store.revision,
      host: opts.host,
      assetKindOf: this.assetKindOf,
      session,
    })
    return { session, key }
  }

  matchesSpec(
    spec: QuerySpec,
    block: Block,
    opts: { selfId?: string; host?: Block; excludeIds?: readonly string[]; today?: string; blockLocalTags?: boolean } = {},
  ): boolean {
    // 与 query 同一份环境（specContextOf）：判定不许与整库求值各漂各的
    return blockMatchesSpec(this.store.index, this.store.blocks, spec, block, {
      selfId: opts.selfId,
      host: opts.host,
      excludeIds: opts.excludeIds,
      ...(opts.today ? { today: opts.today } : {}),
      ...(opts.blockLocalTags === true ? { blockLocalTags: true } : {}),
      ...(this.assetKindOf ? { assetKindOf: this.assetKindOf } : {}),
    })
  }

  backlinksOf(id: string): readonly BackrefSource[] {
    return backrefsOf({ blocks: this.store.blocks, targetId: id, index: this.store.index })
  }

  backrefBlocksOf(id: string): readonly BackrefBlock[] {
    return backrefBlocks({ blocks: this.store.blocks, targetId: id, index: this.store.index })
  }

  refsSettled(id: string): boolean {
    return this.store.refsSettled(id)
  }

  relationsTo(id: string): readonly RelationEdge[] {
    return relationsTo(this.store.index, id)
  }

  relationsFrom(id: string): readonly RelationEdge[] {
    return relationsFrom(this.store.index, id)
  }

  /* ------------------------------------------------------------ 写面 */

  /**
   * 一次事务：成功后交付 `{ ops, changes }`，抛错则**整批回滚**并重抛。
   *
   * ## 回滚成本只与「动过的块」有关
   *
   * 曾经这里进门就 `JSON.stringify(整片森林)`，失败时再 `JSON.parse` 回来 ——
   * 于是**每一次事务**（一次打字就是一次事务）都要整库序列化一遍。
   * 现在改成**回滚日志**：每个 `Tx` 方法在改之前记一条「怎么退回去」，
   * 失败时逆序应用。生命周期＝这一个调用，出门即丢。
   *
   * ⚠️ **回滚日志不是逆 op**。逆 op 是「撤销语义的第二份正确性来源」（文件头已否决）；
   *    这里是**一次事务内部**的异常安全机制：不落盘、不进历史、不参与同步。
   *    它替换掉的是一个实现细节（整库快照）；对外语义（失败整批回滚、不返回半批）不变。
   *
   * ## 校验在哪
   *
   * `Tx` 的每个方法在**改之前**校验自己的前置条件（`require` 查块在不在、
   * `siblings` 查父在不在、`move` 查不成环）—— 那是「已知非法」的防线，也是今天的现状。
   * 另一道 `validate(state, ops)` 服务**重放**（同步收端／`applyOps`）：对端的流必须先验再吃。
   * 两者不是重复：前者管「这次能不能写」，后者管「这批 op 能不能应用在别的库上」。
   *
   * ## `undo` 只交付、不记账
   *
   * 返回的 `UndoCapture` 交给**调用方**收集（编辑器把一次动作的多笔写并成一条撤销条目，
   * `store.record` 由装配层调）——`kb.tx` 自己不碰撤销栈。给模型层写撤销测试时
   * 别假设「tx 跑完栈里就有了」：要么走编辑器路径（冒烟），要么在测试里手动
   * `store.record(r.undo, …)` 再 `store.undo`——否则那条「撤销会／不会怎样」的断言恒真。
   */
  tx<R>(fn: (tx: Tx) => R, opts: TxOpts = {}): TxResult & { result: R; undo: UndoCapture } {
    // Freeze the lazy index against the pre-tx tree; restore mutates deletion props before later index reads.
    void this.store.index
    /** 动过的块：改前快照（新块为 `null`）＋ 改后落点。出口处一次性比出 op。 */
    const touched = new Map<string, TouchedBlock>()
    /** 回滚日志：逆序应用的「怎么退回去」 */
    const rollback: (() => void)[] = []
    /**
     * **本事务内的父指针覆盖**：`store.index.parentOf` 是**事务出口**才更新的快照，
     * 同一笔里搬了 A 再搬 A 时，`Tx.move` 会按旧父去摘 —— 摘错列表，实测能把目标父
     * 自己从树上摘掉（整棵子树凭空消失）。这里按「本事务已经改过的父」覆盖一层，
     * 只覆盖动过的块，成本与库体量无关；出口 `store.apply(ops)` 仍按 op 重建索引。
     */
    const parentOverride = new Map<string, string | null>()
    /** 本笔里事件引擎有没有跑过规则（有 ⇒ 写入不全由调用方画过，见 `store.apply`） */
    let reacted = false
    /**
     * **`_look` 只属于引用块**：在事务出口前结清。入口写路径只保证
     * 「结构改变时把带 `_look` 的父块标进 touched」，不用各自记得摘这一格。
     */
    const settleTouchedLooks = (): void => {
      for (const t of touched.values()) {
        if (!t.block.props || !(LOOK_PROP in t.block.props)) continue
        const before: Block | null = t.before
          ? {
              id: t.block.id,
              content: t.before.cells.content,
              children: t.before.children,
              created: t.before.cells.created,
              modified: t.before.cells.modified,
              ...(t.before.cells.props ? { props: t.before.cells.props } : {}),
              ...(t.before.cells.annos ? { annos: t.before.cells.annos } : {}),
            }
          : null
        settleEmbedLook(t.block, before)
      }
    }
    try {
      const result = fn(this.makeTx(touched, rollback, parentOverride))
      settleTouchedLooks()
      /**
       * **事件引擎的口**（fn 成功之后、op 产生之前）：初始变更集在这里定格——
       * reactor 只对这份快照求值，它自己写出的变化不再进求值（防循环的不变量）。
       * reactor 的写入经同一个 tx 句柄进同一张 touched 表 ⇒ 与用户的写并入同一笔
       * 事务、同一批 op、同一次撤销捕获。
       */
      if (this.reactor) {
        const initial = [...touched.values()]
        const r = this.reactor({
          tx: this.makeTx(touched, rollback, parentOverride),
          initial,
          origin: opts.origin ?? 'user',
        })
        // 失败计数也标记为已处理反应，让写入口按 reactor 路径重画。
        reacted = r !== undefined && ((r.ran ?? 0) > 0 || (r.failed ?? 0) > 0)
      }
      /**
       * **op 只在出口产生**：`diffTouched` 只比动过的块，成本与库体量无关。
       * 每个 `Tx` 方法只改内存，不再各自 `ops.push` —— 完备性由构造保证：
       * 新加一个方法的人没有地方可以「忘记发 op」。
       */
      followCards([...touched.values()])
      settleTouchedLooks()
      const ops = diffTouched(touched.values())
      const changes = changesOf(ops)
      // 地址唯一性按整笔目标态判：先允许同事务交换，再在 store.apply 前拒绝冲突并走同一回滚日志。
      if (!this.store.canApplyAliases(ops, true)) {
        throw new AliasClaimError('(transaction)', 'contains conflicting address claims')
      }
      /**
       * **撤销捕获在出口取，且立刻深拷**（`captureOf` 里做）。
       *
       * `touched` 的 `block` 是活引用：事务返回后下一次编辑就会改它。
       * 条目要是只记引用，⌘Z 拿到的是「后来那份」——与 `pendingOps` 那条 250ms 的坑同源。
       * 成本只与 touched 有关，和库体量无关；这也正是收窄撤销作用域的前提。
       */
      const undo = captureOf(touched.values())
      /**
       * **宣布只在这里发生**：`store.apply` 是状态转移的唯一入口 ——
       * 它同时做「按 op 修补索引」与「通知订阅者」两件事。
       *
       * 为什么必须在出口：失败路径不宣布（模型退回原样，别的视图本该看到的还是那份）；
       * 而成功的这一批 op 说清了「变了哪几格」，所以索引只修补、不作废。
       * 调用方（编辑器／命令）**不得**再自己宣布（那会让这次修补白做）。
       */
      /**
       * `reacted` 不是诊断：引擎用**同一个 tx** 写，发起写的编辑器据此知道
       * 「这批 op 里有我没画过的格子」——否则它会按 source 跳过自己的重画。
       */
      this.store.apply(ops, opts.source, { reacted })
      if (ops.length > 0) this.querySessions.clear()
      /**
       * **本笔新插入的子树入册**（`before === null` 就是本笔造的块）：它们已经在内存里、
       * children 就是构造时给的那份 ⇒ `needsDoc` 对它们的答案必须是「不用补」。
       * 不记这一步，「建完就打开」的入口（新建自动化之后跳过去写定义）会去库里补读一次，
       * 而这次写还躺在落盘防抖窗口里 ⇒ 读回空 ⇒ 打开闸按「没读到」中止，屏幕没反应。
       * 放在 `apply` 之后：失败路径已在 catch 里整批回滚，不会留下「已装载」的假记录。
       */
      const created = [...touched.values()].filter((t) => t.before === null)
      if (created.length > 0) this.store.markCreated(created.map((t) => t.block.id))
      return { ops, changes, result, undo }
    } catch (err) {
      // 逆序回滚：后做的先退（同一块被改两次时，先退第二次再退第一次）
      for (let i = rollback.length - 1; i >= 0; i--) rollback[i]!()
      throw err
    }
  }

  private makeTx(
    touched: Map<string, TouchedBlock>,
    rollback: (() => void)[],
    parentOverride: Map<string, string | null>,
  ): Tx {
    const at = (): number => this.now()
    type SavepointFrame = {
      rollbackAt: number
      blocks: Set<string>
      touched: Set<string>
      parents: Set<string>
      childBaselines: Set<string>
      lists: Set<Block[]>
    }
    // 保存点快照按 rollback 队列的实际顺序入队；每个目标只付自己首次触及的块。
    let activeSavepoint: SavepointFrame | null = null
    const snapshotBefore = (block: Block): BeforeBlock => ({
      cells: {
        ...cellsOf(block),
        ...(block.props ? { props: clone(block.props) } : {}),
        ...(block.annos ? { annos: clone(block.annos) } : {}),
      },
      children: block.children.slice(),
    })
    const restoreBefore = (block: Block, before: BeforeBlock): void => {
      block.content = before.cells.content
      block.created = before.cells.created
      block.modified = before.cells.modified
      if (before.cells.props === undefined) delete block.props
      else block.props = before.cells.props
      if (before.cells.annos === undefined) delete block.annos
      else block.annos = before.cells.annos
      block.children.splice(0, block.children.length, ...before.children)
    }
    const rememberTouched = (id: string): void => {
      const frame = activeSavepoint
      if (!frame || frame.touched.has(id)) return
      frame.touched.add(id)
      const current = touched.get(id)
      const before = current
        ? {
            ...current,
            ...(current.beforePlacement ? { beforePlacement: { ...current.beforePlacement } } : {}),
            ...(current.afterPlacement ? { afterPlacement: { ...current.afterPlacement } } : {}),
          }
        : null
      rollback.push(() => {
        if (before === null) touched.delete(id)
        else touched.set(id, before)
      })
    }
    const rememberBlock = (block: Block): void => {
      const frame = activeSavepoint
      if (!frame || frame.blocks.has(block.id)) return
      frame.blocks.add(block.id)
      const before = snapshotBefore(block)
      rollback.push(() => restoreBefore(block, before))
    }
    const rememberParent = (id: string): void => {
      const frame = activeSavepoint
      if (!frame || frame.parents.has(id)) return
      frame.parents.add(id)
      const had = parentOverride.has(id)
      const before = parentOverride.get(id)
      rollback.push(() => {
        if (had) parentOverride.set(id, before!)
        else parentOverride.delete(id)
      })
    }
    const setParent = (id: string, parent: string | null): void => {
      rememberParent(id)
      parentOverride.set(id, parent)
    }
    const rememberChildBaseline = (id: string): void => {
      const frame = activeSavepoint
      if (!frame || frame.childBaselines.has(id)) return
      frame.childBaselines.add(id)
      const had = childBaseline.has(id)
      const before = childBaseline.get(id)?.slice()
      rollback.push(() => {
        if (had) childBaseline.set(id, before!)
        else childBaseline.delete(id)
      })
    }
    const rememberListSnapshot = (list: Block[]): void => {
      const frame = activeSavepoint
      if (!frame || frame.lists.has(list)) return
      frame.lists.add(list)
      rollback.push(() => listSnapshots.delete(list))
    }
    const require = (id: string): Block => {
      const b = this.get(id)
      if (!b) throw new Error(`kb: no such block "${id}"`)
      return b
    }

    /**
     * 记一块的**改前快照**（第一次碰到这一块时记一次，之后不再重复记）。
     *
     * 为什么不整块深拷：`content`／`props`／`annos` 已经是**按需替换**的（每次写都是新对象），
     * 所以记引用就够了 —— 回滚时把那几个引用放回去，块对象本身不变（视图手里的引用不失效）。
     *
     * ⚠️ **`children` 也要记**，而且必须记**内容**（`splice` 原地放回、保持数组身份）：
     *    `patch` 的唯一约束是「不许改子树」，而它恰恰是**改完才检查**的
     *    （要等 `fn` 跑完才知道有没有动）⇒ 抛错时子树已经被改过，必须退回去。
     *    只记引用是不够的：`children` 是同一个数组被就地 `push`。
     */
    const touch = (b: Block, captureState = true): TouchedBlock => {
      rememberTouched(b.id)
      if (captureState) rememberBlock(b)
      const old = touched.get(b.id)
      if (old) return old
      /**
       * **属性袋与 annos 深拷**：`patch` 的调用方可以就地改它们（`props.arr.push`），
       * 只记引用会让「改前」跟着一起变 ⇒ 出口的 diff 看不见这次改动（真踩过）。
       * 正文不深拷：写正文的路径一律替换数组（`writeBlockContent`），没有就地改的入口。
       */
      const before = snapshotBefore(b)
      const t: TouchedBlock = { block: b, before }
      touched.set(b.id, t)
      if (!childBaseline.has(b.id)) {
        rememberChildBaseline(b.id)
        childBaseline.set(b.id, b.children.map((k) => k.id))
      }
      rollback.push(() => {
        restoreBefore(b, before)
      })
      return t
    }

    /** 新块：`before: null`，落点由调用方给（`insert` 按子树先序、`move` 改最终落点） */
    const touchNew = (b: Block, placement: Placement): void => {
      rememberTouched(b.id)
      if (touched.has(b.id)) throw new Error(`kb: block "${b.id}" already exists`)
      touched.set(b.id, { block: b, before: null, afterPlacement: placement })
    }

    /** 结构变化可能让父块离开/回到引用块形状；只把带 `_look` 的父块纳入出口结清。 */
    const touchLookParent = (parentId: string | null): void => {
      if (parentId === null) return
      const parent = findIncludingDeleted(store.blocks, parentId)
      if (parent?.props && LOOK_PROP in parent.props) touch(parent)
    }

    /**
     * 每层兄弟列表**在本事务第一次被改动前**的 id 序。
     *
     * 为什么要快照：改前落点必须回答「这一笔开始前它挨着谁」。当场读不够——
     * 同一笔里先移动 A 会把 B 挤动，等轮到 B 时现场已经是中间态，B 的净移动
     * 可能被判成零（交换两块就是这种形状：撤销会退回一半）。快照按**数组身份**
     * 取，和 `siblings` 返回的是同一份 children 数组，不另建一份父链。
     */
    const listSnapshots = new Map<Block[], string[]>()
    const snapshotOf = (list: Block[]): string[] => {
      let ids = listSnapshots.get(list)
      if (!ids) {
        ids = list.map((b) => b.id)
        rememberListSnapshot(list)
        listSnapshots.set(list, ids)
      }
      return ids
    }

    /**
     * 每块「子树最近一次由结构 op 定型后」的 id 序。
     *
     * `patch` 要拦的是「复用 patch 改 children」——它拿 `before`（本事务进门那一刻）比较，
     * 但同一笔里先行过的 `insert`／`move` 是**合法**的结构 op：先建子块再写正文
     * （多行模板、自动化步骤链）会被误判成「patch 改了 children」。
     * ⇒ 结构 op 每动一层就更新这一份基线，patch 按基线判。
     */
    const childBaseline = new Map<string, string[]>()
    const setChildBaseline = (parentId: string | null, list: readonly Block[]): void => {
      if (parentId === null) return
      rememberChildBaseline(parentId)
      childBaseline.set(parentId, list.map((b) => b.id))
    }

    // 事务句柄要同步改内存（`siblings`／`parentOf` 都在外层），所依赖的只有 store
    const store = this.store
    /** 摘掉删除标记（恢复的公共体）：`restore` 与 `restoreAt` 同一条口径 */
    const stripDeleted = (b: Block): void => {
      touch(b)
      const props = { ...(b.props ?? {}) }
      delete props[DELETED_AT_PROP]
      // 属性袋不留空壳：`{}` 与「没有属性」是两种东西
      if (Object.keys(props).length === 0) delete b.props
      else b.props = props
    }
    /**
     * 把因重铺改写过 `ord` 的邻居一并纳入事务的 touched／rollback／撤销捕获／op。
     * 不这么做的后果：内存看似有序，盘上只写了被插入/被移动的那一块，冷重开后新旧两套
     * `ord` 交错。必须在主块登记进 `touched` 之后调用，让主块 op 排在依赖它做 `prev` 的邻居前。
     */
    const recordNormalized = (
      list: Block[],
      listAtStart: readonly string[],
      parentId: string | null,
      rewritten: readonly OrdChange[],
    ): void => {
      if (rewritten.length === 0) return
      for (const { block: s, beforeOrd } of rewritten) {
        const t = touch(s, false)
        if (t.before === null) {
          if (t.afterPlacement) t.afterPlacement.ord = s.ord
          continue
        }
        const startIdx = listAtStart.indexOf(s.id)
        const nowIdx = list.indexOf(s)
        const prevAtStart = startIdx > 0 ? (listAtStart[startIdx - 1] ?? null) : null
        const prevNow = nowIdx > 0 ? (list[nowIdx - 1]?.id ?? null) : null
        t.beforePlacement ??= { parent: parentId, prev: prevAtStart, ord: beforeOrd }
        t.afterPlacement = { parent: parentId, prev: prevNow, ord: s.ord }
      }
    }
    const pushOrdRollback = (rewritten: readonly OrdChange[]): void => {
      if (rewritten.length === 0) return
      rollback.push(() => {
        for (let i = rewritten.length - 1; i >= 0; i--) {
          rewritten[i]!.block.ord = rewritten[i]!.beforeOrd
        }
      })
    }
    /**
     * 移动的公共体：`move` 可见块与 `restoreAt` 同笔恢复后搬走共用。
     * `b` 由调用方取出（`restoreAt` 的块在出口索引更新前按 `require` 还查不到）。
     */
    const moveBlock = (b: Block, id: string, parentId: string | null, index: number): void => {
      if (parentId !== null && subtreeIds(b).includes(parentId)) {
        throw new Error(`kb: cannot move "${id}" into its own subtree`)
      }
      const parentBefore = parentOverride.has(id)
        ? parentOverride.get(id)!
        : (store.index.parentOfAll.get(id) ?? null)
      const from = sourceSiblings(store, parentBefore)
      const list = siblings(store, parentId)
      if (!from || !list) throw new Error(`kb: no such parent "${parentId}"`)
      // 先摘再夹取下标：`index` 是**最终**位置，同列表往后挪时调用方不必自己减一
      const fromIndex = from.indexOf(b)
      const beforeOrd = b.ord
      touchLookParent(parentId)
      touchLookParent(parentBefore)
      const t = touch(b)
      // 改前落点取**本事务开始前**的邻居：同笔里先前那几次移动可能已经把它挤动了
      const fromAtStart = snapshotOf(from)
      const listAtStart = snapshotOf(list)
      const startIndex = fromAtStart.indexOf(id)
      const beforePlacement: Placement = {
        parent: parentBefore,
        prev:
          startIndex >= 0
            ? startIndex === 0
              ? null
              : (fromAtStart[startIndex - 1] ?? null)
            : fromIndex === 0
              ? null
              : (from[fromIndex - 1]?.id ?? null),
        ord: beforeOrd,
      }
      removeAt(from, fromIndex)
      const at_ = Math.max(0, Math.min(index, list.length))
      const rewritten = insertAtWithReport(list, b, at_)
      setChildBaseline(parentBefore, from)
      setChildBaseline(parentId, list)
      // 逆序回滚：先撤主块移动，再还原被重铺邻居的旧 ord
      pushOrdRollback(rewritten)
      // 回滚＝放回原位（原父与原下标都记下来；`from` 与 `list` 可能是同一个数组）
      rollback.push(() => {
        const i = list.indexOf(b)
        if (i >= 0) list.splice(i, 1)
        b.ord = beforeOrd
        from.splice(fromIndex, 0, b)
      })
      // 同一块被移动两次：改前落点取第一次，改后落点取最后一次 ⇒ 净变化由 diff 判
      t.beforePlacement ??= beforePlacement
      t.afterPlacement = { parent: parentId, prev: at_ === 0 ? null : (list[at_ - 1]?.id ?? null), ord: b.ord }
      setParent(id, parentId)
      recordNormalized(list, listAtStart, parentId, rewritten)
    }
    return {
      savepoint<T>(fn: () => T): T {
        if (activeSavepoint) throw new Error('kb: tx savepoints cannot nest')
        const frame: SavepointFrame = {
          rollbackAt: rollback.length,
          blocks: new Set(),
          touched: new Set(),
          parents: new Set(),
          childBaselines: new Set(),
          lists: new Set(),
        }
        activeSavepoint = frame
        try {
          return fn()
        } catch (error) {
          // 保存点快照和结构 rollback 共用逆序队列，避免结构已退后再复原中间 children。
          for (let i = rollback.length - 1; i >= frame.rollbackAt; i--) rollback[i]!()
          rollback.length = frame.rollbackAt
          throw error
        } finally {
          activeSavepoint = null
        }
      },

      patch(id, fn) {
        const b = require(id)
        const t = touch(b)
        /**
         * 本事务 `insert` 进来的块没有改前状态（`touchNew` 记 `before: null`）——
         * 它的一切本就该由 `insert` 的一次成型决定。裸放行的话调用方拿到的是
         * 一个没有话的 TypeError（读 `null.children`），报不出「为什么」。
         */
        if (!t.before) {
          throw new Error(`kb: patch("${id}") — block was inserted in this same tx; give it its cells at insert time`)
        }
        const before = t.before
        fn(b)
        // 子树不归 patch 管：能改 `children` 的只有结构 op，否则结构变化会被 diff 静默吞掉。
        // 基线取「最近一次结构 op 之后」——本笔里 `insert`/`move` 合法地改过这一层不算 patch 的错。
        const kids = b.children
        const base = childBaseline.get(id) ?? before.children.map((k) => k.id)
        const sameKids = kids.length === base.length && kids.every((k, i) => k.id === base[i])
        if (!sameKids) {
          throw new Error(`kb: patch("${id}") changed children — use insert/move/remove`)
        }
        // 出生时刻是只写一次的格：任何 patch 都不许改它（重放要从 genesis 拿到同一个值）
        if (b.created !== before.cells.created) {
          throw new Error(`kb: patch("${id}") changed created — it is immutable`)
        }
      },

      renameDef(id, label) {
        const b = require(id)
        if (!isPropDefBlock(b)) throw new Error(`kb: renameDef("${id}") — not a property definition`)
        const t = touch(b)
        t.renameDef = true
        writeBlockContent(b, textRuns(label))
        b.modified = Date.now()
      },

      insert(block, parentId, index) {
        const list = siblings(store, parentId)
        if (!list) throw new Error(`kb: no such parent "${parentId}"`)
        const at_ = Math.max(0, Math.min(index, list.length))
        // 先留改前序：这一层里已有块之后若被移动或重铺，它的改前落点仍按插入前的邻居算
        const listAtStart = snapshotOf(list)
        touchLookParent(parentId)
        const rewritten = insertAtWithReport(list, block, at_)
        setChildBaseline(parentId, list)
        normalizeSubtreeOrds(block)
        // 逆序回滚：先摘新块，再还原被重铺邻居的旧 ord
        pushOrdRollback(rewritten)
        // 回滚＝把它从列表里摘掉（新子树里的块本来就不在树上，摘根即可）
        rollback.push(() => {
          const i = list.indexOf(block)
          if (i >= 0) list.splice(i, 1)
        })
        // 一棵新子树里每一块都要有落点：后代报**它们自己的** parent/prev，
        // 不是把根的 parent 复制一遍（那会让整棵子树在库里都挂到同一层）。
        // 走 `walkForest` 而不是自己递归：块树遍历只有一个入口（`arch-check [22]`）。
        //
        // ⚠️ `walkForest` 给的 `ctx.index` 是**子树内部**的下标，不是根块在目标列表里的位置
        //    ⇒ 根块的前兄弟要单独算（它就是目标列表里 `at_` 之前那一块）。
        const rootPrev = at_ === 0 ? null : (list[at_ - 1]?.id ?? null)
        walkForest(
          [block],
          (node, ctx) => {
            const parent = ctx.parent?.id ?? parentId
            const placement: Placement = {
              parent,
              prev:
                ctx.parent === null
                  ? rootPrev
                  : ctx.index === 0
                    ? null
                    : (ctx.parent.children[ctx.index - 1]?.id ?? null),
              ...(node.ord !== undefined ? { ord: node.ord } : {}),
            }
            touchNew(node, placement)
            // 新块还不在索引里：本事务内若紧接着搬它，`parentOf` 要能答出真父
            setParent(node.id, parent)
          },
          // 新子树里没有软删的块，但显式写出来：这条路径不该被「看不见的块」影响
          { includeDeleted: true },
        )
        recordNormalized(list, listAtStart, parentId, rewritten)
      },

      move(id, parentId, index) {
        moveBlock(require(id), id, parentId, index)
      },

      remove(id) {
        const b = require(id)
        touch(b)
        // **原位软删**：块带着子树留在树上的原位，只写删除标记。
        // op 只落操作根一条 `block.exist{deleted}` —— 子树的不可见是继承来的，
        // 落库也是一行的事（`deleted` 写在根行）。
        b.props = { ...(b.props ?? {}), [DELETED_AT_PROP]: at() }
      },

      restore(id) {
        // 按含被删块的遍历找（可见遍历看不见它）：摘掉标记，块回到原位
        const b = findIncludingDeleted(store.blocks, id)
        if (!b || !isDeleted(b)) throw new Error(`kb: no deleted block "${id}"`)
        stripDeleted(b)
        touchLookParent(parentOverride.get(id) ?? store.index.parentOfAll.get(id) ?? null)
      },

      restoreAt(id, parentId, index) {
        const b = findIncludingDeleted(store.blocks, id)
        if (!b || !isDeleted(b)) throw new Error(`kb: no deleted block "${id}"`)
        stripDeleted(b)
        // 恢复与移动同笔：块仍按 deleted 态在树上，索引出口才更新 ⇒ 见的兄弟表与父都走含删口径
        moveBlock(b, id, parentId, index)
      },

      setProp(id, name, value) {
        const b = require(id)
        touch(b)
        setValue(b, name, value)
      },

      clearProp(id, name) {
        const b = require(id)
        touch(b)
        clearValue(b, name)
      },

      setAliases(id, aliases) {
        const b = require(id)
        touch(b)
        const next = aliases.filter((a) => a.trim() !== '')
        // 校验与落库分开：撞名由调用方先问（`aliasConflict`），这里只保证「写了什么就报什么」
        b.props = { ...(b.props ?? {}) }
        if (next.length === 0) {
          delete b.props._aliases
          // 属性袋不留空壳：`{}` 与「没有属性」在快照比较里是两种东西
          if (Object.keys(b.props).length === 0) delete b.props
        } else b.props._aliases = [...next]
        // 地址走**一个属性槽**：`_aliases` 的整组值就是事实，所以一条 set 说完整件事
        // （与 `setTags` 同形；不再发 `alias.set/delete` —— 同一个格不许有两种地址）
      },

      setLists(id, lists) {
        const b = require(id)
        touch(b)
        const next = [...new Set(lists)]
        if (next.length === 0) {
          if (b.props) {
            delete b.props._lists
            // 属性袋不留空壳：`{}` 与「没有属性」在快照比较里是两种东西
            if (Object.keys(b.props).length === 0) delete b.props
          }
        } else {
          b.props = { ...(b.props ?? {}), _lists: next }
        }
        // 露面同样走一个属性槽（理由见 `setAliases`）
      },

      setTags(id, tagIds) {
        const b = require(id)
        touch(b)
        const next = [...new Set(tagIds)]
        if (next.length === 0) {
          if (b.props) {
            delete b.props._tags
            if (Object.keys(b.props).length === 0) delete b.props
          }
        } else {
          b.props = { ...(b.props ?? {}), _tags: next }
        }
        // 归属走一个属性槽：`_tags` 的整组值就是事实，所以一条 set 说完整件事
      },

      setAnnos(id, annos) {
        const b = require(id)
        touch(b)
        // 按 id 的增删改由出口的 `annoOps` 比出来；这里只写内存
        b.annos = annos.length === 0 ? undefined : clone([...annos])
      },
    }
  }
}
