/**
 * **主进程侧的只读执行器**：跑 `core/storage/library-reads.ts` 的具名查询，不做块语义。
 *
 * 职责只有三件：
 *   1. 用参数绑定额外的 `json_each(?)` 列表；
 *   2. 把四张表的结果拼成一个 `RawLibraryRows`（交给渲染层 `rowsToWorkspace`）；
 *   3. 把 catalog 的四个小查询原样返回。
 *
 * 它**不认识**「页／标签／日记」——那些判据在 core 的 SQL 文本里；这里只是执行器。
 * 这与行写入的纪律对称：主进程认表名/列名，不认块。
 */
import type { DatabaseSync } from 'node:sqlite'
import {
  candidatePageSql,
  candidatePlanSql,
  gramQueryOf,
  LIBRARY_READS,
  necessaryTextNeedles,
  textCandQueryOf,
  type CandidatePlan,
  type AliasTarget,
  type BlockIndexRow,
  type CandidatePage,
  type CatalogDateRef,
  type CatalogJournal,
  type CatalogPropDef,
  type CatalogTag,
  type CatalogTrashRoot,
  type LibraryCatalog,
  type LibraryDocRows,
  type LibraryDocWindow,
  type RawLibraryRows,
} from '../../core/storage/library-reads.ts'
import { orderBlockIds, rootsOfOrder, type SyncRootRange } from '../../core/storage/sync-order.ts'
import { DERIVED_PATH_VERSION, META_KEYS } from '../../core/identity/library.ts'
import { readMeta } from './meta.ts'

type Row = Record<string, unknown>

/**
 * **内核宿主的全量模型装载**：四张内容表所有行 ＋ `meta` 键值。
 *
 * 宿主是每库唯一写者，权威模型在它内存里；渲染层的投影仍是按需工作集，
 * 这个读面不暴露给面（面只有具名工作集查询）。
 */
export function readAllRows(db: DatabaseSync): RawLibraryRows {
  const blocks = db.prepare('select * from Block').all() as Row[]
  const props = db.prepare('select * from BlockProperty').all() as Row[]
  const aliases = db.prepare('select * from BlockAlias').all() as Row[]
  const lists = db.prepare('select * from BlockList').all() as Row[]
  const meta: Record<string, string> = {}
  for (const row of db.prepare('select key, value from meta').all() as { key: string; value: string }[]) {
    meta[row.key] = row.value
  }
  return { blocks, props, aliases, lists, meta }
}

/** 全部 FTS 映射行（宿主搜索索引的快照） */
export function readAllFtsMap(db: DatabaseSync): { block_id: string; source: string | null; fts_rowid: number }[] {
  return db.prepare('select block_id, source, fts_rowid from BlockFTSMap').all() as {
    block_id: string
    source: string | null
    fts_rowid: number
  }[]
}

/** 一个／多个 root 的子树行 ＋ 祖先链；`rows` 可直接交给 `rowsToWorkspace` */
export function readDocRows(db: DatabaseSync, rootIds: readonly string[]): LibraryDocRows {
  if (rootIds.length === 0) {
    return { rows: { blocks: [], props: [], aliases: [], lists: [], meta: {} }, ancestors: [], rootIds: [] }
  }
  const blocks = db.prepare(LIBRARY_READS.docSubtree).all(JSON.stringify(rootIds)) as Row[]
  /**
   * 祖先按 root 逐个向上查，结果按 id 去重。
   * 不把祖先并进 `docSubtree`：那会把祖先前面的兄弟/兄弟子树也带进来，
   * 工作集就从「一条路径」变成「整棵祖先子树」——首帧成本会跟着库的顶层分叉走。
   */
  const ancestors: Row[] = []
  const seen = new Set<string>()
  for (const id of rootIds) {
    for (const row of db.prepare(LIBRARY_READS.docAncestors).all(id) as Row[]) {
      const key = String(row.id)
      if (seen.has(key)) continue
      seen.add(key)
      ancestors.push(row)
    }
  }
  /**
   * 附属行按「子树 ∪ 祖先链」取：祖先也要有名字，否则面包屑只能显示正文
   * （页名住在 `_aliases` 里，而块行只带内容）。祖先的附属行与子树行同一形状，
   * 一起交给编码层；`rows.blocks` 仍只含子树行 —— 要不要把祖先接进树是装载方的决定。
   */
  const allIds = [...blocks.map((b) => String(b.id)), ...ancestors.map((a) => String(a.id))]
  const idJson = JSON.stringify([...new Set(allIds)])
  const props = db.prepare(LIBRARY_READS.docProps).all(idJson) as Row[]
  const aliases = db.prepare(LIBRARY_READS.docAliases).all(idJson) as Row[]
  const lists = db.prepare(LIBRARY_READS.docLists).all(idJson) as Row[]
  return { rows: { blocks, props, aliases, lists, meta: {} }, ancestors, rootIds: [...rootIds] }
}

