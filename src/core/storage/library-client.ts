/**
 * **库的读端口**（`LibraryClient` 的第一片）：`doc`／`catalog` 两个具名查询。
 *
 * ## 为什么需要这一层
 *
 * 读的语义住 `core/storage/library-reads.ts`（具名 SQL），执行住主进程（`node:sqlite`），
 * 而调用方（装配层／工作集）不该知道 IPC 通道名与回复外壳。这一层就是那两件事之间
 * 的唯一接线：**转发 ＋ 把回复判成可用的值**。
 *
 * ## 为什么失败要显式分型，不当成「空」
 *
 * `doc()` 返回 `{ rows: { blocks: [] } }` 与「这个窗口没有库」在类型上必须能分开：
 * 前者会让调用方以为「这一页真的是空的」，后者是「读不了」。同理，坏回复不能解包成
 * `undefined` 再让上层 `.blocks` 抛在别处 —— 错误要停在发生的那一层，并带上通道名。
 *
 * ## 边界
 *
 * 主进程仍然只认表名/列名：这个端口只发 `roots` 参数，不发 SQL。新增读面时先加
 * `library-reads.ts` 的具名查询与主进程执行分支，再在这里加一格——三处各写一份 SQL
 * 就是「同一件事有多个答案」。
 */
import type {
  AliasTarget,
  BlockIndexRow,
  CandidatePage,
  CandidatePageQuery,
  CandidatePlan,
  LibraryCatalog,
  LibraryDocRows,
  LibraryDocWindow,
  RawLibraryRows,
} from './library-reads.ts'
import type { SyncRootRange } from './sync-order.ts'
import type { QueryHit } from '../query/query.ts'

/** 桥面：桌面由 preload 提供；web 宿主根本没有库面（`undefined`） */
export interface LibraryReadBridge {
  /** 一个／多个 root 的子树＋祖先链（参数是 root id 列表，不是 SQL） */
  doc(roots: readonly string[]): Promise<unknown>
  /** 一窗 Doc（DFS 前缀）＋下一页游标：巨大 Doc 的分段装载 */
  docWindow?(root: string, after: string | null, limit: number): Promise<unknown>
  /** 一批块自己的行（**不带子树**；引用目标/标签/定义按 id 装一块） */
  blocks?(ids: readonly string[]): Promise<unknown>
  /** 同步读面：一批块的行＋解析过的落点父 */
  syncBlocks?(ids: readonly string[]): Promise<unknown>
  /** 同步读面：全库结构序（父先于子） */
  syncOrder?(): Promise<unknown>
  /** 同步读面：结构序里每个顶层 root 的区间（快照按 root 分页） */
  syncRoots?(): Promise<unknown>
  /** 一页候选 id（计划 JSON 由 core 编译；`after` 是上一页最后一条的 path） */
  candidates?(plan: unknown, after: string | null, limit: number): Promise<unknown>
  /** 候选装载：块＋全部祖先链（可选一层子级） */
  tree?(ids: readonly string[], withChildren: boolean): Promise<unknown>
  /** 槽要显示的全局身份摘要（日记／标签／字段定义／回收站根） */
  catalog(): Promise<unknown>
  /** 按名点查归属（参数是归一化键）：只问这一批名字，不读全表 */
  aliasTargets?(names: readonly string[]): Promise<unknown>
  /** 全局身份块（页/标签/定义/回收站根） */
  identity?(): Promise<unknown>
  /** FTS 映射按块查（增量索引用） */
  ftsMap?(ids: readonly string[]): Promise<unknown>
  dependents?(targetId: string): Promise<unknown>
  mentions?(targetId: string): Promise<unknown>
  roots?(): Promise<unknown>
  relations?(ids: readonly string[], notesInSubtrees?: boolean): Promise<unknown>
  /** 派生位置行按块批查（结构写的增量维护用） */
  indexRows?(ids: readonly string[]): Promise<unknown>
  /** 一个落点的库后继（`parent` 下 `left = ?`；`left` 为 null ＝ 层首） */
  indexFollowing?(parent: string | null, left: string | null): Promise<unknown>
  /** 一层的全部子块行（按库里的先序；整层重编号用） */
  indexChildren?(parent: string | null): Promise<unknown>
  /** 这一层在 `[from, before)` 里有没有人（铸新段前的唯一性判据；`before` 为 null ＝ 层尾） */
  indexRankTaken?(from: string, before: string | null, prefix: string, exceptId: string): Promise<unknown>
}

