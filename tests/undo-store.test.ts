/**
 * **条目式撤销的端到端**：`MemoryKb.tx` 的捕获 → `store.record` → `store.undo/redo`。
 *
 * 这条链是 S3 的验收面：撤销不再取整库快照、不再 diff 整片森林，
 * 但用户可见语义一条都不许变 —— 一步回到那一刻、合并窗口仍是一步、
 * 新块撤销是 purge、重做用同一个 id、软删回原位、未动块不受影响。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { mkBlock, writeBlockContent, type Block } from '../src/core/model/model.ts'
import { plainText, textRuns } from '../src/core/model/runs.ts'
import { dropMove, dropRefused } from '../src/core/model/tree.ts'
import { forestFingerprint } from '../src/core/kb/diff.ts'

function fixture() {
  const a1 = mkBlock('甲的子块')
  const a = mkBlock('甲')
  a.children = [a1]
  const b = mkBlock('乙')
  const c = mkBlock('丙')
  const store = new BlockStore([a, b, c])
  const kb = new MemoryKb(store, { now: () => 5000 })
  return { a, a1, b, c, store, kb }
}

/** 一次「写 + 记」：真实链路的形状（捕获由事务出口给） */
function edit(
  kb: MemoryKb,
  store: BlockStore,
  kind: 'insert' | 'delete' | 'structural' | 'mark' | 'other',
  fn: Parameters<MemoryKb['tx']>[0],
  at = Date.now(),
): void {
  const r = kb.tx(fn)
  store.record(r.undo, null, kind, at)
}

test('正文：撤销回到改写前，重做回到改写后', () => {
  const { a, store, kb } = fixture()
  const fp0 = forestFingerprint(store.blocks)
  edit(kb, store, 'insert', (tx) =>
    tx.patch(a.id, (x) => {
      writeBlockContent(x, textRuns('改过'))
      x.modified = 900
    }),
  )
  const fp1 = forestFingerprint(store.blocks)

  const u = store.undo('me', null)!
  assert.equal(forestFingerprint(store.blocks), fp0)
  assert.equal(plainText(a.content), '甲')
  const r = store.redo('me', null)!
  assert.equal(forestFingerprint(store.blocks), fp1)
  assert.equal(plainText(a.content), '改过')
  assert.ok(u.ops.length > 0 && r.ops.length > 0, '两个方向都要交出落盘 op')
})

test('合并窗口：连续两笔打字是一步；撤销回到第一笔之前，重做回到停手那刻', () => {
  const { a, store, kb } = fixture()
  const t = 1_000_000
  edit(kb, store, 'insert', (tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns('一'))), t)
  edit(kb, store, 'insert', (tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns('一二'))), t + 10)
  assert.equal(store.undoStack.depth(), 1, '窗口内是一格')

  store.undo('me', null)
  assert.equal(plainText(a.content), '甲')
  store.redo('me', null)
  assert.equal(plainText(a.content), '一二')
})

test('撤销合并窗口：只合并非负且不超过 1200ms 的间隔', () => {
  const { a, store, kb } = fixture()
  edit(kb, store, 'insert', (tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns('一'))), 2_000)
  edit(kb, store, 'insert', (tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns('一二'))), 1_000)

  assert.equal(store.undoStack.depth(), 2, '负时间差不属于连续编辑窗口')
  store.undo('me', null)
  assert.equal(plainText(a.content), '一', '第一次撤销只退第二笔')
  store.undo('me', null)
  assert.equal(plainText(a.content), '甲', '第二次撤销退第一笔')

  const depthAt = (secondAt: number): number => {
    const sample = fixture()
    edit(sample.kb, sample.store, 'insert', (tx) => tx.patch(sample.a.id, (x) => writeBlockContent(x, textRuns('一'))), 2_000)
    edit(sample.kb, sample.store, 'insert', (tx) => tx.patch(sample.a.id, (x) => writeBlockContent(x, textRuns('一二'))), secondAt)
    return sample.store.undoStack.depth()
  }
  assert.equal(depthAt(3_200), 1, '窗口右边界包含 1200ms')
  assert.equal(depthAt(3_201), 2, '窗口之外独占一步')
})

