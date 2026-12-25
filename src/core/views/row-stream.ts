/**
 * **按页行流与窗口**：界面不直接持有完整结果，只持有一份已装载前缀。
 *
 * `PagedRowStream<T>` 是数据层契约：一页行 + 下一页游标 + 版本；
 * `RowWindow<T>` 是纯状态机：追加页、保存游标、丢弃过期回答、按锚点刷新。
 * 派生栏用 `DerivedRowWindow`（多一份精确总数与子级补装），查询栏用同一份
 * `RowWindow` 管候选页；两边不再各写一套游标/加载/失败状态。
 */
import type { ViewRecord } from './records.ts'

/** 总数只有两种合法状态：已经算准，或明确还在等；不许把候选超集或半截计数当总数。 */
export type RowCountState = { kind: 'exact'; value: number } | { kind: 'pending' }

export interface RowPage<T> {
  /** 本页行（按流顺序；不含下一页）。 */
  rows: readonly T[]
  /** 下一页游标；`null` ＝ 已经到底。 */
  next: string | null
  /** 这一页回答所依据的模型/存储版本；窗口用它判断外层是否要刷新。 */
  revision: number
}

/** 任何可被窗口消费的网页流：派生记录与查询候选共用这一个形状。 */
export interface PagedRowStream<T> {
  page(after: string | null, limit: number): Promise<RowPage<T>>
  dispose(): void
}

export interface DerivedRowPage extends RowPage<ViewRecord> {
  /** 本页顶层记录（按流顺序；不含下一页）。 */
  rows: readonly ViewRecord[]
}

/**
 * 派生结果的行流。一个实例绑定一个（宿主、来源、镜头、kind 过滤、看法）组合；
 * 配置或宿主变了就换实例，不修改旧流的语义。
 */
export interface DerivedRowStream extends PagedRowStream<ViewRecord> {
  /** 文档序可以按游标早停；排序镜头是集合级操作，由后端一次性给出稳定顺序。 */
  readonly order: 'document' | 'sorted'
  /** 计数与取页必须来自同一套 predicate；算不准时诚实返回 `pending`。 */
  count(): Promise<RowCountState>
  /** 按需补一批行的直接子级；返回是否真的装入了新数据。 */
  children(ids: readonly string[]): Promise<boolean>
}

export interface RowWindowSnapshot<T> {
  readonly rows: readonly T[]
  readonly next: string | null
  readonly complete: boolean
  readonly loadedOnce: boolean
  readonly loading: boolean
  readonly failed: boolean
  readonly error: string | null
  readonly revision: number
}

export interface DerivedRowWindowSnapshot extends RowWindowSnapshot<ViewRecord> {
  readonly count: RowCountState
}

/** 一页的默认行数：先盖住视口，再按滚动补；不要一次把整个结果集搬进来。 */
export const DERIVED_PAGE_SIZE = 80

/** 行流回答所依据的存储版本：只有模型事实变了才让已装前缀过期；读页/补子级是装载不是写。 */
export function rowStreamRevision(store: { revision: number }): number {
  return store.revision
}

export interface RowWindowOptions<T> {
  pageSize?: number
  /** 行身份：同 id 的后续页只收一次；刷新时用它找锚点。缺省按 string 行直接当 id。 */
  keyOf?: (row: T) => string
}

/**
 * 已装载前缀的状态机（泛型）：派生栏与查询栏共用同一份游标、加载、失败与刷新语义。
 */
export class RowWindow<T> {
  protected rows: T[] = []
  protected byKey = new Set<string>()
  protected nextCursor: string | null = null
  protected complete = false
  protected loadedOnce = false
  protected loading = false
  protected failed = false
  protected lastError: string | null = null
  protected revision = 0
  protected generation = 0
  protected disposed = false
  private readonly listeners = new Set<() => void>()

  stream: PagedRowStream<T>
  readonly pageSize: number
  protected readonly keyOf: (row: T) => string