/**
 * 读结果。`no-library`／`bad-args` 是**可预期的环境态**；`error` 是查询失败；
 * `ok` 才带值。三态分开是为了让调用方不必用 `undefined` 猜。
 */
export type LibraryReadResult<T> =
  | { status: 'ok'; value: T }
  | { status: 'no-library' }
  | { status: 'bad-args' }
  | { status: 'error'; error: string }

export interface LibraryClient {
  doc(roots: readonly string[]): Promise<LibraryReadResult<LibraryDocRows>>
  /**
   * **一窗 Doc**（巨大 Doc 的分段装载）：与 `doc` 同形，外加下一页游标。
   * 不支持这条读面的实现返回 `bad-args`／`error`，调用方回退整棵 `doc`。
   */
  docWindow?(root: string, after: string | null, limit: number): Promise<LibraryReadResult<LibraryDocWindow>>
  /** 全局身份块（页/标签/定义/回收站根）：catalog 的块对象面 */
  identity(): Promise<LibraryReadResult<RawLibraryRows>>
  /** FTS 映射按块查（增量索引的装配单位） */
  ftsMap(ids: readonly string[]): Promise<LibraryReadResult<{ block_id: string; source: string | null; fts_rowid: number }[]>>
  /** 依赖方查询（全库口径）：改名/清除的 FTS 重铺用 */
  dependents(targetId: string): Promise<LibraryReadResult<{ content: string[]; tag: string[]; prop: string[] }>>
  /** 哪些活块里写着这个 id（合并页面时改指针用；含藏在查询条件、自动化里的）；缺席 ＝ 整库都在内存里 */
  mentions?(targetId: string): Promise<LibraryReadResult<string[]>>
  /** 顶层根 id 清单（派生表流式重建的装载单位） */
  roots(): Promise<LibraryReadResult<string[]>>
  /** 入向关系按目标批查（引用角标的全库计数）；`ready:false` ＝ 派生表还没重建，调用方走工作集口径 */
  relations(ids: readonly string[], notesInSubtrees?: boolean): Promise<
    LibraryReadResult<{
      rows: { to_id: string; from_id: string; kind: string; from_root: string; count: number | null }[]
      ready: boolean
    }>
  >
  /**
   * **一页候选 id**（计划是超集；matcher 仍是判定来源）。游标是上一页最后一条的
   * `BlockIndex.path`——分页的单位是「候选流」，不是结果集（判定在本地）。
   * `next: null` ＝ 已经到底。失败分型与 doc 同一条。
   */
  candidates(plan: CandidatePlan, page: CandidatePageQuery): Promise<LibraryReadResult<CandidatePage>>
  /** 候选装载：块＋全部祖先链（可选一层子级） */
  tree(ids: readonly string[], withChildren: boolean): Promise<LibraryReadResult<RawLibraryRows>>
  /**
   * 装一批**不带子树**的块。闭包可能超过单次 IPC 的上限（主进程 512）⇒
   * 这里按片切开发；任何一片失败都让整次失败（不返回半批——调用方要的是
   * 「这批目标都可读」，半批会让引用一半能解析一半不能）。
   */
  blocks(ids: readonly string[]): Promise<LibraryReadResult<RawLibraryRows>>
  /**
   * **同步读面：一批块的行＋解析过的落点父**（`sync_parent`）。
   *
   * 与 `blocks` 同一分片口径。父块不在这批里是常态（只读脏块），落点必须按
   * 「父在库里存不存在」解析——原始 `parent` 会把一个正常子块写成顶层。
   */
  syncBlocks(ids: readonly string[]): Promise<LibraryReadResult<RawLibraryRows>>
  /** **同步读面：全库结构序**（父先于子；首同步/快照分页）。O(库) 一次，低频 */
  syncOrder(): Promise<LibraryReadResult<string[]>>
  /** **同步读面：结构序里每个顶层 root 的区间**（快照按 root 分页） */
  syncRoots(): Promise<LibraryReadResult<SyncRootRange[]>>
  catalog(): Promise<LibraryReadResult<LibraryCatalog>>
  /**
   * **按名点查归属**：这批归一化名字各自归谁（不在结果里的 ＝ 库里没有）。
   *
   * 为什么是「这一批名字」而不是整张表：这张表随库线性长，而问它的人只有创建路径的
   * 防重判据——问一个名字一次点查就够。返回的行**不过滤软删**（回收站里的名字仍算被占）。
   */
  aliasTargets?(names: readonly string[]): Promise<LibraryReadResult<AliasTarget[]>>
  /**
   * **派生位置行的三条读面**（结构写的增量维护用）。
   *
   * 可选：web 单库没有派生表（它的「派生答案」就是内存索引本身），
   * 这三格只为「内容行与派生行都在库里」的桌面宿主存在。
   */
  indexRows?(ids: readonly string[]): Promise<LibraryReadResult<BlockIndexRow[]>>
  indexFollowing?(parent: string | null, left: string | null): Promise<LibraryReadResult<BlockIndexRow | null>>
  indexChildren?(parent: string | null): Promise<LibraryReadResult<BlockIndexRow[]>>
  /** 铸新段前的唯一性判据：这一层在 `[from, before)` 里已经有行了吗（`before` 为 null ＝ 层尾） */
  indexRankTaken?(
    from: string,
    before: string | null,
    prefix: string,
    exceptId: string,
  ): Promise<LibraryReadResult<boolean>>
}

