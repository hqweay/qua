/**
 * 搜索的**运行时门面**：查询走 FTS 还是扫描、索引什么时候重建，都在这一处回答。
 *
 * 三条口径：
 *   · **只有 `ready` 才相信索引**；其余状态一律扫描（用户不该因为「索引还没建完」就搜不到）；
 *   · **重建失败不连累正文**：索引是派生数据，状态留在 pending，下一次打开可以重来；
 *   · **重建期间的编辑被跳过**：不标 ready，宁可再建一轮，也不让索引缺一块却看起来正常。
 */
import type { Block } from '../../core/model/model.ts'
import { walkForest } from '../../core/model/walk.ts'
import type { RowWrite } from '../../core/storage/db-rows.ts'
import type { FtsState } from '../../core/storage/fts-port.ts'
import { compilePlan, scanSearch } from '../../core/search/query.ts'
import { identityBlocksOf, identityFacetOf, identityNameHits } from '../../core/search/identity-name.ts'
import { FTS_TOKENIZER_VERSION } from '../../core/search/tokenizer.ts'
import { FTS_SOURCES, type FtsSource } from '../../core/search/sources.ts'
import { warmPinyinForms } from '../../core/search/pinyin-match.ts'
import { SearchIndexer, type SearchSnapshot, type TokenizeMany } from './indexer.ts'
export type { SearchSnapshot }
import { rebuildSearch } from './rebuild.ts'
import { createTokenizerClient, type TokenizerClient } from './tokenizer-client.ts'

export interface SearchHit {
  blockId: string
  /** BM25 分数（越小越相关）；扫描降级时为 0 */
  score: number
  /**
   * 命中的**来路**（正文／别名／标签／属性／链接）。
   *
   * 扫描降级只搜正文 ⇒ 没有这一格；结果行渲染按有无它分支（有 ⇒ 可标「经由」）。
   * 一块可以同时有多个来源命中——这里**按块去重**，保留分数最好的那一行的来路。
   */
  source?: FtsSource
  /**
   * 这一条来自索引（FTS），不是扫描降级。
   *
   * 多组计划（纯拉丁的「字面 OR 拼音」）不保留 `source` —— 来源无法归到单一行；
   * 但「按发音命中」的判据仍要知道它是索引给的，而不是扫描降级（扫描不认拼音）。
   */
  fts?: true
  /**
   * 结果分组：**页/标签身份命中**（含名字命中与经由正文/属性/标签等来路命中）。
   * 身份只看模型露面 `_lists`，不由索引来源或别名地址猜测；省略＝普通块，落在「块」组。
   */
  group?: 'identity'
}

export interface SearchResult {
  hits: SearchHit[]
  mode: 'fts' | 'scan'
}

/** 只取搜索需要的那一格桥面（`LibraryBridge` 的子集，测试可以只实现它） */
export interface SearchBridge {
  save(writes: unknown[], opts?: { replace?: boolean; derived?: boolean }): Promise<unknown>
  search?(match: string | readonly (readonly string[])[], limit: number, offset?: number): Promise<unknown>
}

export interface SearchService {
  /** 交给存储门面：增量索引与内容行同一批 */
  readonly indexer: SearchIndexer
  query(text: string, limit?: number): Promise<SearchResult>
  /** 开库后调一次：需要重建就后台建 */
  start(): void
  /** 显式重建（诊断／测试） */
  rebuild(): Promise<void>
  status(): FtsState
  /** 这一次查询会不会走索引（UI 用来显示降级提示） */
  mode(): 'fts' | 'scan'
  /** 手动全量重建接管索引器前：停掉自动排期并等在途自动重建收尾 */
  pauseAuto(): Promise<void>
  /** 手动全量重建结束后恢复自动排期（不清状态，下一次查询/打开照常兜底） */
  resumeAuto(): void
  dispose(): void
}

export interface SearchRemote {
  status(): Promise<FtsState>
  rebuild(): Promise<void>
}

