/**
 * **派生栏行流**：把「一栏」从全量 `derivedRecordsOf` 改成可消费的页。
 *
 * 两个后端共用同一份契约（`DerivedRowStream`）：
 *   · 整库/内存后端：按页求值/装饰本页，不先算完整 ViewRecord[]；
 *   · 工作集后端：候选页走既有 SQL 候选流，只把本页候选装进工作集，再用同一 matcher
 *     求这一页的记录；行装饰复用核心的同一份装饰口径，不另写第二份口径。
 *
 * 备注栏没有 QuerySpec，直接走 `BlockRelation` 的 annotates 边，按来源块分页装载。
 */
import type { Block } from '../../core/model/model.ts'
import { walkForest } from '../../core/model/walk.ts'
import { resolveRows } from '../../core/views/records.ts'
import type { KbClient } from '../../core/kb/types.ts'
import { usesRelationPath, type QueryContext, type QueryHit, type QuerySpec } from '../../core/query/query.ts'
import { descendantTagIds } from '../../core/identity/tag-tree.ts'
import type { LibraryClient, QueryPageHitReply } from '../../core/storage/library-client.ts'
import type { Workset } from '../../core/storage/workset.ts'
import {
  derivedQuerySpecOf,
  derivedSortOf,
  hasList,
  tagIdsOf,
  derivedRecordsForIds,
  derivedRecordsFromHits,
  derivedRecordsOf,
  derivedBaseOf,
  type DerivedLens,
  type DerivedSource,
  type ViewRecord,
  type RowCountState,
  type DerivedRowPage,
  type DerivedRowStream,
  rowStreamRevision,
} from '../../core/index.ts'
import { isRefKind, type RefKind } from '../../core/relations/relations.ts'
import { candidateBuildOf } from '../../core/storage/query-candidates.ts'
import { planIsExact } from '../../core/storage/library-reads.ts'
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
  /** 内核权威查询分页：有值时由内核给精确命中，渲染层只装载/呈现 */
  queryPage?: (spec: QuerySpec, ctx: QueryContext, after: string | null, limit: number) => Promise<QueryPageHitReply>
  /** 内核在线标记：为真时 queryPage 必填，装配漏接必须立即报错，不许静默退回本地求值 */
  kernel?: boolean
  /** 没有廉价计数的来源（提及、带镜头过滤的栏）由装配层提供临时扫描计数。 */
  countFallback?: (host: Block, source: DerivedSource, lens: DerivedLens) => Promise<RowCountState>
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