/**
 * **一页候选装载的结果**（`{loaded, next}`）：`loaded` ＝ 真的装进了新块（调用方据此
 * 决定要不要重算／重画），`next` ＝ 下一页游标（`null` ＝ 到底）。
 *
 * 形状住这里而不是装载器里：`ui` 不许 import `app`（分层），而两边的契约只有这一个。
 */
export interface CandidateLoadStep {
  loaded: boolean
  next: string | null
  /**
   * **内核权威求值结果**（仅当查询由内核 `queryPage` 回答时出现）：本页的精确命中。
   * 渲染层直接合并它，不再跑第二套 matcher；缺省＝走本地的候选 + matcher 路径。
   */
  hits?: readonly QueryHit[]
  /** 有序查询完成扫描后才知道应用上限后的总数。 */
  total?: number
  /**
   * 这次取到／取过的**候选 id**（窗口是各页的并集）。
   *
   * 视图拿它当「求值域」：闭包块（标签／定义／引用目标）只为显示装进来，
   * **不是候选**——让它们进结果就会在页边界处提前出现、等下一页装齐又回位。
   */
  ids: readonly string[]
}

/** 内核精确命中页（`queryPage` 的回复） */
export interface QueryPageHitReply {
  hits: readonly QueryHit[]
  next: string | null
  total?: number
}

/** 一次「补一窗候选」的请求（视图自己存游标，滚一次推进一次） */
export interface CandidateWindowRequest {
  /** 游标（`null` ＝ 从头） */
  after: string | null
  /** 够多少条命中就停；**有 `sort` 的条件传 `Number.POSITIVE_INFINITY`**（全局排序要全集） */
  target: number
  /** 每页装完的回调：视图在这里重算冻结结果（回调之后 `hits()` 才是新的） */
  onPage?: (step: CandidateLoadStep) => void
  /** 当前命中数（早停判据）。不给 ⇒ 只取一页 */
  hits?: () => number
}