  constructor(stream: PagedRowStream<T>, opts: RowWindowOptions<T> = {}) {
    this.stream = stream
    this.pageSize = opts.pageSize ?? DERIVED_PAGE_SIZE
    this.keyOf = opts.keyOf ?? ((row) => String(row))
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  protected emit(): void {
    for (const listener of this.listeners) listener()
  }

  snapshot(): RowWindowSnapshot<T> {
    return {
      rows: this.rows,
      next: this.nextCursor,
      complete: this.complete,
      loadedOnce: this.loadedOnce,
      loading: this.loading,
      failed: this.failed,
      error: this.lastError,
      revision: this.revision,
    }
  }

  /** 首次打开：只取第一页；是否还要下一屏由 viewport / 滚动触发。 */
  async open(): Promise<RowWindowSnapshot<T>> {
    if (this.disposed || this.loadedOnce || this.loading) return this.snapshot()
    await this.fetchPage(null)
    return this.snapshot()
  }

  /** 滚动接近尾部时追加下一页；没有下一页或已有请求时不重复请求。 */
  async more(): Promise<RowWindowSnapshot<T>> {
    if (this.disposed || this.loading || this.nextCursor === null) return this.snapshot()
    await this.fetchPage(this.nextCursor)
    return this.snapshot()
  }

  /**
   * 刷新：没有锚点时从第一页重来；有锚点且仍在已装载前缀里时，保留旧行直到新前缀
   * 重新装到锚点（再续一页），避免深度滚动后一次编辑/同步把位置打回顶部。
   */
  async refresh(anchorKey?: string | null): Promise<RowWindowSnapshot<T>> {
    if (this.disposed) return this.snapshot()
    if (this.loadedOnce && anchorKey && this.byKey.has(anchorKey)) {
      await this.refill((_n, seen) => seen.has(anchorKey), true)
      return this.snapshot()
    }
    await this.resetAndFetch()
    return this.snapshot()
  }

  /**
   * 换排序、换条件：换掉数据来源，窗口与屏上的旧行都留着，等新的一批装到同样多再一次换过去。
   * 丢掉窗口从第一页重来的话，列表会先塌到一页高、再一页页长回来。
   */
  async swap(stream: PagedRowStream<T>): Promise<RowWindowSnapshot<T>> {
    const old = this.stream
    this.stream = stream
    old.dispose()
    if (this.disposed) return this.snapshot()
    const want = this.rows.length
    if (this.loadedOnce && want > 0) await this.refill((n) => n >= want, false)
    else await this.resetAndFetch()
    return this.snapshot()
  }

  /** 强制从第一页重来（查询刷新/条件变化用；不保留旧前缀）。 */
  async reset(): Promise<RowWindowSnapshot<T>> {
    await this.resetAndFetch()
    return this.snapshot()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.generation++
    this.stream.dispose()
  }

  protected async resetAndFetch(): Promise<void> {
    if (this.disposed) return
    this.generation++
    this.rows = []
    this.byKey = new Set()
    this.nextCursor = null
    this.complete = false
    this.loadedOnce = false
    this.loading = false
    this.failed = false
    this.lastError = null
    this.revision = 0
    await this.fetchPage(null, false)
  }

  /** 从头装到 `enough` 为止，装好之前旧行不动；`tail` ＝ 够了之后再续一页 */
  protected async refill(enough: (count: number, seen: ReadonlySet<string>) => boolean, tail: boolean): Promise<void> {
    const gen = ++this.generation
    this.loading = true
    this.failed = false
    this.lastError = null
    try {
      const collected: T[] = []
      const seen = new Set<string>()
      let next: string | null = null
      let revision = this.revision
      let found = false
      let after: string | null = null
      for (let pages = 0; pages < 100_000; pages++) {
        const page = await this.stream.page(after, this.pageSize)
        if (this.disposed || gen !== this.generation) return
        for (const row of page.rows) {
          const key = this.keyOf(row)
          if (seen.has(key)) continue
          seen.add(key)
          collected.push(row)
        }
        found = enough(collected.length, seen)
        next = page.next
        revision = page.revision
        if (found || next === null) break
        after = next
      }
      if (tail && found && next !== null) {
        const more = await this.stream.page(next, this.pageSize)
        if (this.disposed || gen !== this.generation) return
        for (const row of more.rows) {
          const key = this.keyOf(row)
          if (seen.has(key)) continue
          seen.add(key)
          collected.push(row)
        }
        next = more.next
        revision = more.revision
      }
      this.rows = collected
      this.byKey = seen
      this.nextCursor = next
      this.complete = next === null
      this.loadedOnce = true
      this.failed = false
      this.lastError = null
      this.revision = revision
      if (this.complete) await this.afterPage({ rows: collected, next, revision })
      this.emit()
    } catch (e) {
      if (gen === this.generation) {
        this.failed = true
        this.lastError = e instanceof Error ? e.message : String(e)
        this.emit()
      }
    } finally {
      if (gen === this.generation) this.loading = false
    }
  }

  protected async fetchPage(after: string | null, emitStart = false): Promise<void> {
    if (this.disposed) return
    const gen = this.generation
    this.loading = true
    if (emitStart) this.emit()
    try {
      const page = await this.stream.page(after, this.pageSize)
      if (this.disposed || gen !== this.generation) return
      for (const row of page.rows) {
        const key = this.keyOf(row)
        if (this.byKey.has(key)) continue
        this.byKey.add(key)
        this.rows.push(row)
      }
      this.nextCursor = page.next
      this.complete = page.next === null
      this.loadedOnce = true
      this.failed = false
      this.lastError = null
      this.revision = page.revision
      this.emit()
      await this.afterPage(page)
    } catch (e) {
      if (gen === this.generation) {
        this.failed = true
        this.lastError = e instanceof Error ? e.message : String(e)
        this.emit()
      }
    } finally {
      if (gen === this.generation) this.loading = false
    }
  }

  /** 子类在一页落定后补自己的事（例如派生窗口到齐后刷新总数）。 */
  protected async afterPage(_page: RowPage<T>): Promise<void> {}
}

/**
 * 派生栏窗口：行是 `ViewRecord`，另带精确/待定总数与按需子级装载。
 */
export class DerivedRowWindow extends RowWindow<ViewRecord> {
  declare stream: DerivedRowStream
  private countState: RowCountState = { kind: 'pending' }
  private countInFlight: Promise<RowCountState> | null = null

