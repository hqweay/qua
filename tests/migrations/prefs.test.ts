/**
 * 设备偏好的显式旧形状迁移（migrations.ts）：只改旧形状，当前形状原样。
 * 旧数据淘汰后删除迁移步骤；这里同时钉住 normalizePrefs 的唯一接入点。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { migratePrefs } from '../../src/core/migrations/prefs.ts'
import { normalizePrefs } from '../../src/core/storage/prefs.ts'

test('filterPresets 旧条件原子迁到当前形状', () => {
  const out = migratePrefs({
    filterPresets: [{ id: 'f1', name: '旧筛选', where: { today: { offset: 0 } } }],
  }) as { filterPresets: { where: unknown }[] }
  assert.deepEqual(out.filterPresets[0]?.where, { prop: { id: '_date', eq: { rel: { days: 0 } } } })
  const stable = { filterPresets: [{ id: 'f2', name: '新筛选', where: { search: { match: '计划' } } }] }
  assert.equal(migratePrefs(stable), stable, '当前形状不改写')
})

test('calendar.weekNumbers 旧 boolean 迁到当前 auto；当前 auto/off 原样；坏输入不碰', () => {
  assert.deepEqual(migratePrefs({ calendar: { weekNumbers: false, lunar: false } }), {
    calendar: { weekNumbers: 'auto', lunar: false },
  })
  assert.deepEqual(migratePrefs({ calendar: { weekNumbers: true } }), {
    calendar: { weekNumbers: 'auto' },
  })
  const off = { calendar: { weekNumbers: 'off' } }
  assert.equal(migratePrefs(off), off, '当前形状不改写')
  const bad = { calendar: { weekNumbers: 'yes' } }
  assert.equal(migratePrefs(bad), bad, '坏形状交给 normalize 兜底')
  assert.equal(migratePrefs(undefined), undefined)
  assert.equal(migratePrefs(null), null)
  const noCalendar = { calendar: null }
  assert.equal(migratePrefs(noCalendar), noCalendar, '非对象 calendar 原样交回')
})

test('normalizePrefs 走显式迁移后再归一：旧设备偏好升级到当前形状', () => {
  const prefs = normalizePrefs({ calendar: { weekStart: 'sun', weekNumbers: false } } as never)
  assert.equal(prefs.calendar.weekNumbers, 'auto')
  assert.equal(prefs.calendar.weekStart, 'sun')
})