test('编辑收尾不截断重做，不用同一块的上一笔主动时间或别的动作接收迟到的时间', () => {
  const { a, store, kb } = fixture()
  const manual = a.modified + 1
  edit(kb, store, 'other', (tx) => tx.patch(a.id, (x) => (x.modified = manual)))
  const typed = kb.tx((tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns('甲x'))))
  store.absorbAction('type', typed.undo, null)
  store.finishAction('type', 'insert')
  store.undo('me', null)
  const late = kb.tx((tx) => tx.patch(a.id, (x) => (x.modified = manual + 1)))
  store.undoStack.finishEdit(a.id, 'type', late.undo)
  assert.equal(store.undoStack.depth(), 1)
  assert.equal(store.undoStack.redoDepth(), 1)
  assert.equal(store.undoStack.peekUndo()!.after[0]!.cells!.modified, manual)
  store.redo('me', null)
  assert.equal(plainText(a.content), '甲x')
  assert.equal(a.modified, manual)
})

test('编辑收尾只归最后一次击键，连续打字合并，换行打字各自可撤销', () => {
  const { a, b, store, kb } = fixture()
  for (const [action, text, at] of [['k1', '甲x', 1000], ['k2', '甲xy', 1100]] as const) {
    const r = kb.tx((tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns(text))))
    store.absorbAction(action, r.undo, null)
    store.undoStack.finishAction(action, 'insert', at, { standalone: false })
  }
  const original = a.modified
  const stamp = kb.tx((tx) => tx.patch(a.id, (x) => (x.modified = original + 1)))
  store.undoStack.finishEdit(a.id, 'k1', stamp.undo)
  assert.equal(store.undoStack.peekUndo()!.after[0]!.cells!.modified, original, '先前击键的迟到收尾不可接管最新一笔')
  store.undoStack.finishEdit(a.id, 'k2', stamp.undo)
  assert.equal(store.undoStack.depth(), 1)
  edit(kb, store, 'insert', (tx) => tx.patch(b.id, (x) => writeBlockContent(x, textRuns('乙z'))), 1150)
  assert.equal(store.undoStack.depth(), 2)
  store.undo('me', null)
  assert.equal(plainText(b.content), '乙')
  assert.equal(plainText(a.content), '甲xy')
  assert.equal(a.modified, original + 1)
  store.undo('me', null)
  assert.equal(plainText(a.content), '甲')
  assert.equal(a.modified, original)
  store.redo('me', null)
  assert.equal(plainText(a.content), '甲xy')
  assert.equal(a.modified, original + 1)
})

test('编辑收尾在时间戳未变时也不能合并两行打字', () => {
  const { a, b, store, kb } = fixture()
  edit(kb, store, 'insert', (tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns('甲x'))), 1100)
  edit(kb, store, 'insert', (tx) => tx.patch(b.id, (x) => writeBlockContent(x, textRuns('乙y'))), 1101)
  assert.equal(store.undoStack.depth(), 2)
  store.undo('me', null)
  assert.equal(plainText(a.content), '甲x')
  assert.equal(plainText(b.content), '乙')
})

test('编辑收尾本地捕获同样保持原来的时间、正文和修改后的重做时间', () => {
  const { a, store, kb } = fixture()
  const original = a.modified
  const typed = kb.tx((tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns('甲x'))))
  store.record(typed.undo, null, 'insert', 1)
  const stamp = kb.tx((tx) => tx.patch(a.id, (x) => (x.modified = original + 1)))
  store.undoStack.finishEdit(a.id, typed.undo, stamp.undo)
  assert.equal(store.undoStack.depth(), 1)
  store.undo('me', null)
  assert.equal(a.modified, original)
  assert.equal(plainText(a.content), '甲')
  store.redo('me', null)
  assert.equal(a.modified, original + 1)
  assert.equal(plainText(a.content), '甲x')
})

