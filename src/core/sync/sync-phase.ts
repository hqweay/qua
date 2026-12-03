/**
 * **同步页的状态推导**（纯函数，零 I/O、零 DOM）。
 *
 * 同步页不是一个表单，它是**一个状态机**：用户看到的那一屏由「这个库现在处于哪一步」
 * 决定。本文件把那一步算出来，UI 只负责画。
 *
 * ## 为什么状态要推导而不是存
 *
 * 若把「已启用同步」存成一个布尔，它立刻会与事实分叉：钥匙被删了、连接器被删了、
 * 桶里的东西没了——布尔仍是 `true`，而同步其实跑不起来。用户会看到一个「已启用」
 * 却什么都不发生的界面。
 *
 * ⇒ 状态**从事实推**：有钥匙状态吗？钥匙解开了吗？选了连接器吗？连接器可用吗？
 * 每一步都是一个可观察的事实，合起来就是当前这一步。
 *
 * ## 七步（顺序即依赖）
 *
 * ```
 * no-connector      还没建任何连接器
 * no-connector-pick 有连接器但没选
 * connector-broken  选了但那条不可用（被删／没填全／认不出）
 * no-key            还没生成钥匙
 * locked            有钥匙但本机没解锁（换机器 / 钥匙串被清）
 * ready             一切就绪，可以同步
 * ```
 *
 * ⚠️ 只有 `ready` 时「立即同步」按钮才可用。其余状态各给一句**下一步该做什么**，
 *    而不是一句「未配置」。
 */
import type { ConnectorRef, ResolveResult } from '../connectors/connectors.ts'
import type { MsgId } from '../infra/msg.ts'

/** 同步页的一个状态 */
export type SyncPhase =
  | 'no-connector'
  | 'no-connector-pick'
  | 'connector-broken'
  | 'no-key'
  | 'locked'
  | 'ready'

/** 推导所需的事实（每一项都由调用方从真实来源取） */
export interface SyncFacts {
  /** 这台机器上一共有几条连接器 */
  connectorCount: number
  /** 这个库选中的连接器（库态；没有 ⇒ 未选） */
  selected: ConnectorRef | undefined
  /** 选中那条的解析结果（没选 ⇒ `undefined`） */
  resolved: ResolveResult | undefined
  /** 这个库有没有钥匙状态（`sync-key.json` 在不在） */
  hasKeyState: boolean
  /** 本机此刻有没有解开的 RK（钥匙串里有，或用户刚输入过） */
  unlocked: boolean
}

/** 推导结果：当前阶段 ＋ 一句「下一步做什么」的字典键 */
export interface SyncPhaseResult {
  phase: SyncPhase
  /** 给用户的一句话（字典键）；`ready` 时为 `null` */
  hint: MsgId | null
  /** 「立即同步」可不可用 */
  canSync: boolean
}

/**
 * **算当前阶段**。
 *
 * 顺序有讲究：先查「有没有连接器」（因为没连接器时「选哪个」是个空问题），
 * 再查选中项是否可用，再查钥匙。每一步都只在**前一步成立**时才有意义。
 */
export function syncPhaseOf(facts: SyncFacts): SyncPhaseResult {
  if (facts.connectorCount === 0) {
    return { phase: 'no-connector', hint: 'ui.sync.hint.noConnector', canSync: false }
  }
  if (!facts.selected) {
    return { phase: 'no-connector-pick', hint: 'ui.sync.hint.pickConnector', canSync: false }
  }
  if (!facts.resolved || !facts.resolved.ok) {
    return { phase: 'connector-broken', hint: 'ui.sync.hint.connectorBroken', canSync: false }
  }
  if (!facts.hasKeyState) {
    return { phase: 'no-key', hint: 'ui.sync.hint.noKey', canSync: false }
  }
  if (!facts.unlocked) {
    return { phase: 'locked', hint: 'ui.sync.hint.locked', canSync: false }
  }
  return { phase: 'ready', hint: null, canSync: true }
}

/** 连接器不可用时的那句话要更具体：三种失败对用户是三件事 */
export function brokenReasonOf(resolved: ResolveResult | undefined): 'missing' | 'unknown-kind' | 'incomplete' | null {
  if (!resolved || resolved.ok) return null
  return resolved.reason
}

/**
 * **同步页该显示哪几块**。
 *
 * 为什么不按阶段「只显示当前那块」：用户需要看到**整体**——他知道自己在第 2 步，
 * 也得知道后面还有几步。所以每块都画，只是未到的块收起动作、显示原因。
 */
export interface SyncSectionVisibility {
  /** 选连接器（一直显示：换连接器是随时可做的事） */
  connector: true
  /** 钥匙（一直显示：换机器后要在这里解锁） */
  key: true
  /** 同步动作与状态（只在 `ready` 时可点） */
  actions: boolean
}

export function syncSectionsOf(phase: SyncPhase): SyncSectionVisibility {
  return { connector: true, key: true, actions: phase === 'ready' }
}