/** 回复外壳的形状（主进程只回这几个 status；其余一律按坏回复处理） */
interface ReadReply {
  status?: unknown
  doc?: unknown
  catalog?: unknown
  rows?: unknown
  /** 同步读面的结构序（`library/sync-order`） */
  ids?: unknown
  /** 同步读面的 root 区间（`library/sync-roots`） */
  roots?: unknown
  error?: unknown
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isArrayOf(v: unknown, each: (x: unknown) => boolean): boolean {
  return Array.isArray(v) && v.every(each)
}

/**
 * 回复能不能当 `LibraryDocRows` 用。
 *
 * 只校验**结构**（四张表是数组、祖先链与 rootIds 是数组），不逐行校验列：
 * 逐行校验是 `rowsToWorkspace` 的事，这里多写一份只会让两处判据漂。校验的意义是
 * 「坏回复在这里停下来」，不是替代编码层。
 */
function isDocRows(v: unknown): v is LibraryDocRows {
  if (!isRecord(v)) return false
  const rows = v.rows
  if (!isRecord(rows)) return false
  return (
    Array.isArray(rows.blocks) &&
    Array.isArray(rows.props) &&
    Array.isArray(rows.aliases) &&
    Array.isArray(rows.lists) &&
    isRecord(rows.meta) &&
    Array.isArray(v.ancestors) &&
    isArrayOf(v.rootIds, (x) => typeof x === 'string')
  )
}

/** 回复能不能当 `LibraryCatalog` 用（meta ＋ 四张表的数组） */
function isCatalog(v: unknown): v is LibraryCatalog {
  return (
    isRecord(v) &&
    isRecord(v.meta) &&
    Array.isArray(v.journals) &&
    (v.dateRefs === undefined ||
      (Array.isArray(v.dateRefs) &&
        v.dateRefs.every(
          (r: unknown) => isRecord(r) && typeof r.from_id === 'string' && typeof r.date === 'string',
        ))) &&
    Array.isArray(v.tags) &&
    Array.isArray(v.propDefs) &&
    Array.isArray(v.trash)
  )
}

/** 回复能不能当一批块行用（四张表的数组；meta 由装载方补） */
function isBlockRows(v: unknown): v is RawLibraryRows {
  return (
    isRecord(v) &&
    Array.isArray(v.blocks) &&
    Array.isArray(v.props) &&
    Array.isArray(v.aliases) &&
    Array.isArray(v.lists)
  )
}

/** 通道名只用于错误信息：出问题时能一眼知道是哪一个读面坏了 */
function clientError(channel: string, detail: string): LibraryReadResult<never> {
  return { status: 'error', error: `${channel}: ${detail}` }
}

function replyStatus(r: unknown): ReadReply {
  return isRecord(r) ? (r as ReadReply) : {}
}

/** 单次 `blocks` 的分片上限：与主进程 handler 的形状校验同一条（`isRootList` 的 512） */
const BLOCKS_CHUNK = 512

/** 回复三态 → 值：新读面共用的一层外壳（通道名进错误信息，坏回复停在发生的那一层） */
async function invoke<T>(
  channel: string,
  call: () => Promise<unknown>,
  pick: (r: ReadReply) => T | undefined,
): Promise<LibraryReadResult<T>> {
  let raw: unknown
  try {
    raw = await call()
  } catch (e) {
    return clientError(channel, e instanceof Error ? e.message : String(e))
  }
  const r = replyStatus(raw)
  if (r.status === 'no-library') return { status: 'no-library' }
  if (r.status === 'bad-args') return { status: 'bad-args' }
  if (r.status === 'error') return clientError(channel, String(r.error ?? 'unknown'))
  if (r.status !== 'ok') return clientError(channel, `bad reply status: ${String(r.status)}`)
  const value = pick(r)
  return value === undefined ? clientError(channel, 'bad reply shape') : { status: 'ok', value }
}

/** 一行派生位置行的形状（四列；`hidden` 只有 1 与 null 两种值） */
function isIndexRow(v: unknown): v is BlockIndexRow {
  return (
    isRecord(v) &&
    typeof v.block === 'string' &&
    typeof v.root === 'string' &&
    typeof v.path === 'string' &&
    (v.hidden === 1 || v.hidden === null)
  )
}

function isIndexRowList(v: unknown): v is BlockIndexRow[] {
  return Array.isArray(v) && v.every(isIndexRow)
}

/** 按名点查的回复：每行两格字符串（`norm` 键与块 id），只校验形状不校验归属 */
function isAliasTargetList(v: unknown): v is AliasTarget[] {
  return (
    Array.isArray(v) &&
    v.every((r) => isRecord(r) && typeof r.norm === 'string' && typeof r.block === 'string')
  )
}

function createClient(bridge: LibraryReadBridge): LibraryClient {
  return {
    async doc(roots) {
      let raw: unknown
      try {
        raw = await bridge.doc(roots)
      } catch (e) {
        return clientError('library/doc', e instanceof Error ? e.message : String(e))
      }
      const r = replyStatus(raw)
      if (r.status === 'no-library') return { status: 'no-library' }
      if (r.status === 'bad-args') return { status: 'bad-args' }
      if (r.status === 'error') return clientError('library/doc', String(r.error ?? 'unknown'))
      if (r.status !== 'ok') return clientError('library/doc', `bad reply status: ${String(r.status)}`)
      if (!isDocRows(r.doc)) return clientError('library/doc', 'bad reply shape')
      return { status: 'ok', value: r.doc }
    },

    async docWindow(root, after, limit) {
      if (!bridge.docWindow) return clientError('library/doc-window', 'bridge has no window read')
      let raw: unknown
      try {
        raw = await bridge.docWindow(root, after, limit)
      } catch (e) {
        return clientError('library/doc-window', e instanceof Error ? e.message : String(e))
      }
      const r = replyStatus(raw)
      if (r.status === 'no-library') return { status: 'no-library' }
      if (r.status === 'bad-args') return { status: 'bad-args' }
      if (r.status === 'error') return clientError('library/doc-window', String(r.error ?? 'unknown'))
      if (r.status !== 'ok') return clientError('library/doc-window', `bad reply status: ${String(r.status)}`)
      const doc = r.doc
      // `doc: null` ＝ 这块没有派生路径（索引未铺到）⇒ 调用方回退整棵读
      if (doc === null) return clientError('library/doc-window', 'no derived path')
      if (!isDocRows(doc) || !('next' in doc)) return clientError('library/doc-window', 'bad reply shape')
      const next = (doc as { next: unknown }).next
      if (next !== null && typeof next !== 'string') return clientError('library/doc-window', 'bad reply shape')
      return { status: 'ok', value: doc as LibraryDocWindow }
    },

    async relations(ids, notesInSubtrees) {
      if (!bridge.relations) return clientError('library/relations', 'bridge has no relations read')
      const uniq = [...new Set(ids.filter((x) => typeof x === 'string' && x !== ''))]
      if (uniq.length === 0) return { status: 'ok', value: { rows: [], ready: false } }
      let raw: unknown
      try {
        raw = await bridge.relations(uniq, notesInSubtrees)
      } catch (e) {
        return clientError('library/relations', e instanceof Error ? e.message : String(e))
      }
      const r = replyStatus(raw)
      if (r.status === 'no-library') return { status: 'no-library' }
      if (r.status === 'bad-args') return { status: 'bad-args' }
      if (r.status === 'error') return clientError('library/relations', String(r.error ?? 'unknown'))
      if (r.status !== 'ok') return clientError('library/relations', `bad reply status: ${String(r.status)}`)
      const rows = (r as { rows?: unknown }).rows
      const ready = (r as { ready?: unknown }).ready === true
      if (!Array.isArray(rows)) return clientError('library/relations', 'bad reply shape')
      const okRows = rows.filter(
        (x): x is { to_id: string; from_id: string; kind: string; from_root: string; count: number | null } =>
          isRecord(x) &&
          typeof (x as Record<string, unknown>).to_id === 'string' &&
          typeof (x as Record<string, unknown>).from_id === 'string' &&
          typeof (x as Record<string, unknown>).kind === 'string',
      )
      return { status: 'ok', value: { rows: okRows, ready } }
    },

    async roots() {
      if (!bridge.roots) return clientError('library/roots', 'bridge has no roots read')
      let raw: unknown
      try {
        raw = await bridge.roots()
      } catch (e) {
        return clientError('library/roots', e instanceof Error ? e.message : String(e))
      }
      const r = replyStatus(raw)
      if (r.status === 'no-library') return { status: 'no-library' }
      if (r.status === 'error') return clientError('library/roots', String(r.error ?? 'unknown'))
      if (r.status !== 'ok') return clientError('library/roots', `bad reply status: ${String(r.status)}`)
      const ids = (r as { ids?: unknown }).ids
      if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string')) {
        return clientError('library/roots', 'bad reply shape')
      }
      return { status: 'ok', value: ids }
    },

    async mentions(targetId) {
      if (!bridge.mentions) return clientError('library/mentions', 'bridge has no mentions read')
      let raw: unknown
      try {
        raw = await bridge.mentions(targetId)
      } catch (e) {
        return clientError('library/mentions', e instanceof Error ? e.message : String(e))
      }
      const r = replyStatus(raw)
      if (r.status === 'no-library') return { status: 'no-library' }
      if (r.status !== 'ok') return clientError('library/mentions', String(r.error ?? r.status))
      const ids = (r as { ids?: unknown }).ids
      if (!isArrayOf(ids, (x) => typeof x === 'string')) return clientError('library/mentions', 'bad reply shape')
      return { status: 'ok', value: ids as string[] }
    },

    async dependents(targetId) {
      if (!bridge.dependents) return clientError('library/dependents', 'bridge has no dependents read')
      let raw: unknown
      try {
        raw = await bridge.dependents(targetId)
      } catch (e) {
        return clientError('library/dependents', e instanceof Error ? e.message : String(e))
      }
      const r = replyStatus(raw)
      if (r.status === 'no-library') return { status: 'no-library' }
      if (r.status === 'error') return clientError('library/dependents', String(r.error ?? 'unknown'))
      if (r.status !== 'ok') return clientError('library/dependents', `bad reply status: ${String(r.status)}`)
      const deps = (r as { dependents?: unknown }).dependents
      if (!isRecord(deps) || !Array.isArray(deps.content) || !Array.isArray(deps.tag) || !Array.isArray(deps.prop)) {
        return clientError('library/dependents', 'bad reply shape')
      }
      const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
      return { status: 'ok', value: { content: strs(deps.content), tag: strs(deps.tag), prop: strs(deps.prop) } }
    },

    async ftsMap(ids) {
      if (!bridge.ftsMap) return clientError('library/fts-map', 'bridge has no fts-map read')
      const uniq = [...new Set(ids.filter((x) => typeof x === 'string' && x !== ''))]
      if (uniq.length === 0) return { status: 'ok', value: [] }
      let raw: unknown
      try {
        raw = await bridge.ftsMap(uniq)
      } catch (e) {
        return clientError('library/fts-map', e instanceof Error ? e.message : String(e))
      }
      const r = replyStatus(raw)
      if (r.status === 'no-library') return { status: 'no-library' }
      if (r.status === 'bad-args') return { status: 'bad-args' }
      if (r.status === 'error') return clientError('library/fts-map', String(r.error ?? 'unknown'))
      if (r.status !== 'ok') return clientError('library/fts-map', `bad reply status: ${String(r.status)}`)
      const rows = (r as { rows?: unknown }).rows
      if (!Array.isArray(rows)) return clientError('library/fts-map', 'bad reply shape')
      return {
        status: 'ok',
        value: rows.filter(
          (x): x is { block_id: string; source: string | null; fts_rowid: number } =>
            isRecord(x) && typeof (x as Record<string, unknown>).block_id === 'string',
        ),
      }
    },

    async identity() {
      if (!bridge.identity) return clientError('library/identity', 'bridge has no identity read')
      let raw: unknown
      try {
        raw = await bridge.identity()
      } catch (e) {
        return clientError('library/identity', e instanceof Error ? e.message : String(e))
      }
      const r = replyStatus(raw)
      if (r.status === 'no-library') return { status: 'no-library' }
      if (r.status === 'error') return clientError('library/identity', String(r.error ?? 'unknown'))
      if (r.status !== 'ok') return clientError('library/identity', `bad reply status: ${String(r.status)}`)
      if (!isBlockRows(r.rows)) return clientError('library/identity', 'bad reply shape')
      return { status: 'ok', value: r.rows as RawLibraryRows }
    },

    async candidates(plan, page) {
      if (!bridge.candidates) return clientError('library/candidates', 'bridge has no candidates read')
      let raw: unknown
      try {
        raw = await bridge.candidates(plan, page.after, page.limit)
      } catch (e) {
        return clientError('library/candidates', e instanceof Error ? e.message : String(e))
      }
      const r = replyStatus(raw)
      if (r.status === 'no-library') return { status: 'no-library' }
      if (r.status === 'bad-args') return { status: 'bad-args' }
      if (r.status === 'error') return clientError('library/candidates', String(r.error ?? 'unknown'))
      if (r.status !== 'ok') return clientError('library/candidates', `bad reply status: ${String(r.status)}`)
      const reply = r as { ids?: unknown; next?: unknown }
      if (!Array.isArray(reply.ids) || !reply.ids.every((x) => typeof x === 'string')) {
        return clientError('library/candidates', 'bad reply shape')
      }
      if (reply.next !== null && reply.next !== undefined && typeof reply.next !== 'string') {
        return clientError('library/candidates', 'bad reply shape')
      }
      return { status: 'ok', value: { ids: reply.ids, next: typeof reply.next === 'string' ? reply.next : null } }
    },

    async tree(ids, withChildren) {
      if (!bridge.tree) return clientError('library/tree', 'bridge has no tree read')
      const uniq = [...new Set(ids.filter((x) => typeof x === 'string' && x !== ''))]
      if (uniq.length === 0) {
        return { status: 'ok', value: { blocks: [], props: [], aliases: [], lists: [], meta: {} } }
      }
      let raw: unknown
      try {
        raw = await bridge.tree(uniq, withChildren)
      } catch (e) {
        return clientError('library/tree', e instanceof Error ? e.message : String(e))
      }
      const r = replyStatus(raw)
      if (r.status === 'no-library') return { status: 'no-library' }
      if (r.status === 'bad-args') return { status: 'bad-args' }
      if (r.status === 'error') return clientError('library/tree', String(r.error ?? 'unknown'))
      if (r.status !== 'ok') return clientError('library/tree', `bad reply status: ${String(r.status)}`)
      if (!isBlockRows(r.rows)) return clientError('library/tree', 'bad reply shape')
      return { status: 'ok', value: r.rows as RawLibraryRows }
    },

    async blocks(ids) {
      if (!bridge.blocks) return clientError('library/blocks', 'bridge has no blocks read')
      return fetchBlockRows(ids, 'library/blocks', (chunk) => bridge.blocks!(chunk))
    },

    async syncBlocks(ids) {
      if (!bridge.syncBlocks) return clientError('library/sync-blocks', 'bridge has no sync blocks read')
      return fetchBlockRows(ids, 'library/sync-blocks', (chunk) => bridge.syncBlocks!(chunk))
    },

    async syncOrder() {
      if (!bridge.syncOrder) return clientError('library/sync-order', 'bridge has no sync order read')
      let raw: unknown
      try {
        raw = await bridge.syncOrder()
      } catch (e) {
        return clientError('library/sync-order', e instanceof Error ? e.message : String(e))
      }
      const r = replyStatus(raw)
      if (r.status === 'no-library') return { status: 'no-library' }
      if (r.status === 'error') return clientError('library/sync-order', String(r.error ?? 'unknown'))
      if (r.status !== 'ok') return clientError('library/sync-order', `bad reply status: ${String(r.status)}`)
      if (!Array.isArray(r.ids) || !r.ids.every((x: unknown) => typeof x === 'string')) {
        return clientError('library/sync-order', 'bad reply shape')
      }
      return { status: 'ok', value: r.ids as string[] }
    },

    async syncRoots() {
      if (!bridge.syncRoots) return clientError('library/sync-roots', 'bridge has no sync roots read')
      let raw: unknown
      try {
        raw = await bridge.syncRoots()
      } catch (e) {
        return clientError('library/sync-roots', e instanceof Error ? e.message : String(e))
      }
      const r = replyStatus(raw)
      if (r.status === 'no-library') return { status: 'no-library' }
      if (r.status === 'error') return clientError('library/sync-roots', String(r.error ?? 'unknown'))
      if (r.status !== 'ok') return clientError('library/sync-roots', `bad reply status: ${String(r.status)}`)
      const roots = r.roots
      if (!Array.isArray(roots)) return clientError('library/sync-roots', 'bad reply shape')
      const out: SyncRootRange[] = []
      for (const x of roots) {
        if (x === null || typeof x !== 'object') return clientError('library/sync-roots', 'bad root shape')
        const o = x as Record<string, unknown>
        if (typeof o.id !== 'string' || typeof o.start !== 'number' || typeof o.end !== 'number') {
          return clientError('library/sync-roots', 'bad root shape')
        }
        out.push({ id: o.id, start: o.start, end: o.end })
      }
      return { status: 'ok', value: out }
    },

    async catalog() {
      let raw: unknown
      try {
        raw = await bridge.catalog()
      } catch (e) {
        return clientError('library/catalog', e instanceof Error ? e.message : String(e))
      }
      const r = replyStatus(raw)
      if (r.status === 'no-library') return { status: 'no-library' }
      if (r.status === 'error') return clientError('library/catalog', String(r.error ?? 'unknown'))
      if (r.status !== 'ok') return clientError('library/catalog', `bad reply status: ${String(r.status)}`)
      if (!isCatalog(r.catalog)) return clientError('library/catalog', 'bad reply shape')
      return { status: 'ok', value: r.catalog }
    },

    async aliasTargets(names) {
      if (!bridge.aliasTargets) return clientError('library/alias-targets', 'bridge has no alias-targets read')
      const uniq = [...new Set(names.filter((x) => typeof x === 'string' && x !== ''))]
      if (uniq.length === 0) return { status: 'ok', value: [] }
      return invoke('library/alias-targets', () => bridge.aliasTargets!(uniq), (r) =>
        isAliasTargetList(r.rows) ? r.rows : undefined,
      )
    },

    async indexRows(ids) {
      if (!bridge.indexRows) return clientError('library/index-rows', 'bridge has no index-rows read')
      const uniq = [...new Set(ids.filter((x) => typeof x === 'string' && x !== ''))]
      if (uniq.length === 0) return { status: 'ok', value: [] }
      // 与 blocks 同一上限：一次同步落盘能碰到几百个块，父/前兄弟再加一倍；
      // 一片超限会让整批索引写跳过（内容照常落盘），正是「刷新后块不见」的形状。
      const out: BlockIndexRow[] = []
      for (let i = 0; i < uniq.length; i += BLOCKS_CHUNK) {
        const r = await invoke('library/index-rows', () => bridge.indexRows!(uniq.slice(i, i + BLOCKS_CHUNK)), (r) =>
          isIndexRowList(r.rows) ? r.rows : undefined,
        )
        if (r.status !== 'ok') return r
        out.push(...r.value)
      }
      return { status: 'ok', value: out }
    },

    async indexFollowing(parent, left) {
      if (!bridge.indexFollowing) return clientError('library/index-following', 'bridge has no index-following read')
      return invoke('library/index-following', () => bridge.indexFollowing!(parent, left), (r) => {
        const row = (r as { row?: unknown }).row
        if (row === null) return null
        return isIndexRow(row) ? row : undefined
      })
    },

    async indexChildren(parent) {
      if (!bridge.indexChildren) return clientError('library/index-children', 'bridge has no index-children read')
      return invoke('library/index-children', () => bridge.indexChildren!(parent), (r) =>
        isIndexRowList(r.rows) ? r.rows : undefined,
      )
    },

    async indexRankTaken(from, before, prefix, exceptId) {
      if (!bridge.indexRankTaken) return clientError('library/index-rank-taken', 'bridge has no index-rank-taken read')
      return invoke('library/index-rank-taken', () => bridge.indexRankTaken!(from, before, prefix, exceptId), (r) => {
        const hit = (r as { hit?: unknown }).hit
        return typeof hit === 'boolean' ? hit : undefined
      })
    },
  }
}