test('空捕获不清 redo：零写动作不切断重做，真写才切断', () => {
  const { a, store, kb } = fixture()
  edit(kb, store, 'insert', (tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns('一'))))
  store.undo('me', null)
  assert.equal(store.undoStack.redoDepth(), 1)

  // 拒绝/空操作也走 finish（捕获为 null）：不能把用户刚撤销的那一步永久作废
  assert.equal(store.record(null, null, 'other', Date.now()), false)
  assert.equal(store.undoStack.redoDepth(), 1, '空捕获保留 redo')

  edit(kb, store, 'other', (tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns('二'))))
  assert.equal(store.undoStack.redoDepth(), 0, '真落条目才切断 redo')
})

test('插入：撤销是 purge（块真的不在树上了），重做用同一个 id 复活', () => {
  const { a, store, kb } = fixture()
  const fresh = mkBlock('新块')
  const child = mkBlock('新子块')
  fresh.children = [child]
  edit(kb, store, 'structural', (tx) => tx.insert(fresh, a.id, 0))
  const fp1 = forestFingerprint(store.blocks)

  const u = store.undo('me', null)!
  assert.ok(
    u.ops.some((o) => o.e === 'block' && o.op === 'exist' && o.state === 'purged' && o.id === fresh.id),
    '撤销插入必须发 purged（不是软删）',
  )
  assert.equal(store.undoLookup().get(fresh.id), undefined, 'purge 后连「全部块」表里都没有')
  assert.equal(store.find(child.id), undefined)

  store.redo('me', null)
  assert.equal(forestFingerprint(store.blocks), fp1)
  assert.equal(store.find(fresh.id)?.id, fresh.id, '重做用同一个 id')
  assert.equal(store.find(child.id)?.id, child.id, '子块同一棵子树一起回来')
})

test('软删：撤销摘标记回原位，重做用同一个删除时刻', () => {
  const { b, store, kb } = fixture()
  const fp0 = forestFingerprint(store.blocks)
  edit(kb, store, 'structural', (tx) => tx.remove(b.id))
  const fp1 = forestFingerprint(store.blocks)

  store.undo('me', null)
  assert.equal(forestFingerprint(store.blocks), fp0)
  assert.equal(store.find(b.id)?.props?._deletedAt, undefined)

  store.redo('me', null)
  assert.equal(forestFingerprint(store.blocks), fp1)
  assert.equal(store.find(b.id), undefined, '重做后被软删的块从可见索引退场')
  assert.equal(store.undoLookup().get(b.id)?.props?._deletedAt, 5000, '删除时刻是条目里那份，不是重新取时钟')
})

test('中间块软删：撤销按原兄弟位置恢复，重做再次摘除', () => {
  const { a, b, c, store, kb } = fixture()
  const before = forestFingerprint(store.blocks)
  edit(kb, store, 'structural', (tx) => tx.remove(b.id))
  const deleted = forestFingerprint(store.blocks)

  assert.equal(store.find(b.id), undefined, '删除后中间块退出可见索引')
  assert.equal(store.find(a.id)?.id, a.id)
  assert.equal(store.find(c.id)?.id, c.id)
  store.undo('me', null)
  assert.equal(forestFingerprint(store.blocks), before, '一次撤销恢复目标块及其原位置')
  assert.equal(store.find(b.id)?.props?._deletedAt, undefined)

  store.redo('me', null)
  assert.equal(forestFingerprint(store.blocks), deleted, '重做只再次摘掉目标块')
  assert.equal(store.find(b.id), undefined)
})

test('移动：撤销回到原父/原前兄弟，重做回到新位', () => {
  const { a1, store, kb } = fixture()
  const fp0 = forestFingerprint(store.blocks)
  edit(kb, store, 'structural', (tx) => tx.move(a1.id, null, 2))
  const fp1 = forestFingerprint(store.blocks)

  store.undo('me', null)
  assert.equal(forestFingerprint(store.blocks), fp0)
  store.redo('me', null)
  assert.equal(forestFingerprint(store.blocks), fp1)
})

