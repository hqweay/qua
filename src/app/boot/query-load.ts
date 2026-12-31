/**
 * **候选流的分页装载**：查询与派生栏共用的**唯一**装载原语。
 *
 * ## 两条装载路
 *
 * · **内核在线（桌面）**：`queryPage` 在宿主权威模型上用 SQL 候选 + 同一份 matcher
 *   判出本页**精确命中**；这一层只把命中块装进工作集，渲染层不再跑第二套 matcher。
 * · **没有内核（web／测试）**：SQL 只给候选超集，这一层取候选装进工作集，调用方用本地
 *   matcher 判。两条路共用 `CandidateLoadStep`（`hits` 出现即已求值）。
 * 游标在内核路径是结果页最后一条命中 id，在候选路径是 `BlockIndex.path` 的 keyset；
 * 早停口径留在调用方（有 `sort` 的条件必须取到底）。
 *
 * ## 两条不变量
 *
 * 1. **一次只问一页**（`CANDIDATE_PAGE`）：旧的一次性装载把「缺的候选」全部交给一个
 *    id 列表读面，超过传输上限就整批 `bad-args`（查询对用户静默少行）。分页让每次
 *    消息都在上限之内，不需要另一条「分片」的路。
 * 2. **web／整库模式不装载**：`store.partial` 为假时求值天然完整，返回 `next: null`
 *    （＝到底），调用方据此不再问——同一形状，不是另一条分支。
 */
import type { Block } from '../../core/model/model.ts'
import { usesRelationPath, type QueryContext, type QueryHit, type QuerySpec } from '../../core/query/query.ts'
import type { CandidateLoadStep, CandidateWindowRequest, LibraryClient, QueryPageHitReply } from '../../core/storage/library-client.ts'
import { candidateBuildOf } from '../../core/storage/query-candidates.ts'
import { worksetClosureIds, type Workset } from '../../core/storage/workset.ts'

/**
 * 一页候选的条数。
 *
 * 上限由传输契约给（一次 id 列表读面 ≤ 512），这里取 400 留余量：一页＝一次候选查询
 * ＋一次树装载，与 250ms 的落盘防抖同一个量级。
 */
export const CANDIDATE_PAGE = 400

/**
 * 这一层要的「存储」只有四格（判工作集、判已装载、构条件用的森林、按 id 取块）。
 * 不 import `BlockStore` 的类型：`app/` 不许碰块存储的类（装配层才持有它）。
 */
export interface QueryLoadStore {
  readonly partial: boolean
  isLoaded(id: string): boolean
  /** 这一块的 children 读全了没有（`withChildren` 那一档要据此补读裸块） */
  childrenKnown(id: string): boolean
  readonly blocks: readonly Block[]
  find(id: string): Block | undefined
}

export interface QueryLoadDeps {
  /** 库读面（web 单库没有 ⇒ 不装载：那里的内存读面本来就是全量） */
  client: Pick<LibraryClient, 'blocks' | 'tree' | 'candidates'> | null
  /** 工作集（装载落点） */
  workset: Workset | null
  /** 判工作集 / 判已装载 / 构条件用的森林（见 `QueryLoadStore`） */
  store: QueryLoadStore
  /** 内核权威查询分页：返回本页精确命中（渲染层只装载、不再判）；缺席则走候选超集路径 */
  queryPage?: (spec: QuerySpec, ctx: QueryContext, after: string | null, limit: number) => Promise<QueryPageHitReply>
  /** 收到这一页真正新并入工作集的 id；调用方可按装载归属做临时清理。 */
  onMaterialized?: (ids: readonly string[]) => void
}

/** 一页装载的结果（形状住 core：`ui` 不许 import `app`） */
export type LoadStep = CandidateLoadStep

/**
 * 取**一页**候选装进工作集。
 *
 * 除了候选本身，还要把 matcher 环境要的两样一起装（与旧路径同一条口径，不是新概念）：
 * 条件里点名的标签／定义块，以及候选身上的引用目标／标签／字段定义（第二跳闭包）。
 */
