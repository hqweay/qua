/**
 * **OCR 的调度：交互道优先 ＋ 后台缺格游标，串行一次一张。**
 *
 * 三条纪律：
 *   · **不挂在渲染/挂载上、不轮询图片**：触发只有两个到达事件（字节入库、同步落地）
 *     与一条开库缺格游标；游标是「同一谓词的另一个粒度」，不是第三个扫描器。
 *   · **一次一张、一张之间让出**：单 worker 单 session（不按图 fork；连着认时不重装模型，闲下来由 `worker-rpc` 收线程），
 *     队列只放 hash，字节逐张取、逐张释放；DB 是队列的唯一持久状态——内存丢了，
 *     下次从同一谓词重来。
 *   · **失败不写空**：失败进本次运行的负缓存、不落盘；游标越过它（keyset 不卡）。
 *     空白图算出的 `''` 是 done，不是失败。
 *
 * 完成不逐个提交：脏 hash 攒成一批，队列排空／防抖时**一次**反查引用块、重铺 FTS，
 * 且标记与索引行**同事务**（`commit` 的契约）。逐个反查在批量回填时是二次方。
 */
import type { OcrCommitRow } from '../../core/ocr/gate.ts'
import { needsOcr } from '../../core/ocr/gate.ts'
import type { OcrPort } from '../../core/ocr/port.ts'
import { ocrTextFromLines } from '../../core/ocr/text.ts'
import type { OcrStore } from '../../core/storage/ocr-client.ts'
import type { OcrTextCache } from './text-cache.ts'

export interface OcrManagerDeps {
  port: OcrPort
  /** 游标与单 hash 状态（文本由 `commit` 侧批量读） */
  store: Pick<OcrStore, 'gap' | 'state'>
  rev: number
  /** hash → 能 fetch 的地址（桌面是 `qua-asset://`） */
  urlOf: (hash: string) => string
  cache: OcrTextCache
  /** 一批完成结果：资产行＋它认证的 FTS 行同事务写（见 `ocr-commit.ts`） */
  commit: (rows: readonly OcrCommitRow[]) => Promise<void>
  /** 一张之间让出的毫秒数（16–200 可调；默认 32） */
  yieldMs?: number
  /** 完成后回调（诊断面／测试读数） */
  onProgress?: (p: { done: number; failed: number; queued: number }) => void
}

export interface OcrManager {
  /** 交互道：单 hash（新粘贴／同步落地的图）。先查持久态，已算过就不重算 */
  ensure(hash: string): void
  /** 手动「重新识别」：绕过谓词与负缓存（已完成也重算） */
  force(hash: string): void
  /** 后台道：等 `gate` 为真（FTS 重建结束）后按缺格游标翻页 */
  startBackground(gate: () => boolean): void
  /** 现算一张并等它落盘（面板打开前的补齐／测试用） */
  recognizeNow(hash: string, opts?: { force?: boolean }): Promise<void>
  /**
   * 一次性认内存里的字节（阅读面框选裁出的图）：走同一 worker 与串行队列，
   * 但不入库、不进缓存、不提交——它只是一次复制动作的中间结果。
   */
  recognizeBlob(blob: Blob): Promise<string>
  stats(): { queued: number; done: number; failed: number }
  /** 该 hash 是否在队列里或正在识别（供异步派生面显示 pending） */
  isPending(hash: string): boolean
  dispose(): void
}