export interface SearchDeps {
  bridge: SearchBridge | null
  /** 内核宿主代建索引时的远端状态/重建口；给定时本地的重建与状态镜像都让位 */
  remote?: SearchRemote
  forest: () => Block[]
  snapshot?: SearchSnapshot
  /** 单测注入；缺省用 worker 客户端 */
  tokenizer?: TokenizeMany
  /** 重建结束后有编辑被跳过 ⇒ 再排一轮的延迟 */
  retryDelayMs?: number
  /**
   * **这一份读面是不是只装了工作集**（工作集装载注入）。
   * 工作集模式下重建/扫描都是**错**的——重建拿工作集重铺整表（写坏索引），
   * 扫描只看得见已装载块（结果必然是错的另一半）⇒ 都显式不做：查询给空＋降级标记。
   */
  isPartial?: () => boolean
  /** 命中块按 id 连祖先链装进工作集（查询结果的呈现要块对象） */
  loadBlocks?: (ids: readonly string[]) => Promise<void>
  /**
   * 全部页/标签（含兼位、无删除）：顶组从这份模型目录现算，不依赖 FTS 命中上限。
   * 工作集模式下 `forest` 只有已装载块，装配层必须传（主进程接 `kb.pages()`/`kb.tags()`）；
   * 省略时从 `forest` 现取（测试／整库宿主）。
   */
  identityBlocks?: () => readonly Block[]
  /** FTS 映射按块查（增量索引的现有 rowid；整库模式省略——映射已全量在内存） */
  ftsMapOf?: (ids: readonly string[]) => Promise<Map<string, number>>
  /** 依赖方查询（全库口径）：改名/清除的重铺用 */
  dependentsOf?: (id: string) => Promise<{ content: readonly string[]; tag: readonly string[]; prop: readonly string[] }>
  /**
   * **OCR 文本的同步查表**（派生来源）：索引重铺与命中解释共用同一份缓存。
   * 省略 ⇒ 索引里没有 `ocr` 行（浏览器宿主 v1 不做 OCR）。
   */
  ocrTextOf?: (hash: string) => string | undefined
  /** 补齐一批 hash 的 OCR 文本（缓存由装配层持有）；索引重铺前调用 */
  loadOcrTexts?: (hashes: readonly string[]) => Promise<void>
  /**
   * 命中批次的一次性预取：`describeHit` 是同步的，等它逐条回查就是 N 次资产读。
   * 查询拿到命中、装载完块之后调这里，把文本灌进 `ocrTextOf` 的同一份缓存。
   */
  prepareHitsOcr?: (ids: readonly string[]) => Promise<void>
}