/** 备注栏的内存分页：按备注来源块扫描，只解析本页；不先产出全部 ViewRecord。 */
function memoryNotesStream(
  deps: DerivedStreamDeps,
  host: Block,
  req: DerivedStreamRequest,
): DerivedRowStream {
  const lens = req.lens ?? {}
  const ordered = (): boolean => (derivedSortOf('notes', lens)?.length ?? 0) > 0
  let cachedSources: { revision: number; value: { id: string; path: readonly Block[] }[] } | null = null
  const sourceIds = (): { id: string; path: readonly Block[] }[] => {
    const revision = revisionOf(deps.store)
    if (cachedSources?.revision === revision) return cachedSources.value
    const found: { id: string; path: readonly Block[] }[] = []
    const seen = new Set<string>()
    walkForest([deps.kb.get(host.id) ?? host], (b) => {
      for (const e of deps.kb.relationsTo(b.id)) {
        if (e.kind !== 'annotates' || e.from === host.id || seen.has(e.from)) continue
        seen.add(e.from)
        const path = deps.kb.pathOf(e.from)
        if (path.length === 0) continue
        found.push({ id: e.from, path })
      }
    })
    let out = found
    if (lens.filter) {
      const matched = new Set(
        deps.kb.matchIds({ where: lens.filter }, found.map((x) => x.id), { selfId: host.id, excludeIds: [host.id] }).map((h) => h.blockId),
      )
      out = found.filter((x) => matched.has(x.id))
    }
    cachedSources = { revision, value: out }
    return out
  }
  let cachedAll: { revision: number; rows: ViewRecord[] } | null = null
  const all = (): ViewRecord[] => {
    const revision = revisionOf(deps.store)
    if (cachedAll?.revision !== revision) {
      cachedAll = { revision, rows: derivedRecordsOf(host, deps.kb, 'notes', lens) }
    }
    return cachedAll.rows
  }
  return {
    order: ordered() ? 'sorted' : 'document',
    async count(): Promise<RowCountState> {
      if (ordered()) return { kind: 'exact', value: all().length }
      // 只扫来源 id，不解析全部块：计数与分页同一条 lens 过滤。
      return { kind: 'exact', value: sourceIds().length }
    },
    async page(after, limit): Promise<DerivedRowPage> {
      if (ordered()) {
        const rows = all()
        const start = after === null ? 0 : Math.max(0, Number(after) || 0)
        const end = Math.min(rows.length, start + Math.max(1, limit))
        return { rows: rows.slice(start, end), next: end >= rows.length ? null : String(end), revision: revisionOf(deps.store) }
      }
      const ids = sourceIds()
      const start = after === null ? 0 : Math.max(0, Number(after) || 0)
      const end = Math.min(ids.length, start + Math.max(1, limit))
      const hits: QueryHit[] = ids.slice(start, end).map((x) => ({ blockId: x.id, path: x.path.slice(0, -1).map((b) => b.id) }))
      return {
        rows: resolveRows(hits, deps.kb),
        next: end >= ids.length ? null : String(end),
        revision: revisionOf(deps.store),
      }
    },
    async children(): Promise<boolean> {
      return false
    },
    dispose(): void {
      cachedAll = null
      cachedSources = null
    },
  }
}