test('带引用的子树先同级重排再跨根，拖入后代被拒后撤销一次只退跨根移动', () => {
  const target = mkBlock('落点')
  const sibling = mkBlock('同级')
  const leaf = mkBlock('孙项')
  const moving = mkBlock([{ id: 'link', t: 'ref', to: target.id }])
  moving.children = [{ ...mkBlock('子项'), children: [leaf] }]
  const left = { ...mkBlock('左'), children: [moving, sibling] }
  const right = { ...mkBlock('右'), children: [target] }
  const store = new BlockStore([left, right])
  const kb = new MemoryKb(store)
  const drag = (to: Block, zone: 'after' | 'inside'): boolean => {
    const doc = { roots: store.blocks }
    const plan = dropMove(doc, moving.id, to.id, zone)
    assert.equal(dropRefused(doc, moving.id, to.id, zone), !plan)
    if (!plan) return false
    edit(kb, store, 'structural', (tx) => tx.move(moving.id, plan.parentId, plan.index))
    return true
  }
  const links = () => kb.backrefBlocksOf(target.id).map((r) => [r.blockId, r.rootId])
  assert.ok(drag(sibling, 'after'))
  assert.deepEqual(left.children.map((b) => b.id), [sibling.id, moving.id])
  const first = forestFingerprint(store.blocks)
  assert.ok(drag(target, 'inside'))
  assert.equal(kb.parentOf(moving.id)?.id, target.id)
  assert.deepEqual(links(), [[moving.id, right.id]])
  const second = forestFingerprint(store.blocks)
  assert.equal(drag(leaf, 'inside'), false)
  assert.equal(forestFingerprint(store.blocks), second)
  store.undo('me', null)
  assert.equal(forestFingerprint(store.blocks), first)
  assert.deepEqual(links(), [[moving.id, left.id]])
})

test('一次事务动多块：一次撤销全部退回', () => {
  const { a, b, store, kb } = fixture()
  const fp0 = forestFingerprint(store.blocks)
  edit(kb, store, 'other', (tx) => {
    tx.patch(a.id, (x) => writeBlockContent(x, textRuns('甲改')))
    tx.setProp(b.id, 'p', 1)
  })
  const fp1 = forestFingerprint(store.blocks)
  store.undo('me', null)
  assert.equal(forestFingerprint(store.blocks), fp0)
  store.redo('me', null)
  assert.equal(forestFingerprint(store.blocks), fp1)
})

test('撤销后不能重做一条被新编辑清掉的未来（future 清空）', () => {
  const { a, store, kb } = fixture()
  edit(kb, store, 'insert', (tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns('一'))), 1)
  store.undo('me', null)
  assert.equal(store.undoStack.redoDepth(), 1)
  edit(kb, store, 'insert', (tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns('二'))), 2)
  assert.equal(store.undoStack.redoDepth(), 0, '新编辑之后旧的重做路径必须作废')
})

test('选区：撤销回到改动前，重做回到撤销那一刻', () => {
  const { a, store, kb } = fixture()
  const beforeSel = { aBlock: a.id, aOff: 0, hBlock: a.id, hOff: 0 }
  const atUndo = { aBlock: a.id, aOff: 1, hBlock: a.id, hOff: 1 }
  const r = kb.tx((tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns('改过'))))
  store.record(r.undo, beforeSel, 'other', 1)

  assert.deepEqual(store.undo('me', atUndo)!.sel, beforeSel, '撤销回到改动前')
  assert.deepEqual(store.redo('me', null)!.sel, atUndo, '重做回到按 ⌘Z 那一刻的位置')
})

test('未动的块对象身份不变（撤销只写 touched 那几块）', () => {
  const { a, b, c, store, kb } = fixture()
  edit(kb, store, 'insert', (tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns('只动甲'))))
  store.undo('me', null)
  assert.equal(store.blocks[1], b)
  assert.equal(store.blocks[2], c)
})

test('撤销条目：序列化字节与库体量无关（100 与 10,000 块相同）', () => {
  const bytesAt = (n: number): number => {
    const mid = Math.floor(n / 2)
    const blocks: Block[] = Array.from({ length: n }, (_, i) => mkBlock(i === mid ? '目标块' : `块${i}`))
    const store = new BlockStore(blocks)
    const kb = new MemoryKb(store)
    void store.index
    const target = blocks[mid]!
    const r = kb.tx((tx) => tx.patch(target.id, (b) => writeBlockContent(b, textRuns('改过'))))
    return JSON.stringify(r.undo).length
  }
  assert.equal(bytesAt(10_000), bytesAt(100))
})

