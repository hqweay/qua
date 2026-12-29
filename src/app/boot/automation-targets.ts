/**
 * **自动化「运行…」的目标集（全库口径）**：满足「如果」的块大多还没装进工作集，
 * 而批量运行与运行选择器要的恰恰是**全库的命中**，不是当前视图里那几块。
 *
 * 做法与查询/派生栏同一条管道：候选由 SQL 分页流来（超集），逐页装进工作集，
 * 判定仍由 matcher 回答。**只解析 id，不装载命中块**——候选页判完就退回出发前的
 * 预算。要拿块对象的两处（选择器列前几行、真正开跑）各自按需装：列表只看前几行，
 * 开跑才装全部命中。
 *
 * ⚠️ 判定的读面是单块 matcher，不是 `kb.query`：后者只看得见已经装进内存的森林，
 *    正好漏掉这次要补的那些块。整库模式（web／种子库）没有装载这件事，求值天然完整。
 */
import type { Block } from '../../core/model/model.ts'
import type { QueryNode } from '../../core/query/query.ts'
import type { CandidateLoadStep, LibraryClient } from '../../core/storage/library-client.ts'
import type { Workset } from '../../core/storage/workset.ts'
import { CANDIDATE_PAGE, loadCandidatePage } from './query-load.ts'

/** 这一层要的读面（比 `QueryLoadDeps` 多一格：算预算要知道出发前装了多少） */
export interface AutomationTargetsStore {
  readonly partial: boolean
  readonly loadedCount: number
  isLoaded(id: string): boolean
  childrenKnown(id: string): boolean
  readonly blocks: readonly Block[]
  find(id: string): Block | undefined
}

export interface AutomationTargetsDeps {
  /** 库读面（web 单库没有 ⇒ 不装载：那里的内存读面本来就是全量） */
  client: LibraryClient | null
  /** 工作集（装载落点） */
  workset: Workset | null
  store: AutomationTargetsStore
  /** 单块判定：与整库求值共用同一份 matcher（候选只是超集，命中仍由它回答） */
  matches: (when: QueryNode, block: Block) => boolean
  /** 批量判定（与 `matches` 同一份语义；缺省退回逐块判定） */
  queryIds?: (when: QueryNode, ids: readonly string[], excludeIds: readonly string[]) => readonly string[] | undefined
  /** 整库模式的求值面（内存即全量）：只在没有工作集时调用 */
  query: (when: QueryNode) => readonly string[]
}

/** 装载那一条路的前提（`loadAutomationTargets` 判过之后收窄一次） */
interface PartialDeps {
  client: LibraryClient
  workset: Workset
  store: AutomationTargetsStore
  matches: AutomationTargetsDeps['matches']
  queryIds?: AutomationTargetsDeps['queryIds']
}

/**
 * 兜底刹车：正常库走不到（每页 ≤ 400 条候选）。库坏了/游标不动时不许死循环——
 * 与查询窗口同一条用意，只是这里没有「够不够」的早停，一直取到底。
 */
const MAX_PAGES = 1000

/**
 * 条件命中的块 id：**分支书写顺序优先，其次文档序**（与旧的内存实现同序）。
 * 同一块在多个分支都命中时只出现一次（批量运行按第一条命中的分支执行，
 * `firstMatchingBranch` 的判据在写那一侧，这里不复制）。
 */
export async function loadAutomationTargets(
  deps: AutomationTargetsDeps,
  whens: readonly QueryNode[],
  excludeIds: readonly string[] = [],
): Promise<string[]> {
  const seen = new Set<string>(excludeIds)
  const { client, workset } = deps
  if (!client || !workset || !deps.store.partial) {
    const out: string[] = []
    for (const when of whens) {
      for (const id of deps.query(when)) {
        if (seen.has(id)) continue
        seen.add(id)
        out.push(id)
      }
    }
    return out
  }
  return loadFromLibrary({ ...deps, client, workset }, whens, seen, excludeIds)
}

/** 部分装载：候选流逐页判命中（只解析 id，不装载命中块） */
async function loadFromLibrary(
  deps: PartialDeps,
  whens: readonly QueryNode[],
  seen: Set<string>,
  excludeIds: readonly string[],
): Promise<string[]> {
  const { workset, store } = deps
  /** 出发前装了多少：候选流判完就退回这一档 */
  const budget = store.loadedCount
  /**
   * 候选页只用来判命中，判完就该被淘汰——出发前已装的块却是用户正在看的，
   * 不能被这一趟挤掉。临时钉住它们（算完放回），LRU 只会淘汰新装进来的候选。
   */
  const resident = [...workset.loadedIds()].filter((id) => !workset.isPinned(id))
  workset.pin(resident)
  try {
    const out: string[] = []
    for (const when of whens) {
      let after: string | null = null
      for (let page = 0; page < MAX_PAGES; page++) {
        const step: CandidateLoadStep = await loadCandidatePage(deps, { where: when }, { excludeIds }, undefined, after)
        const indexed = deps.queryIds?.(when, step.ids, excludeIds)
        if (indexed !== undefined) {
          for (const id of indexed) {
            if (seen.has(id)) continue
            seen.add(id)
            out.push(id)
          }
        } else {
          for (const id of step.ids) {
            if (seen.has(id)) continue
            const block = store.find(id)
            if (!block || !deps.matches(when, block)) continue
            seen.add(id)
            out.push(id)
          }
        }
        after = step.next
        /**
         * 候选流只是判据的中转：**每页判完就退回出发前的预算**，不把「判过的候选」
         * 留下来（文本条件的候选就是全库，留下来的后果是内存按库长走）。
         * 命中块要不要装回来由调用方定（列表只看前几行，开跑才装全部）。
         */
        workset.trim(budget)
        if (after === null) break
      }
    }

    return out
  } finally {
    // 读失败也要把临时钉住放回去：漏掉一次，这些块就再也不能被淘汰（预算永远爆）
    workset.unpin(resident)
  }
}

/**
 * 把一批目标块（连**一层子级**）装进工作集：写步骤要真实的兄弟序（插子块、搬子块）。
 * 只读一层 ⇒ 子级自己的 children 仍标未知（与查询候选装载同一条口径）。
 *
 * 整库模式什么都不做：内存里本来就是全量。
 */
export async function loadAutomationTargetBlocks(
  deps: Pick<AutomationTargetsDeps, 'client' | 'workset' | 'store'>,
  ids: readonly string[],
): Promise<void> {
  const { client, workset, store } = deps
  if (!client || !workset || !store.partial || ids.length === 0) return
  const missing = ids.filter((id) => !store.isLoaded(id))
  for (let i = 0; i < missing.length; i += CANDIDATE_PAGE) {
    const roots = missing.slice(i, i + CANDIDATE_PAGE)
    const rows = await client.tree(roots, true)
    if (rows.status !== 'ok') {
      throw new Error(`library/tree: ${rows.status === 'error' ? rows.error : rows.status}`)
    }
    workset.loadBlocks(rows.value, true)
    const set = new Set(roots)
    workset.markChildrenKnown(roots)
    workset.markChildrenUnknown(idsOf(rows.value).filter((id) => !set.has(id)))
  }
}

/** 一批行里的块 id（标记「children 还没读」的单位） */
function idsOf(rows: { blocks: readonly Record<string, unknown>[] }): string[] {
  const out: string[] = []
  for (const r of rows.blocks) if (typeof r.id === 'string') out.push(r.id)
  return out
}
