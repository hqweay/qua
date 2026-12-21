/**
 * 状态主语表的契约测试：
 *   1. 每个状态字段都被声明，且库/本机两分区不重不漏；
 *   2. 落盘形状由表派生——设备字节只装本机主语字段，库面只装库主语字段+折叠表；
 *   3. 装载时库主语只认库面（设备字节里的旧值不捡回来）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_PREFS,
  DEVICE_PREF_KEYS,
  LIBRARY_PREF_KEYS,
  STATE_SUBJECT,
  normalizePrefs,
} from '../src/core/infra/workspace.ts'
import { devicePrefsOf, libraryStateOf, mergeLibraryState } from '../src/core/storage/state-subject.ts'

test('主语表：每个状态字段都有声明（库/本机不重不漏）', () => {
  const prefKeys = new Set(Object.keys(normalizePrefs(undefined)))
  const declared = Object.keys(STATE_SUBJECT).filter((k) => k !== 'folded' && k !== 'bodyFolded')
  assert.deepEqual([...declared].sort(), [...prefKeys].sort(), '新增 Prefs 字段漏声明主语')
  assert.equal(STATE_SUBJECT.folded, 'library')
  assert.equal(STATE_SUBJECT.bodyFolded, 'library')

  const library = Object.keys(STATE_SUBJECT).filter(
    (k) => STATE_SUBJECT[k as keyof typeof STATE_SUBJECT] === 'library' && k !== 'folded' && k !== 'bodyFolded',
  )
  const device = Object.keys(STATE_SUBJECT).filter((k) => STATE_SUBJECT[k as keyof typeof STATE_SUBJECT] === 'device')
  assert.deepEqual([...LIBRARY_PREF_KEYS].sort(), library.sort())
  assert.deepEqual([...DEVICE_PREF_KEYS].sort(), device.sort())
  assert.equal(new Set([...LIBRARY_PREF_KEYS, ...DEVICE_PREF_KEYS]).size, prefKeys.size, '两个分区必须穷尽且不相交')
})

test('主语表：落盘形状由表派生——设备字节不含库主语字段，库面不含本机主语字段', () => {
  const state = {
    prefs: {
      ...DEFAULT_PREFS,
      theme: 'dark' as const,
      mountGroups: { 'journal:refs': 'tag' },
      mountViews: { 'journal:refs': 'table' as const },
      libraryKeys: { 'auto/one|null': 'mod+u' },
    },
    folded: { b1: true },
    bodyFolded: { b2: true },
  }
  const device = devicePrefsOf(state.prefs) as Record<string, unknown>
  const lib = libraryStateOf(state) as unknown as Record<string, unknown>

  for (const key of DEVICE_PREF_KEYS) assert.equal(key in device, true, `设备字节漏了本机字段 ${key}`)
  for (const key of LIBRARY_PREF_KEYS) assert.equal(key in device, false, `设备字节不应写库字段 ${key}`)
  assert.equal('folded' in device, false)
  assert.equal('bodyFolded' in device, false)

  const libKeys = new Set([
    ...LIBRARY_PREF_KEYS.map((k) => (k === 'libraryKeys' ? 'keys' : k)),
    'folded',
    'bodyFolded',
  ])
  assert.deepEqual(Object.keys(lib).sort(), [...libKeys].sort(), '库面形状必须恰好等于声明（含既有 keys 别名）')
  for (const key of DEVICE_PREF_KEYS) {
    if (key === 'keys') continue // 与库面 wire 别名 `keys` 同名（`libraryKeys` 的落盘名）
    assert.equal(key in lib, false, `库面不应写本机字段 ${key}`)
  }

  const merged = mergeLibraryState(device, lib)
  assert.equal(merged.prefs.theme, 'dark')
  assert.deepEqual(merged.prefs.mountGroups, { 'journal:refs': 'tag' }, 'mountGroups 是库主语：从库面回来')
  assert.deepEqual(merged.prefs.mountViews, { 'journal:refs': 'table' })
  assert.deepEqual(merged.prefs.libraryKeys, { 'auto/one|null': 'mod+u' })
  assert.deepEqual(merged.folded, { b1: true })
  assert.deepEqual(merged.bodyFolded, { b2: true })
})

test('主语表：装载时库主语只认库面（设备字节里的旧值不捡回来）', () => {
  const legacyDevice = {
    prefs: {
      ...DEFAULT_PREFS,
      theme: 'light' as const,
      mountGroups: { 'journal:refs': 'tag' },
      mountViews: { 'journal:refs': 'table' as const },
    },
    folded: { stale: true },
    bodyFolded: { stale: true },
  }
  const merged = mergeLibraryState(legacyDevice.prefs, null)
  assert.equal(merged.prefs.theme, 'light', '本机主语字段从设备字节来')
  assert.deepEqual(merged.prefs.mountGroups, {}, '库面无值 ⇒ 回落默认，不捡设备孤儿')
  assert.deepEqual(merged.prefs.mountViews, {})
  assert.deepEqual(merged.folded, {})
  assert.deepEqual(merged.bodyFolded, {})
})
