/**
 * **自动同步的排期**（只决定「什么时候跑」，不碰同步本身）。
 *
 * 一份排期回答四件事：
 *   · 写完停一会儿就推；一直在写也不会拖太久；
 *   · 没写东西时隔一阵去看看别的设备；窗口回到前台、网络恢复时马上看；
 *   · 切走窗口（多半是要关机或换设备）时，没推的立刻推；
 *   · 失败就越等越久，不吵人、也不把对方打垮。
 *
 * ⚠️ **正在输入时一律不跑**：拉回来的内容会重画编辑器，输入法组字到一半会被打断。
 */

export interface AutoSyncPace {
  /** 两轮之间至少隔多久 */
  gap: number
  /** 没有改动时，多久去看一次别的设备 */
  pull: number
}

export interface AutoSyncDeps {
  /** 现在能不能跑（开着、存储填好了、钥匙解开了）；不能 ⇒ `null` */
  pace: () => AutoSyncPace | null
  run: () => Promise<{ ok: true } | { ok: false; reason: string }>
  /** 距上次输入多少毫秒（组字中 ⇒ 0） */
  idleFor: () => number
  now?: () => number
  later?: (fn: () => void, ms: number) => () => void
}

/** 停笔多久算写完一段 */
const QUIET = 15_000
/** 一直在写时最多攒多久 */
const MAX_WAIT = 2 * 60_000
/** 跑之前要停手多久 */
const HANDS_OFF = 1_500
/** 切走窗口时的最短间隔（来回切窗口不该每次都发请求） */
const LEAVE_GAP = 10_000
/** 回到前台时，上次同步在这之内就不用再看 */
const WAKE_GAP = 45_000
const BACKOFF = 30_000
const BACKOFF_MAX = 30 * 60_000

export function createAutoSync(deps: AutoSyncDeps): {
  changed: () => void
  wake: () => void
  leaving: () => void
  /** 别处（手动、启动）跑完了一轮：从这里重新计时 */
  ran: (ok: boolean) => void
  /** 连续失败了几次 */
  failures: () => number
  stop: () => void
} {
  const now = deps.now ?? (() => Date.now())
  const later =
    deps.later ??
    ((fn, ms) => {
      const id = setTimeout(fn, ms)
      return () => clearTimeout(id)
    })
  let dirtySince: number | null = null
  let changedAt = 0
  let ranAt = now()
  let failed = 0
  let running = false
  let cancel: (() => void) | null = null
  let stopped = false

  const due = (pace: AutoSyncPace): number => {
    const wanted = dirtySince === null ? ranAt + pace.pull : Math.min(changedAt + QUIET, dirtySince + MAX_WAIT)
    const wait = failed === 0 ? pace.gap : Math.max(pace.gap, Math.min(BACKOFF_MAX, BACKOFF * 2 ** (failed - 1)))
    return Math.max(wanted, ranAt + wait)
  }

  const plan = (at?: number): void => {
    cancel?.()
    cancel = null
    if (stopped || running) return
    const pace = deps.pace()
    // 还不能跑：不排期。配置好、解锁、打开开关之后由 `wake`／`ran` 重新开始
    if (pace === null) return
    cancel = later(() => void fire(), Math.max(0, (at ?? due(pace)) - now()))
  }

  const fire = async (): Promise<void> => {
    cancel = null
    if (stopped || running || deps.pace() === null) return
    const hands = deps.idleFor()
    if (hands < HANDS_OFF) return plan(now() + HANDS_OFF - hands)
    running = true
    const before = dirtySince
    dirtySince = null
    const r = await deps.run().catch((): { ok: false; reason: string } => ({ ok: false, reason: 'failed' }))
    running = false
    if (!r.ok) dirtySince ??= before
    settle(r.ok)
  }

  const settle = (ok: boolean): void => {
    ranAt = now()
    failed = ok ? 0 : failed + 1
    plan()
  }

  return {
    changed: () => {
      changedAt = now()
      dirtySince ??= changedAt
      plan()
    },
    wake: () => {
      if (failed > 0 || now() - ranAt >= WAKE_GAP) plan(now())
      else plan()
    },
    leaving: () => {
      if (dirtySince !== null && now() - ranAt >= LEAVE_GAP) plan(now())
    },
    ran: (ok) => {
      if (running) return
      if (ok) dirtySince = null
      settle(ok)
    },
    failures: () => failed,
    stop: () => {
      stopped = true
      cancel?.()
    },
  }
}