export function createOcrManager(deps: OcrManagerDeps): OcrManager {
  const yieldMs = deps.yieldMs ?? 32
  const interactive: string[] = []
  const background: string[] = []
  /** 一次性识别（框选复制文字）：没有 hash，不进 queued/failed，排在所有资产之前 */
  const oneShots: {
    blob: Blob
    resolve: (text: string) => void
    reject: (e: unknown) => void
  }[] = []
  const queued = new Set<string>()
  const forced = new Set<string>()
  const failed = new Set<string>()
  const pendingRows: OcrCommitRow[] = []
  let busy = false
  let current: string | null = null
  let disposed = false
  let done = 0
  let flushTimer: ReturnType<typeof setTimeout> | null = null
  let committing = false
  let bgWanted = false
  let bgLoading = false
  let bgExhausted = false
  let cursor: { afterAt: number; afterHash: string } | null = null
  /**
   * **提交串行化**：面板的「立即算一张」与后台批量提交可能同刻发生，而两者都会
   * 改同一份索引映射（rowid 水位）。串成一条链，前一个 save+apply 完成才轮到下一个。
   */
  let commitChain: Promise<void> = Promise.resolve()
  const submitCommit = (run: () => Promise<void>): Promise<void> => {
    const next = commitChain.then(run, run)
    commitChain = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  const report = (): void => {
    deps.onProgress?.({ done, failed: failed.size, queued: interactive.length + background.length })
  }

  const enqueue = (hash: string, lane: 'interactive' | 'background'): void => {
    if (disposed || hash === '' || failed.has(hash)) return
    if (queued.has(hash)) {
      // 已经在后台队列里、这次是交互道：提到队首（新图不该排在 10k 张积压后面）
      if (lane === 'interactive') {
        const at = background.indexOf(hash)
        if (at >= 0) {
          background.splice(at, 1)
          interactive.push(hash)
        }
      }
      return
    }
    queued.add(hash)
    if (lane === 'interactive') interactive.push(hash)
    else background.push(hash)
    pump()
  }

  function pump(): void {
    if (busy || disposed) return
    // 一次性识别是用户手势正在等的那一件，排在资产队列之前（worker 仍一次一张）
    const one = oneShots.shift()
    if (one) {
      busy = true
      void runOne(one).finally(() => {
        busy = false
        report()
        if (disposed) return
        setTimeout(pump, yieldMs)
      })
      return
    }
    const next = interactive.shift() ?? background.shift()
    if (next === undefined) {
      // 后台还有积压没翻完 ⇒ 取下一页（游标；失败行不卡 keyset）
      if (bgWanted && !bgExhausted && !bgLoading) void fillBackground()
      void flush(0)
      return
    }
    queued.delete(next)
    busy = true
    current = next
    void run(next).finally(() => {
      busy = false
      current = null
      report()
      if (disposed) return
      // 一张之间让出：让渲染与写库的微任务插进来（也避免递归过深）
      setTimeout(pump, yieldMs)
    })
  }

  async function runOne(job: { blob: Blob; resolve: (text: string) => void; reject: (e: unknown) => void }): Promise<void> {
    try {
      const lines = await deps.port.recognizeBytes(await job.blob.arrayBuffer())
      job.resolve(ocrTextFromLines(lines))
    } catch (e) {
      job.reject(e)
    }
  }

  async function run(hash: string): Promise<void> {
    try {
      if (!forced.delete(hash)) {
        const state = await deps.store.state(hash)
        // 问不到（undefined）＝ 没有窄读面：不算，不假装；
        // 行不在（null）或结果过期 ⇒ 算。
        if (state === undefined) return
        if (state !== null && !needsOcr(state, deps.rev)) return
      }
      const lines = await deps.port.recognize(deps.urlOf(hash))
      const text = ocrTextFromLines(lines)
      // 文本先进缓存：同一块的命中解释与面板立刻能读到（写盘还在下一批）
      deps.cache.merge(new Map([[hash, text]]), [hash])
      pendingRows.push({ hash, text, rev: deps.rev })
      done++
      scheduleFlush()
    } catch (e) {
      // 坏图/读不出：本次运行不再重试；不落盘（下次打开从同一谓词重来）
      failed.add(hash)
      console.warn(`[ocr] recognize failed ${hash.slice(0, 12)}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  function scheduleFlush(delay = 600): void {
    if (disposed || flushTimer !== null) return
    flushTimer = setTimeout(() => {
      flushTimer = null
      void flush(0)
    }, delay)
  }

  async function flush(delay: number): Promise<void> {
    if (flushTimer !== null && delay === 0) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
    if (disposed || committing || pendingRows.length === 0) return
    committing = true
    const rows = pendingRows.splice(0, pendingRows.length)
    try {
      await submitCommit(() => deps.commit(rows))
    } catch (e) {
      // 提交失败：标记没落盘 ⇒ 下次会话游标会再选它（不会「done 但搜不到」）。
      // 本次运行不再重试这批，避免失败循环把 CPU 打满。
      for (const row of rows) failed.add(row.hash)
      console.warn(`[ocr] commit failed: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      committing = false
      report()
      if (pendingRows.length > 0) scheduleFlush()
    }
  }

  async function fillBackground(): Promise<void> {
    if (bgLoading || bgExhausted || disposed) return
    bgLoading = true
    try {
      const page = await deps.store.gap({
        rev: deps.rev,
        limit: 50,
        ...(cursor ?? {}),
      })
      // 没有窄读面／没有库：后台道到此为止（交互道仍可单张算）
      if (page === null) {
        bgExhausted = true
        return
      }
      cursor = page.next
      if (page.next === null) bgExhausted = true
      for (const row of page.rows) enqueue(row.hash, 'background')
    } catch (e) {
      console.warn(`[ocr] gap page failed: ${e instanceof Error ? e.message : String(e)}`)
      bgExhausted = true
    } finally {
      bgLoading = false
    }
    pump()
  }

  return {
    ensure(hash) {
      enqueue(hash, 'interactive')
    },

    force(hash) {
      forced.add(hash)
      failed.delete(hash)
      enqueue(hash, 'interactive')
    },

    startBackground(gate) {
      bgWanted = true
      const tick = (): void => {
        if (disposed || !bgWanted) return
        if (!gate()) {
          // 等 FTS 重建结束（ready 或 failed）：两条 O(N) 的活不重叠
          setTimeout(tick, 500)
          return
        }
        void fillBackground()
      }
      tick()
    },

    async recognizeNow(hash, opts = {}) {
      // 这一条不走队列：直接算并提交，等结果（面板首次打开要立刻有字）。
      // `force` = 手动重识别：绕过持久态与负缓存。
      if (!opts.force) {
        const state = await deps.store.state(hash)
        // 问不到窄读面（web／桥缺方法）⇒ 没有这个能力，别开一个永远空的面板
        if (state === undefined) throw new Error('ocr state unavailable')
        if (state !== null && !needsOcr(state, deps.rev)) {
          deps.cache.merge(new Map([[hash, state.text ?? '']]), [hash])
          return
        }
      }
      failed.delete(hash)
      const lines = await deps.port.recognize(deps.urlOf(hash))
      const text = ocrTextFromLines(lines)
      deps.cache.merge(new Map([[hash, text]]), [hash])
      await submitCommit(() => deps.commit([{ hash, text, rev: deps.rev }]))
      done++
    },

    recognizeBlob(blob) {
      return new Promise<string>((resolve, reject) => {
        if (disposed) {
          reject(new Error('ocr manager disposed'))
          return
        }
        oneShots.push({ blob, resolve, reject })
        pump()
      })
    },

    stats: () => ({ queued: interactive.length + background.length, done, failed: failed.size }),
    isPending: (hash) => queued.has(hash) || current === hash,

    dispose() {
      disposed = true
      if (flushTimer !== null) clearTimeout(flushTimer)
      flushTimer = null
      for (const one of oneShots.splice(0)) one.reject(new Error('ocr manager disposed'))
      deps.port.dispose()
    },
  }
}