/**
 * **一窗 Doc**（按派生路径区间的 DFS 前缀）：巨大 Doc 的分段装载。
 *
 * `next === null` ＝ 这一窗就是全部；`null` 返回值 ＝ 这块没有派生路径
 * （索引未铺到它）⇒ 调用方回退整棵 `doc` 读，不猜。
 *
 * 祖先链只在第一窗给（`after === null`）：后面几窗都在子树内部，ancestors 不变。
 */
export function readDocWindow(
  db: DatabaseSync,
  rootId: string,
  after: string | null,
  limit: number,
): LibraryDocWindow | null {
  const at = db.prepare(LIBRARY_READS.indexPathOf).get(rootId) as { path?: unknown; root?: unknown } | undefined
  const rootPath = typeof at?.path === 'string' ? at.path : ''
  if (rootPath === '') return null
  /**
   * 窗口 SQL 的 `root` 是 `BlockIndex` 每行自己记的**顶层祖先**，不是「被打开的块」。
   * 被打开的块可以住在别的块下面（页能被放进任意块里），这时它自己的 id 不等于
   * root 列的任何值 —— 拿它去比会一行都查不到，窗口看起来「空且读完」，
   * 打开入口就会静默不动（空窗口不会让 needsDoc 转假，于是又去装一次）。
   * ⇒ 用同一行的 root 值；区间已由 path 前缀限定，覆盖范围不变。
   */
  const rootKey = typeof at?.root === 'string' && at.root !== '' ? at.root : rootId
  const blocks = db
    .prepare(LIBRARY_READS.docWindow)
    .all(rootPath, `${rootPath}~`, after ?? '', limit, rootKey) as Row[]
  /**
   * **首窗就 0 行** ＝ 派生行没铺到（或 path 与 Block 行对不上）⇒ 交回调用方整棵读。
   * 对着「第一窗读不到」不能给出一个「空且读完」的窗口：那会把「没读到」伪装成
   * 「没有」，`needsDoc` 永不转假，打开入口会一直重装。
   * ⚠️ 续窗（`after !== null`）的 0 行是**正常收尾**：上一窗恰好取满 limit 时
   *    `next` 只能给到最后一条，下一次问到这里就是「没有更多了」。
   */
  if (after === null && blocks.length === 0) return null
  const ancestors: Row[] = []
  if (after === null) {
    const seen = new Set<string>()
    for (const row of db.prepare(LIBRARY_READS.docAncestors).all(rootId) as Row[]) {
      const key = String(row.id)
      if (seen.has(key)) continue
      seen.add(key)
      ancestors.push(row)
    }
  }
  const allIds = [...blocks.map((b) => String(b.id)), ...ancestors.map((a) => String(a.id))]
  const idJson = JSON.stringify([...new Set(allIds)])
  const props = db.prepare(LIBRARY_READS.docProps).all(idJson) as Row[]
  const aliases = db.prepare(LIBRARY_READS.docAliases).all(idJson) as Row[]
  const lists = db.prepare(LIBRARY_READS.docLists).all(idJson) as Row[]
  const last = blocks[blocks.length - 1]
  return {
    rows: { blocks, props, aliases, lists, meta: {} },
    ancestors,
    rootIds: [rootId],
    // 只有取满一窗才可能还有下一窗；不满 ⇒ 到底（省一次空往返）
    next: blocks.length === limit && last ? String(last.path) : null,
  }
}