/* ------------------------------------------------------------ 设备步 */

test('设备步：undo/redo 各调各的闭包；块森林零 op、指纹不动', () => {
  const { a, store, kb } = fixture()
  const fp = forestFingerprint(store.blocks)
  const log: string[] = []
  store.recordDevice({
    undo: () => log.push('undo'),
    redo: () => log.push('redo'),
  })
  const u = store.undo('me', null)
  assert.ok(u)
  assert.equal(u.ops.length, 0, '设备步块侧零 op')
  assert.deepEqual(log, ['undo'], '撤销调 undo 闭包')
  const r = store.redo('me', null)
  assert.ok(r)
  assert.equal(r.ops.length, 0)
  assert.deepEqual(log, ['undo', 'redo'], '重做调 redo 闭包')
  assert.equal(forestFingerprint(store.blocks), fp, '森林一字未动')
  // 重做之后条目回到栈顶：再撤一次仍走 undo 闭包（条目在两侧搬运，不取「现在」）
  store.undo('me', null)
  assert.deepEqual(log, ['undo', 'redo', 'undo'])
  void a
  void kb
})

test('动作袋：跨多笔写合成一条撤销（回到第一笔之前、重做到最后一笔之后）', () => {
  const { a, b, store, kb } = fixture()
  const r1 = kb.tx((tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns('一'))))
  store.absorbAction('run-1', r1.undo, null)
  const r2 = kb.tx((tx) => tx.patch(b.id, (x) => writeBlockContent(x, textRuns('二'))))
  store.absorbAction('run-1', r2.undo, null)
  assert.equal(store.undoStack.depth(), 0, '动作未完成前不进撤销栈')
  assert.equal(store.finishAction('run-1'), true)
  assert.equal(store.undoStack.depth(), 1, '整轮是一条')

  store.undo('me', null)
  assert.equal(plainText(a.content), '甲')
  assert.equal(plainText(b.content), '乙')
  store.redo('me', null)
  assert.equal(plainText(a.content), '一')
  assert.equal(plainText(b.content), '二')
})

test('动作袋：同一动作的写就首尾状态；动作期间用户的写不被卷进该动作', () => {
  const { a, b, store, kb } = fixture()
  const r1 = kb.tx((tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns('助一'))))
  store.absorbAction('run-1', r1.undo, null)
  // 同时发生的用户编辑：自己成条，不进动作袋
  edit(kb, store, 'other', (tx) => tx.patch(b.id, (x) => writeBlockContent(x, textRuns('我一'))), 1000)
  const r2 = kb.tx((tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns('助二'))))
  store.absorbAction('run-1', r2.undo, null)
  store.finishAction('run-1')
  assert.equal(store.undoStack.depth(), 2, '用户自己的编辑另占一条')

  store.undo('me', null)
  assert.equal(plainText(a.content), '甲', '先撤整轮动作（栈顶）')
  assert.equal(plainText(b.content), '我一', '不碰用户那条')
  store.undo('me', null)
  assert.equal(plainText(b.content), '乙')
  assert.equal(plainText(a.content), '甲')
})

test('动作袋：连续击键各走一袋也要合并；缺省与粘贴仍独占一步', () => {
  const { a, store, kb } = fixture()
  const type = (action: string, text: string, at: number, standalone?: boolean): void => {
    const r = kb.tx((tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns(text))))
    store.absorbAction(action, r.undo, null)
    store.undoStack.finishAction(action, 'insert', at, standalone === undefined ? {} : { standalone })
  }
  type('k1', '甲h', 1000, false)
  type('k2', '甲he', 1100, false)
  type('k3', '甲hey', 1200, false)
  assert.equal(store.undoStack.depth(), 1, '同一口气打的字是一步')
  type('paste', '甲hey粘贴', 1300, true)
  type('k4', '甲hey粘贴!', 1400, false)
  assert.equal(store.undoStack.depth(), 3, '粘贴两边都不并')
  type('agent', '甲hey粘贴!助', 1450)
  assert.equal(store.undoStack.depth(), 4, '不声明就是独立一步（Agent 一轮）')
  type('k5', '甲hey粘贴!助?', 9000, false)
  assert.equal(store.undoStack.depth(), 5, '停顿超过合并窗口另起一步')
  for (let i = 0; i < 4; i += 1) store.undo('me', null)
  assert.equal(plainText(a.content), '甲hey')
  store.undo('me', null)
  assert.equal(plainText(a.content), '甲', '一次退回开始打字之前')
  store.redo('me', null)
  assert.equal(plainText(a.content), '甲hey')
})

