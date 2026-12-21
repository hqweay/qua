/**
 * **侧槽摆放折叠的持久化与隔离**（dock placement fold）。
 *
 * 重点钉四件事：
 *   · 折叠快照/差量原语只翻真的变了的位，`folded`/`bodyFolded` 两层都在；
 *   · 每份摆放（侧别 + tab + block）各读各写 `DockPrefs.windowFolds`，互不影响；
 *   · 归一化只保留 `true` 位、空表不落键，重启后原样回来；
 *   · 窗口卡不再订阅/回写正文折叠（没有共享 foldSync 桥）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  applyFoldDeltaToSnapshot,
  cloneFoldSnapshot,
  diffFoldSnapshots,
  foldSnapshotOf,
  hasFoldDelta,
  type FoldSnapshot,
} from '../src/core/views/fold-sync.ts'
import { createDockWindowFolds } from '../src/app/wiring/dock-window-folds.ts'
import { normalizePrefs } from '../src/core/storage/prefs.ts'
import type { Prefs } from '../src/core/infra/workspace.ts'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('diffFoldSnapshots：两层表各自算变了的位，展开是 false，不动的位不进差量', () => {
  const prev: FoldSnapshot = { folded: { a: true, b: true }, bodyFolded: { x: true } }
  const next: FoldSnapshot = { folded: { a: true, c: true }, bodyFolded: { x: true } }
  const delta = diffFoldSnapshots(prev, next)
  assert.deepEqual(delta, {
    folded: { b: false, c: true },
    bodyFolded: {},
  })
  assert.equal(hasFoldDelta(delta), true)
  assert.equal(hasFoldDelta({ folded: {}, bodyFolded: {} }), false)
  assert.deepEqual(foldSnapshotOf({}), { folded: {}, bodyFolded: {} }, '缺表按空表算')
  const copy = cloneFoldSnapshot(prev)
  copy.folded.a = true
  assert.notEqual(copy.folded, prev.folded, '快照拷贝不共享表对象')
})

test('applyFoldDeltaToSnapshot：只改真的变了的位，保留未涉及的键，空表坚持只记 true', () => {
  const before: FoldSnapshot = { folded: { keep: true, b: true }, bodyFolded: { bodyKeep: true } }
  const after = applyFoldDeltaToSnapshot(before, {
    folded: { b: false, c: true, keep: true },
    bodyFolded: { bodyKeep: false, bodyNew: true },
  })
  assert.deepEqual(after.folded, { keep: true, c: true })
  assert.deepEqual(after.bodyFolded, { bodyNew: true })
  assert.deepEqual(before.folded, { keep: true, b: true }, '输入快照不被原地改写')
})

test('同一块的不同摆放（左右 / 同侧不同页签）各写各的折叠表，互不广播也不碰正文', () => {
  const prefs = {
    dock: {
      left: { tabs: [{ id: 'home' }, { id: 'tab-2' }], activeTab: 'home' },
      right: { tabs: [{ id: 'home' }], activeTab: 'home' },
      windowFolds: {},
    },
  } as unknown as Prefs
  let saves = 0
  const schedule = (): void => {
    saves++
  }
  const left = createDockWindowFolds('left', () => prefs, schedule)
  const right = createDockWindowFolds('right', () => prefs, schedule)

  left.commit('home', 'blk', { folded: { child: true }, bodyFolded: {} })
  assert.deepEqual(left.read('home', 'blk'), { folded: { child: true }, bodyFolded: {} })
  assert.deepEqual(left.read('tab-2', 'blk'), { folded: {}, bodyFolded: {} }, '同侧另一页签是另一份摆放')
  assert.deepEqual(right.read('home', 'blk'), { folded: {}, bodyFolded: {} }, '另一侧是另一份摆放')
  assert.deepEqual(Object.keys(prefs.dock.windowFolds), ['left:home:blk'], '只写自己那一格')

  right.commit('home', 'blk', { folded: {}, bodyFolded: { code: true } })
  assert.deepEqual(left.read('home', 'blk'), { folded: { child: true }, bodyFolded: {} }, '另一侧改动不影响这一侧')
  assert.deepEqual(right.read('home', 'blk'), { folded: {}, bodyFolded: { code: true } })

  left.commit('home', 'blk', { folded: { child: false }, bodyFolded: {} })
  assert.equal('left:home:blk' in prefs.dock.windowFolds, false, '全部展开后删键，不留空表')
  assert.equal(saves, 3)
  const first = left.read('home', 'blk')
  first.folded.injected = true
  assert.deepEqual(left.read('home', 'blk'), { folded: {}, bodyFolded: {} }, 'read 返回拷贝，改它不污染落盘')
})

test('normalizePrefs：windowFolds 只保留 true 位、空表/坏形状丢掉；存了再读原样回来', () => {
  const p = normalizePrefs({
    dock: {
      windowFolds: {
        'left:home:b1': { folded: { a: true, junk: false }, bodyFolded: { body: true, nope: 'yes' } },
        'right:home:b1': { folded: {}, bodyFolded: {} },
        '': { folded: { a: true } },
        bad: { folded: ['a'] },
      },
    } as unknown as Prefs['dock'],
  })
  assert.deepEqual(p.dock.windowFolds, {
    'left:home:b1': { folded: { a: true }, bodyFolded: { body: true } },
  })
  assert.deepEqual(normalizePrefs({ dock: p.dock }).dock.windowFolds, p.dock.windowFolds)
  assert.deepEqual(normalizePrefs(undefined).dock.windowFolds, {}, '缺字段 ⇒ 空表')
})

test('装配契约：窗口按摆放读/提交折叠差量，不订阅正文、不回写正文', () => {
  const windows = read('src/ui/dock/dock-windows.ts')
  const folds = read('src/app/wiring/dock-window-folds.ts')
  const menus = read('src/app/wiring/dock-menus.ts')
  const main = read('src/main.ts')
  const docks = read('src/app/wiring/docks.ts')

  assert.match(windows, /folds: DockWindowFoldPort/, '窗口管理器依赖按摆放折叠端口')
  assert.match(windows, /const folds = this\.deps\.folds\.read\(tabId, blockId\)/, '建窗口时读这一摆放自己的折叠态')
  assert.match(windows, /initialFolded: folds\.folded,[\s\S]*?initialBodyFolded: folds\.bodyFolded/, '两张初始折叠表都交给窗口编辑器')
  assert.match(windows, /const source = this\.deps\.folds\.read\(entry\.tabId, blockId\)[\s\S]*?unfoldForContext\(source\.folded, plan\.covers/, '上下文展开以这一摆放的表为基准做投影')
  assert.match(windows, /bodyFolded: \{ \.\.\.source\.bodyFolded \}/, 'applyPlan 重载不丢只收身体那张表')
  assert.match(windows, /reportFolds\([^,]+, kind\)[\s\S]*?diffFoldSnapshots\(entry\.folds, next\)[\s\S]*?this\.deps\.folds\.commit\(entry\.tabId, entry\.blockId, delta\)/, '窗口卡折叠变化只提交到这一摆放')
  assert.doesNotMatch(windows, /folds\.subscribe|applyExternalFoldDelta|applyFolds\(/, '不再订阅/广播正文折叠')
  assert.doesNotMatch(windows, /FoldSyncPort/, '共享 foldSync 端口已移除')

  assert.match(menus, /folds: createDockWindowFolds\(side, deps\.prefs, deps\.scheduleDeviceSave\)/, '每个侧槽各建一份按摆放折叠端口')
  assert.doesNotMatch(menus, /FoldSyncPort|deps\.folds/, '卡菜单不再接共享折叠桥')
  assert.match(folds, /cardInstanceId\(side, tabId \?\? activeDockTab\(prefs\(\)\.dock\[side\]\)\.id, blockId\)/, '摆放键含侧别、页签、块 id')
  assert.match(folds, /dock\.windowFolds\[key\]|delete dock\.windowFolds\[key\]/, '读写 DockPrefs.windowFolds')

  assert.doesNotMatch(main, /createFoldSync|foldSync/, '正文编辑器不再建/推共享折叠桥')
  assert.match(docks, /cardInstanceId\(side, tabId, blockId\)/, '摆放清理键与窗口实例身份同源')
  assert.doesNotMatch(read('src/view/editor/editor.ts'), /applyExternalFoldDelta/, '编辑器不再接外部折叠差量')
})
