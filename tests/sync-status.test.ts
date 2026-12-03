/**
 * 顶栏同步指示器的纯判据：
 * · 看得见 = 有桥 ∧ 有同步意图；没有意图不占顶栏；
 * · 语气按「运行状态 > 配置缺口」排序；正在同步/失败不能被配置缺口盖过去；
 * · 只有 ready 且不忙时「立即同步」才可点；失败后仍可重试。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { syncIndicatorOf, syncWhen, type SyncIndicatorFacts } from '../src/core/sync/sync-status.ts'

const BASE: SyncIndicatorFacts = {
  phase: 'ready',
  hasIntent: true,
  hasBridge: true,
  busy: false,
  lastResult: null,
  lastSyncAt: 1_700_000_000_000,
}

test('无桥 / 无同步意图：指示器不占顶栏', () => {
  assert.equal(syncIndicatorOf({ ...BASE, hasBridge: false }).visible, false)
  assert.equal(syncIndicatorOf({ ...BASE, hasIntent: false }).visible, false)
  // 即使阶段是 ready，没配过也不出现（顶栏只放已经在进行的事）
  assert.equal(syncIndicatorOf({ ...BASE, hasIntent: false }).visible, false)
})

test('就绪：同步过是 ok，没同步过是 idle；两种都可点「立即同步」', () => {
  const ok = syncIndicatorOf(BASE)
  assert.deepEqual(ok, { visible: true, tone: 'ok', label: 'ui.sync.status.synced', canSync: true })
  const idle = syncIndicatorOf({ ...BASE, lastSyncAt: null })
  assert.deepEqual(idle, { visible: true, tone: 'idle', label: 'ui.sync.status.never', canSync: true })
})

test('正在同步：盖过一切（包括上次失败），且不能再点', () => {
  const st = syncIndicatorOf({ ...BASE, busy: true, lastResult: { ok: false, reason: 'boom' } })
  assert.equal(st.tone, 'syncing')
  assert.equal(st.canSync, false)
  assert.equal(st.label, 'ui.sync.status.syncing')
})

test('上次失败：error，但 ready 时仍允许重试', () => {
  const st = syncIndicatorOf({ ...BASE, lastResult: { ok: false, reason: 'boom' } })
  assert.equal(st.tone, 'error')
  assert.equal(st.label, 'ui.sync.status.failed')
  assert.equal(st.canSync, true)
})

test('锁定 / 连接器坏 / 没钥匙 / 没选连接器：各说各的配置缺口，都不能点同步', () => {
  const locked = syncIndicatorOf({ ...BASE, phase: 'locked' })
  assert.deepEqual([locked.tone, locked.label, locked.canSync], ['locked', 'ui.sync.status.locked', false])
  const broken = syncIndicatorOf({ ...BASE, phase: 'connector-broken' })
  assert.deepEqual([broken.tone, broken.label, broken.canSync], ['warning', 'ui.sync.status.broken', false])
  const noKey = syncIndicatorOf({ ...BASE, phase: 'no-key' })
  assert.deepEqual([noKey.tone, noKey.label, noKey.canSync], ['warning', 'ui.sync.status.noKey', false])
  const none = syncIndicatorOf({ ...BASE, phase: 'no-connector' })
  assert.deepEqual([none.tone, none.label, none.canSync], ['warning', 'ui.sync.status.unconfigured', false])
  const unpicked = syncIndicatorOf({ ...BASE, phase: 'no-connector-pick' })
  assert.deepEqual([unpicked.tone, unpicked.label, unpicked.canSync], ['warning', 'ui.sync.status.unconfigured', false])
})

test('相对时间：分钟以内 / 小时以内 / 更早三档（now 显式给，判据可测）', () => {
  const now = 10_000_000
  assert.deepEqual(syncWhen(now - 5_000, now), { key: 'ui.sync.justNow' })
  assert.deepEqual(syncWhen(now - 5 * 60_000, now), { key: 'ui.sync.minutesAgo', args: { n: '5' } })
  const old = syncWhen(now - 2 * 3_600_000, now)
  assert.equal(old.key, 'ui.sync.lastAt')
  assert.equal(typeof old.args?.when, 'string')
})