/**
 * **一批块自己的行**（不带子树）：引用目标／标签／字段定义／槽快捷卡的装载单位。
 *
 * 与 `readDocRows` 同一套附属行查询，只是 block 集合由 id 直接给。
 * 上限由调用方（IPC handler）校验：这里不做「一次问整库」的口子。
 */
export function readBlockRows(db: DatabaseSync, blockIds: readonly string[]): RawLibraryRows {
  return rowsOfBlockSet(db, LIBRARY_READS.blocksByIds, blockIds)
}

/**
 * **同步读面：一批块自己的行＋解析过的落点父**（`sync_parent`）。
 *
 * 父块不在这批里是常态（只读脏块）：原始 `parent` 会指向一个模型里没装载的块，
 * 而落点必须按「父在库里存不存在」解析——孤儿当根，与装载口径一致。
 * `rowsToWorkspace` 不认 `sync_parent`（它按 `parent` 建树，本批没有父时当根），
 * 落点由调用方从这一列取。
 */
export function readSyncBlocks(db: DatabaseSync, blockIds: readonly string[]): RawLibraryRows {
  return rowsOfBlockSet(db, LIBRARY_READS.syncBlocks, blockIds)
}

function rowsOfBlockSet(db: DatabaseSync, blockSql: string, blockIds: readonly string[]): RawLibraryRows {
  if (blockIds.length === 0) return { blocks: [], props: [], aliases: [], lists: [], meta: {} }
  const idJson = JSON.stringify([...new Set(blockIds)])
  const blocks = db.prepare(blockSql).all(idJson) as Row[]
  const props = db.prepare(LIBRARY_READS.docProps).all(idJson) as Row[]
  const aliases = db.prepare(LIBRARY_READS.docAliases).all(idJson) as Row[]
  const lists = db.prepare(LIBRARY_READS.docLists).all(idJson) as Row[]
  return { blocks, props, aliases, lists, meta: {} }
}

/** **同步读面：全库的结构序**（父先于子；环/孤儿按 id 当顶层补在末尾） */
export function readSyncOrder(db: DatabaseSync): string[] {
  const rows = db.prepare(LIBRARY_READS.syncParents).all() as { id: string; parent: string | null }[]
  return orderBlockIds(rows)
}

/** **同步读面：结构序里每个顶层 root 的区间**（快照按 root 分页用；与 `syncOrder` 同一次算） */
export function readSyncRoots(db: DatabaseSync): SyncRootRange[] {
  const rows = db.prepare(LIBRARY_READS.syncParents).all() as { id: string; parent: string | null }[]
  const ids = orderBlockIds(rows)
  const parent = new Map(rows.map((r) => [r.id, r.parent] as const))
  return rootsOfOrder(ids, (id) => parent.get(id) ?? null)
}

/** 默认槽要显示的全局身份摘要（页列表不在这里：它是查询视图，按页查） */
export function readCatalogRows(db: DatabaseSync): LibraryCatalog {
  const meta = new Map<string, string>()
  for (const row of db.prepare('select key, value from meta').all() as { key: string; value: string }[]) {
    meta.set(row.key, row.value)
  }
  const savedAt = Number(meta.get(META_KEYS.savedAt) ?? 0)
  const ftsSeq = Number(meta.get(META_KEYS.ftsRowidSeq) ?? 0)
  const journals = db.prepare(LIBRARY_READS.catalogJournals).all() as CatalogJournal[]
  const dateRefs = db.prepare(LIBRARY_READS.catalogDateRefs).all() as CatalogDateRef[]
  const tags = db.prepare(LIBRARY_READS.catalogTags).all() as CatalogTag[]
  const propDefs = db.prepare(LIBRARY_READS.catalogPropDefs).all() as CatalogPropDef[]
  const trash = db.prepare(LIBRARY_READS.catalogTrash).all() as CatalogTrashRoot[]
  return {
    meta: {
      activeId: meta.get(META_KEYS.activeId) ?? '',
      savedAt: Number.isFinite(savedAt) ? savedAt : 0,
      ftsState: meta.get(META_KEYS.ftsState) ?? 'pending',
      ftsTokenizer: meta.get(META_KEYS.ftsTokenizer) ?? '',
      ftsRowidSeq: Number.isFinite(ftsSeq) && ftsSeq >= 0 ? ftsSeq : 0,
      derivedState: meta.get(META_KEYS.derivedState) ?? 'pending',
      derivedPathVersion: meta.get(META_KEYS.derivedPathVersion) ?? '',
    },
    journals,
    dateRefs,
    tags,
    propDefs,
    trash,
  }
}

