/**
 * **派生栏行流**：把「一栏」从全量 `derivedRecordsOf` 改成可消费的页。
 *
 * 两个后端共用同一份契约（`DerivedRowStream`）：
 *   · 整库/内存后端：记录现算，页只是切片；
 *   · 工作集后端：候选页走既有 SQL 候选流，只把本页候选装进工作集，再用同一 matcher
 *     求这一页的记录；行装饰复用核心的 `decoratedDerivedRows`，不另写第二份口径。
 *
 * 备注栏没有 QuerySpec，直接走 `BlockRelation` 的 annotates 边，按来源块分页装载。
 */
import type { Block } from '../../core/model/model.ts'
import { walkForest } from '../../core/model/walk.ts'
import type { KbClient } from '../../core/kb/types.ts'
import type { QueryContext, QuerySpec } from '../../core/query/query.ts'
import type { LibraryClient } from '../../core/storage/library-client.ts'
import type { Workset } from '../../core/storage/workset.ts'
import {
  derivedRecordsForIds,
  derivedRecordsOf,
  derivedSpecOf,
  type DerivedLens,
  type DerivedSource,
  type ViewRecord,
  type RowCountState,
  type DerivedRowPage,
  type DerivedRowStream,
  rowStreamRevision,
} from '../../core/index.ts'
import { isRefKind, type RefKind } from '../../core/relations/relations.ts'
import { loadCandidatePage, type QueryLoadDeps, type QueryLoadStore } from './query-load.ts'

export interface DerivedStreamStore extends QueryLoadStore {
  readonly revision: number
}

export interface DerivedStreamDeps {
  client: LibraryClient | null
  workset: Workset | null
  store: DerivedStreamStore
  /** 渲染层用于 matcher 的同一份读门面（与 store 共享对象；不是第二个数据源） */
  kb: KbClient
}

export interface DerivedStreamRequest {
  lens?: DerivedLens
  /** 仅引用栏大纲的 kind chip 收窄；在流里滤波，保证分页前计数与行同口径 */
  refKind?: 'all' | RefKind
}


function revisionOf(store: DerivedStreamStore): number {
  return rowStreamRevision(store)
}

function filteredRows(rows: readonly ViewRecord[], source: DerivedSource, refKind: 'all' | RefKind): ViewRecord[] {
  if (source !== 'refs' || refKind === 'all') return [...rows]
  return rows.filter((r) => {
    const keys = r.derived?.relKindKeys
    return Array.isArray(keys) && keys.includes(refKind)
  })
}

/** 整库内存后端：数据已经在内存里，分页只负责让界面按窗口消费。 */
function memoryStream(
  deps: DerivedStreamDeps,
  host: Block,
  source: DerivedSource,
  req: DerivedStreamRequest,
): DerivedRowStream {
  let cached: ViewRecord[] | null = null
  const all = (): ViewRecord[] => {
    if (cached === null) {
      cached = filteredRows(derivedRecordsOf(host, deps.kb, source, req.lens ?? {}), source, req.refKind ?? 'all')
    }
    return cached
  }
  const parseCursor = (after: string | null): number => {
    if (after === null) return 0
    const n = Number(after)
    return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0
  }
  return {
    order: (req.lens?.sort?.length ?? 0) > 0 ? 'sorted' : 'document',
    async count(): Promise<RowCountState> {
      return { kind: 'exact', value: all().length }
    },
    async page(after, limit): Promise<DerivedRowPage> {
      const rows = all()
      const start = parseCursor(after)
      const end = Math.min(rows.length, start + Math.max(1, limit))
      return {
        rows: rows.slice(start, end),
        next: end >= rows.length ? null : String(end),
        revision: revisionOf(deps.store),
      }
    },
    async children(): Promise<boolean> {
      return false
    },
    dispose(): void {
      cached = null
    },
  }
}

/**
 * 工作集后端：一页候选 → 只判这一页的 id → 追加到结果页。
 * 候选是超集，所以一页候选可能产出 0 行；这时继续取下一页，直到凑够一页或到底。
 */
