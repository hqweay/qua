/**
 * **查询分页的唯一执行引擎**：候选页 → 批量判定 → 文档序/有序合并游标。
 *
 * 内核（SQL 候选流）与内存后端共用这一份：
 *   · 无排序：沿候选页推进，命中凑够本页或候选预算耗尽就停；
 *   · 有排序：逐页判定并排序为有序 run，扫完后用最小堆合并；`limit` 有限时直接维护
 *     容量为 limit 的 top-K，不把全部命中留在内存里；
 *   · 游标失效/缺失一律显式报错（`QueryCursorError`），不静默重扫或回退整集。
 */
import { queryLimitOf, type QueryHit, type QuerySpec } from './query.ts'

export interface CandidatePage {
  ids: readonly string[]
  /** 与 `ids` 一一对应的候选游标（内核是 BlockIndex.path，内存后端是块 id） */
  cursors: readonly string[]
  next: string | null
}

/** 候选源契约：按文档序分页且页间互不重复（候选计划负责去重；引擎不再维护 O(候选数) 的 seen 集） */
export interface CandidateSource {
  read(after: string | null, limit: number): CandidatePage
}

/** 分页引擎需要的会话窄口（`QuerySession` 满足它；不依赖 index-port 免得循环 import） */
export interface QueryStreamSession {
  matchIds(ids: Iterable<string>): QueryHit[]
  /** 只判命中、不排序/不截断（排序扫描按 run 收集） */
  matchIdsRaw(ids: Iterable<string>): QueryHit[]
  sortHits(hits: readonly QueryHit[]): QueryHit[]
  compareHits(a: QueryHit, b: QueryHit): number
}

export interface QueryPageResult {
  hits: QueryHit[]
  next: string | null
}

/** 游标无法解析、过期（模型/查询已变化）或与当前扫描阶段不符 */
export class QueryCursorError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'QueryCursorError'
  }
}

export const QUERY_PAGE_READ_BUDGET = 2
export const QUERY_CANDIDATE_PAGE = 400
const QUERY_SCAN_HARD_LIMIT = 1_000_000
const QUERY_SCAN_LIMIT = 8
const STREAM_CURSOR_PREFIX = 'p:'
const SORTED_CURSOR_PREFIX = 's:'

function encodeStreamCursor(path: string, consumed: number): string {
  return `${STREAM_CURSOR_PREFIX}${consumed}:${path}`
}

function decodeStreamCursor(cursor: string): { path: string | null; consumed: number } | null {
  if (!cursor.startsWith(STREAM_CURSOR_PREFIX)) return null
  const body = cursor.slice(STREAM_CURSOR_PREFIX.length)
  const at = body.indexOf(':')
  if (at <= 0) return null
  const consumed = Number(body.slice(0, at))
  const path = body.slice(at + 1)
  if (!Number.isSafeInteger(consumed) || consumed < 0 || path === '') return null
  return { path, consumed }
}

function encodeSortedScan(token: string, path: string): string {
  return `${SORTED_CURSOR_PREFIX}${token}:scan:${path}`
}

function encodeSortedPage(token: string, offset: number): string {
  return `${SORTED_CURSOR_PREFIX}${token}:page:${offset}`
}

function decodeSortedCursor(
  cursor: string,
): { token: string; mode: 'scan'; path: string } | { token: string; mode: 'page'; offset: number } | null {
  if (!cursor.startsWith(SORTED_CURSOR_PREFIX)) return null
  const body = cursor.slice(SORTED_CURSOR_PREFIX.length)
  const at = body.indexOf(':')
  if (at <= 0) return null
  const token = body.slice(0, at)
  const rest = body.slice(at + 1)
  if (rest.startsWith('scan:')) {
    const path = rest.slice('scan:'.length)
    return path === '' ? null : { token, mode: 'scan', path }
  }
  if (rest.startsWith('page:')) {
    const offset = Number(rest.slice('page:'.length))
    if (!Number.isSafeInteger(offset) || offset < 0) return null
    return { token, mode: 'page', offset }
  }
  return null
}

function pushMinHeap<T>(heap: T[], item: T, compare: (a: T, b: T) => number): void {
  let i = heap.length
  heap.push(item)
  while (i > 0) {
    const parent = (i - 1) >> 1
    if (compare(heap[i]!, heap[parent]!) >= 0) break
    const tmp = heap[i]!
    heap[i] = heap[parent]!
    heap[parent] = tmp
    i = parent
  }
}