/** 整库内存后端：数据已经在内存里，分页只消费本页；不先算全量 ViewRecord[] 再切片。 */
function memoryStream(
  deps: DerivedStreamDeps,
  host: Block,
  source: DerivedSource,
  req: DerivedStreamRequest,
): DerivedRowStream {
  if (source === 'notes') return memoryNotesStream(deps, host, req)
  const lens = req.lens ?? {}
  const refKind = req.refKind ?? 'all'
  // 「关联」是纯查看并集：反链栏的 kind chip 不作用在它上面。
  const sorted = (derivedSortOf(source, lens)?.length ?? 0) > 0
  let cachedSorted: { revision: number; rows: ViewRecord[] } | null = null
  const allSorted = (): ViewRecord[] => {
    const revision = revisionOf(deps.store)
    if (cachedSorted?.revision !== revision) {
      cachedSorted = { revision, rows: filteredRows(derivedRecordsOf(host, deps.kb, source, lens), source, refKind) }
    }
    return cachedSorted.rows
  }
  const queryPage = deps.queryPage
    ? deps.queryPage
    : async (spec: QuerySpec, ctx: QueryContext, after: string | null, limit: number) =>
        deps.kb.queryPage(spec, { ...ctx, host }, after, limit)
  const pageImpl = async (after: string | null, limit: number): Promise<DerivedRowPage> => {
    if (sorted) {
      const rows = allSorted()
      const start = after === null ? 0 : Math.max(0, Number(after) || 0)
      const end = Math.min(rows.length, start + Math.max(1, limit))
      return { rows: rows.slice(start, end), next: end >= rows.length ? null : String(end), revision: revisionOf(deps.store) }
    }
    const spec = derivedQuerySpecOf(host, deps.kb.roots(), source, lens)
    if (!spec) return { rows: [], next: null, revision: revisionOf(deps.store) }
    const pageLimit = Math.max(1, limit)
    const out: ViewRecord[] = []
    let cursor = after
    for (let i = 0; i < 100_000; i++) {
      const remaining = pageLimit - out.length
      if (remaining <= 0) break
      const step = await queryPage(spec, { selfId: host.id, excludeIds: [host.id] }, cursor, remaining)
      if (step.hits.length > 0) {
        const rows = filteredRows(derivedRecordsFromHits(host, deps.kb, source, step.hits, lens), source, refKind)
        out.push(...rows)
      }
      cursor = step.next
      if (cursor === null || out.length >= pageLimit) break
    }
    return {
      rows: out.slice(0, pageLimit),
      next: cursor,
      revision: revisionOf(deps.store),
    }
  }
  return {
    order: sorted ? 'sorted' : 'document',
    async count(): Promise<RowCountState> {
      if (sorted) return { kind: 'exact', value: allSorted().length }
      // 逐页扫命中，不保留结果数组；每页只解析本页记录（用于 refs 的 kind 收窄）。
      let total = 0
      let after: string | null = null
      for (let i = 0; i < 100_000; i++) {
        const page = await pageImpl(after, 400)
        total += page.rows.length
        after = page.next
        if (after === null) break
      }
      return { kind: 'exact', value: total }
    },
    page: pageImpl,
    async children(): Promise<boolean> {
      return false
    },
    dispose(): void {
      cachedSorted = null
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
  const loadDeps: QueryLoadDeps = {
    client: deps.client,
    workset: deps.workset,
    store: deps.store,
    queryPage: deps.queryPage!,
  }
  const lens = req.lens ?? {}
  const refKind = req.refKind ?? 'all'
  const hasSort = (derivedSortOf(source, lens)?.length ?? 0) > 0
  const emitted = new Set<string>()
  const queued = new Set<string>()
  const rest: ViewRecord[] = []
  let candidateCursor: string | null = null
  let candidateDone = false
  const REST_CURSOR = '\u0000rest'
  let knownCount: number | null = null
  let allSorted: ViewRecord[] | null = null
  let cachedRevision = -1
  const syncRevision = (): void => {
    const revision = revisionOf(deps.store)
    if (revision === cachedRevision) return
    cachedRevision = revision
    knownCount = null
    allSorted = null
  }

  const context: QueryContext = { selfId: host.id, excludeIds: [host.id] }
  const spec = (): QuerySpec | null => lens.filter && usesRelationPath(lens.filter)
    ? derivedQuerySpecOf(host, deps.store.blocks, source, lens)
    : derivedBaseOf(host, deps.store.blocks, source, lens)

  const loadCandidatePageLimit = (limit: number): number =>
    Math.min(400, Math.max(40, Math.min(limit, 160)))

  async function loadAllForSort(): Promise<ViewRecord[]> {
    syncRevision()
    if (allSorted !== null) return allSorted
    const base = spec()
    if (!base) {
      allSorted = []
      return allSorted
    }
    const ids: string[] = []
    const hits: QueryHit[] = []
    let evaluated = true
    let after: string | null = null
    for (let i = 0; i < 10000; i++) {
      const step = await loadCandidatePage(loadDeps, base, context, host, after, false, 400)
      if (step.hits !== undefined) hits.push(...step.hits)
      else evaluated = false
      ids.push(...step.ids)
      after = step.next
      if (after === null) break
    }
    const records = evaluated
      ? derivedRecordsFromHits(host, deps.kb, source, hits, lens)
      : derivedRecordsForIds(host, deps.kb, source, ids, lens)
    const rows = filteredRows(records, source, refKind)
    allSorted = rows
    knownCount = allSorted.length
    return allSorted
  }

  async function page(after: string | null, limit: number): Promise<DerivedRowPage> {
    syncRevision()
    const base = spec()
    if (!base) return { rows: [], next: null, revision: revisionOf(deps.store) }

    if (hasSort) {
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
        const records = step.hits !== undefined
          ? derivedRecordsFromHits(host, deps.kb, source, step.hits, lens)
          : derivedRecordsForIds(host, deps.kb, source, step.ids, lens)
        const rows = filteredRows(records, source, refKind)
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
    order: hasSort ? 'sorted' : 'document',
    async count(): Promise<RowCountState> {
      syncRevision()
      if (knownCount !== null) return { kind: 'exact', value: knownCount }
      if (!spec()) return { kind: 'exact', value: 0 }
      // 关系表能精确回答的几栏：只读边表，不把全部来源块搬进工作集。
      // 镜头条件会改变集合 ⇒ 交给流到底后再报精确数。
      if (!lens.filter && !lens.where) {
        const rel = async (targets: readonly string[]) => {
          const r = await deps.client!.relations(targets)
          return r.status === 'ok' && r.value.ready ? r.value.rows : null
        }
        if (source === 'refs') {
          const rows = await rel([host.id])
          if (rows) {
            const ids = new Set<string>()
            for (const e of rows) {
              if (e.kind !== 'annotates' && isRefKind(e.kind) && e.to_id === host.id && e.from_id !== host.id) {
                if (refKind === 'all' || e.kind === refKind) ids.add(e.from_id)
              }
            }
            knownCount = ids.size
            return { kind: 'exact', value: knownCount }
          }
        }
        if (source === 'members') {
          const tagTargets = hasList(host, 'tag') ? [...descendantTagIds(host.id, deps.store.blocks)] : []
          const rows = await rel([host.id, ...tagTargets])
          if (rows) {
            const tagSet = new Set(tagTargets)
            const ids = new Set<string>()
            for (const e of rows) {
              if (e.from_id === host.id) continue
              if ((e.kind === 'tag' && tagSet.has(e.to_id)) || (e.kind === 'belongsTo' && e.to_id === host.id)) {
                ids.add(e.from_id)
              }
            }
            knownCount = ids.size
            return { kind: 'exact', value: knownCount }
          }
        }
        if (source === 'membersRefs') {
          const tagTargets = hasList(host, 'tag') ? [...descendantTagIds(host.id, deps.store.blocks)] : []
          const rows = await rel([host.id, ...tagTargets])
          if (rows) {
            const tagSet = new Set(tagTargets)
            const ids = new Set<string>()
            for (const e of rows) {
              if (e.from_id === host.id) continue
              if (e.kind !== 'annotates' && isRefKind(e.kind) && e.to_id === host.id) ids.add(e.from_id)
              else if ((e.kind === 'tag' && tagSet.has(e.to_id)) || (e.kind === 'belongsTo' && e.to_id === host.id)) {
                ids.add(e.from_id)
              }
            }
            knownCount = ids.size
            return { kind: 'exact', value: knownCount }
          }
        }
        if (source === 'same') {
          const tags = tagIdsOf(host)
          if (tags.length === 0) {
            knownCount = 0
            return { kind: 'exact', value: 0 }
          }
          const rows = await rel(tags)
          if (rows) {
            const tagSet = new Set(tags)
            const ids = new Set<string>()
            for (const e of rows) {
              if (e.kind === 'tag' && tagSet.has(e.to_id) && e.from_id !== host.id) ids.add(e.from_id)
            }
            knownCount = ids.size
            return { kind: 'exact', value: knownCount }
          }
        }
        if (source === 'usedBy' || source === 'created') {
          const ready = await rel([host.id])
          if (ready) {
            const base = spec()
            if (base) {
              const build = candidateBuildOf(base, host, deps.store.blocks, { selfId: host.id, excludeIds: [host.id] })
              if (planIsExact(build.plan, true)) {
                let after: string | null = null
                let total = 0
                for (let i = 0; i < 100_000; i++) {
                  const page = await deps.client!.candidates(build.plan, { after, limit: 400 })
                  if (page.status !== 'ok') throw new Error(`library/candidates: ${page.status === 'error' ? page.error : page.status}`)
                  total += page.value.ids.length
                  after = page.value.next
                  if (after === null) break
                }
                knownCount = total
                return { kind: 'exact', value: total }
              }
            }
          }
        }
      }
      const counted = deps.countFallback
        ? await deps.countFallback(host, source, lens)
        : ({ kind: 'pending' } as RowCountState)
      if (counted.kind === 'exact') knownCount = counted.value
      return counted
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
  const hasSort = (derivedSortOf('notes', lens)?.length ?? 0) > 0
  let sourceIds: { revision: number; value: string[] } | null = null
  let ready = true
  let knownCount: number | null = null
  let cachedSorted: { revision: number; rows: ViewRecord[] } | null = null
  let lastRevision = revisionOf(deps.store)
  const emitted = new Set<string>()
  const syncRevision = (): void => {
    const revision = revisionOf(deps.store)
    if (revision === lastRevision) return
    lastRevision = revision
    knownCount = null
    sourceIds = null
    cachedSorted = null
    emitted.clear()
  }
  let noteTargets: string[] = []
  const loadMissing = async (ids: readonly string[]): Promise<void> => {
    const loading = [...new Set(ids)].filter((id) => !deps.store.isLoaded(id))
    for (let i = 0; i < loading.length; i += 400) {
      const chunk = loading.slice(i, i + 400)
      const rows = await deps.client!.tree(chunk, false)
      if (rows.status !== 'ok') throw new Error(`library/tree: ${rows.status === 'error' ? rows.error : rows.status}`)
      deps.workset!.loadBlocks(rows.value, true)
      deps.workset!.markChildrenUnknown(chunk)
    }
  }
  const loadSources = async (): Promise<string[]> => {
    syncRevision()
    const revision = revisionOf(deps.store)
    if (sourceIds?.revision === revision) return sourceIds.value
    const r = await deps.client!.relations([host.id], true)
    if (r.status !== 'ok') throw new Error(`library/relations: ${r.status === 'error' ? r.error : r.status}`)
    ready = r.value.ready
    const notes = r.value.rows.filter((x) => x.kind === 'annotates' && x.from_id !== host.id)
    noteTargets = [...new Set(notes.map((x) => x.to_id))]
    const sources = new Set(notes.map((x) => x.from_id))
    // 刚写的备注可能还在提交，内存已出现的本段备注也应立即可见。
    walkForest([deps.kb.get(host.id) ?? host], (b) => {
      for (const e of deps.kb.relationsTo(b.id)) {
        if (e.kind === 'annotates' && e.from !== host.id) sources.add(e.from)
      }
    })
    const value = [...sources].filter((id) => !deps.store.isLoaded(id) || deps.kb.get(id) !== undefined)
    if (ready) sourceIds = { revision, value }
    return value
  }
  return {
    order: hasSort ? 'sorted' : 'document',
    async count(): Promise<RowCountState> {
      syncRevision()
      const ids = await loadSources()
      if (!ready) return { kind: 'pending' }
      if (lens.filter) {
        return knownCount === null ? { kind: 'pending' } : { kind: 'exact', value: knownCount }
      }
      return { kind: 'exact', value: ids.length }
    },
    async page(after, limit): Promise<DerivedRowPage> {
      syncRevision()
      const ids = await loadSources()
      if (hasSort) {
        const revision = revisionOf(deps.store)
        if (cachedSorted?.revision !== revision) {
          // 只补读真正被备注的目标及备注本身，未装载的其它正文不必搬进内存。
          await loadMissing([...noteTargets, ...ids])
          cachedSorted = { revision, rows: derivedRecordsForIds(host, deps.kb, 'notes', ids, lens) }
        }
        const all = cachedSorted.rows
        const start = after === null ? 0 : Math.max(0, Number(after) || 0)
        const end = Math.min(all.length, start + Math.max(1, limit))
        knownCount = all.length
        return {
          rows: all.slice(start, end),
          next: end >= all.length ? null : String(end),
          revision,
        }
      }
      if (after === null) emitted.clear()
      const start = after === null ? 0 : Math.max(0, Number(after) || 0)
      const end = Math.min(ids.length, start + Math.max(1, limit))
      const chunk = ids.slice(start, end)
      await loadMissing(chunk)
      const rows = derivedRecordsForIds(host, deps.kb, 'notes', chunk, lens)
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
  if (deps.kernel === true && deps.queryPage === undefined) {
    throw new Error('derived row stream requires queryPage when kernel is active')
  }
  if (!deps.store.partial || !deps.client || !deps.workset) {
    return memoryStream(deps, host, source, req)
  }
  if (source === 'notes') return notesStream(deps, host, req)
  if (deps.queryPage === undefined) {
    throw new Error('derived row stream requires queryPage for workset candidate stream')
  }
  return candidateStream(deps, host, source, req)
}

