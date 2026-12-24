/**
 * **删过子块／删过中间行之后再合并**：计划里不能出现已删的块。
 *
 * 删除是原位软删，块还留在 `children` 里；而 `Tx` 按可见口径找块，拿已删的 id 去
 * `move`／`remove` 会抛 `kb: no such block`，整笔回滚——用户看到的是「退格没反应还弹报错」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blockSpanPlan, mergeIntoNextPlan, mergeIntoPrevPlan, mkBlock, type Block, type MergePlan } from '../src/core/index.ts'
import { plainText } from '../src/core/model/runs.ts'
import { liveChildren, isDeleted } from '../src/core/model/model.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'

const text = (b: Block): string => plainText(b.content)

/** 与 `structure-ops` 的 `applyMerge` 同一串写 */
function apply(kb: MemoryKb, plan: MergePlan): void {
  kb.tx((tx) => {
    tx.patch(plan.kept, (b) => { b.content = plan.content })
    plan.children.forEach((kid, n) => tx.move(kid, plan.kept, plan.kidsAt + n))
    tx.patch(plan.removed, (b) => { b.content = [] })
    tx.remove(plan.removed)
  })
}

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
