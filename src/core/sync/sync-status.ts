/**
 * 顶栏同步指示器的**纯判据**：给它一组事实，回答「看不看得见、什么语气、一句话、能不能同步」。
 *
 * 判据分两层：
 *   · **可见** = 有桥 ∧ 有同步意图（选过存到哪 / 有钥匙 / 同步过）。没有意图就不占顶栏——
 *     顶栏只放「已经在进行的事」，不放「你还没启用的能力」；首次配置走设置面。
 *   · **语气** = 正在同步 > 上次失败 > 锁定 > 配置缺口 > 附件未齐 > 就绪。
 *     配置缺口（没选存到哪、配置不全、没钥匙）不是错误，是「还没就绪」，用 warn 档。
 */
import type { MsgId } from '../infra/msg.ts'
import type { AssetGapNotice } from './asset-gaps.ts'
import type { SyncPhase } from './sync-phase.ts'

export type SyncTone = 'syncing' | 'ok' | 'idle' | 'locked' | 'warning' | 'error'

export interface SyncIndicatorFacts {
  phase: SyncPhase
  /** 这个库有没有同步意图（选过存到哪 / 有钥匙 / 同步过） */
  hasIntent: boolean
  /** 宿主有没有同步桥（web 无桥：不画） */
  hasBridge: boolean
  /** 手动同步正在进行 */
  busy: boolean
  /** 上一次手动同步的结果；`null` ＝ 还没试过 */
  lastResult: { ok: boolean; reason?: string } | null
  lastSyncAt: number | null
  assetGaps: readonly AssetGapNotice[]
}

export interface SyncIndicatorState {
  visible: boolean
  tone: SyncTone
  /** 一句话（tooltip / 浮层抬头） */
  label: MsgId
  /** 「立即同步」此刻可不可点 */
  canSync: boolean
}

export function syncIndicatorOf(f: SyncIndicatorFacts): SyncIndicatorState {
  const visible = f.hasBridge && f.hasIntent
  const canSync = f.phase === 'ready' && !f.busy
  if (!visible) return { visible: false, tone: 'idle', label: 'ui.sync.status.off', canSync: false }
  if (f.busy) return { visible: true, tone: 'syncing', label: 'ui.sync.status.syncing', canSync: false }
  if (f.lastResult && !f.lastResult.ok) {
    return { visible: true, tone: 'error', label: 'ui.sync.status.failed', canSync }
  }
  switch (f.phase) {
    case 'locked':
      return { visible: true, tone: 'locked', label: 'ui.sync.status.locked', canSync }
    case 'no-key':
      return { visible: true, tone: 'warning', label: 'ui.sync.status.noKey', canSync }
    case 'no-target':
    case 'incomplete':
      return { visible: true, tone: 'warning', label: 'ui.sync.status.unconfigured', canSync }
    case 'ready':
      if (f.assetGaps.length) return { visible: true, tone: 'warning', label: 'ui.sync.status.assetsPending', canSync }
      return f.lastSyncAt === null
        ? { visible: true, tone: 'idle', label: 'ui.sync.status.never', canSync }
        : { visible: true, tone: 'ok', label: 'ui.sync.status.synced', canSync }
  }
}

/** 时刻 → 人话（浮层只需要「刚才 / 几分钟前」这一档精度）；`now` 显式给出，判据可测 */
export function syncWhen(ms: number, now: number): { key: MsgId; args?: Record<string, string> } {
  const diff = now - ms
  if (diff < 60_000) return { key: 'ui.sync.justNow' }
  if (diff < 3_600_000) return { key: 'ui.sync.minutesAgo', args: { n: String(Math.floor(diff / 60_000)) } }
  return { key: 'ui.sync.lastAt', args: { when: new Date(ms).toLocaleString() } }
}
