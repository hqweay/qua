/**
 * **外部来源此刻是什么状态** —— 渲染侧唯一一份状态缓存与探测调度。
 *
 * `asset-views.ts` 只在被问「此刻什么样」时读这里；**探测由画的人触发**
 * （`drawAssetBody` 里 `ensureSourceProbe`），所以只有可见行会被探。
 * 启动不扫目录：一墙引用同时 stat 一台 NAS，换来的只是开屏更慢。
 *
 * ## 三条纪律
 *
 *   1. **状态不落盘**：根掉线、文件换版都是派生事实；写进 `_ref` 会在文件恢复后说谎。
 *   2. **按根/按 key 去重**：同一份文件在多个块里露面只探一次；同一批渲染只发一个
 *      批量请求（IPC 上限 40），并发最多 4 个请求。
 *   3. **短 TTL**：5 秒内不重复探同一个 key；过了 TTL 的可见项可以再探，
 *      这样 NAS 重连/文件换版能在一次滚动/重画里追上。
 */
import type { AssetRef, AssetSource } from '../core/model/model.ts'
import { sourceKeyOf } from '../core/model/model.ts'
import {
  isSourceProbeResult,
  type SourceState,
} from '../core/infra/source-state.ts'

export interface SourceStatus {
  state: SourceState
  mime?: string
  size?: number
  mtime?: number
  /** 最后一次得到结果（或判定可重试）的时刻；`unknown` 为 0 */
  checkedAt: number
  /**
   * 已有一份答案，又发起了一次显式重试/失效重探：**旧状态继续画**，
   * 只把动作位显示成「检查中…」。清空旧状态会让离线封面闪成占位再闪回来。
   */
  checking?: boolean
}

export type SourceProbePort = (refs: readonly AssetRef[]) => Promise<unknown>

const TTL_MS = 5000
const MAX_BATCH = 40
const MAX_CONCURRENT = 4

const statuses = new Map<string, SourceStatus>()
/** 每个 key 最新一次探测的序号：晚到的旧回信不能盖掉新答案（重试/重映射会重叠）。 */
const probeSeq = new Map<string, number>()
let seqCounter = 0
const listeners = new Set<(keys: readonly string[]) => void>()

interface Queued {
  key: string
  ref: AssetRef
}

const queue: Queued[] = []
const queuedKeys = new Set<string>()
let inflight = 0
let port: SourceProbePort | null = null
let generation = 0
let settleWaiters: (() => void)[] = []

function notify(keys: readonly string[]): void {
  if (keys.length === 0) return
  for (const fn of listeners) fn(keys)
}

function settleIfIdle(): void {
  if (queue.length > 0 || queuedKeys.size > 0 || inflight > 0) return
  const waiters = settleWaiters
  settleWaiters = []
  for (const fn of waiters) fn()
}

function pump(): void {
  if (!port) return
  while (inflight < MAX_CONCURRENT && queue.length > 0) {
    const batch = queue.splice(0, MAX_BATCH)
    for (const item of batch) queuedKeys.delete(item.key)
    const now = Date.now()
    const seqs = batch.map((item) => {
      const seq = ++seqCounter
      probeSeq.set(item.key, seq)
      return seq
    })
    for (const item of batch) {
      const cur = statuses.get(item.key)
      if (cur && cur.state !== 'unknown' && cur.state !== 'pending') {
        // 已有答案：保留它继续画，只标「正在检查」——离线封面不闪
        statuses.set(item.key, { ...cur, checking: true })
      } else {
        statuses.set(item.key, {
          state: 'pending',
          mime: item.ref.mime,
          size: item.ref.size,
          mtime: item.ref.mtime,
          checkedAt: now,
        })
      }
    }
    inflight++
    const probe = port
    const gen = generation
    void probe(batch.map((item) => item.ref))
      .then((raw) => {
        if (gen !== generation) return
        const results = Array.isArray(raw) ? raw : []
        const changed: string[] = []
        batch.forEach((item, i) => {
          if (probeSeq.get(item.key) !== seqs[i]) return
          const result: unknown = results[i]
          const before = statuses.get(item.key)
          if (isSourceProbeResult(result)) {
            statuses.set(item.key, {
              state: result.state,
              mime: result.mime ?? item.ref.mime,
              size: result.size ?? before?.size ?? item.ref.size,
              mtime: result.mtime ?? before?.mtime ?? item.ref.mtime,
              checkedAt: Date.now(),
            })
          } else {
            // 回信坏了/缺了这一项：回到未知，过 TTL 再问一次；不把「没问到」当缺失
            statuses.set(item.key, {
              state: 'unknown',
              mime: item.ref.mime,
              size: before?.size ?? item.ref.size,
              mtime: before?.mtime ?? item.ref.mtime,
              checkedAt: Date.now(),
            })
          }
          if (before?.state !== statuses.get(item.key)?.state || before?.checking === true) {
            changed.push(item.key)
          }
        })
        notify(changed)
      })
      .catch(() => {
        if (gen !== generation) return
        // 壳不在/超时：标成未知（不是缺失），下一次可见重画在 TTL 后重试
        const changed: string[] = []
        for (const [i, item] of batch.entries()) {
          if (probeSeq.get(item.key) !== seqs[i]) continue
          const before = statuses.get(item.key)
          statuses.set(item.key, {
            state: 'unknown',
            mime: item.ref.mime,
            size: before?.size ?? item.ref.size,
            mtime: before?.mtime ?? item.ref.mtime,
            checkedAt: Date.now(),
          })
          if (before?.state !== 'unknown' || before?.checking === true) changed.push(item.key)
        }
        notify(changed)
      })
      .finally(() => {
        inflight--
        settleIfIdle()
        pump()
      })
  }
  settleIfIdle()
}