/**
 * **按名点查归属**：这批归一化名字各自归谁（不在结果里的 ＝ 库里没有）。
 *
 * 参数已经是归一化键（渲染层用 `normalizeAlias` 派生，与写入时同一个函数），
 * 主进程不再做字符串处理——它只认这一列。
 */
export function readAliasTargets(db: DatabaseSync, norms: readonly string[]): AliasTarget[] {
  if (norms.length === 0) return []
  return db.prepare(LIBRARY_READS.aliasTargets).all(JSON.stringify([...new Set(norms)])) as AliasTarget[]
}

/* ------------------------------------------------------------ 查询候选 */

/**
 * **候选计划的执行：一页候选**（按文档先序的 keyset 分页）。
 *
 * 计划是**超集**（⊇ 真命中）：matcher 在渲染层仍是判定的唯一来源，这里少给一行
 * 就是静默丢结果，多给只是多装几块。
 *
 * **派生两表可信吗**在**这一处**问（`derived_state`）：它只决定「收窄得多准」与
 * 「能不能按文档序分页」——不可信时退回根上的 `deleted` 位与**一页装完**
 * （`next: null`），宽但真（详见 `candidatePageSql`）。
 */
/**
 * **小计划的上限**：计划的前 N 行一次取回来不超过这个数，就按「计划本身装得下」处理。
 *
 * 为什么是绝对行数而不是密度：密度的分母（库有多大）要一次全表 count（1M ≈ 数十 ms），
 * 而「取前 N 行」的成本只跟 N 同阶。N 的取舍按两条路的成本曲线相交处量：
 * 物化一份计划约 1.2µs/行，下推按「扫到凑够一页」≈ 1.2µs × 一页 × 库/命中数
 * ⇒ 相交在 命中数 ≈ √(一页 × 库)。1M、400/页 时约 2 万；取 5000 更保守：
 * 此时物化 ≤ 6ms，而下推要扫 8 万行（≈ 100ms）。
 */
const SMALL_PLAN_CAP = 5000

/** 这些计划的成本跟**结果集大小**走（不是「扫一遍正文」），所以要不要下推看基数 */
function isIndexDriven(plan: CandidatePlan): boolean {
  return plan.k === 'prop' || plan.k === 'tagged' || plan.k === 'aliased'
}

/**
 * 这条计划的**结果集超过「小计划」上限吗**（一次 `count(*)`，不搬行）。
 *
 * 主进程的会话把它按「计划 + 写入代数」缓存：一次查询按页来问十几次，而基数在一次
 * 查询期间基本不变。缓存放 `RepoSession.candidateRoute`，每次写入清空——判断错了
 * 只是走慢那条路，但状态讲错话的代价比几毫秒大。
 */
export function planIsDense(db: DatabaseSync, plan: CandidatePlan): boolean {
  const fts = readMeta(db, META_KEYS.ftsState) === 'ready'
  const q = candidatePlanSql(plan, { derived: true, fts })
  const n = (
    db.prepare(`select count(*) as n from (${q.sql} limit ?)`).get(...q.params, SMALL_PLAN_CAP + 1) as { n: number }
  ).n
  return n > SMALL_PLAN_CAP
}

/** 这条计划的**全部 id**（只在 `planIsDense` 说「装得下」之后调） */
function planIds(db: DatabaseSync, plan: CandidatePlan): string[] {
  const fts = readMeta(db, META_KEYS.ftsState) === 'ready'
  const q = candidatePlanSql(plan, { derived: true, fts })
  const rows = db.prepare(`select id from (${q.sql})`).all(...q.params) as { id: unknown }[]
  return rows.map((r) => String(r.id))
}

