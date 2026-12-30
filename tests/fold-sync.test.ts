/**
 * 折叠原语、正文共享折叠桥（反链等表面仍用）与侧槽摆放折叠隔离的契约。
 *
 * 重点钉五件事：
 *   · 差量只含真的翻了的位，`folded`/`bodyFolded` 两层都在；
 *   · 正文 ↔ 共享视图的 `FoldSyncPort` 仍原样工作（反链分支依赖它）；
 *   · 侧槽块窗口卡按摆放（侧别 + tab + block）各读各写 `DockPrefs.windowFolds`，不接共享桥；
 *   · 归一化只保留 `true` 位、空表不落键，重启后原样回来；
 *   · 窗口卡创建/重开与正文变化不共享折叠真相。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  applyFoldDeltaToDoc,
  applyFoldDeltaToSnapshot,
  cloneFoldSnapshot,
  diffFoldSnapshots,
  effectiveFoldSnapshotOf,
  foldSnapshotOf,
  hasFoldDelta,
  type FoldDelta,
  type FoldSnapshot,
} from '../src/core/views/fold-sync.ts'
import { unfoldForContext } from '../src/core/views/context-expand.ts'
import { createFoldSync } from '../src/app/wiring/fold-sync.ts'
import { createDockWindowFolds } from '../src/app/wiring/dock-window-folds.ts'
import { normalizePrefs } from '../src/core/storage/prefs.ts'
import { findPath } from '../src/core/model/tree.ts'
import type { Block, Doc } from '../src/core/model/model.ts'
import type { Prefs } from '../src/core/infra/workspace.ts'
import type { BlockEditor } from '../src/view/editor/editor.ts'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const mk = (id: string, children: Block[] = []): Block => ({ id, content: [], children, created: 0, modified: 0 })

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

test('applyFoldDeltaToDoc：只改真的变了的位，换新表对象，保留未涉及的键', () => {
  const doc: Doc = { roots: [], folded: { keep: true, b: true }, bodyFolded: { bodyKeep: true } }
  const before = doc.folded
  const changed = applyFoldDeltaToDoc(doc, {
    folded: { b: false, c: true, keep: true },
    bodyFolded: { bodyKeep: false, bodyNew: true },
  })
  assert.equal(changed, true)
  assert.notEqual(doc.folded, before, '折叠表按新对象换代，渲染缓存身份对账才看得见')
  assert.deepEqual(doc.folded, { keep: true, c: true })
  assert.deepEqual(doc.bodyFolded, { bodyNew: true })
  assert.equal(
    applyFoldDeltaToDoc(doc, { folded: { c: true }, bodyFolded: { bodyNew: true } }),
    false,
    '目标位已经一致 ⇒ 无变化，不白画',
  )
})

test('applyFoldDeltaToDoc：显式收起聚焦根时清 focusRootOpen（与 writeFold 同一口径）', () => {
  const doc: Doc = { roots: [], folded: {}, focusRootId: 'root', focusRootOpen: true }
  assert.equal(applyFoldDeltaToDoc(doc, { folded: { root: true }, bodyFolded: {} }), true)
  assert.equal(doc.folded?.root, true)
  assert.equal(doc.focusRootOpen, undefined)
})

test('effectiveFoldSnapshotOf：复制根/隐藏后代/身体全表，但不让聚焦根强制展开被原始表覆盖', () => {
  const sha = mk('s1')
  const child = mk('child', [sha])
  const root = mk('root', [child])
  const doc: Doc = {
    roots: [root],
    folded: { root: true, child: true, sha: true },
    bodyFolded: { root: true, child: true },
    focusRootId: 'root',
    focusRootOpen: true,
  }
  assert.deepEqual(effectiveFoldSnapshotOf(doc), {
    folded: { child: true, sha: true },
    bodyFolded: { child: true },
  }, '聚焦根强制展开，隐藏后代与身体折叠仍在快照里')
  delete doc.focusRootOpen
  assert.deepEqual(effectiveFoldSnapshotOf(doc), {
    folded: { root: true, child: true, sha: true },
    bodyFolded: { root: true, child: true },
  }, '显式折过聚焦根后根折叠进入快照')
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

test('上下文展开只是窗口卡的投影：展开路径不回写正文，用户后续折叠只提交自己那一位', () => {
  const a1 = mk('a1')
  const a = mk('a', [a1])
  const p = mk('p', [a])
  const forest = [p]
  const pathOf = (id: string): readonly Block[] => findPath(forest, id) ?? []
  const canonical: FoldSnapshot = { folded: { p: true, a: true, a1: true }, bodyFolded: {} }
  const projected = unfoldForContext(canonical.folded, new Map([['p', ['a1']]]), pathOf)
  assert.deepEqual(projected, { a1: true }, '上下文根与中间祖先被临时打开')
  assert.deepEqual(canonical.folded, { p: true, a: true, a1: true }, '投影不改正文那份真相')

  const doc: Doc = { roots: [p], folded: { ...(projected ?? {}) } }
  // 用户在窗口卡里展开命中行 a1：只翻了 a1，祖先 p/a 的折叠仍留在正文里
  const afterUser: FoldSnapshot = { folded: {}, bodyFolded: {} }
  const delta = diffFoldSnapshots(foldSnapshotOf(doc), afterUser)
  assert.deepEqual(delta, { folded: { a1: false }, bodyFolded: {} })
  applyFoldDeltaToDoc(doc, delta)
  const canonicalDoc: Doc = { roots: [p], folded: { ...canonical.folded } }
  applyFoldDeltaToDoc(canonicalDoc, delta)
  assert.deepEqual(canonicalDoc.folded, { p: true, a: true }, '上下文祖先的折叠不被投影抹掉')
})

test('FoldSync：共享桥的提交落到正文并广播，正文变化推给订阅者，重复差量不空转', () => {
  const main = {
    doc: { roots: [], folded: {}, bodyFolded: {} } as Doc,
    emitted: [] as string[],
    applyExternalFoldDelta(delta: FoldDelta): boolean {
      return applyFoldDeltaToDoc(this.doc, delta)
    },
    emitChange(kind: string): void {
      this.emitted.push(kind)
    },
  }
  const sync = createFoldSync(() => main as unknown as BlockEditor)
  const received: FoldDelta[] = []
  const off = sync.subscribe((delta) => received.push(delta))

  const initial = sync.read()
  assert.deepEqual(initial, { folded: {}, bodyFolded: {} }, '初读正文当前折叠')
  assert.notEqual(initial.folded, main.doc.folded, 'read 返回拷贝，调用方改投影不连累正文')

  sync.commit({ folded: { x: true }, bodyFolded: { y: true } })
  assert.deepEqual(main.doc.folded, { x: true }, '提交落到正文')
  assert.deepEqual(main.doc.bodyFolded, { y: true }, '只收身体那层也同步')
  assert.deepEqual(main.emitted, ['view'], '走正文变更出口落盘/刷新')
  assert.deepEqual(received, [{ folded: { x: true }, bodyFolded: { y: true } }], '广播正文真正变化的位')

  received.length = 0
  sync.commit({ folded: { x: true }, bodyFolded: {} })
  assert.deepEqual(main.emitted, ['view'], '正文没变不重复发变更')

  // 正文自己翻一位：notifyFromMain 把差量推给订阅者
  main.doc.folded = { x: true, z: true }
  sync.notifyFromMain()
  assert.deepEqual(received, [{ folded: { z: true }, bodyFolded: {} }])
  off()
  main.doc.folded = {}
  sync.notifyFromMain()
  assert.equal(received.length, 1, '退订后不再收到')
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
  const editor = read('src/view/editor/editor.ts')

  assert.match(windows, /folds: DockWindowFoldPort/, '窗口管理器依赖按摆放折叠端口')
  assert.match(windows, /const folds = this\.deps\.folds\.read\(tabId, blockId\)/, '建窗口时读这一摆放自己的折叠态')
  assert.match(windows, /initialFolded: folds\.folded,[\s\S]*?initialBodyFolded: folds\.bodyFolded/, '两张初始折叠表都交给窗口编辑器')
  assert.match(windows, /const source = this\.deps\.folds\.read\(entry\.tabId, blockId\)[\s\S]*?unfoldForContext\(source\.folded, plan\.covers/, '上下文展开以这一摆放的表为基准做投影')
  assert.match(windows, /bodyFolded: \{ \.\.\.source\.bodyFolded \}/, 'applyPlan 重载不丢只收身体那张表')
  assert.match(windows, /reportFolds\([^,]+, kind\)[\s\S]*?diffFoldSnapshots\(entry\.folds, next\)[\s\S]*?this\.deps\.folds\.commit\(entry\.tabId, entry\.blockId, delta\)/, '窗口卡折叠变化只提交到这一摆放')
  assert.doesNotMatch(windows, /folds\.subscribe|applyExternalFoldDelta|applyFolds\(|FoldSyncPort/, '侧栏窗口不订阅/不回写共享折叠桥')

  assert.match(menus, /folds: createDockWindowFolds\(side, deps\.prefs, deps\.scheduleDeviceSave\)/, '每个侧槽各建一份按摆放折叠端口')
  assert.doesNotMatch(menus, /FoldSyncPort|deps\.folds/, '卡菜单不向侧栏窗口传共享折叠桥')
  assert.match(folds, /cardInstanceId\(side, tabId \?\? activeDockTab\(prefs\(\)\.dock\[side\]\)\.id, blockId\)/, '摆放键含侧别、页签、块 id')
  assert.match(folds, /dock\.windowFolds\[key\]|delete dock\.windowFolds\[key\]/, '读写 DockPrefs.windowFolds')

  // 共享桥仍留给正文 ↔ 反链等表面，只是不接给侧栏窗口；编辑器保留外部差量入口
  assert.match(main, /const foldSync = createFoldSync\(\(\) => mainEd\)/, '正文共享折叠桥保留')
  assert.match(main, /if \(kind !== 'text'\) foldSync\.notifyFromMain\(\)/, '正文变化仍推给共享桥订阅者')
  const cardMenusAt = main.indexOf('menus = setupCardMenus({')
  const dockSlotAt = main.indexOf('const dockLeft = mountDockSlot(', cardMenusAt)
  assert.ok(cardMenusAt >= 0 && dockSlotAt > cardMenusAt, '定位侧栏卡菜单装配段')
  assert.doesNotMatch(main.slice(cardMenusAt, dockSlotAt), /folds\s*:/, '共享桥不传给侧栏卡菜单/窗口依赖')
  assert.match(editor, /applyExternalFoldDelta\(delta: FoldDelta\): boolean[\s\S]*?applyFoldDeltaToDoc\(this\.doc, delta\)/, '编辑器保留外部折叠差量入口')
  const externalFoldAt = editor.indexOf('applyExternalFoldDelta(delta: FoldDelta): boolean')
  const externalFoldEnd = editor.indexOf('\n  /**', externalFoldAt)
  const externalFold = editor.slice(externalFoldAt, externalFoldEnd)
  assert.match(externalFold, /caretLostByFold\(\)/, '同步折叠先识别被隐藏的当前 caret')
  assert.match(externalFold, /this\.ownFocus\(\)[\s\S]*?settleCaretAfterFold\(/, '只有原编辑器仍聚焦才投影 caret；失焦时只清模型状态')
  const caretLostAt = editor.indexOf('private caretLostByFold(): boolean')
  const caretLostEnd = editor.indexOf('\n  }', caretLostAt)
  assert.match(editor.slice(caretLostAt, caretLostEnd), /!this\.rowOf\(s\.aBlock\) \|\| !this\.rowOf\(s\.hBlock\)/, '跨行选择任一端被折叠都要收拢')

  assert.match(docks, /cardInstanceId\(side, tabId, blockId\)/, '摆放清理键与窗口实例身份同源')

  // 新增摆放一次性复制来源生效快照；已有摆放不覆盖；同侧复制也带源摆放状态
  assert.match(docks, /function openWindow\([\s\S]*?sourceSnapshot\?: FoldSnapshot \| null[\s\S]*?deps\.sourceFolds\(blockId\)/, '打开入口在落地那一刻取来源快照')
  assert.match(docks, /if \(!findDock\(tab\.cards, key\)\) \{[\s\S]*?const source = sourceSnapshot === undefined \? deps\.sourceFolds\(blockId\) : sourceSnapshot[\s\S]*?dock\.windowFolds\[windowFoldKey\(side, tab\.id, key\)\] = cloneFoldSnapshot\(source\)/, '新摆放写入副本；已有摆放分支不写')
  assert.match(docks, /copyWindowFold\(src\.side, src\.tabId, side, tabId, entry\)/, '同侧复制新摆放复制源摆放折叠')
  assert.match(read('src/view/editor/editor-events.ts'), /setDragBlockFolds\(br\.dragFoldSnapshot\?\.\(\) \?\? null\)/, '起拖记下来源编辑器生效折叠快照')
  assert.match(editor, /dragFoldSnapshot: \(\) => effectiveFoldSnapshotOf\(this\.doc\)/, '拖源快照用 effectiveFoldSnapshotOf（根强制展开不被覆盖）')
  assert.match(read('src/main.ts'), /const dragged = currentDraggedBlockFolds\(blockId\)[\s\S]*?effectiveFoldSnapshotOf\(ed\.doc\)/, '来源解析优先拖源编辑器，再活动编辑器/正文/窗口')
  assert.match(windows, /foldSnapshotForBlock\(blockId: string\): FoldSnapshot \| null[\s\S]*?effectiveFoldSnapshotOf\(ed\.doc\)/, '窗口卡也能作为来源提供生效快照')
})
