/**
 * **同步页状态的判据**：每一步只在「前一步成立」时才被考虑。
 *
 * 这一组测试的价值不在「函数返回什么」，而在**顺序**——把「有没有钥匙」
 * 排到「有没有 S3 配置」前面，用户会先被要求生成钥匙，然后才发现桶都没填。
 * 那种顺序错误在代码里看不出来，只有把整张状态表跑一遍才看得见。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { syncModeOf, syncPhaseOf, type SyncFacts } from '../src/core/sync/sync-phase.ts'

const base: SyncFacts = {
  hasTarget: true,
  targetComplete: true,
  hasKeyState: true,
  unlocked: true,
}

test('ready：一切就绪', () => {
  const r = syncPhaseOf(base)
  assert.equal(r.phase, 'ready')
  assert.equal(r.canSync, true)
  assert.equal(r.hint, null)
})

test('no-target：还没选存到哪 ⇒ 先填「存到哪」', () => {
  const r = syncPhaseOf({ ...base, hasTarget: false, targetComplete: false })
  assert.equal(r.phase, 'no-target')
  assert.equal(r.canSync, false)
  assert.equal(r.hint, 'ui.sync.hint.noTarget')
})

test('incomplete：配了但不全（字段缺 / 密钥不在本机）', () => {
  const r = syncPhaseOf({ ...base, targetComplete: false })
  assert.equal(r.phase, 'incomplete')
  assert.equal(r.canSync, false)
  assert.equal(r.hint, 'ui.sync.hint.incomplete')
})

test('no-key：S3 配好了但还没生成钥匙', () => {
  const r = syncPhaseOf({ ...base, hasKeyState: false, unlocked: false })
  assert.equal(r.phase, 'no-key')
  assert.equal(r.hint, 'ui.sync.hint.noKey')
})

test('locked：有钥匙但本机没解锁（换机器 / 钥匙串被清）', () => {
  const r = syncPhaseOf({ ...base, unlocked: false })
  assert.equal(r.phase, 'locked')
  assert.equal(r.hint, 'ui.sync.hint.locked')
})

/* ------------------------------------------------------------ 顺序（真正的判据） */

test('顺序：没选存到哪 时，即使也没钥匙，先说「填 S3」', () => {
  const r = syncPhaseOf({ hasTarget: false, targetComplete: false, hasKeyState: false, unlocked: false })
  assert.equal(r.phase, 'no-target', '第一步该说的事，不是第四步的')
})

test('顺序：S3 不全时，即使也没钥匙，先说「补全 S3」', () => {
  const r = syncPhaseOf({ hasTarget: true, targetComplete: false, hasKeyState: false, unlocked: false })
  assert.equal(r.phase, 'incomplete', '钥匙晚于桶配置 —— 否则用户填完钥匙才发现桶填错了')
})

/* ------------------------------------------------------------ 一轮走哪条路 */

test('syncModeOf：恢复压过一切（用户显式动作）', () => {
  assert.equal(
    syncModeOf({ restorePending: true, joinPending: true, syncedThisSession: false, localEmpty: true }),
    'restore',
  )
})

test('syncModeOf：加入已有库压过空库冷启动（都必须 bootstrap，但不能 push）', () => {
  assert.equal(
    syncModeOf({ restorePending: false, joinPending: true, syncedThisSession: false, localEmpty: true }),
    'bootstrap',
  )
})

test('syncModeOf：本会话第一次且本地空 ⇒ 冷启动', () => {
  assert.equal(
    syncModeOf({ restorePending: false, joinPending: false, syncedThisSession: false, localEmpty: true }),
    'bootstrap',
  )
})

test('syncModeOf：本会话同步过 ⇒ 增量（即使库此刻是空的，也不该重新 bootstrap）', () => {
  /**
   * 判据是「**这一轮之前**同步过没有」，不是「库空不空」：同步过又变空（用户清空）
   * 仍走增量——重新 bootstrap 会把远端内容拉回来，等于撤销用户的清空。
   */
  assert.equal(
    syncModeOf({ restorePending: false, joinPending: false, syncedThisSession: true, localEmpty: true }),
    'incremental',
  )
})

test('syncModeOf：本地非空 ⇒ 增量（冷启动判据是空库，不是「没同步过」）', () => {
  assert.equal(
    syncModeOf({ restorePending: false, joinPending: false, syncedThisSession: false, localEmpty: false }),
    'incremental',
  )
})