export async function loadCandidatePage(
  deps: QueryLoadDeps,
  spec: QuerySpec,
  ctx: QueryContext,
  host: Block | undefined,
  after: string | null,
  /** 覆盖 `candidateBuildOf` 的判定：候选**连一层子级**一起装（引用栏的透传行要摊子树） */
  withChildren?: boolean,
  limit: number = CANDIDATE_PAGE,
  /** 每段 await 回来后、写入工作集前复核是否仍指向同一库/工作集（换库时丢弃旧响应） */
  stillCurrent?: () => boolean,
  /** refs 的创建时间顺序；两种读取路都保持同一全局顺序。 */
  order?: 'created-desc',
): Promise<LoadStep> {
  const { client, workset, store } = deps
  const alive = (): boolean => stillCurrent?.() ?? true
  const aborted: LoadStep = { loaded: false, next: null, ids: [] }
  if (!client || !workset || !store.partial || !alive()) return aborted
  const build = candidateBuildOf(spec, host, store.blocks, ctx)
  const children = withChildren ?? build.children
  let loaded = false
  const absorb = (rows: Parameters<Workset['loadBlocks']>[0], complete = false): readonly string[] => {
    const introduced = workset.loadBlocks(rows, complete)
    if (introduced.length > 0) deps.onMaterialized?.(introduced)
    return introduced
  }

  const named = build.loadIds.filter((id) => !store.isLoaded(id))
  if (named.length > 0) {
    const r = await client.blocks(named)
    if (!alive()) return aborted
    if (r.status === 'ok') {
      absorb(r.value)
      // 按 id 的预取不带子树：这些块的 children 还没读
      workset.markChildrenUnknown(idsOfRows(r.value))
      loaded = true
    }
  }

  // 叠加条件后候选计划可以是交集，内核仍按整份命中集排序；裸 SQL 只有 ref 支持该顺序。
  const querySpec = order === 'created-desc' ? { ...spec, sort: [{ by: 'created', dir: 'desc' as const }] } : spec
  const kernelPage = deps.queryPage ? await deps.queryPage(querySpec, ctx, after, limit) : null
  if (!alive()) return aborted
  const plan = order === 'created-desc' && build.plan.k === 'ref' ? { ...build.plan, order } : build.plan
  const page = kernelPage
    ? { status: 'ok' as const, value: { ids: kernelPage.hits.map((h) => h.blockId), next: kernelPage.next } }
    : await client.candidates(plan, { after, limit })
  if (!alive()) return aborted
  if (page.status !== 'ok') {
    throw new Error(`library/candidates: ${page.status === 'error' ? page.error : page.status}`)
  }
  /**
   * 候选根：没装 ⇒ 装；**要一层子级**（引用栏的透传行）而它只是裸块 ⇒ 也要重读，
   * 否则「按 id 预取过」的那几个来源块永远摊不开子树，而且 `missing` 判成空后
   * 它们也不会再被标记成已知。
   */
  const paths = usesRelationPath(spec.where)
  // Path predicates need actual parents even for identity blocks that were preloaded without a tree.
  const missing = paths ? page.value.ids : page.value.ids.filter((id) => !store.isLoaded(id) || (children && !store.childrenKnown(id)))
  const witnesses = new Set<string>()
  if (missing.length > 0) {
    const rows = await client.tree(missing, children)
    if (!alive()) return aborted
    if (rows.status !== 'ok') throw new Error(`library/tree: ${rows.status === 'error' ? rows.error : rows.status}`)
    if (paths) for (const id of idsOfRows(rows.value)) witnesses.add(id)
    const introduced = absorb(rows.value, true)
    const fresh = paths ? introduced : undefined
    /**
     * `tree(missing, children=true)` 读的是**候选根的一层子级** ⇒ 这些根的 children 齐了；
     * 子级自己被装进来时没有自己的子级（仍按裸块记）。`children=false` 则全是裸块。
     */
    if (children) {
      // 根的一层子级齐了；**子级自己没有子级**（同一批 rows 里只带了一层）⇒ 标未知
      const roots = new Set(missing)
      workset.markChildrenKnown(missing)
      workset.markChildrenUnknown((fresh ?? idsOfRows(rows.value)).filter((id) => !roots.has(id)))
    } else workset.markChildrenUnknown(fresh ?? idsOfRows(rows.value))
    loaded = true
  }

  const pageBlocks = page.value.ids
    .map((id) => store.find(id))
    .filter((b): b is Block => b !== undefined)
  if (paths) {
    // The endpoint alone cannot reveal inbound members, a child behind a parent hit, or a recursive chain.
    const ends = pageBlocks.map((b) => ({ ...b, children: [] }))
    const required = new Set(worksetClosureIds(ends))
    const terminals = [...witnesses]
    for (const path of build.tagPaths ?? []) {
      for (let at = 0; at < terminals.length; at += CANDIDATE_PAGE) {
        const witnessFor = terminals.slice(at, at + CANDIDATE_PAGE)
        let cursor: string | null = null
        do {
          const rows = await client.candidates({ ...path, witnessFor }, { after: cursor, limit: CANDIDATE_PAGE })
          if (!alive()) return aborted
          if (rows.status !== 'ok') throw new Error(`library/candidates: ${rows.status === 'error' ? rows.error : rows.status}`)
          for (const id of rows.value.ids) if (!witnesses.has(id)) required.add(id)
          if (rows.value.next !== null && rows.value.next === cursor) throw new Error('library/candidates: stalled cursor')
          cursor = rows.value.next
        } while (cursor !== null)
      }
    }
    const targets = [...required]
    for (let at = 0; at < targets.length; at += CANDIDATE_PAGE) {
      const rows = await client.tree(targets.slice(at, at + CANDIDATE_PAGE), false)
      if (!alive()) return aborted
      if (rows.status !== 'ok') throw new Error(`library/tree: ${rows.status === 'error' ? rows.error : rows.status}`)
      const ids = idsOfRows(rows.value), fresh = ids.filter((id) => !store.isLoaded(id))
      absorb(rows.value, true)
      workset.markChildrenUnknown(fresh)
      for (const id of ids) witnesses.add(id)
      loaded ||= fresh.length > 0
    }
  }
  const blocks = paths ? [...witnesses].flatMap((id) => {
    const b = store.find(id)
    return b ? [{ ...b, children: [] }] : []
  }) : pageBlocks
  const closure = worksetClosureIds(blocks, build.loadIds).filter((id) => !store.isLoaded(id))
  for (let at = 0; at < closure.length; at += CANDIDATE_PAGE) {
    const r = await client.blocks(closure.slice(at, at + CANDIDATE_PAGE))
    if (!alive()) return aborted
    if (r.status === 'ok') {
      absorb(r.value)
      workset.markChildrenUnknown(idsOfRows(r.value))
      loaded = true
    } else if (paths) throw new Error(`library/blocks: ${r.status === 'error' ? r.error : r.status}`)
  }

  return {
    loaded,
    next: page.value.next,
    ids: page.value.ids,
    ...(kernelPage ? { hits: kernelPage.hits } : {}),
    ...(kernelPage?.total !== undefined ? { total: kernelPage.total } : {}),
  }
}

