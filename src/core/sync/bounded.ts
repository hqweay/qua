/**
 * **有界并发地跑一组异步任务**（保持结果顺序）。
 *
 * ## 为什么需要
 *
 * 资产是 CDC 切块，一份 10MB 资产几十块。串行拉 = 几十个 RTT 首尾相接；
 * 无界 `Promise.all` = 几十个请求同时打出去，对象存储会限流（429/503），
 * 而重试层于是把时间花在退避上。两头都错，正确形状是**有上限的并发**。
 *
 * ## 三条判据
 *
 * 1. **结果按输入顺序返回**：调用方拼块要按 manifest 序，不能按完成序。
 * 2. **一个失败不取消其余**：资产/分片之间彼此独立，一个坏了不该让整批白跑
 *    （调用方按 `null`/错误项处理）。这不同于「同一份数据的并发取」，那里的失败
 *    本来就是整体失败。
 * 3. **并发数由调用方给**：GET 与 PUT 的合适上限不同（写更容易被限流），
 *    把常量钉在工具里会让调优变成改库。
 *
 * 不引第三方 `p-limit`：这段逻辑 20 行，而依赖会让「失败语义」多一层不可审计的中间层。
 */

/**
 * 跑 `items.map(fn)`，同时在飞的个数不超过 `concurrency`。
 *
 * 返回**与输入同序**的结果数组。`fn` 抛错时该位置记为 `{ ok: false, error }`，
 * 其余照跑——调用方自己决定要不要把失败当整体失败。
 */
export async function mapBounded<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<({ ok: true; value: R } | { ok: false; error: unknown })[]> {
  const limit = Math.max(1, Math.trunc(concurrency))
  const out: ({ ok: true; value: R } | { ok: false; error: unknown })[] = new Array(items.length)
  let next = 0
  /** 每个 worker 依次取下一个下标——共享的 `next` 是唯一的同步点 */
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++
      if (i >= items.length) return
      try {
        out[i] = { ok: true, value: await fn(items[i]!, i) }
      } catch (error) {
        out[i] = { ok: false, error }
      }
    }
  }
  const workers: Promise<void>[] = []
  for (let w = 0; w < Math.min(limit, items.length); w++) workers.push(worker())
  await Promise.all(workers)
  return out
}

/** 一页一页地并发取；任何一页失败就整体失败（用于「同一份数据」的分块取） */
export async function mapBoundedStrict<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = await mapBounded(items, concurrency, fn)
  const failed = results.find((r) => !r.ok)
  if (failed !== undefined && !failed.ok) throw failed.error
  return results.map((r) => {
    if (!r.ok) throw r.error // 上面已挡；这里只是让类型收敛
    return r.value
  })
}