/**
 * 选路的**决策来源**：调用方（会话）带缓存时用它，否则 `readCandidatePage` 自己按
 * 每次调用算一遍（单测与探针不需要跨请求缓存）。
 */
export interface CandidateRoute {
  denseOf(plan: CandidatePlan): boolean
}

interface CandidatePageDetailed {
  page: CandidatePage
  /** 与 `page.ids` 对齐的 BlockIndex.path；不可分页（派生索引未就绪）时为空串 */
  paths: string[]
}

export function readCandidatePage(
  db: DatabaseSync,
  plan: CandidatePlan,
  page: { after: string | null; limit: number },
  route?: CandidateRoute,
): CandidatePage {
  return readCandidatePageDetailed(db, plan, page, route).page
}

/** 与 `readCandidatePage` 同一次 SQL，但把每个候选的 path 一起带出给游标用。 */
export function readCandidatePageWithPaths(
  db: DatabaseSync,
  plan: CandidatePlan,
  page: { after: string | null; limit: number },
  route?: CandidateRoute,
): CandidatePageDetailed {
  return readCandidatePageDetailed(db, plan, page, route)
}

function readCandidatePageDetailed(
  db: DatabaseSync,
  plan: CandidatePlan,
  page: { after: string | null; limit: number },
  route?: CandidateRoute,
): CandidatePageDetailed {
  /**
   * **path 分页的两个前提一起判**：表铺过（`derived_state`）＋ 段编码还是当前口径
   * （`derived_path_version`）。后者在存量库上是空的：那张表虽然 status=ready，
   * `path` 却可能是坏的（顶层根同段），按它 keyset 翻页会静默少行。版本不符就退回
   * 「一页装完」（`next: null`，宽但真），重建成功后版本落盘才重新按 path 分页。
   */
  const derived =
    readMeta(db, META_KEYS.derivedState) === 'ready' &&
    readMeta(db, META_KEYS.derivedPathVersion) === DERIVED_PATH_VERSION
  const ftsReady = readMeta(db, META_KEYS.ftsState) === 'ready'
  if (derived && ftsReady) {
    const short = gramCandidates(db, plan, page)
    if (short) return short
  }
  /**
   * 索引驱动的计划先量一次基数：**装得下**（≤ CAP，且 CAP 远小于「下推要扫的行数」）
   * ⇒ 整个计划一次交齐、按文档序切页；装不下 ⇒ 下推成行本地谓词，沿 path 序凑够
   * 一页就停。两条路的候选序列相同（`in (plan)` 与行本地谓词同集）。
   *
   * 同一页里同一个节点只问一次：`dense` 回调与这里共用一份判断。
   */
  const local = new Map<CandidatePlan, boolean>()
  const dense = (p: CandidatePlan): boolean => {
    if (route) return route.denseOf(p)
    const hit = local.get(p)
    if (hit !== undefined) return hit
    const v = planIsDense(db, p)
    local.set(p, v)
    return v
  }
  if (derived && isIndexDriven(plan) && !dense(plan)) return planPage(db, planIds(db, plan), page)
  const q = candidatePageSql(plan, page, { derived, fts: ftsReady, ...(derived ? { dense } : {}) })
  const rows = db.prepare(q.sql).all(...q.params) as { id: unknown; path?: unknown }[]
  const kept = rows.map((r) => ({ id: String(r.id), path: typeof r.path === 'string' ? r.path : '' })).filter((r) => r.id !== '' && r.id !== 'null')
  const ids = kept.map((r) => r.id)
  // 只有「取满一页」才可能还有下一页；不满 ⇒ 到底（下一问会是空页，少一次猜测）
  const next = derived && rows.length === page.limit ? String(rows[rows.length - 1]!.path) : null
  return { page: { ids, next }, paths: kept.map((r) => r.path) }
}

/**
 * 「计划本身装得下」的一页：把已知的 id 集合按文档序排好切一页。
 *
 * 集合是**齐全**的（调用方按 CAP 证明过）⇒ 切不完时 `next` 是这一页最后一条的 path，
 * 切完就是 `null`——与普通分页同一条游标语义，只是不必再碰计划 SQL。
 */