  constructor(stream: DerivedRowStream, pageSize: number = DERIVED_PAGE_SIZE) {
    super(stream, { pageSize, keyOf: (row) => row.block.id })
  }

  override snapshot(): DerivedRowWindowSnapshot {
    return { ...super.snapshot(), count: this.countState }
  }

  override async refresh(anchorKey?: string | null): Promise<DerivedRowWindowSnapshot> {
    await super.refresh(anchorKey)
    if (!this.disposed && this.countState.kind === 'pending') void this.fetchCount()
    return this.snapshot()
  }

  /** 取总数；与取页分开，使首屏行可以先生成而不伪造条数。 */
  async fetchCount(): Promise<RowCountState> {
    if (this.disposed) return this.countState
    if (this.countInFlight) return this.countInFlight
    const gen = this.generation
    const run = (async (): Promise<RowCountState> => {
      try {
        const next = await this.stream.count()
        if (!this.disposed && gen === this.generation) {
          this.countState = next
          this.emit()
        }
      } catch {
        // 取数失败保持待定；页面仍可继续用已装载行，下一次通知再重试。
      }
      return this.countState
    })()
    this.countInFlight = run
    try {
      return await run
    } finally {
      if (this.countInFlight === run) this.countInFlight = null
    }
  }

  /** 为展开/默认摊开的行补一层子级；是否重画由调用方按返回值决定。 */
  async children(ids: readonly string[]): Promise<boolean> {
    if (this.disposed || ids.length === 0) return false
    try {
      return await this.stream.children(ids)
    } catch {
      return false
    }
  }

  protected override async resetAndFetch(): Promise<void> {
    this.countState = { kind: 'pending' }
    this.countInFlight = null
    await super.resetAndFetch()
  }

  protected override async refill(enough: (count: number, seen: ReadonlySet<string>) => boolean, tail: boolean): Promise<void> {
    this.countState = { kind: 'pending' }
    this.countInFlight = null
    await super.refill(enough, tail)
  }

  protected override async afterPage(page: RowPage<ViewRecord>): Promise<void> {
    if (page.next !== null) return
    this.refreshCountAfterComplete()
  }

  private async refreshCountAfterComplete(): Promise<void> {
    if (this.countInFlight) await this.countInFlight
    if (this.disposed || this.countState.kind === 'exact') return
    await this.fetchCount()
  }
}
