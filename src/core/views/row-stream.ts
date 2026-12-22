/**
 * **派生结果的行流与窗口**：界面不直接持有「全部 ViewRecord」，只持有一份已装载前缀。
 *
 * `DerivedRowStream` 是数据层契约：同一个 `RowPlan` 负责计数与取页；内存后端和部分装载
 * 后端都只实现这份契约。`DerivedRowWindow` 是纯状态机：追加页、保存游标、丢弃过期回答、
 * 维护总数三态；不依赖 DOM，也不拥有第二份查询语义。
 */
import type { ViewRecord } from './records.ts'

/** 总数只有两种合法状态：已经算准，或明确还在等；不许把候选超集或半截计数当总数。 */
export type RowCountState = { kind: 'exact'; value: number } | { kind: 'pending' }

export interface DerivedRowPage {
  /** 本页顶层记录（按流顺序；不含下一页）。 */
  rows: readonly ViewRecord[]
  /** 下一页游标；`null` ＝ 已经到底。 */
  next: string | null
  /** 这一页回答所依据的工作集/存储版本；窗口用它丢弃旧回答。 */
  revision: number
}

/**
 * 可消费的派生行流。一个实例绑定一个（宿主、来源、镜头、kind 过滤、看法）组合；
 * 配置或宿主变了就换实例，不修改旧流的语义。
 */
export interface DerivedRowStream {
  /** 文档序可以按游标早停；排序镜头是集合级操作，由后端一次性给出稳定顺序。 */
  readonly order: 'document' | 'sorted'
  /** 计数与取页必须来自同一套 predicate；算不准时诚实返回 `pending`。 */
  count(): Promise<RowCountState>
  /** 取一页；`after` 是上一页返回的 `next`（首次为 `null`）。 */
  page(after: string | null, limit: number): Promise<DerivedRowPage>
  /** 按需补一批行的直接子级；返回是否真的装入了新数据。 */
  children(ids: readonly string[]): Promise<boolean>
  dispose(): void
}

export interface RowWindowSnapshot {
  readonly rows: readonly ViewRecord[]
  readonly next: string | null
  readonly complete: boolean
  readonly loadedOnce: boolean
  readonly loading: boolean
  readonly failed: boolean
  readonly count: RowCountState
  readonly revision: number
}

/** 一页的默认行数：先盖住视口，再按滚动补；不要一次把整个结果集搬进来。 */
export const DERIVED_PAGE_SIZE = 80

/** 行流回答所依据的存储版本：只有模型事实变了才让已装前缀过期；读页/补子级是装载不是写。 */
export function rowStreamRevision(store: { revision: number }): number {
  return store.revision
}

/**
 * 已装载前缀的状态机。
 *
 * 为什么不把 `rows` 放在 MountArea / ViewHost 各自维护：派生栏的大纲、表格、卡片和浮层
 * 都要同一份「已装到哪、下一页是谁、总数准不准」，各存一份就会在切看法或滚动后分叉。
 */
export class DerivedRowWindow {
  private rows: ViewRecord[] = []
  private byId = new Set<string>()
  private nextCursor: string | null = null
  private complete = false
  private loadedOnce = false
  private loading = false
  private failed = false
  private countState: RowCountState = { kind: 'pending' }
  private revision = 0
  private generation = 0
  private disposed = false
  private countInFlight: Promise<RowCountState> | null = null
  private readonly listeners = new Set<() => void>()

  readonly stream: DerivedRowStream
  readonly pageSize: number

  constructor(stream: DerivedRowStream, pageSize: number = DERIVED_PAGE_SIZE) {
    this.stream = stream
    this.pageSize = pageSize
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }

  snapshot(): RowWindowSnapshot {
    return {
      rows: this.rows,
      next: this.nextCursor,
      complete: this.complete,
      loadedOnce: this.loadedOnce,
      loading: this.loading,
      failed: this.failed,
      count: this.countState,
      revision: this.revision,
    }
  }

  /** 首次打开：只取第一页；是否还要下一屏由 viewport / 滚动触发。 */
  async open(): Promise<RowWindowSnapshot> {
    if (this.disposed || this.loadedOnce || this.loading) return this.snapshot()
    await this.fetchPage(null)
    return this.snapshot()
  }

  /** 滚动接近尾部时追加下一页；没有下一页或已有请求时不重复请求。 */
  async more(): Promise<RowWindowSnapshot> {
    if (this.disposed || this.loading || this.nextCursor === null) return this.snapshot()
    await this.fetchPage(this.nextCursor)
    return this.snapshot()
  }

  /**
   * 刷新（工作集/存储版本变化或换内容）：保留窗口对象身份，清空已装载前缀后从第一页重来。
   * 过期回答由 generation 丢弃，避免旧页在重置后接回新窗口。
   */
  async refresh(): Promise<RowWindowSnapshot> {
    if (this.disposed) return this.snapshot()
    this.generation++
    this.rows = []
    this.byId = new Set()
    this.nextCursor = null
    this.complete = false
    this.loadedOnce = false
    this.loading = false
    this.failed = false
    this.countState = { kind: 'pending' }
    this.countInFlight = null
    this.revision = 0
    this.emit()
    await this.fetchPage(null)
    return this.snapshot()
  }

  /** 取总数；与取页分开，使首屏行可以先生成而不伪造条数。 */
  async fetchCount(): Promise<RowCountState> {
    if (this.disposed) return this.countState
    if (this.countInFlight) return this.countInFlight
    const gen = this.generation
    const run = (async (): Promise<RowCountState> => {
      const next = await this.stream.count()
      if (!this.disposed && gen === this.generation) {
        this.countState = next
        this.emit()
      }
      return this.countState
    })()
    this.countInFlight = run
    try {
      return await run
    } catch {
      return this.countState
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

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.generation++
    this.stream.dispose()
  }

  private async refreshCountAfterComplete(): Promise<void> {
    if (this.countInFlight) await this.countInFlight
    if (this.disposed || this.countState.kind === 'exact') return
    await this.fetchCount()
  }

  private async fetchPage(after: string | null): Promise<void> {
    if (this.disposed) return
    const gen = this.generation
    this.loading = true
    try {
      const page = await this.stream.page(after, this.pageSize)
      if (this.disposed || gen !== this.generation) return
      for (const row of page.rows) {
        if (this.byId.has(row.block.id)) continue
        this.byId.add(row.block.id)
        this.rows.push(row)
      }
      this.nextCursor = page.next
      this.complete = page.next === null
      this.loadedOnce = true
      this.failed = false
      this.revision = page.revision
      this.emit()
      if (this.complete) void this.refreshCountAfterComplete()
    } catch {
      if (gen === this.generation) {
        this.failed = true
        this.emit()
      }
    } finally {
      if (gen === this.generation) this.loading = false
    }
  }
}