function planPage(db: DatabaseSync, ids: readonly string[], page: { after: string | null; limit: number }): CandidatePageDetailed {
  const idJson = JSON.stringify([...new Set(ids)])
  const rows = (
    page.after === null
      ? db.prepare(LIBRARY_READS.idsByPath).all(idJson)
      : db.prepare(LIBRARY_READS.idsByPathAfter).all(idJson, page.after)
  ) as { id: unknown; path?: unknown }[]
  const slice = rows.slice(0, page.limit)
  return {
    page: {
      ids: slice.map((r) => String(r.id)),
      next: rows.length > page.limit ? String(slice[slice.length - 1]!.path) : null,
    },
    paths: slice.map((r) => (typeof r.path === 'string' ? r.path : '')),
  }
}

/**
 * **子串索引的短路**：正文条件命中不超过一页时，答案就是那一页的全部候选。
 *
 * 为什么值得单开一条路：`{text}` 的谓词是**行本地**的，按路径序扫、凑够一页才停
 * ——常见串因此是亚毫秒，但**稀疏与无命中**都要扫完整库（1M 约 1.3s/页）。
 * 子串索引（trigram）回答的正是「有没有、有几个」：无命中 0.02ms、稀疏一次查完。
 *
 * 只做**必要条件**（`all` 链上的 `text`，见 `necessaryTextNeedles`）：差集与析取
 * 的成员不是「每条命中都得满足」。命中集 ⊆ `MATCH` 结果 ⊆ 必要条件，所以：
 *   · `MATCH` 空 ⇒ 整条查询无命中，直接给空页；
 *   · `MATCH` 不超过一页 ⇒ 候选**已齐全**，按文档序交出去、`next = null`
 *     （候选可以是超集：matcher 仍会筛掉 `all` 里其余条件不成立的块）。
 *   · 超过一页 ⇒ 交回扫描路（常见串本来就是它快：按「凑够一页」计价）。
 *
 * 降级：索引没就绪（`fts_state !== 'ready'`）、或串太短／全空白答不了 ⇒ 返回 `null`，
 * 调用方走今天的分页 SQL，语义不变。
 */
function gramCandidates(
  db: DatabaseSync,
  plan: CandidatePlan,
  page: { after: string | null; limit: number },
): CandidatePageDetailed | null {
  const needles = necessaryTextNeedles(plan)
  if (needles.length === 0) return null
  let best: string[] | null = null
  for (const needle of needles) {
    const query = gramQueryOf(needle)
    const cand = query === null ? textCandQueryOf(needle) : null
    if (query === null && cand === null) continue
    const rows = (
      query !== null
        ? db.prepare(LIBRARY_READS.gramMatch).all(query, page.limit + 1)
        : db.prepare(LIBRARY_READS.candMatch).all(cand!, page.limit + 1)
    ) as { block: unknown }[]
    if (rows.length === 0) return { page: { ids: [], next: null }, paths: [] }
    if (rows.length > page.limit) continue
    const ids = rows.map((r) => String(r.block))
    if (best === null || ids.length < best.length) best = ids
  }
  if (best === null) return null
  // 候选已齐全且不超过一页：按文档序交出去（`planPage` 的 next 自然是 null）
  return planPage(db, best, page)
}

/**
 * **一批块 ＋ 全部祖先链（＋一层子级）**：查询候选的装载单位。
 *
 * 候选判定要看上下文（`{up}`、`_date` 贴着的天、面包屑）；`{children:true}` 还要
 * 看子块在不在。祖先链是一条路径不是祖先的兄弟子树——成本跟候选数 × 深度走。
 */
export function readBlockTreeRows(db: DatabaseSync, blockIds: readonly string[], withChildren: boolean): RawLibraryRows {
  if (blockIds.length === 0) return { blocks: [], props: [], aliases: [], lists: [], meta: {} }
  const idJson = JSON.stringify([...new Set(blockIds)])
  const byId = new Map<string, Row>()
  for (const r of db.prepare(LIBRARY_READS.treeAncestors).all(idJson) as Row[]) byId.set(String(r.id), r)
  if (withChildren) {
    for (const r of db.prepare(LIBRARY_READS.treeChildren).all(idJson) as Row[]) byId.set(String(r.id), r)
  }
  const all = [...byId.values()]
  const allJson = JSON.stringify(all.map((r) => String(r.id)))
  const props = db.prepare(LIBRARY_READS.docProps).all(allJson) as Row[]
  const aliases = db.prepare(LIBRARY_READS.docAliases).all(allJson) as Row[]
  const lists = db.prepare(LIBRARY_READS.docLists).all(allJson) as Row[]
  return { blocks: all, props, aliases, lists, meta: {} }
}

