/**
 * `#` / `##` / `Shift+Enter` 成员检索的工作集按需分页装载。
 *
 * 复用 `loadCandidatePage`（`app/boot/query-load.ts`）与 `client.blocks` 批读，
 * 不整库加载、不逐键全表扫描：
 *   · 整库／Web 模式（`!client || !workset || !store.partial`）立即返回 `complete: true`；
 *   · `Shift+Enter` 成员二级：真标签走标签层级闭包（`desc: true`）∪ `_belongsTo`；
 *     纯页面锚点尚无 `tag` 露面，退回 `tagged` ∪ `_belongsTo`；
 *   · `#` / `##`：先补命中标签的直接成员，再按游标分页补 `tagged`（有界页数），
 *     并为已装载实例补齐未装载的引用型摘要目标（`client.blocks`）；
 *   · 同一会话内复用 `tagged` 游标与完成态（换库时重置），避免打字逐键重扫；
 *   · 每页回来后回调前由 `isCurrent()` 闸门拦住换词、换模式、关闭、切库、IME 的旧响应；
 *   · 未穷尽（`next !== null` 或异常中止）明确报 `complete: false`，调用方据此不误报总量、
 *     不在成员二级误建同名项。
 */
import { hasList, prop, type Block } from '../../core/model/model.ts'
import { tagIdsOf } from '../../core/identity/tags.ts'
import { BELONGS_TO_PROP } from '../../core/relations/hierarchy.ts'
import { walkForest } from '../../core/model/walk.ts'
import type { QuerySpec } from '../../core/query/query.ts'
import { worksetClosureIds } from '../../core/storage/workset.ts'
import { loadCandidatePage, type QueryLoadDeps } from './query-load.ts'

/** 单次会话内最多推进的分页数（每页 400；上限 4000 候选，防大库把内存撑满） */
export const HASH_LOAD_MAX_PAGES = 10

export interface HashLoadProgress {
  loaded: boolean
  /** `true` = 候选流已穷尽（`next === null`），总量与判重可信；`false` = 未扫描全部 */
  complete: boolean
}

export interface HashLoadRequest {
  query: string
  instanceOnly: boolean
  /** `#` 模式下当前命中的标签 id（先按标签关系索引补齐，命中更快） */
  matchedTagIds?: readonly string[]
  /** 仍为当前请求/模式/浮层/库且不在 IME 组合期才返回 `true` */
  isCurrent: () => boolean
  /** 每批装载落进工作集后通知浮层刷新（未穷尽时传入 `complete: false`） */
  onProgress: (progress: HashLoadProgress) => void
}

export interface MemberLoadRequest {
  tagId: string
  isCurrent: () => boolean
  onProgress: (progress: HashLoadProgress) => void
}

export interface HashLoader {
  /** `#` / `##` 异步补全；返回最终是否已穷尽 */
  ensureHash(req: HashLoadRequest): Promise<HashLoadProgress>
  /** `Shift+Enter` 成员二级异步补全；返回最终是否已穷尽 */
  ensureMembers(req: MemberLoadRequest): Promise<HashLoadProgress>
  /** 切库或显式失效时重置游标缓存 */
  reset(): void
}

/** 为已装载的候选块（页/标/成员）补齐属性定义、标签与引用型摘要目标（只按 id 批读，不带子树） */
async function loadMissingRefTargets(
  deps: QueryLoadDeps,
  blocks: readonly Block[],
  alive: () => boolean = () => true,
): Promise<boolean> {
  const { client, workset, store } = deps
  if (!client || !workset || !store.partial) return false
  const candidates: Block[] = []
  walkForest(blocks, (b) => {
    const belongs = prop<unknown>(b, BELONGS_TO_PROP)
    const tagged = tagIdsOf(b).length > 0 || (Array.isArray(belongs) && belongs.length > 0)
    if (hasList(b, 'page') || hasList(b, 'tag') || tagged) candidates.push(b)
  })
  if (candidates.length === 0) return false
  const missing = worksetClosureIds(candidates).filter((id) => !store.isLoaded(id))
  if (missing.length === 0) return false
  const r = await client.blocks(missing)
  if (!alive() || r.status !== 'ok') return false
  workset.loadBlocks(r.value)
  const ids: string[] = []
  for (const row of r.value.blocks) if (typeof row.id === 'string') ids.push(row.id)
  if (ids.length > 0) workset.markChildrenUnknown(ids)
  return ids.length > 0
}

function taggedSpec(): QuerySpec {
  return {
    where: {
      any: [
        { prop: { id: '_tags', exists: true } },
        { prop: { id: '_belongsTo', exists: true } },
      ],
    },
  }
}

function memberSpecForTag(tagId: string, tagBlock: Block | undefined): QuerySpec {
  const belongsNode = { prop: { id: '_belongsTo', contains: tagId } }
  if (tagBlock && hasList(tagBlock, 'tag')) {
    return { where: { any: [{ tag: { id: tagId, desc: true } }, belongsNode] } }
  }
  return { where: { any: [{ prop: { id: '_tags', exists: true } }, belongsNode] } }
}