/**
 * 桌面宿主：桥来自 `window.qua`（preload 的两个具名通道）。
 *
 * `roots` 原样转发、不改写：调用方给的是「要装哪几个视图根」，这个决定属于装配层，
 * 不属于传输层。主进程只做参数形状校验（数量与字符串）。
 */
export function createLibraryClient(bridge: LibraryReadBridge): LibraryClient {
  return createClient(bridge)
}

/**
 * **按 id 批读块（分片）**：`blocks` 与同步读面共用同一条装配口径。
 * 任何一片失败都让整次失败——半批会让调用方一半看得到、一半看不到。
 */
async function fetchBlockRows(
  ids: readonly string[],
  label: string,
  call: (ids: readonly string[]) => Promise<unknown>,
): Promise<LibraryReadResult<RawLibraryRows>> {
  const uniq = [...new Set(ids.filter((x) => typeof x === 'string' && x !== ''))]
  if (uniq.length === 0) return { status: 'ok', value: { blocks: [], props: [], aliases: [], lists: [], meta: {} } }
  const out: RawLibraryRows = { blocks: [], props: [], aliases: [], lists: [], meta: {} }
  for (let i = 0; i < uniq.length; i += BLOCKS_CHUNK) {
    const chunk = uniq.slice(i, i + BLOCKS_CHUNK)
    let raw: unknown
    try {
      raw = await call(chunk)
    } catch (e) {
      return clientError(label, e instanceof Error ? e.message : String(e))
    }
    const r = replyStatus(raw)
    if (r.status === 'no-library') return { status: 'no-library' }
    if (r.status === 'bad-args') return { status: 'bad-args' }
    if (r.status === 'error') return clientError(label, String(r.error ?? 'unknown'))
    if (r.status !== 'ok') return clientError(label, `bad reply status: ${String(r.status)}`)
    if (!isBlockRows(r.rows)) return clientError(label, 'bad reply shape')
    out.blocks.push(...(r.rows as RawLibraryRows).blocks)
    out.props.push(...(r.rows as RawLibraryRows).props)
    out.aliases.push(...(r.rows as RawLibraryRows).aliases)
    out.lists.push(...(r.rows as RawLibraryRows).lists)
    Object.assign(out.meta, (r.rows as RawLibraryRows).meta)
  }
  return { status: 'ok', value: out }
}