/** 全局身份块（页/标签露面、字段定义、自动化、回收站根）＋附属行：catalog 的块对象面 */
export function readIdentityRows(db: DatabaseSync): RawLibraryRows {
  const blocks = db.prepare(LIBRARY_READS.catalogIdentity).all() as Row[]
  if (blocks.length === 0) return { blocks: [], props: [], aliases: [], lists: [], meta: {} }
  const idJson = JSON.stringify(blocks.map((r) => String(r.id)))
  const props = db.prepare(LIBRARY_READS.docProps).all(idJson) as Row[]
  const aliases = db.prepare(LIBRARY_READS.docAliases).all(idJson) as Row[]
  const lists = db.prepare(LIBRARY_READS.docLists).all(idJson) as Row[]
  return { blocks, props, aliases, lists, meta: {} }
}

/** FTS 映射按块查（增量索引的装配单位；块 id 过滤走索引，不搬整表） */
export function readFtsMapRows(db: DatabaseSync, blockIds: readonly string[]): { block_id: string; source: string | null; fts_rowid: number }[] {
  if (blockIds.length === 0) return []
  const idJson = JSON.stringify([...new Set(blockIds)])
  return db.prepare(LIBRARY_READS.ftsMapOf).all(idJson) as {
    block_id: string
    source: string | null
    fts_rowid: number
  }[]
}

/**
 * **引用了这些资产 hash 的候选块 id**（OCR 完成后的反查；只给超集）。
 *
 * 三路与 `core/sync/asset-refs.ts` 同形：正文里的 `asset` run、`_asset` 身体槽、
 * 属性值。SQL 只做**包含判断**（正文串的子串、属性值是那个串），返回的是候选；
 * 判定留给渲染层的 `blockRefsAsset`（那一份判据不在这里再写一遍，也不猜形状）。
 *
 * 布局上的理由与 `dependentsOf` 相同：重复引用会让三路 union 出重复 id，`union`
 * 去重；上限挡的是「一次问整库」——一次 OCR 批次几十个 hash，候选量小。
 */
export function readAssetBlockRefs(db: DatabaseSync, hashes: readonly string[]): string[] {
  const uniq = [...new Set(hashes.filter((h) => typeof h === 'string' && h !== ''))].slice(0, 500)
  if (uniq.length === 0) return []
  /**
   * ⚠️ `BlockProperty.value` 是**落库编码后的 JSON**（字符串带引号：`"<hash>"`）。
   * 按裸 hash 比 `value` 会一行都匹配不到——而失败是静默的（只是「没有引用块」），
   * 表现为「图算完了、索引里却没有它的行」。正文里的 run 是 JSON 内部字段，
   * 裸 hash 子串匹配即可。
   */
  const encoded = uniq.map((h) => JSON.stringify(h))
  const inList = encoded.map(() => '?').join(',')
  const rows = db
    .prepare(
      `select id from Block where ${uniq.map(() => 'instr(content, ?) > 0').join(' or ')}
       union
       select block from BlockProperty where value in (${inList})
       limit 5000`,
    )
    .all(...uniq, ...encoded) as { id?: string; block?: string }[]
  const out: string[] = []
  for (const r of rows) {
    const id = r.id ?? r.block
    if (typeof id === 'string' && id !== '') out.push(id)
  }
  return out
}

/** 哪些活块里写着这个 id（合并页面时改指针用） */
export function readMentions(db: DatabaseSync, targetId: string): string[] {
  return (db.prepare(LIBRARY_READS.mentionsOf).all(targetId) as { id: unknown }[]).map((r) => String(r.id))
}