export function createHashLoader(
  deps: QueryLoadDeps,
  opts: { libraryKey?: () => string; maxPages?: number } = {},
): HashLoader {
  const maxPages = Math.max(1, opts.maxPages ?? HASH_LOAD_MAX_PAGES)
  let lastLibKey = opts.libraryKey?.() ?? ''
  /** 会话内 `tagged` 扫描游标（同一库内复用，避免每敲一字从头扫库） */
  let taggedAfter: string | null = null
  let taggedExhausted = false
  let taggedPagesDone = 0
  /** 已按精确关系补齐完的标签 id 集合（含其层级闭包或直接成员） */
  const loadedMemberTags = new Set<string>()
  const loadedDirectTags = new Set<string>()

  const syncLibrary = (): void => {
    const key = opts.libraryKey?.() ?? ''
    if (key === lastLibKey) return
    lastLibKey = key
    taggedAfter = null
    taggedExhausted = false
    taggedPagesDone = 0
    loadedMemberTags.clear()
    loadedDirectTags.clear()
  }

  const isPartial = (): boolean =>
    deps.client !== null && deps.workset !== null && deps.store.partial

  const reset = (): void => {
    lastLibKey = opts.libraryKey?.() ?? ''
    taggedAfter = null
    taggedExhausted = false
    taggedPagesDone = 0
    loadedMemberTags.clear()
    loadedDirectTags.clear()
  }

  const ensureHash = async (req: HashLoadRequest): Promise<HashLoadProgress> => {
    syncLibrary()
    if (!isPartial()) return { loaded: false, complete: true }
    const trimmed = req.query.trim()
    // `#` 普通模式空查询不列实例：identity 已全量装载标签与页面，无需扫成员
    if (!req.instanceOnly && trimmed === '') return { loaded: false, complete: true }

    let anyLoaded = false
    const libAtStart = lastLibKey
    const alive = (): boolean => {
      if ((opts.libraryKey?.() ?? '') !== libAtStart) return false
      return req.isCurrent()
    }

    try {
      // ① 已装载实例的引用型摘要目标若缺失，先批读补齐
      const refsLoaded = await loadMissingRefTargets(deps, deps.store.blocks, alive)
      if (!alive()) return { loaded: refsLoaded, complete: false }
      if (refsLoaded) {
        anyLoaded = true
        req.onProgress({ loaded: true, complete: taggedExhausted })
      }

      // ② 若已命中标签且尚未穷尽 tagged，先沿精确标签层级关系索引（desc: true）补齐成员
      const directPending = (req.matchedTagIds ?? []).filter(
        (id) => !taggedExhausted && !loadedDirectTags.has(id) && hasList(deps.store.find(id), 'tag'),
      )
      if (directPending.length > 0) {
        const nodes = directPending.map((id) => memberSpecForTag(id, deps.store.find(id)).where)
        const spec: QuerySpec = { where: nodes.length === 1 ? nodes[0]! : { any: nodes } }
        let after: string | null = null
        let tagDone = false
        for (let p = 0; p < maxPages; p++) {
          if (!alive()) return { loaded: anyLoaded, complete: false }
          const step = await loadCandidatePage(deps, spec, {}, undefined, after, false, undefined, alive)
          if (!alive()) return { loaded: anyLoaded || step.loaded, complete: false }
          anyLoaded = anyLoaded || step.loaded
          after = step.next
          if (step.loaded) req.onProgress({ loaded: true, complete: taggedExhausted })
          if (after === null) {
            tagDone = true
            break
          }
        }
        if (tagDone) for (const id of directPending) loadedDirectTags.add(id)
      }

      // ③ 按游标分页补全 `tagged` 集合（供自身名称匹配与 `##` 空查询），同一库会话内续扫不从头重扫
      const spec = taggedSpec()
      while (!taggedExhausted && taggedPagesDone < maxPages) {
        if (!alive()) return { loaded: anyLoaded, complete: false }
        const step = await loadCandidatePage(deps, spec, {}, undefined, taggedAfter, false, undefined, alive)
        if (!alive()) return { loaded: anyLoaded || step.loaded, complete: false }
        anyLoaded = anyLoaded || step.loaded
        taggedAfter = step.next
        taggedPagesDone += 1
        if (taggedAfter === null) {
          taggedExhausted = true
        }
        if (step.loaded || taggedExhausted) {
          req.onProgress({ loaded: step.loaded, complete: taggedExhausted })
        }
      }

      return { loaded: anyLoaded, complete: taggedExhausted }
    } catch {
      return { loaded: anyLoaded, complete: false }
    }
  }

  const ensureMembers = async (req: MemberLoadRequest): Promise<HashLoadProgress> => {
    syncLibrary()
    if (!isPartial()) return { loaded: false, complete: true }
    const libAtStart = lastLibKey
    const alive = (): boolean => {
      if ((opts.libraryKey?.() ?? '') !== libAtStart) return false
      return req.isCurrent()
    }
    if (loadedMemberTags.has(req.tagId)) {
      const refsLoaded = await loadMissingRefTargets(deps, deps.store.blocks, alive)
      if (!alive()) return { loaded: refsLoaded, complete: false }
      if (refsLoaded) req.onProgress({ loaded: true, complete: true })
      return { loaded: refsLoaded, complete: true }
    }

    let anyLoaded = false
    try {
      const tagBlock = deps.store.find(req.tagId)
      const spec = memberSpecForTag(req.tagId, tagBlock)
      let after: string | null = null
      let exhausted = false
      for (let p = 0; p < maxPages; p++) {
        if (!alive()) return { loaded: anyLoaded, complete: false }
        const step = await loadCandidatePage(
          deps,
          spec,
          { selfId: req.tagId, excludeIds: [req.tagId] },
          tagBlock,
          after,
          false,
          undefined,
          alive,
        )
        if (!alive()) return { loaded: anyLoaded || step.loaded, complete: false }
        anyLoaded = anyLoaded || step.loaded
        after = step.next
        if (after === null) {
          exhausted = true
        }
        if (step.loaded || exhausted) {
          req.onProgress({ loaded: step.loaded, complete: exhausted })
        }
        if (exhausted) break
      }
      if (exhausted) loadedMemberTags.add(req.tagId)
      return { loaded: anyLoaded, complete: exhausted }
    } catch {
      return { loaded: anyLoaded, complete: false }
    }
  }

  return { ensureHash, ensureMembers, reset }
}