/** 一批装载行里的块 id（标记「children 读没读全」的单位） */
function idsOfRows(rows: { blocks: readonly Record<string, unknown>[] }): string[] {
  const out: string[] = []
  for (const r of rows.blocks) if (typeof r.id === 'string') out.push(r.id)
  return out
}

/** 一窗的硬上限（库坏了／游标不动时的刹车；正常一两页就够） */
const WINDOW_MAX_PAGES = 50

/** 补一窗的请求（形状住 core：`ui` 与这里共用同一个契约） */
export type WindowOpts = CandidateWindowRequest

/**
 * **取一窗候选**：一页页取到「命中够 `target`」或「到底」。
 *
 * 早停只有这一处判据（调用方给 `target`／`hits`）：文档序下先出现的就排在前面，
 * 多取不会改变已出行的位置；**有排序的条件必须取到底**——全局排序需要全集，
 * 提前停会让顺序错，而且每一页都会把已出行重排一次。
 */
export async function loadCandidateWindow(
  deps: QueryLoadDeps,
  spec: QuerySpec,
  ctx: QueryContext,
  host: Block | undefined,
  opts: WindowOpts,
  /** 覆盖候选装载的子级档（见 `loadCandidatePage`；一窗取到底的每一页都吃同一个覆盖） */
  withChildren?: boolean,
): Promise<LoadStep> {
  let after = opts.after
  let loaded = false
  const ids = new Set<string>()
  const hits: QueryHit[] = []
  let evaluated = false
  for (let i = 0; i < WINDOW_MAX_PAGES; i++) {
    const step = await loadCandidatePage(deps, spec, ctx, host, after, withChildren)
    loaded = loaded || step.loaded
    for (const id of step.ids) ids.add(id)
    if (step.hits !== undefined) {
      evaluated = true
      hits.push(...step.hits)
    }
    after = step.next
    opts.onPage?.(step)
    if (after === null) break
    if (!opts.hits) break
    if (opts.hits() >= opts.target) break
  }
  return { loaded, next: after, ids: [...ids], ...(evaluated ? { hits } : {}) }
}