test('动作袋：清栈一并清袋；没写过的动作完成是 no-op 且不切断 redo', () => {
  const { a, store, kb } = fixture()
  const r = kb.tx((tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns('改'))))
  store.record(r.undo, null, 'other', 1)
  store.undo('me', null)
  assert.equal(store.undoStack.redoDepth(), 1)
  assert.equal(store.finishAction('never-written'), false)
  assert.equal(store.undoStack.redoDepth(), 1, '空动作不动 redo')

  const r2 = kb.tx((tx) => tx.patch(a.id, (x) => writeBlockContent(x, textRuns('挂起'))))
  store.absorbAction('run-x', r2.undo, null)
  store.undoStack.clear()
  assert.equal(store.finishAction('run-x'), false, '换库清栈后旧动作袋不落条目')
  assert.equal(store.undoStack.depth(), 0)
})

test('设备步不与块条目合并：记完设备步，⌘Z 一次只撤设备步', () => {
  const { a, store, kb } = fixture()
  edit(kb, store, 'insert', (tx) =>
    tx.patch(a.id, (x) => {
      writeBlockContent(x, textRuns('改过'))
      x.modified = 900
    }),
  )
  const log: string[] = []
  store.recordDevice({ undo: () => log.push('device'), redo: () => {} })
  store.undo('me', null)
  assert.deepEqual(log, ['device'], '先撤的是设备步（栈顶），不是块编辑')
  assert.equal(plainText(a.content), '改过', '块内容没被动')
  store.undo('me', null)
  assert.equal(plainText(a.content), '甲', '再一次才撤到块编辑')
})

test('动作袋：新块插入后再改字仍能重做（合并保留落点）', () => {
  const { a, store, kb } = fixture()
  const fp0 = forestFingerprint(store.blocks)
  const r1 = kb.tx((tx) => tx.insert(mkBlock('新'), a.id, 0))
  const created = r1.undo.after.find((state) =>
    r1.undo.before.some((before) => before.id === state.id && !before.present))
  assert.ok(created)
  store.absorbAction('act', r1.undo, null)
  const r2 = kb.tx((tx) => tx.patch(created.id, (x) => {
    writeBlockContent(x, textRuns('新改'))
    x.modified = 6000
  }))
  store.absorbAction('act', r2.undo, null)
  store.finishAction('act')
  const fp1 = forestFingerprint(store.blocks)
  assert.ok(store.undo('me', null))
  assert.equal(forestFingerprint(store.blocks), fp0)
  assert.ok(store.redo('me', null))
  assert.equal(forestFingerprint(store.blocks), fp1)
})

test('动作袋：移动后再改字仍能撤销回原父（合并保留移动前落点）', () => {
  const { a, b, store, kb } = fixture()
  const fp0 = forestFingerprint(store.blocks)
  const r1 = kb.tx((tx) => tx.move(b.id, a.id, 0))
  store.absorbAction('act', r1.undo, null)
  const r2 = kb.tx((tx) => tx.patch(b.id, (x) => {
    writeBlockContent(x, textRuns('乙改'))
    x.modified = 6000
  }))
  store.absorbAction('act', r2.undo, null)
  store.finishAction('act')
  const fp1 = forestFingerprint(store.blocks)
  assert.ok(store.undo('me', null))
  assert.equal(forestFingerprint(store.blocks), fp0)
  assert.equal(store.find(b.id)?.content.length, 1)
  assert.ok(store.redo('me', null))
  assert.equal(forestFingerprint(store.blocks), fp1)
})
