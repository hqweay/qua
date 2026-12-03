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
