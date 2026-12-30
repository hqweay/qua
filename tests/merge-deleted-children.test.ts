/**
 * **删过子块／删过中间行之后再合并**：计划里不能出现已删的块。
 *
 * 删除是原位软删，块还留在 `children` 里；而 `Tx` 按可见口径找块，拿已删的 id 去
 * `move`／`remove` 会抛 `kb: no such block`，整笔回滚——用户看到的是「退格没反应还弹报错」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blockSpanPlan, CODE_TYPE, mergeIntoNextPlan, mergeIntoPrevPlan, mkBlock, type Block, type MergePlan } from '../src/core/index.ts'
import { plainText, type Anno } from '../src/core/model/runs.ts'
import { liveChildren, isDeleted } from '../src/core/model/model.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { applyMergePlanInTx } from '../src/core/kb/merge.ts'

const text = (b: Block): string => plainText(b.content)

function apply(kb: MemoryKb, plan: MergePlan, store?: BlockStore): void {
  const result = kb.tx((tx) => applyMergePlanInTx(tx, plan))
  if (store) store.record(result.undo, null, 'structural', Date.now())
}

const anno = (id: string, start: number, end: number, exact: string): Anno => ({
  id,
  range: { start, end },
  quote: { exact, prefix: '', suffix: '' },
})

function fixture(): { kb: MemoryKb; root: Block; a: Block; b: Block; gone: Block; kid: Block } {
  const root = mkBlock('根')
  const a = mkBlock('甲')
  const b = mkBlock('乙')
  const gone = mkBlock('删掉的子块')
  const kid = mkBlock('留下的子块')
  b.children.push(gone, kid)
  root.children.push(a, b)
  const kb = new MemoryKb(new BlockStore([root]))
  kb.tx((tx) => tx.remove(gone.id))
  return { kb, root, a, b, gone, kid }
}

test('⌫：被并行删过子块 ⇒ 照常合并，已删的那块不进搬移名单', () => {
  const { kb, root, a, b, gone, kid } = fixture()
  const plan = mergeIntoPrevPlan({ roots: [root] }, b.id)!
  assert.deepEqual(plan.children, [kid.id])
  apply(kb, plan)
  assert.equal(text(a), '甲乙')
  assert.deepEqual(liveChildren(a).map((x) => x.id), [kid.id])
  assert.ok(isDeleted(gone), '删掉的那块不能因为合并活回来')
})

test('Delete：正向合并同一口径', () => {
  const { kb, root, a, kid } = fixture()
  const plan = mergeIntoNextPlan({ roots: [root] }, a.id)!
  assert.deepEqual(plan.children, [kid.id])
  assert.doesNotThrow(() => apply(kb, plan))
})

test('交互合并事务：两向、多段 anno 迁移到保留块；撤销/重做保持两块与 anno 对应', () => {
  const cases = ['backspace', 'delete'] as const
  for (const c of cases) {
    const a = mkBlock('重复甲')
    const b = mkBlock('重复乙')
    if (c === 'delete') b.props = { _type: CODE_TYPE, _code: 'body' }
    const kept = c === 'backspace' ? a : b
    const removed = c === 'backspace' ? b : a
    a.annos = [anno(`${c}-upper-1`, 0, 1, '重'), anno(`${c}-upper-2`, 1, 2, '复')]
    b.annos = [anno(`${c}-lower-1`, 0, 1, '重'), anno(`${c}-lower-2`, 1, 2, '复')]
    const root = mkBlock('根')
    root.children.push(a, b)
    const store = new BlockStore([root])
    const kb = new MemoryKb(store)
    const plan = c === 'backspace'
      ? mergeIntoPrevPlan({ roots: [root] }, b.id)!
      : mergeIntoNextPlan({ roots: [root] }, a.id)!

    apply(kb, plan, store)
    const merged = store.find(kept.id)!
    assert.equal(text(merged), '重复甲重复乙')
    assert.deepEqual(Object.fromEntries(merged.annos?.map((x) => [x.id, x.range]) ?? []), {
      [`${c}-upper-1`]: { start: 0, end: 1 },
      [`${c}-upper-2`]: { start: 1, end: 2 },
      [`${c}-lower-1`]: { start: 3, end: 4 },
      [`${c}-lower-2`]: { start: 4, end: 5 },
    })
    assert.equal(removed.annos, undefined, '软删壳不保留已迁移注释')
    store.undo('me', null)
    assert.deepEqual(store.find(a.id)?.annos?.map((x) => x.id), [`${c}-upper-1`, `${c}-upper-2`])
    assert.deepEqual(store.find(b.id)?.annos?.map((x) => x.id), [`${c}-lower-1`, `${c}-lower-2`])
    store.redo('me', null)
    assert.deepEqual(Object.fromEntries(store.find(kept.id)?.annos?.map((x) => [x.id, x.range]) ?? []), {
      [`${c}-upper-1`]: { start: 0, end: 1 },
      [`${c}-upper-2`]: { start: 1, end: 2 },
      [`${c}-lower-1`]: { start: 3, end: 4 },
      [`${c}-lower-2`]: { start: 4, end: 5 },
    })
  }
})

test('跨行删除：中间有已删的行 ⇒ 不重复删它', () => {
  const root = mkBlock('根')
  const rows = ['一', '二', '三', '四'].map((t) => mkBlock(t))
  root.children.push(...rows)
  const kb = new MemoryKb(new BlockStore([root]))
  kb.tx((tx) => tx.remove(rows[1]!.id))
  const plan = blockSpanPlan({ roots: [root] }, rows[0]!.id, 1, rows[3]!.id, 0)!
  assert.deepEqual(plan.removeIds, [rows[2]!.id, rows[3]!.id])
  assert.doesNotThrow(() => kb.tx((tx) => { for (const id of plan.removeIds) tx.remove(id) }))
})