/**
 * 换一个探测口（桌面壳挂上，web 为 `null`）。换口清空旧结果：根是设备事实，
 * 换一个宿主就不再是同一台机器的答案。
 */
export function useSourceProbe(next: SourceProbePort | null): void {
  port = next
  generation++
  statuses.clear()
  queue.length = 0
  queuedKeys.clear()
  settleIfIdle()
}

/** 这台宿主能不能探本机文件（桌面壳才有；web 没有可下探的根）。 */
export function sourceProbeAvailable(): boolean {
  return port !== null
}

/** 此刻已知的状态；没有就是 `unknown`（还没问）。纯读，不触发探测。 */
export function statusOf(source: AssetSource): SourceStatus {
  if (source.kind !== 'external') {
    return { state: 'unknown', checkedAt: 0 }
  }
  return statuses.get(sourceKeyOf(source)) ?? { state: 'unknown', checkedAt: 0 }
}

function enqueue(key: string, ref: AssetRef): void {
  if (queuedKeys.has(key)) return
  queuedKeys.add(key)
  queue.push({ key, ref })
  queueMicrotask(pump)
}

/**
 * 登记一个**可见**来源：该探就排进下一批。
 *
 * 幂等：在途/排队/刚探过（TTL 内）都直接返回。重复调用是常态（每次重画都会调），
 * 所以这里不能有副作用之外的「顺手再扫一遍」。
 */
export function ensureSourceProbe(source: AssetSource): void {
  if (source.kind !== 'external' || port === null) return
  const ref = source.ref
  if (ref.root === '' || ref.path === '') return
  const key = sourceKeyOf(source)
  if (queuedKeys.has(key)) return
  const cur = statuses.get(key)
  if (cur?.checking === true) return
  const now = Date.now()
  if (cur && cur.state !== 'unknown' && now - cur.checkedAt < TTL_MS) return
  enqueue(key, ref)
}

/**
 * **用户显式重试**：丢掉这一格的旧答案，立刻再问一次。
 *
 * 与 TTL 分开：TTL 回答「迟早会再问」，重试回答「我现在就要知道」。
 * 先通知一次（界面回到「正在检查」），探测结果回来再通知一次。
 */
export function retrySource(source: AssetSource): void {
  if (source.kind !== 'external' || port === null) return
  const key = sourceKeyOf(source)
  const cur = statuses.get(key)
  if (cur && cur.state !== 'unknown' && cur.state !== 'pending') {
    // 保留旧答案继续画；只把动作位换成「检查中」
    statuses.set(key, { ...cur, checking: true })
  } else {
    statuses.set(key, {
      state: 'pending',
      mime: source.ref.mime,
      size: source.ref.size,
      mtime: source.ref.mtime,
      checkedAt: Date.now(),
    })
  }
  notify([key])
  enqueue(key, source.ref)
}

/**
 * **窗口重新获得焦点**：把所有已知答案标脏，但不在这里探测。
 *
 * 调用方随后重画带外部来源的行；只有真正画出来的行会走 `ensureSourceProbe`，
 * 于是离屏的引用不会被一起打出去——「可见项才探」仍然成立。
 * 返回是否标脏了任何一格（调用方据此决定要不要扫森林）。
 */
export function expireSourceStatuses(): boolean {
  let changed = false
  for (const status of statuses.values()) {
    if (status.state === 'unknown' || status.state === 'pending' || status.checking === true) continue
    status.checkedAt = 0
    changed = true
  }
  return changed
}

/**
 * **一个根换了挂载点**：丢掉这个根下所有答案（含在途的序号），让下一次画重新问。
 * 删除 `probeSeq` 是关键——晚到的旧回信序号对不上，会被丢在门外。
 */
export function invalidateRoot(rootId: string): void {
  const prefix = `x:${rootId}:`
  for (const key of [...statuses.keys()]) {
    if (key.startsWith(prefix)) statuses.delete(key)
  }
  for (const key of [...probeSeq.keys()]) {
    if (key.startsWith(prefix)) probeSeq.delete(key)
  }
  for (let i = queue.length - 1; i >= 0; i--) {
    const item = queue[i]!
    if (!item.key.startsWith(prefix)) continue
    queuedKeys.delete(item.key)
    queue.splice(i, 1)
  }
  settleIfIdle()
}

/** 一批来源的探测结果变了（按来源通知键）。返回取消订阅。 */
export function onSourceStatusChange(fn: (keys: readonly string[]) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** 等这一轮探测全部落定（测试与「重试」动作的收口；生产中不要拿它做 UI 等待）。 */
export function whenSourceProbesSettled(): Promise<void> {
  if (queue.length === 0 && queuedKeys.size === 0 && inflight === 0) return Promise.resolve()
  // tsconfig 的 lib 停在 ES2022（withResolvers 还进不来）；这里只存一个 resolve，等价
  let resolve: () => void = () => {}
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  settleWaiters.push(resolve)
  return promise
}

/** 清空缓存（换库/测试）。不清订阅者。 */
export function resetSourceStatus(): void {
  generation++
  statuses.clear()
  queue.length = 0
  queuedKeys.clear()
  settleIfIdle()
}