export function createSearchService(deps: SearchDeps): SearchService {
  const bridge = deps.bridge
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let inflight: Promise<void> | null = null
  let autoPaused = false
  let client: TokenizerClient | null = null

  /**
   * 状态口径在进服务时收一次：旧分词器版本／`building`（上次没走完）都当 pending。
   * 这样后面的查询与重建只需要回答「ready 还是不是」。
   */
  const snapshot: SearchSnapshot | undefined = deps.snapshot
    ? {
        ...deps.snapshot,
        state:
          deps.snapshot.state === 'ready' && deps.snapshot.tokenizer === FTS_TOKENIZER_VERSION
            ? 'ready'
            : 'pending',
      }
    : undefined
  let remoteState: FtsState = snapshot?.state ?? 'pending'
  const isReady = (): boolean => (deps.remote ? remoteState === 'ready' : indexer.ready)
  async function refreshRemote(): Promise<void> {
    if (!deps.remote) return
    try {
      remoteState = await deps.remote.status()
    } catch {
      // 宿主暂不可达：保留上一次状态，查询走既有兜底
    }
  }

  const baseTokenize: TokenizeMany = deps.tokenizer
    ? deps.tokenizer
    : async (items) => {
        if (!client) client = createTokenizerClient()
        return client.tokenize(items)
      }
  /**
   * 分词结果的音节顺手预热候选面谓词的形态缓存：索引重建/增量本来就对每段
   * 来源文本转过一遍拼音，候选面第一次用时不该再在主线程对同一文本重转一遍。
   * 假分词器（单测注入）不带 syllables 时自动跳过。
   */
  const tokenize: TokenizeMany = async (items) => {
    const rows = await baseTokenize(items)
    for (const item of items) {
      const syllables = rows.get(item.id)?.syllables
      if (syllables) warmPinyinForms(item.text, syllables)
    }
    return rows
  }

  const indexer = new SearchIndexer(snapshot, tokenize, {
  ftsMapOf: deps.ftsMapOf,
  dependentsOf: deps.dependentsOf,
  loadBlocks: deps.loadBlocks,
  ...(deps.ocrTextOf ? { ocrTextOf: deps.ocrTextOf } : {}),
  ...(deps.loadOcrTexts ? { loadOcrTexts: deps.loadOcrTexts } : {}),
})
  const canFts = Boolean(bridge?.search)

  function clearTimer(): void {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  async function saveWrites(writes: readonly RowWrite[]): Promise<{ ok: true } | { ok: false; error: unknown }> {
    if (!bridge) return { ok: false, error: 'no library' }
    try {
      const r = (await bridge.save(writes as unknown[], { derived: true })) as { ok?: boolean; error?: unknown } | null
      return r && r.ok === true ? { ok: true } : { ok: false, error: r?.error ?? 'save failed' }
    } catch (error) {
      return { ok: false, error }
    }
  }

  function schedule(delay = 0): void {
    if (disposed || !bridge || !canFts || autoPaused) return
    if (inflight) return
    /**
     * 立即重建（不走定时器）：桌面壳在启动期可能把定时器与 worker 一起按后台页冻结，
     * 等 `load`／用户第一次搜索再建，才不会出现「索引永远停在 pending」。
     */
    if (delay <= 0) {
      void rebuild()
      return
    }
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      void rebuild()
    }, delay)
  }

  async function rebuild(): Promise<void> {
    if (disposed || !bridge || !canFts) return
    if (deps.remote) {
      try {
        await deps.remote.rebuild()
      } catch (err) {
        console.warn('[search] remote rebuild failed', err)
      }
      await refreshRemote()
      return
    }
    if (deps.isPartial?.()) return
    if (inflight) return inflight
    inflight = (async () => {
      const r = await rebuildSearch({ forest: deps.forest, indexer, save: saveWrites })
      if (!r.ok) console.warn('[search] rebuild failed; fall back to scanning')
      // 重建期间有编辑被跳过：稍后再来一轮（不立刻重入，避免输入期间空转）
      if (r.ok && !r.clean) schedule(deps.retryDelayMs ?? 1500)
    })().finally(() => {
      inflight = null
    })
    return inflight
  }

  /** 按 id 查这批块（整片森林走一遍，供命中按身份归组；只找要的那几块） */
  function blockLookupOf(forest: readonly Block[], ids: readonly string[]): (id: string) => Block | undefined {
    const want = new Set(ids)
    const found = new Map<string, Block>()
    if (want.size > 0) {
      walkForest(forest, (b) => {
        if (!want.has(b.id)) return
        found.set(b.id, b)
        want.delete(b.id)
        return want.size === 0 ? false : undefined
      })
    }
    return (id) => found.get(id)
  }

  /** 顶组：页/标签的名字命中（与 `@` 同判据），永远排在普通命中前且不受 FTS 截断 */
  function identityTop(text: string, limit: number): SearchHit[] {
    const blocks = deps.identityBlocks ? deps.identityBlocks() : identityBlocksOf(deps.forest())
    return identityNameHits(blocks, text, limit).map(({ block }) => ({
      blockId: block.id,
      score: 0,
      source: 'alias' as const,
      group: 'identity' as const,
    }))
  }

  /**
   * 合并顶组与引擎结果：顶组按目录顺序在前，引擎里重复的同一块去掉；其余命中先按
   * **块身份**归组（页/标签不论来路都在「标签与页面」组，普通具名块/实例/字段定义不冒充），
   * 身份命中排在普通块前；同组内名字行命中（可靠来源下的 alias）先于纯正文，再按分数。
   */
  function withIdentityTop(
    top: readonly SearchHit[],
    engine: SearchResult,
    limit: number,
    blockOf: (id: string) => Block | undefined,
  ): SearchResult {
    const seen = new Set(top.map((h) => h.blockId))
    const rest: SearchHit[] = []
    for (const h of engine.hits) {
      if (seen.has(h.blockId)) continue
      seen.add(h.blockId)
      const facet = identityFacetOf(blockOf(h.blockId))
      rest.push(facet !== null && h.group !== 'identity' ? { ...h, group: 'identity' as const } : h)
    }
    const tier = (h: SearchHit): number => (h.group === 'identity' ? 0 : 1)
    const nameRank = (h: SearchHit): number => (h.source === 'alias' ? 0 : 1)
    const facetRank = (h: SearchHit): number => (identityFacetOf(blockOf(h.blockId)) === 'page' ? 0 : 1)
    rest.sort(
      (a, b) =>
        tier(a) - tier(b) ||
        nameRank(a) - nameRank(b) ||
        a.score - b.score ||
        facetRank(a) - facetRank(b),
    )
    return { ...engine, hits: [...top, ...rest].slice(0, limit) }
  }

  function scanWithTop(top: readonly SearchHit[], text: string, limit: number): SearchResult {
    // 工作集模式下扫描是错的另一半（只扫已装载块）⇒ 显式空，不静默给假结果；顶组仍完整
    if (deps.isPartial?.()) return withIdentityTop(top, { hits: [], mode: 'scan' }, limit, () => undefined)
    const forest = deps.forest()
    const engine: SearchResult = {
      hits: scanSearch(forest, text, limit).map((blockId) => ({ blockId, score: 0 })),
      mode: 'scan',
    }
    const blockOf = blockLookupOf(
      forest,
      engine.hits.map((h) => h.blockId),
    )
    return withIdentityTop(top, engine, limit, blockOf)
  }

  /**
   * 「该建索引了」的**唯一入口**：等页面加载完再建。
   *
   * 为什么不等模块初始化就建：启动期渲染器还没真正活起来，worker 与定时器都可能
   * 被宿主按后台页冻结（桌面壳里窗口还没 show）。等 `load` 之后建，代价只是
   * 「第一次搜索先走扫描」，而索引仍在后台补齐。
   */
  function start(): void {
    if (disposed || !bridge || !canFts || autoPaused) return
    if (deps.remote) {
      void refreshRemote().then(() => {
        if (!disposed && remoteState !== 'ready' && !autoPaused) void rebuild()
      })
      return
    }
    // 工作集模式下不重建（见 SearchDeps.isPartial）；索引已就绪时也无事可做
    if (deps.isPartial?.()) return
    if (indexer.status === 'ready') return
    const kick = (): void => schedule()
    if (typeof document === 'undefined' || document.readyState === 'complete') kick()
    else window.addEventListener('load', kick, { once: true })
  }

  return {
    indexer,

    async query(text, limit = 50): Promise<SearchResult> {
      const n = Math.max(1, Math.min(200, Math.trunc(limit)))
      if (deps.remote) await refreshRemote()
      if (text.trim() === '') return { hits: [], mode: isReady() ? 'fts' : 'scan' }
      const top = identityTop(text, n)
      if (!isReady() || !bridge?.search) {
        // 用户开始搜索了：这是最可靠的「渲染器已活」信号，顺手把索引排上
        if (bridge && canFts) start()
        return scanWithTop(top, text, n)
      }
      const plan = compilePlan(text)
      if (!plan) return { hits: [], mode: 'fts' }
      // 单组单表达式才保留索引给出来源；多词/拼音可能跨来源行，来源交给 describeHit 现算
      const sourceReliable = plan.groups.length === 1 && plan.groups[0]!.length === 1
      try {
        const reply = (await bridge.search(plan.groups, n)) as
          | { status?: string; hits?: { blockId?: unknown; source?: unknown; score?: unknown }[] }
          | null
        if (!reply || reply.status !== 'ok' || !Array.isArray(reply.hits)) {
          return scanWithTop(top, text, n)
        }
        const raw = reply.hits
        // 命中块先装载（工作集模式：结果呈现要块对象；祖先链用于路径与日期投影）
        const hitIds = [...new Set(raw.map((h) => (typeof h.blockId === 'string' ? h.blockId : '')).filter((x) => x !== ''))]
        try {
          await deps.loadBlocks?.(hitIds)
        } catch (err) {
          console.warn(`[search] hit load failed: ${err instanceof Error ? err.message : String(err)}`)
        }
        /**
         * **命中批次的 OCR 文本一次预取**：`describeHit` 逐行同步取来路与片段，
         * 逐条回查资产库就是 N 次往返（批量回填时还有二次方风险）。失败不挡结果：
         * 少的是「图内文字」这一路的来路与片段，正文命中照常显示。
         */
        try {
          await deps.prepareHitsOcr?.(hitIds)
        } catch (err) {
          console.warn(`[search] hit ocr prefetch failed: ${err instanceof Error ? err.message : String(err)}`)
        }
        const forest = deps.forest()
        const blockOf = blockLookupOf(forest, hitIds)
        const hits: SearchHit[] = []
        const best = new Map<string, SearchHit>()
        for (const h of raw) {
          if (typeof h.blockId !== 'string') continue
          // 索引里可能还有刚软删的块（删除那一批还没来得及落盘）⇒ 结果以模型为准
          if (!blockOf(h.blockId)) continue
          const hit: SearchHit = {
            blockId: h.blockId,
            score: typeof h.score === 'number' ? h.score : 0,
            fts: true,
          }
          if (sourceReliable && typeof h.source === 'string' && FTS_SOURCES.includes(h.source as FtsSource)) {
            hit.source = h.source as FtsSource
          }
          // 一块多来源命中只留一行：分数最好的赢（并列时先到的赢）
          const prev = best.get(h.blockId)
          if (prev && prev.score <= hit.score) continue
          best.set(h.blockId, hit)
        }
        hits.push(...best.values())
        return withIdentityTop(top, { hits, mode: 'fts' }, n, blockOf)
      } catch (err) {
        console.warn(`[search] fts query failed; falling back to scan: ${err instanceof Error ? err.message : String(err)}`)
        return scanWithTop(top, text, n)
      }
    },

    start,

    rebuild,

    status: () => (deps.remote ? remoteState : indexer.status),
    mode: () => (isReady() ? 'fts' : 'scan'),

    async pauseAuto(): Promise<void> {
      autoPaused = true
      clearTimer()
      const current = inflight
      if (current) {
        try {
          await current
        } catch {
          // rebuild 自己已把失败收进 indexer 状态；这里只负责等它收尾
        }
      }
    },

    resumeAuto(): void {
      autoPaused = false
    },

    dispose() {
      disposed = true
      clearTimer()
      client?.dispose()
      client = null
    },
  }
}
