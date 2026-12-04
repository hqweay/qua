/**
 * **同步页的状态推导**（纯函数，零 I/O、零 DOM）。
 *
 * 同步页不是一个表单，它是**一个状态机**：用户看到的那一屏由「这个库现在处于哪一步」
 * 决定。本文件把那一步算出来，UI 只负责画。
 *
 * ## 为什么状态要推导而不是存
 *
 * 若把「已启用同步」存成一个布尔，它立刻会与事实分叉：钥匙被删了、桶配置被清空、
 * 桶里的东西没了——布尔仍是 `true`，而同步其实跑不起来。
 *
 * ## 五步（顺序即依赖）
 *
 * ```
 * no-s3        这个库还没配 S3（往哪个桶去）
 * s3-incomplete 配了，但字段没填全或密钥不在本机钥匙串
 * no-key       还没生成库钥匙
 * locked       有钥匙但本机没解锁（换机器 / 钥匙串被清）
 * ready        一切就绪，可以同步
 * ```
 *
 * ⚠️ 只有 `ready` 时「立即同步」按钮才可用。其余状态各给一句**下一步该做什么**，
 * 而不是一句「未配置」。
 */

import type { MsgId } from '../infra/msg.ts'

/** 同步页的一个状态 */
export type SyncPhase = 'no-s3' | 's3-incomplete' | 'no-key' | 'locked' | 'ready'

/** 推导所需的事实（每一项都由调用方从真实来源取） */
export interface SyncFacts {
  /** 库设置里有没有 `sync-s3` 那一格 */
  hasS3Config: boolean
  /** 那一份配置能不能拿去同步（必填齐 ＋ 本机钥匙串里有密钥） */
  s3Complete: boolean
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
 * 顺序有讲究：先查「往哪个桶去」（没配 S3 时后面都无从谈起），再查钥匙。
 */
export function syncPhaseOf(facts: SyncFacts): SyncPhaseResult {
  if (!facts.hasS3Config) {
    return { phase: 'no-s3', hint: 'ui.sync.hint.noS3', canSync: false }
  }
  if (!facts.s3Complete) {
    return { phase: 's3-incomplete', hint: 'ui.sync.hint.s3Incomplete', canSync: false }
  }
  if (!facts.hasKeyState) {
    return { phase: 'no-key', hint: 'ui.sync.hint.noKey', canSync: false }
  }
  if (!facts.unlocked) {
    return { phase: 'locked', hint: 'ui.sync.hint.locked', canSync: false }
  }
  return { phase: 'ready', hint: null, canSync: true }
}

/* ------------------------------------------------------------ 一轮同步走哪条路 */

/**
 * **一轮同步的形态**（由事实推出，不靠 `if` 的交错）。
 *
 * 三种形态互斥且穷尽：
 *
 * ```
 * restore     用户选了一份快照恢复（fork 出来的新库）⇒ 先应用它，再拉尾巴
 * bootstrap   本地空库 / 刚加入已有库 ⇒ 先拉快照，不 push
 * incremental 正常一轮 ⇒ push 本地脏格，再 pull 别人的包
 * ```
 *
 * ## 为什么它要是一个推导，而不是散在 `runSyncOnce` 里的 `if`
 *
 * 三种形态的决定**分散在四个条件里**（`restoreRaw?.ok`、`joinPending`、
 * `!hasSyncedBefore && blocks.length === 0`、否则增量），而且每个分支各自重复
 * 「同步资产 → refresh → 清标记 → markSynced → return」这五步。改一处很容易漏掉
 * 另一处（实测：restore 与 bootstrap 两支的资产同步是逐字重复的）。
 *
 * 推导出来之后，编排只剩「按形态跑那一条路」，加形态不可能忘记接线。
 */
export type SyncMode = 'restore' | 'bootstrap' | 'incremental'

/** 推导所需的事实（每一项都由调用方从真实来源取，不由本函数去问） */
export interface SyncModeFacts {
  /** 主进程有没有「待恢复的快照」标记（用户点了恢复） */
  restorePending: boolean
  /** 主进程有没有「刚加入已有库」标记（这一轮必须 bootstrap，且不能 push） */
  joinPending: boolean
  /** 本进程这一轮之前同步过没有 */
  syncedThisSession: boolean
  /** 本地森林是不是空的（空 ⇒ 从没同步过，重放全部日志会很慢） */
  localEmpty: boolean
}

/**
 * **算这一轮该走哪条路**。
 *
 * 顺序即优先级：恢复是用户显式动作，压过一切；加入已有库次之（它必须 bootstrap
 * 且禁止 push，否则会把本地「今天一行」当内容推上去覆盖远端）；最后才是「空库冷
 * 启动」与「正常增量」。
 */
export function syncModeOf(facts: SyncModeFacts): SyncMode {
  if (facts.restorePending) return 'restore'
  if (facts.joinPending) return 'bootstrap'
  if (!facts.syncedThisSession && facts.localEmpty) return 'bootstrap'
  return 'incremental'
}