function popMinHeap<T>(heap: T[], compare: (a: T, b: T) => number): T | undefined {
  if (heap.length === 0) return undefined
  const first = heap[0]!
  const last = heap.pop()!
  if (heap.length === 0) return first
  heap[0] = last
  let i = 0
  for (;;) {
    const left = i * 2 + 1
    if (left >= heap.length) break
    const right = left + 1
    let smallest = left
    if (right < heap.length && compare(heap[right]!, heap[left]!) < 0) smallest = right
    if (compare(heap[smallest]!, heap[i]!) >= 0) break
    const tmp = heap[i]!
    heap[i] = heap[smallest]!
    heap[smallest] = tmp
    i = smallest
  }
  return first
}

interface SortedMergeEntry {
  hit: QueryHit
  run: number
  index: number
}

interface SortedScanState {
  scopeKey: string
  cursor: string | null
  runs: QueryHit[][]
  /** 有限 limit 的 top-K 最大堆（堆顶是最差的一条；根序与 `compareHits` 相反） */
  top: QueryHit[] | null
  /** 扫描完成后有限 limit 的已排序结果 */
  ordered: QueryHit[] | null
  done: boolean
  merge: { heap: SortedMergeEntry[]; offset: number } | null
}

export interface QueryPaginatorOptions {
  readBudget?: number
  candidatePage?: number
  hardLimit?: number
  maxScans?: number
}

export interface QueryPaginatorStats {
  candidatePagesRead: number
  candidatesRead: number
  fullScans: number
  pageCalls: number
  scanStarts: number
}

export class QueryPaginator {
  private readonly scans = new Map<string, SortedScanState>()
  private scanSeq = 0
  private readonly readBudget: number
  private readonly candidatePage: number
  private readonly hardLimit: number
  private readonly maxScans: number
  readonly stats: QueryPaginatorStats = {
    candidatePagesRead: 0,
    candidatesRead: 0,
    fullScans: 0,
    pageCalls: 0,
    scanStarts: 0,
  }

  constructor(opts: QueryPaginatorOptions = {}) {
    this.readBudget = opts.readBudget ?? QUERY_PAGE_READ_BUDGET
    this.candidatePage = opts.candidatePage ?? QUERY_CANDIDATE_PAGE
    this.hardLimit = opts.hardLimit ?? QUERY_SCAN_HARD_LIMIT
    this.maxScans = opts.maxScans ?? QUERY_SCAN_LIMIT
  }

  /** 丢弃所有未完成扫描（模型/索引换了一代时调用）；旧游标之后会被显式拒绝 */
  clear(): void {
    this.scans.clear()
  }

  /** 当前持有扫描状态数（验证终页释放/生命周期） */
  activeScans(): number {
    return this.scans.size
  }

  private touchScan(token: string, state: SortedScanState): void {
    this.scans.delete(token)
    this.scans.set(token, state)
    while (this.scans.size > this.maxScans) {
      const oldest = this.scans.keys().next().value
      if (oldest === undefined) break
      this.scans.delete(oldest)
    }
  }

  private readPage(source: CandidateSource, after: string | null, limit: number): CandidatePage {
    const page = source.read(after, limit)
    this.stats.candidatePagesRead += 1
    this.stats.candidatesRead += page.ids.length
    if (page.ids.length !== page.cursors.length) throw new Error('candidate page ids/cursors mismatch')
    return page
  }

  /** 完整命中集（无分页的 `query` 接口）：有界扫完候选流后一次批量判定 */
  drain(session: QueryStreamSession, source: CandidateSource): QueryHit[] {
    const ids = new Set<string>()
    let after: string | null = null
    for (let i = 0; i < this.hardLimit; i++) {
      const page = this.readPage(source, after, this.candidatePage)
      for (const id of page.ids) ids.add(id)
      if (page.next === null) {
        this.stats.fullScans += 1
        return session.matchIds(ids)
      }
      if (page.next === after) throw new Error('query candidates stalled')
      after = page.next
      if (i === this.hardLimit - 1) throw new Error('query candidate scan exceeded safety limit')
    }
    throw new Error('query candidate scan exceeded safety limit')
  }