/** 依赖方（正文引用／标签成员／属性值三路分类）：FTS 重铺与反链共用这一份口径 */
export function readDependents(
  db: DatabaseSync,
  targetId: string,
): { content: string[]; tag: string[]; prop: string[] } {
  const rows = db.prepare(LIBRARY_READS.dependentsOf).all(targetId, JSON.stringify(targetId)) as {
    id: string
    kind: string
  }[]
  const out = { content: [] as string[], tag: [] as string[], prop: [] as string[] }
  for (const r of rows) {
    const id = String(r.id)
    if (r.kind === 'content') out.content.push(id)
    else if (r.kind === 'tag') out.tag.push(id)
    else if (r.kind === 'prop') out.prop.push(id)
  }
  return out
}

/**
 * 顶层根 id 清单（含软删根），按**文档序**（`ord`）。
 *
 * 不按 rowid：那是创建序，后建的根可以搬到最前面。缺 `ord` 时按 id 兜底（确定性）。
 */
export function readRootIds(db: DatabaseSync): string[] {
  const rows = db.prepare(LIBRARY_READS.catalogRoots).all() as { id: unknown; ord: unknown }[]
  return rows
    .map((r) => ({ id: String(r.id), ord: r.ord === null || r.ord === undefined ? String(r.id) : String(r.ord) }))
    .sort((a, b) => (a.ord < b.ord ? -1 : a.ord > b.ord ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((r) => r.id)
}

/** 入向关系按目标批查（引用角标的全库计数；派生表 ready 后才可读） */
export function readRelationsFor(
  db: DatabaseSync,
  targetIds: readonly string[],
  notesInSubtrees = false,
): { to_id: string; from_id: string; kind: string; from_root: string }[] {
  if (targetIds.length === 0) return []
  const idJson = JSON.stringify([...new Set(targetIds)])
  return db.prepare(notesInSubtrees ? LIBRARY_READS.notesInSubtrees : LIBRARY_READS.relationsFor).all(idJson) as {
    to_id: string
    from_id: string
    kind: string
    from_root: string
  }[]
}

/* ------------------------------------------------------------ 派生位置行 */

/** `BlockIndex` 行的四列按派生层的形状归一（`hidden` 只可能是 1 / null） */
function indexRows(rows: readonly unknown[]): BlockIndexRow[] {
  return (rows as Record<string, unknown>[]).map((r) => ({
    block: String(r.block),
    root: String(r.root),
    path: String(r.path),
    hidden: r.hidden === 1 ? 1 : null,
  }))
}

/** 一批块的派生位置行（增量维护：存量前缀／父前缀／前兄弟的存量段） */
export function readIndexRows(db: DatabaseSync, blockIds: readonly string[]): BlockIndexRow[] {
  if (blockIds.length === 0) return []
  const idJson = JSON.stringify([...new Set(blockIds)])
  return indexRows(db.prepare(LIBRARY_READS.indexByBlock).all(idJson))
}

/** 一个落点之后的下一个块（`parent` 下 `ord` 大于锚点的那一行；锚点为空＝层首） */
export function readIndexFollowing(db: DatabaseSync, parent: string | null, left: string | null): BlockIndexRow | null {
  return indexRows(db.prepare(LIBRARY_READS.indexFollowing).all(parent, left))[0] ?? null
}

/** 一层的全部子块行（按库里的先序；整层重编号的取数口） */
export function readIndexChildren(db: DatabaseSync, parent: string | null): BlockIndexRow[] {
  return indexRows(db.prepare(LIBRARY_READS.indexChildren).all(parent))
}

/**
 * 这一层在 `[from, before)` 里已经有人了吗（铸新段前的唯一性判据）。
 *
 * 只回答「有没有」，不把那一行带回来：调用方拿到命中后的动作是**整层重铺**，
 * 不是去跟某一行协商——拿到具体是谁只会诱使调用方做逐行修补。
 */
export function readIndexRankTaken(
  db: DatabaseSync,
  from: string,
  before: string | null,
  prefix: string,
  exceptId: string,
): boolean {
  return db.prepare(LIBRARY_READS.indexRankTaken).all(from, before, prefix, exceptId).length > 0
}