function candidateStream(
  deps: DerivedStreamDeps,
  host: Block,
  source: DerivedSource,
  req: DerivedStreamRequest,
): DerivedRowStream {
  const loadDeps: QueryLoadDeps = { client: deps.client, workset: deps.workset, store: deps.store }
  const lens = req.lens ?? {}
  const refKind = req.refKind ?? 'all'
  const emitted = new Set<string>()
  const queued = new Set<string>()
  const rest: ViewRecord[] = []
  let candidateCursor: string | null = null
  let candidateDone = false
  const REST_CURSOR = '\u0000rest'
  let knownCount: number | null = null
  let allSorted: ViewRecord[] | null = null

  const context: QueryContext = { selfId: host.id, excludeIds: [host.id] }
  const spec = (): QuerySpec | null => derivedSpecOf(host, deps.store.blocks, source)

  const loadCandidatePageLimit = (limit: number): number =>
    Math.min(400, Math.max(40, Math.min(limit, 160)))

  async function loadAllForSort(): Promise<ViewRecord[]> {
    if (allSorted !== null) return allSorted
    const base = spec()
    if (!base) {
      allSorted = []
      return allSorted
    }
    const ids: string[] = []
    let after: string | null = null
    for (let i = 0; i < 10000; i++) {
      const step = await loadCandidatePage(loadDeps, base, context, host, after, false, 400)
      ids.push(...step.ids)
      after = step.next
      if (after === null) break
    }
    const rows = filteredRows(derivedRecordsForIds(host, deps.kb, source, ids, lens), source, refKind)
    allSorted = rows
    knownCount = allSorted.length
    return allSorted
  }

  async function page(after: string | null, limit: number): Promise<DerivedRowPage> {
    const base = spec()
    if (!base) return { rows: [], next: null, revision: revisionOf(deps.store) }

    if (lens.sort && lens.sort.length > 0) {
      const rows = await loadAllForSort()
      const start = after === null ? 0 : Math.max(0, Number(after) || 0)
      const end = Math.min(rows.length, start + Math.max(1, limit))
      return {
        rows: rows.slice(start, end),
        next: end >= rows.length ? null : String(end),
        revision: revisionOf(deps.store),
      }
    }

    if (after === null) {
      rest.length = 0
      queued.clear()
      emitted.clear()
      candidateCursor = null
      candidateDone = false
    } else if (after !== REST_CURSOR) {
      candidateCursor = after
    }

    const pageLimit = Math.max(1, limit)
    const out: ViewRecord[] = []
    while (out.length < pageLimit) {
      while (rest.length > 0 && out.length < pageLimit) {
        const row = rest.shift()!
        queued.delete(row.block.id)
        if (emitted.has(row.block.id)) continue
        emitted.add(row.block.id)
        out.push(row)
      }
      if (out.length >= pageLimit || candidateDone) break
      const step = await loadCandidatePage(
        loadDeps,
        base,
        context,
        host,
        candidateCursor,
        false,
        loadCandidatePageLimit(pageLimit),
      )
      candidateCursor = step.next
      if (candidateCursor === null) candidateDone = true
      if (step.ids.length > 0) {
        const rows = filteredRows(derivedRecordsForIds(host, deps.kb, source, step.ids, lens), source, refKind)
        for (const row of rows) {
          if (emitted.has(row.block.id) || queued.has(row.block.id)) continue
          queued.add(row.block.id)
          rest.push(row)
        }
      }
    }
    const next = rest.length > 0 ? REST_CURSOR : candidateDone ? null : candidateCursor
    if (next === null) knownCount = emitted.size
    return {
      rows: out,
      next,
      revision: revisionOf(deps.store),
    }
  }

  return {
    order: (lens.sort?.length ?? 0) > 0 ? 'sorted' : 'document',
    async count(): Promise<RowCountState> {
      if (knownCount !== null) return { kind: 'exact', value: knownCount }
      // 引用栏的基条件就是关系表里指向宿主的一组边：可以只读边表精确计数，
      // 不必把全部来源块搬进工作集。镜头条件会改变集合 ⇒ 交给流到底后再报精确数。
      if (source === 'refs' && !lens.filter) {
        const r = await deps.client!.relations([host.id])
        if (r.status === 'ok' && r.value.ready) {
          const ids = new Set<string>()
          for (const e of r.value.rows) {
            if (e.kind !== 'annotates' && isRefKind(e.kind) && e.to_id === host.id && e.from_id !== host.id) {
              if (refKind === 'all' || e.kind === refKind) ids.add(e.from_id)
            }
          }
          knownCount = ids.size
          return { kind: 'exact', value: knownCount }
        }
      }
      return { kind: 'pending' }
    },
    page,
    async children(ids: readonly string[]): Promise<boolean> {
      const need = ids.filter((id) => !deps.store.childrenKnown(id))
      if (need.length === 0) return false
      const rows = await deps.client!.tree(need, true)
      if (rows.status !== 'ok') throw new Error(`library/tree: ${rows.status === 'error' ? rows.error : rows.status}`)
      deps.workset!.loadBlocks(rows.value, true)
      deps.workset!.markChildrenKnown(need)
      const roots = new Set(need)
      const children = idsOfRows(rows.value).filter((id) => !roots.has(id))
      if (children.length > 0) deps.workset!.markChildrenUnknown(children)
      return true
    },
    dispose(): void {
      emitted.clear()
      queued.clear()
      rest.length = 0
      allSorted = null
    },
  }
}

