/**
 * 可暂停的执行预算计时器（纯逻辑，时钟/调度可注入）。
 *
 * CLI 对话的 30 分钟预算在等待用户回答或审批期间应当冻结：暂停时记下剩余毫秒并
 * 清掉底层定时器，恢复后按剩余继续。租约可嵌套且幂等——每个等待方持有自己的
 * release，重复/迟到释放不会提前恢复，也不会在 run 已收尾后重启计时器。
 */
export interface BudgetPauseLease {
  release: () => void
}

export interface PausableBudgetTimer {
  pause: () => BudgetPauseLease
  dispose: () => void
  /** 累计暂停时长（毫秒）；dispose 时冻结，之后保持不变 */
  waitedMs: () => number
  /** 是否曾发生过暂停（即使时长为 0 也算） */
  wasPaused: () => boolean
}

export interface BudgetTimerOptions {
  now?: () => number
  schedule?: (fn: () => void, ms: number) => unknown
  cancel?: (handle: unknown) => void
}

function defaultSchedule(fn: () => void, ms: number): unknown {
  const handle = setTimeout(fn, ms)
  if (typeof (handle as { unref?: () => void }).unref === 'function') {
    ;(handle as { unref: () => void }).unref()
  }
  return handle
}

function defaultCancel(handle: unknown): void {
  clearTimeout(handle as ReturnType<typeof setTimeout>)
}

export function createPausableBudgetTimer(
  ms: number,
  onTimeout: () => void,
  options?: BudgetTimerOptions,
): PausableBudgetTimer {
  const now = options?.now ?? Date.now
  const schedule = options?.schedule ?? defaultSchedule
  const cancel = options?.cancel ?? defaultCancel
  const totalMs = Number.isFinite(ms) ? Math.max(0, Math.floor(ms)) : 0
  let remainingMs = totalMs
  let deadlineAt = 0
  let handle: unknown = null
  let pauseDepth = 0
  let disposed = false
  let fired = false
  let pauseStartedAt: number | null = null
  let waitedTotalMs = 0
  let paused = false

  const clearHandle = (): void => {
    if (handle === null) return
    cancel(handle)
    handle = null
  }
  const freezeWaited = (): void => {
    if (pauseStartedAt === null) return
    waitedTotalMs += Math.max(0, now() - pauseStartedAt)
    pauseStartedAt = null
  }
  const fire = (): void => {
    if (disposed || fired || pauseDepth > 0) return
    handle = null
    remainingMs = 0
    fired = true
    onTimeout()
  }
  const arm = (): void => {
    if (disposed || fired || pauseDepth > 0) return
    deadlineAt = now() + remainingMs
    handle = schedule(fire, remainingMs)
  }

  arm()

  return {
    pause() {
      if (disposed || fired) return { release: () => {} }
      if (pauseDepth === 0) {
        const at = now()
        remainingMs = Math.max(0, deadlineAt - at)
        clearHandle()
        pauseDepth = 1
        pauseStartedAt = at
        paused = true
      } else {
        pauseDepth += 1
      }
      let released = false
      return {
        release() {
          if (released) return
          released = true
          if (disposed || fired) return
          if (pauseDepth > 0) pauseDepth -= 1
          if (pauseDepth === 0) {
            freezeWaited()
            arm()
          }
        },
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      clearHandle()
      freezeWaited()
    },
    waitedMs() {
      if (disposed) return waitedTotalMs
      const active = pauseStartedAt !== null ? Math.max(0, now() - pauseStartedAt) : 0
      return waitedTotalMs + active
    },
    wasPaused() {
      return paused
    },
  }
}
