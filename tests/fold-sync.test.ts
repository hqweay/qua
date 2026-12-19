/**
 * **窗口卡与正文共享折叠态**的纯逻辑与装配契约。
 *
 * 重点钉三件事：
 *   · 差量只含真的翻了的位，`folded`/`bodyFolded` 两层都同步；
 *   · 窗口卡的上下文展开只是投影，不能把路径上的折叠写回正文；
 *   · 窗口卡创建/重开与正文变化都读取同一份真相，路径上确实接上了同步。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  applyFoldDeltaToDoc,
  cloneFoldSnapshot,
  diffFoldSnapshots,
  foldSnapshotOf,
  hasFoldDelta,
  type FoldSnapshot,
} from '../src/core/views/fold-sync.ts'
import { unfoldForContext } from '../src/core/views/context-expand.ts'
import { createFoldSync } from '../src/app/wiring/fold-sync.ts'
import { findPath } from '../src/core/model/tree.ts'
import type { Block, Doc } from '../src/core/model/model.ts'
import type { FoldDelta } from '../src/core/views/fold-sync.ts'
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

test('FoldSync：窗口提交落到正文并广播，正文变化推给订阅者，重复差量不空转', () => {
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
  assert.deepEqual(main.doc.folded, { x: true }, '窗口卡折叠落到正文')
  assert.deepEqual(main.doc.bodyFolded, { y: true }, '只收身体那层也同步')
  assert.deepEqual(main.emitted, ['view'], '走正文变更出口落盘/刷新')
  assert.deepEqual(received, [{ folded: { x: true }, bodyFolded: { y: true } }], '广播正文真正变化的位')

  received.length = 0
  sync.commit({ folded: { x: true }, bodyFolded: {} })
  assert.deepEqual(main.emitted, ['view'], '正文没变不重复发变更')

  // 正文自己翻一位：notifyFromMain 把差量推给窗口卡
  main.doc.folded = { x: true, z: true }
  sync.notifyFromMain()
  assert.deepEqual(received, [{ folded: { z: true }, bodyFolded: {} }])
  off()
  main.doc.folded = {}
  sync.notifyFromMain()
  assert.equal(received.length, 1, '退订后不再收到')
})

test('装配契约：窗口卡从正文读初始折叠、回写差量、接收正文变化，主编辑器换页/切 tab 也推送', () => {
  const windows = read('src/ui/dock/dock-windows.ts')
  const foldSync = read('src/app/wiring/fold-sync.ts')
  const menus = read('src/app/wiring/dock-menus.ts')
  const main = read('src/main.ts')
  const editor = read('src/view/editor/editor.ts')

  assert.match(windows, /folds: FoldSyncPort/, '窗口管理器依赖折叠同步端口')
  assert.match(windows, /deps\.folds\.subscribe\(\(delta\) => this\.applyFolds\(delta\)\)/, '窗口管理器订阅正文变化')
  assert.match(windows, /const folds = this\.deps\.folds\.read\(\)/, '建窗口时读正文当前折叠态')
  assert.match(windows, /initialFolded: folds\.folded,[\s\S]*?initialBodyFolded: folds\.bodyFolded/, '两张初始折叠表都交给窗口编辑器')
  assert.match(windows, /entry\.folds = foldSnapshotOf\(ed\.doc\)/, '上下文装载后记下窗口卡此刻的折叠快照')
  assert.match(windows, /const source = this\.deps\.folds\.read\(\)[\s\S]*?unfoldForContext\(source\.folded, plan\.covers/, '上下文展开以正文表为基准做投影')
  assert.match(windows, /bodyFolded: \{ \.\.\.source\.bodyFolded \}/, 'applyPlan 重载不丢只收身体那张表')
  assert.match(windows, /reportFolds\(instanceKey, kind\)[\s\S]*?diffFoldSnapshots\(entry\.folds, next\)[\s\S]*?this\.deps\.folds\.commit\(delta\)/, '窗口卡折叠变化只提交差量')
  assert.match(windows, /applyExternalFoldDelta\(delta\)[\s\S]*?entry\.folds = foldSnapshotOf\(ed\.doc\)/, '收到正文差量后更新窗口卡并记快照')

  assert.match(foldSync, /ed\.applyExternalFoldDelta\(delta\)/, '差量落在正文编辑器')
  assert.match(foldSync, /broadcast\(diffFoldSnapshots\(before, after\)\)/, '只把正文真变了的位广播给其他卡片')
  assert.match(foldSync, /ed\.emitChange\('view'\)/, '窗口卡改动走正文的变更出口（落盘与刷新）')
  assert.match(menus, /folds: deps\.folds/, '窗口管理器依赖接到同步桥')

  assert.match(main, /const foldSync = createFoldSync\(\(\) => mainEd\)/, '主编辑器是折叠同步的唯一真相源')
  assert.match(main, /if \(kind !== 'text'\) foldSync\.notifyFromMain\(\)/, '正文折叠/结构/换页变化推给窗口卡')
  assert.match(main, /folds: foldSync,/, '装配层把同步桥交给窗口卡依赖')

  assert.match(editor, /applyExternalFoldDelta\(delta: FoldDelta\): boolean[\s\S]*?applyFoldDeltaToDoc\(this\.doc, delta\)/, '编辑器提供接收外部折叠差量的入口')
  assert.match(editor, /if \(unfolded\) \{\s*this\.renderAll\(\)[\s\S]*?this\.emitChange\('view'\)/, '定位时顺手展开也宣布为折叠变化')
})