function idsOfRows(rows: { blocks: readonly Record<string, unknown>[] }): string[] {
  const out: string[] = []
  for (const r of rows.blocks) if (typeof r.id === 'string') out.push(r.id)
  return out
}

/** 备注栏：annotates 边没有 QuerySpec，按来源块分页，关系表仍只读一次。 */
function notesStream(deps: DerivedStreamDeps, host: Block, req: DerivedStreamRequest): DerivedRowStream {
  const lens = req.lens ?? {}
  let sourceIds: string[] | null = null
  let ready = true
  let knownCount: number | null = null
  const emitted = new Set<string>()
  const loadSources = async (): Promise<string[]> => {
    if (sourceIds !== null) return sourceIds
    const targets = new Set<string>()
    walkForest([host], (b) => {
      targets.add(b.id)
    })
    const r = await deps.client!.relations([...targets])
    if (r.status !== 'ok') throw new Error(`library/relations: ${r.status === 'error' ? r.error : r.status}`)
    ready = r.value.ready
    sourceIds = [
      ...new Set(
        r.value.rows
          .filter((x) => x.kind === 'annotates' && x.from_id !== host.id)
          .map((x) => x.from_id),
      ),
    ]
    return sourceIds
  }
  return {
    order: 'document',
    async count(): Promise<RowCountState> {
      if (!ready) return { kind: 'pending' }
      const ids = await loadSources()
      if (lens.filter) {
        return knownCount === null ? { kind: 'pending' } : { kind: 'exact', value: knownCount }
      }
      return { kind: 'exact', value: ids.length }
    },
    async page(after, limit): Promise<DerivedRowPage> {
      const ids = await loadSources()
      if (!ready) return { rows: [], next: null, revision: revisionOf(deps.store) }
      if (lens.sort && lens.sort.length > 0) {
        const loading = ids.filter((id) => !deps.store.isLoaded(id))
        if (loading.length > 0) {
          const loaded = await deps.client!.tree(loading, false)
          if (loaded.status !== 'ok') throw new Error(`library/tree: ${loaded.status === 'error' ? loaded.error : loaded.status}`)
          deps.workset!.loadBlocks(loaded.value, true)
          deps.workset!.markChildrenUnknown(loading)
        }
        const all = derivedRecordsOf(host, deps.kb, 'notes', lens)
        const start = after === null ? 0 : Math.max(0, Number(after) || 0)
        const end = Math.min(all.length, start + Math.max(1, limit))
        knownCount = all.length
        return {
          rows: all.slice(start, end),
          next: end >= all.length ? null : String(end),
          revision: revisionOf(deps.store),
        }
      }
      const start = after === null ? 0 : Math.max(0, Number(after) || 0)
      const end = Math.min(ids.length, start + Math.max(1, limit))
      const chunk = ids.slice(start, end)
      if (chunk.length > 0) {
        const loading = chunk.filter((id) => !deps.store.isLoaded(id))
        if (loading.length > 0) {
          const rows = await deps.client!.tree(loading, false)
          if (rows.status !== 'ok') throw new Error(`library/tree: ${rows.status === 'error' ? rows.error : rows.status}`)
          deps.workset!.loadBlocks(rows.value, true)
          deps.workset!.markChildrenUnknown(loading)
        }
      }
      const inChunk = new Set(chunk)
      const rows = derivedRecordsOf(host, deps.kb, 'notes', lens).filter((r) => inChunk.has(r.block.id))
      const out: ViewRecord[] = []
      for (const row of rows) {
        if (emitted.has(row.block.id)) continue
        emitted.add(row.block.id)
        out.push(row)
      }
      const next = end >= ids.length ? null : String(end)
      if (next === null) knownCount = emitted.size
      return {
        rows: out,
        next,
        revision: revisionOf(deps.store),
      }
    },
    async children(ids: readonly string[]): Promise<boolean> {
      const need = ids.filter((id) => !deps.store.childrenKnown(id))
      if (need.length === 0) return false
      const rows = await deps.client!.tree(need, true)
      if (rows.status !== 'ok') throw new Error(`library/tree: ${rows.status === 'error' ? rows.error : rows.status}`)
      deps.workset!.loadBlocks(rows.value, true)
      deps.workset!.markChildrenKnown(need)
      return true
    },
    dispose(): void {
      sourceIds = null
      knownCount = null
      emitted.clear()
    },
  }
}

export function createDerivedRowStream(
  deps: DerivedStreamDeps,
  host: Block,
  source: DerivedSource,
  req: DerivedStreamRequest = {},
): DerivedRowStream {
  if (!deps.store.partial || !deps.client || !deps.workset) {
    return memoryStream(deps, host, source, req)
  }
  if (source === 'notes') return notesStream(deps, host, req)
  return candidateStream(deps, host, source, req)
}

