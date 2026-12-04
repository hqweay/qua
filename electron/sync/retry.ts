/**
 * **一次远端调用的重试策略**（纯判据 ＋ 可注入时钟，零网络）。
 *
 * ## 为什么要有它
 *
 * 对象存储的失败不是二元的：5xx、连接重置、DNS 抖动、限流都是**瞬时**的，
 * 下一秒重试就成功；4xx 是**确定性**的，重试一百次也是同一个答案。
 * 把两类混成「抛错让整轮失败」，代价是常态路径上的一次抖动就毁掉一整次同步——
 * 而同步的触发线是 32MB 日志，重来一次要等很久。
 *
 * ## 三条判据
 *
 * 1. **只重试可能自己好的**：5xx、429、网络层异常（fetch 抛 TypeError/AbortError）。
 *    4xx 除 429 外一律不重试——重试一个 403 只是把错误放大三倍。
 * 2. **退避是指数的、带抖动的**：固定间隔会让多台设备同时重试、同时撞在限流上。
 *    抖动让重试时刻散开，这是分布式重试的标准做法，不是花活。
 * 3. **有上限**：次数与总时长都要有。无限重试等于把「同步卡住」伪装成「正在同步」。
 *
 * ## 不做的事
 *
 * 不重试 `PUT` 的**非幂等**语义问题——我们的键是内容寻址或 `(dev, seq)`，
 * 同名覆盖是安全的，所以 PUT 可以无脑重试。这条是协议给的，不是本模块加的。
 */

/** 一次失败的分类结果：`retryable` 为假 ⇒ 立刻上抛，不消耗次数 */
export interface FailureClass {
  retryable: boolean
  /** 给日志/界面看的一句话（不含凭据） */
  reason: string
}

/** 重试预算（次数与总时长都封顶） */
export interface RetryBudget {
  /** 最多尝试几次（含第一次） */
  attempts: number
  /** 第一次退避的毫秒数；之后每次翻倍 */
  baseDelayMs: number
  /** 单次退避的上限（翻倍不会超过它） */
  maxDelayMs: number
  /** 从第一次失败起算的总时长上限；超过就不再重试 */
  totalMs: number
}

/** 默认预算：3 次尝试、0.5s 起翻倍、单次不超过 8s、总共不超过 20s */
export const DEFAULT_RETRY: RetryBudget = {
  attempts: 3,
  baseDelayMs: 500,
  maxDelayMs: 8_000,
  totalMs: 20_000,
}

/**
 * **一次失败该不该重试**。
 *
 * 判据只看「这个错误有没有可能自己消失」，不看它是哪一层抛的：
 * 网络层的 `TypeError`（连接重置/DNS）与 5xx 是同一类；429 是限流，等一等就好；
 * 其余 4xx（403 签名错、404 语义、400 形状错）重试没有意义。
 */
export function classifyFailure(err: unknown): FailureClass {
  // fetch 在网络层失败时抛 TypeError（"fetch failed"）；我们自己的超时抛 AbortError
  if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
    return { retryable: true, reason: 'timeout' }
  }
  if (err instanceof TypeError) return { retryable: true, reason: 'network' }
  const status = statusOf(err)
  if (status === null) return { retryable: false, reason: 'unknown' }
  if (status === 429) return { retryable: true, reason: 'throttled' }
  if (status >= 500) return { retryable: true, reason: `server-${status}` }
  return { retryable: false, reason: `client-${status}` }
}

/** 从错误上取 HTTP 状态码；不是 HTTP 错误 ⇒ `null`（结构判断，不认类名） */
function statusOf(err: unknown): number | null {
  if (typeof err !== 'object' || err === null || !('status' in err)) return null
  const s = err.status
  return typeof s === 'number' && Number.isInteger(s) ? s : null
}

/**
 * **第 n 次失败后的等待毫秒数**（n 从 0 起）。
 *
 * 指数退避 ＋ 全抖动（full jitter）：`random(0, min(cap, base·2^n))`。
 * 全抖动而不是「指数 ＋ 小扰动」——多台设备同时失败时，全抖动把重试时刻摊得最开。
 */
export function backoffMs(
  attempt: number,
  budget: RetryBudget,
  random: () => number = Math.random,
): number {
  const ceiling = Math.min(budget.maxDelayMs, budget.baseDelayMs * 2 ** Math.max(0, attempt))
  return Math.floor(random() * ceiling)
}

/** 注入点：让测试不真的睡 */
export interface RetryClock {
  sleep(ms: number): Promise<void>
  now(): number
}

const realClock: RetryClock = {
  sleep: (ms) => {
    const { promise, resolve } = Promise.withResolvers<void>()
    setTimeout(resolve, ms)
    return promise
  },
  now: () => Date.now(),
}

/**
 * **跑一次可能失败的操作，按预算重试**。
 *
 * 返回最后一次的结果或抛出最后一次的错误——调用方看到的错误类型不变，
 * 只是「本来会立刻失败」的那些多试了几次。
 */
export async function withRetry<T>(
  run: () => Promise<T>,
  opts: {
    budget?: RetryBudget
    clock?: RetryClock
    random?: () => number
    /** 每次重试前的通知（日志/状态用）；不传则静默 */
    onRetry?: (info: { attempt: number; delayMs: number; reason: string }) => void
  } = {},
): Promise<T> {
  const budget = opts.budget ?? DEFAULT_RETRY
  const clock = opts.clock ?? realClock
  const started = clock.now()
  let attempt = 0
  for (;;) {
    try {
      return await run()
    } catch (err) {
      const cls = classifyFailure(err)
      const nextAttempt = attempt + 1
      const wouldBeAttempt = nextAttempt + 1
      if (!cls.retryable || wouldBeAttempt > budget.attempts) throw err
      const delay = backoffMs(attempt, budget, opts.random)
      // 总时长也封顶：慢重试不该把一次同步拖成「卡住」
      if (clock.now() - started + delay > budget.totalMs) throw err
      opts.onRetry?.({ attempt: nextAttempt, delayMs: delay, reason: cls.reason })
      await clock.sleep(delay)
      attempt = nextAttempt
    }
  }
}
