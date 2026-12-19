/**
 * **演示库的槽布局**（`seedDock()`，设备侧种子）。
 *
 * 为什么值得钉：演示盘是「第一次打开看到什么」的一部分——盘不在，收纳盘这个能力
 * 在演示里就等于不存在；快捷卡指错，访客点进去是悬空。这里同时钉**有**（盘在默认布局
 * 的正确位置上）、**指得到**（确定性 id 的目标块真的在种子里）与**不污染**
 * （追加只进演示 dock，共享的 `DEFAULT_DOCK` 一根汗毛不动）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { seedDock, seedSavedSearches, seedWorkspace } from '../src/core/infra/seed.ts'
import { SEED_FEATURE_BOARD_ID, SEED_INPUT_NOTES_ID, SEED_TRAY_ID } from '../src/core/fixtures/seed.ts'
import { DEFAULT_DOCK, DEFAULT_PREFS, type DockEntry } from '../src/core/storage/prefs.ts'
import { dockKey } from '../src/core/views/dock.ts'

test('演示 dock：默认布局追加一只收纳盘，位置在快捷排与库卡之间', () => {
  const dock = seedDock()
  const cards = dock.left.tabs[0]!.cards
  const tray = cards.find((e): e is Extract<DockEntry, { kind: 'tray' }> => e.kind === 'tray')
  assert.ok(tray, `左槽应有一只演示盘：${JSON.stringify(cards)}`)
  // 位置：插在快捷排（cmd）之后、第一张大卡（库）之前——盘显眼，但不挤掉快捷与库卡
  const at = cards.findIndex((e) => e.kind === 'tray')
  assert.ok(cards.slice(0, at).every((e) => e.kind === 'cmd'), '盘应紧跟快捷排')
  assert.deepEqual(cards[at + 1], { kind: 'derived', card: 'library' }, '盘后第一张应是库卡')
  assert.equal(tray.id, SEED_TRAY_ID)
  assert.ok(tray.title !== undefined && tray.title !== '', '演示盘应有名字（卡头留守的是上下文）')
  // 右槽照默认（回收站）：演示盘只动左槽
  assert.deepEqual(
    dock.right.tabs[0]!.cards.map(dockKey),
    DEFAULT_DOCK.right.tabs[0]!.cards.map(dockKey),
    '右槽不该被演示盘牵连',
  )
})

test('演示盘成员：只收叶子快捷卡，目标块按确定性 id 真的在种子里', () => {
  const tray = seedDock().left.tabs[0]!.cards.find((e) => e.kind === 'tray') as Extract<DockEntry, { kind: 'tray' }>
  for (const m of tray.cards) {
    assert.ok(m.kind === 'shortcut', `演示盘只收快捷卡：${JSON.stringify(m)}`)
  }
  const targets = tray.cards.map((m) => (m.kind === 'shortcut' ? m.block : ''))
  assert.deepEqual(targets.sort(), [SEED_FEATURE_BOARD_ID, SEED_INPUT_NOTES_ID].sort())
  // 建库与设备状态分开调用，id 必须两边一致——目标不在种子里就是一颗悬空的快捷卡
  const blocks = seedWorkspace().blocks
  for (const target of targets) {
    assert.ok(blocks.some((b) => b.id === target), `快捷卡的目标块应在种子里：${target}`)
  }
})

test('演示盘是追加，不是改写：共享的 `DEFAULT_DOCK` 不被污染', () => {
  seedDock()
  assert.equal(DEFAULT_DOCK.left.tabs[0]!.cards.some((e) => e.kind === 'tray'), false, '默认布局不该长出演示盘')
  assert.equal(DEFAULT_DOCK.left.tabs[0]!.cards.length, 5, '默认左槽是两颗快捷＋库／日历／归属树；其余窗口级命令住顶栏')
  assert.deepEqual(
    DEFAULT_DOCK.topbar.leftTools.map(dockKey),
    ['cmd:core.history/back', 'cmd:core.history/forward'],
    '默认红区：前进后退',
  )
  assert.deepEqual(
    DEFAULT_DOCK.topbar.left.map(dockKey),
    ['cmd:core.search/open', 'cmd:core.journal/today', 'cmd:core.command-palette/show'],
    '默认中段左段：搜索、今天、命令面板',
  )
  assert.deepEqual(DEFAULT_DOCK.topbar.right.map(dockKey), ['cmd:core.settings/open'], '默认下行右端：设置')
  assert.deepEqual(DEFAULT_DOCK.topbar.rightTools, [], '上行右端默认只留 … 添加入口，不带固定命令')
})

test('演示 dock 拷贝顶栏四区默认项时不共享数组引用', () => {
  const dock = seedDock()
  dock.topbar.leftTools.push({ kind: 'cmd', command: 'x' })
  dock.topbar.rightTools.push({ kind: 'cmd', command: 'w' })
  dock.topbar.left.push({ kind: 'cmd', command: 'y' })
  dock.topbar.right.push({ kind: 'cmd', command: 'z' })
  assert.equal(DEFAULT_DOCK.topbar.leftTools.length, 2, '演示 dock 不应改动共享默认红区')
  assert.equal(DEFAULT_DOCK.topbar.rightTools.length, 0, '演示 dock 不应改动共享默认上行右端区')
  assert.equal(DEFAULT_DOCK.topbar.left.length, 3, '演示 dock 不应改动共享默认下行左段')
  assert.equal(DEFAULT_DOCK.topbar.right.length, 1, '演示 dock 不应改动共享默认下行右端')
})

test('演示书签：两条真的能搜到东西的词，id 稳定、不重复', () => {
  const saved = seedSavedSearches()
  assert.ok(saved.length >= 2, `演示库应有保存的搜索：${JSON.stringify(saved)}`)
  const ids = new Set(saved.map((s) => s.id))
  const queries = new Set(saved.map((s) => s.query))
  assert.equal(ids.size, saved.length, '每条书签的 id 唯一（否则删一条会连坐）')
  assert.equal(queries.size, saved.length, '同一查询只留一条')
  for (const s of saved) assert.ok(s.query.trim() !== '' && s.id !== '', `书签的形状要完整：${JSON.stringify(s)}`)
})

test('演示书签是设备/库态追加：共享的 `DEFAULT_PREFS` 不被污染', () => {
  seedSavedSearches()
  assert.deepEqual(DEFAULT_PREFS.savedSearches, [], '默认偏好不该长出演示书签')
})
