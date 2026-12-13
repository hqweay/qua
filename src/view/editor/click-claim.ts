/**
 * **一次认领**：mousedown 已接管的手势（原子边缘吸附、块选区 Shift+点击收尾），
 * 紧随的 click 是它的收尾而非新导航——「点中了什么」在 mousedown 时记下，
 * click 到达时凭同一 id 认领一次。
 *
 * 状态只有三条转换，别在调用方各写一份：
 *   · `set` —— 接管时记下 id（覆盖前一次）；
 *   · `take(match)` —— 未过期且 match 命中 ⇒ 消费（清除）并返回 true；
 *     未命中不消费（保留到过期，与旧行为一致）；过期顺带清除；
 *   · `clear` —— 新一次 mousedown 先作废上一枚（由调用方在起手时调）。
 * 时间窗只在这里写一遍；`now` 可注入以便单测（默认 `performance.now`）。
 */

export interface ClickClaim {
  set(id: string): void
  clear(): void
  /** 命中 `match` 且未过期 ⇒ 消费并返回 true；过期或未命中 ⇒ false（过期顺带清除） */
  take(match: (id: string) => boolean): boolean
}

export function createClickClaim(opts?: { ttlMs?: number; now?: () => number }): ClickClaim {
  const ttlMs = opts?.ttlMs ?? 600
  const now = opts?.now ?? ((): number => performance.now())
  let held: { id: string; at: number } | null = null
  return {
    set(id: string): void {
      held = { id, at: now() }
    },
    clear(): void {
      held = null
    },
    take(match: (id: string) => boolean): boolean {
      if (!held) return false
      if (now() - held.at >= ttlMs) {
        held = null
        return false
      }
      if (!match(held.id)) return false
      held = null
      return true
    },
  }
}
