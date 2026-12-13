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
}

export type SourceProbePort = (refs: readonly AssetRef[]) => Promise<unknown>

const TTL_MS = 5000
const MAX_BATCH = 40
const MAX_CONCURRENT = 4

const statuses = new Map<string, SourceStatus>()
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
    for (const item of batch) {
      statuses.set(item.key, {
        state: 'pending',
        mime: item.ref.mime,
        size: item.ref.size,
        mtime: item.ref.mtime,
        checkedAt: now,
      })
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
          const result: unknown = results[i]
          const before = statuses.get(item.key)
          if (isSourceProbeResult(result)) {
            statuses.set(item.key, {
              state: result.state,
              mime: result.mime ?? item.ref.mime,
              size: result.size ?? item.ref.size,
              mtime: result.mtime ?? item.ref.mtime,
              checkedAt: Date.now(),
            })
          } else {
            // 回信坏了/缺了这一项：回到未知，过 TTL 再问一次；不把「没问到」当缺失
            statuses.set(item.key, {
              state: 'unknown',
              mime: item.ref.mime,
              size: item.ref.size,
              mtime: item.ref.mtime,
              checkedAt: Date.now(),
            })
          }
          if (before?.state !== statuses.get(item.key)?.state) changed.push(item.key)
        })
        notify(changed)
      })
      .catch(() => {
        if (gen !== generation) return
        // 壳不在/超时：标成未知（不是缺失），下一次可见重画在 TTL 后重试
        const changed: string[] = []
        for (const item of batch) {
          const before = statuses.get(item.key)
          statuses.set(item.key, {
            state: 'unknown',
            mime: item.ref.mime,
            size: item.ref.size,
            mtime: item.ref.mtime,
            checkedAt: Date.now(),
          })
          if (before?.state !== 'unknown') changed.push(item.key)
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

/** 此刻已知的状态；没有就是 `unknown`（还没问）。纯读，不触发探测。 */
export function statusOf(source: AssetSource): SourceStatus {
  if (source.kind !== 'external') {
    return { state: 'unknown', checkedAt: 0 }
  }
  return statuses.get(sourceKeyOf(source)) ?? { state: 'unknown', checkedAt: 0 }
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
  const now = Date.now()
  if (cur && cur.state !== 'unknown' && now - cur.checkedAt < TTL_MS) return
  queuedKeys.add(key)
  queue.push({ key, ref })
  queueMicrotask(pump)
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