  /** 一页查询：按 spec 是否有 sort 选择文档序号流或有序 run 合并 */
  page(
    session: QueryStreamSession,
    source: CandidateSource,
    spec: QuerySpec,
    after: string | null,
    limit: number,
    scopeKey: string,
  ): QueryPageResult {
    this.stats.pageCalls += 1
    if (spec.sort && spec.sort.length > 0) {
      return this.sortedPage(session, source, spec, after, limit, scopeKey)
    }
    return this.streamPage(session, source, spec, after, limit)
  }

  private streamPage(
    session: QueryStreamSession,
    source: CandidateSource,
    spec: QuerySpec,
    after: string | null,
    limit: number,
  ): QueryPageResult {
    const decoded = after === null ? { path: null, consumed: 0 } : decodeStreamCursor(after)
    if (decoded === null) throw new QueryCursorError('invalid query stream cursor')
    const cap = queryLimitOf(spec.limit)
    if (decoded.consumed >= cap) return { hits: [], next: null }
    const want = Math.min(Math.max(1, limit), cap === Infinity ? Infinity : cap - decoded.consumed)
    if (want <= 0) return { hits: [], next: null }

    let cursor = decoded.path
    let consumed = decoded.consumed
    const out: QueryHit[] = []
    for (let i = 0; i < this.readBudget; i++) {
      const page = this.readPage(source, cursor, this.candidatePage)
      if (page.ids.length === 0) {
        if (page.next === null) return { hits: out, next: null }
        if (page.next === cursor) throw new Error('query candidates stalled')
        cursor = page.next
        continue
      }
      const hits = session.matchIds(page.ids)
      const room = want - out.length
      if (room <= 0) break
      if (hits.length <= room) {
        out.push(...hits)
        consumed += hits.length
        if (page.next === null) return { hits: out, next: null }
        if (page.next === cursor) throw new Error('query candidates stalled')
        cursor = page.next
        if (out.length >= want) break
        continue
      }
      const take = hits.slice(0, room)
      out.push(...take)
      consumed += take.length
      if (consumed >= cap) return { hits: out, next: null }
      const lastId = take[take.length - 1]!.blockId
      const at = page.ids.indexOf(lastId)
      const nextCursor = at >= 0 ? page.cursors[at] : ''
      if (!nextCursor) throw new Error('query cursor path unavailable')
      return { hits: out, next: encodeStreamCursor(nextCursor, consumed) }
    }
    if (consumed >= cap || cursor === null) return { hits: out, next: null }
    return { hits: out, next: encodeStreamCursor(cursor, consumed) }
  }

