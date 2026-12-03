/**
 * **混合逻辑时钟的生成与推进**（纯函数，零 I/O）。
 *
 * ## 一句话
 *
 * 本地事件：`wall = max(now, last.wall)`，同墙钟则 `counter++`，否则清零。
 * 收到远端：`wall = max(now, local.wall, remote.wall)`，然后按同一条规则推进。
 *
 * ## 为什么必须「收到远端也推进」
 *
 * 只推进本地墙钟的话，一台时钟慢的设备会永远生成「更旧」的版本 ⇒ 它的每一次写入
 * 都会被别的设备判输，而它自己不知道。HLC 的核心就是：**时钟慢的设备在收到一次
 * 远端事件之后，立刻跟上**——此后它生成的版本至少比它见过的最新版本新。
 *
 * 这就是「因果」在单机上的物化：`(wall, counter, dev)` 的字典序单调。
 *
 * ## 为什么 `dev` 参与比较
 *
 * 两台设备在同一毫秒、同一计数上写出不同的值时，必须有确定赢家——否则
 * 「谁赢」取决于谁先算，而两台设备可能算出不同答案。`dev` 只做最终 tie-break。
 *
 * ## 为什么状态是可变对象而不是纯函数
 *
 * 时钟天然有状态（「上一次是什么」）。做成纯函数要每次把状态传进传出，
 * 而调用方（写路径）不该关心它。所以：**一个 `HlcClock` 实例，`tick()` 改自己**。
 * 它不碰 I/O、不碰 DOM，可以单测（注入 `now`）。
 *
 * 零 DOM、零持久化：能直接单测。
 */
import type { Hlc } from './cells.ts'
import { compareHlc } from './cells.ts'

/** 时钟的可序列化状态（落库／跨会话带上它，重启后不会把版本判回旧值） */
export interface HlcState {
  wall: number
  counter: number
}

export const ZERO_HLC_STATE: HlcState = { wall: 0, counter: 0 }

/**
 * **一台设备的 HLC 时钟**。
 *
 * 一个库一个实例（设备 id 是库级身份，不是全局身份）。
 * 它不是线程安全的——单写者（渲染层或主进程），不需要。
 */
export class HlcClock {
  private state: HlcState
  private readonly dev: string
  private readonly now: () => number

  constructor(dev: string, state: HlcState = ZERO_HLC_STATE, now: () => number = () => Date.now()) {
    this.dev = dev
    this.state = { ...state }
    this.now = now
  }

  /** 当前状态（落库用；`counter` 也要存，否则重启后同一毫秒的第二个事件会撞号） */
  snapshot(): HlcState {
    return { ...this.state }
  }

  /**
   * **本地事件**：生成下一个版本。
   *
   * `wall = max(now, last.wall)`：墙钟倒退（NTP 校正、用户改时间）时不让版本倒退。
   * 同一墙钟 ⇒ `counter++`；否则 `counter = 0`。
   */
  tick(): Hlc {
    const physical = this.now()
    if (physical > this.state.wall) {
      this.state = { wall: physical, counter: 0 }
    } else {
      // 墙钟没前进（或倒退了）：靠计数推进，保证严格单调
      this.state = { wall: this.state.wall, counter: this.state.counter + 1 }
    }
    return { wall: this.state.wall, counter: this.state.counter, dev: this.dev }
  }

  /**
   * **收到远端版本**：把本地时钟推到「至少比它新」。
   *
   * 这是 HLC 与「纯墙钟」的分水岭：不推进的话，时钟慢的设备会永远输。
   *
   * 规则（与 `tick` 同一条，只是 `last` 取了 max(local, remote)）：
   * ```
   * wall = max(now, local.wall, remote.wall)
   * counter = wall === local.wall && wall === remote.wall ? max(local.counter, remote.counter) + 1
   *         : wall === local.wall ? local.counter + 1
   *         : wall === remote.wall ? remote.counter + 1
   *         : 0
   * ```
   */
  observe(remote: Hlc): Hlc {
    const physical = this.now()
    const local = this.state
    const wall = Math.max(physical, local.wall, remote.wall)
    let counter: number
    if (wall === local.wall && wall === remote.wall) counter = Math.max(local.counter, remote.counter) + 1
    else if (wall === local.wall) counter = local.counter + 1
    else if (wall === remote.wall) counter = remote.counter + 1
    else counter = 0
    this.state = { wall, counter }
    return { wall, counter, dev: this.dev }
  }

  /** 一批远端版本：取最大的那个观察一次（不必逐个 observe，逐个会白涨计数） */
  observeAll(remotes: readonly Hlc[]): Hlc {
    let max: Hlc | null = null
    for (const r of remotes) if (max === null || compareHlc(r, max) > 0) max = r
    return max === null ? { ...this.state, dev: this.dev } : this.observe(max)
  }
}

/**
 * **版本坐标的因果判定**：`v` 是否早于 `w`。
 *
 * 这是 `merge.ts` 的 `saw` 的**单机版本**（不依赖包游标）：只比较 HLC。
 * 它**不足以**判并发（两台设备的 HLC 可能互不支配却毫无因果），
 * 所以合并用的是包级游标向量；这个函数只用于「同一台设备内的先后」。
 */
export function happenedBefore(v: Hlc, w: Hlc): boolean {
  return compareHlc(v, w) < 0
}