  private sortedPage(
    session: QueryStreamSession,
    source: CandidateSource,
    spec: QuerySpec,
    after: string | null,
    limit: number,
    scopeKey: string,
  ): QueryPageResult {
    const cap = queryLimitOf(spec.limit)
    let token: string
    let mode: 'start' | 'scan' | 'page' = 'start'
    let scanPath: string | null = null
    let pageOffset = 0
    let state: SortedScanState
    if (after === null) {
      token = `q${++this.scanSeq}`
      this.stats.scanStarts += 1
      state = {
        scopeKey,
        cursor: null,
        runs: [],
        top: Number.isFinite(cap) ? [] : null,
        ordered: null,
        done: false,
        merge: null,
      }
      this.touchScan(token, state)
    } else {
      const decoded = decodeSortedCursor(after)
      if (decoded === null) throw new QueryCursorError('invalid sorted query cursor')
      token = decoded.token
      if (decoded.mode === 'scan') {
        mode = 'scan'
        scanPath = decoded.path
      } else {
        mode = 'page'
        pageOffset = decoded.offset
      }
      const found = this.scans.get(token)
      if (found === undefined || found.scopeKey !== scopeKey) {
        throw new QueryCursorError('stale sorted query cursor')
      }
      state = found
      if (mode === 'scan') {
        if (state.done || state.cursor !== scanPath) throw new QueryCursorError('stale sorted scan cursor')
      } else if (!state.done) {
        throw new QueryCursorError('sorted query page cursor requested before scan completed')
      }
      this.touchScan(token, state)
    }
    if (cap === 0) {
      this.scans.delete(token)
      return { hits: [], next: null }
    }

    if (!state.done) {
      for (let i = 0; i < this.readBudget; i++) {
        const page = this.readPage(source, state.cursor, this.candidatePage)
        if (page.ids.length > 0) {
          const hits = session.matchIdsRaw(page.ids)
          if (hits.length > 0) {
            if (state.top !== null) {
              retainTop(state.top, hits, session, cap)
            } else {
              state.runs.push(session.sortHits(hits))
            }
          }
        }
        if (page.next === null) {
          state.done = true
          state.cursor = null
          if (state.top !== null) {
            state.ordered = session.sortHits(state.top)
            state.top = null
          }
          break
        }
        if (page.next === state.cursor) throw new Error('query candidates stalled')
        state.cursor = page.next
      }
      if (!state.done) {
        if (state.cursor === null) throw new Error('query candidates stalled')
        this.touchScan(token, state)
        return { hits: [], next: encodeSortedScan(token, state.cursor) }
      }
    }

    if (state.ordered !== null) {
      const target = mode === 'page' ? Math.max(0, pageOffset) : 0
      const rows = state.ordered
      const end = Math.min(rows.length, target + Math.max(1, limit), Number.isFinite(cap) ? cap : rows.length)
      const hits = rows.slice(target, end)
      if (end < rows.length) {
        this.touchScan(token, state)
        return { hits, next: encodeSortedPage(token, end) }
      }
      this.scans.delete(token)
      return { hits, next: null }
    }

    const compareEntry = (a: SortedMergeEntry, b: SortedMergeEntry): number => {
      const bySort = session.compareHits(a.hit, b.hit)
      if (bySort !== 0) return bySort
      if (a.run !== b.run) return a.run - b.run
      return a.index - b.index
    }
    const buildHeap = (): SortedMergeEntry[] => {
      const heap: SortedMergeEntry[] = []
      for (let run = 0; run < state.runs.length; run++) {
        const rows = state.runs[run]!
        if (rows.length === 0) continue
        pushMinHeap(heap, { hit: rows[0]!, run, index: 0 }, compareEntry)
      }
      return heap
    }
    const targetOffset = mode === 'page' ? Math.max(0, pageOffset) : 0
    let merge = state.merge
    if (merge === null || targetOffset < merge.offset) {
      merge = { heap: buildHeap(), offset: 0 }
      state.merge = merge
    }
    while (merge.offset < targetOffset) {
      const entry = popMinHeap(merge.heap, compareEntry)
      if (entry === undefined) break
      const nextIndex = entry.index + 1
      const rows = state.runs[entry.run]!
      if (nextIndex < rows.length) {
        pushMinHeap(merge.heap, { hit: rows[nextIndex]!, run: entry.run, index: nextIndex }, compareEntry)
      }
      merge.offset += 1
    }

    const want = Math.min(Math.max(1, limit), cap === Infinity ? Infinity : cap - merge.offset)
    const hits: QueryHit[] = []
    while (hits.length < want && merge.heap.length > 0) {
      const entry = popMinHeap(merge.heap, compareEntry)
      if (entry === undefined) break
      hits.push(entry.hit)
      const nextIndex = entry.index + 1
      const rows = state.runs[entry.run]!
      if (nextIndex < rows.length) {
        pushMinHeap(merge.heap, { hit: rows[nextIndex]!, run: entry.run, index: nextIndex }, compareEntry)
      }
      merge.offset += 1
    }
    if (merge.heap.length > 0 && merge.offset < cap) {
      this.touchScan(token, state)
      return { hits, next: encodeSortedPage(token, merge.offset) }
    }
    this.scans.delete(token)
    return { hits, next: null }
  }
}

/** 有限 limit 的 top-K：堆里只留最前的 cap 条，堆顶是最差的一条 */
function retainTop(top: QueryHit[], hits: readonly QueryHit[], session: QueryStreamSession, cap: number): void {
  const worstFirst = (a: QueryHit, b: QueryHit): number => session.compareHits(b, a)
  for (const hit of hits) {
    if (top.length < cap) {
      pushMinHeap(top, hit, worstFirst)
      continue
    }
    if (session.compareHits(hit, top[0]!) >= 0) continue
    popMinHeap(top, worstFirst)
    pushMinHeap(top, hit, worstFirst)
  }
}
