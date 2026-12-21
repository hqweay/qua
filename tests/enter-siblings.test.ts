/**
 * **Enter 的落点规则（`enterPlan` 的唯一判据）**。
 *
 * 两档风格只在「段中拆」（0 < offset < len）分岔；其余场景（块首/块尾/空块/根块）
 * 两档共用同一套规则：
 *   · 折叠 ⇒ 同级；无子块 ⇒ 同级；有子块且展开 ⇒ **子块**（插成首个）。
 *   · 块首（非空 offset=0）⇒ 上方**空**块，原块一字不动。
 *   · 块尾 + 展开有子块 ⇒ 首个子块；块尾 + 无子块/折叠 ⇒ 同级。
 *   · 空块 + 缩进 ≥ 2 层 ⇒ 反缩进；空顶层 ⇒ 首子/同级空块。
 *   · 段中拆默认档：左半进上方新块，原块保 id／右半／子树；值属性随前半走（身份留原块）。
 *   · 段中拆原块留左档：原块留左半/id/属性/子树，右半进新块（展开有子块⇒首子，否则同级）。
 *   · 根块：无身份内容根段中 ⇒ 左半留根、右半首子块；有身份根一律只插空首子块。
 *
 * 隐式不变量：**子块永远留在原 id**。旧实现把子树搬给右半（新 id），已纠正。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { enterPlan, flatten, insertFirstChild, insertSiblingAfter, locate, outdentBlock, outdentMove, parentSiblingSlot, splitBlockBefore, splitBlockIntoFirstChild } from '../src/core/model/tree.ts'
import { writeBlockContent } from '../src/core/model/model.ts'
import type { Block, Doc } from '../src/core/model/model.ts'
import { plainText, textRuns } from '../src/core/model/runs.ts'

const mk = (id: string, text = '', children: Block[] = []): Block => ({ id, content: textRuns(text), children })

/** `a` → `a1` → `a11`；`b` 是 `a` 的兄弟 */
function fixture(): Doc {
  const a11 = mk('a11', 'a11')
  const a1 = mk('a1', 'a1', [a11])
  const a = mk('a', 'abc', [a1])
  const b = mk('b', 'b')
  return { roots: [a, b] }
}

test('Enter 段中拆：Roam 左半上方、Logseq 原块留左半（唯一风格分岔）', () => {
  const doc = fixture()
  assert.deepEqual(enterPlan(doc, 'a1', 1, 'roam'), { kind: 'split', kept: 'right', site: 'above' })
  assert.deepEqual(enterPlan(doc, 'a11', 1, 'roam'), { kind: 'split', kept: 'right', site: 'above' })
  assert.deepEqual(enterPlan(doc, 'a1', 1, 'logseq'), { kind: 'split', kept: 'left', site: 'child' }, '展开有子块 ⇒ 首个子块')
  assert.deepEqual(enterPlan(doc, 'a11', 1, 'logseq'), { kind: 'split', kept: 'left', site: 'sibling' }, '叶子块也是同级')
  doc.folded = { a1: true }
  assert.deepEqual(enterPlan(doc, 'a1', 1, 'logseq'), { kind: 'split', kept: 'left', site: 'sibling' }, '折叠态必须建同级，否则新块插进不可见的层')
  assert.deepEqual(enterPlan(doc, 'a1', 1, 'roam'), { kind: 'split', kept: 'right', site: 'above' }, '折叠不改 Roam 段中拆')
})

test('Enter 两档共用：块尾 + 展开有子块 ⇒ 首个子块', () => {
  const doc = fixture()
  assert.deepEqual(enterPlan(doc, 'a1', 2, 'roam'), { kind: 'tail', site: 'child' })
  assert.deepEqual(enterPlan(doc, 'a1', 2, 'logseq'), { kind: 'tail', site: 'child' })
})

test('Enter 两档共用：块尾 + 无子块 ⇒ 下一同级', () => {
  const doc = fixture()
  assert.deepEqual(enterPlan(doc, 'a11', 3, 'roam'), { kind: 'tail', site: 'sibling' })
  assert.deepEqual(enterPlan(doc, 'a11', 3, 'logseq'), { kind: 'tail', site: 'sibling' })
})

test('Enter 两档共用：块尾 + **折叠** ⇒ 同级', () => {
  const doc = fixture()
  doc.folded = { a1: true }
  assert.deepEqual(enterPlan(doc, 'a1', 2, 'roam'), { kind: 'tail', site: 'sibling' })
  assert.deepEqual(enterPlan(doc, 'a1', 2, 'logseq'), { kind: 'tail', site: 'sibling' })
})

test('Enter 两档共用：块首非空 ⇒ head（原块不动）；空块深层 ⇒ outdent', () => {
  const doc = fixture()
  assert.deepEqual(enterPlan(doc, 'a1', 0, 'roam'), { kind: 'head' })
  assert.deepEqual(enterPlan(doc, 'a1', 0, 'logseq'), { kind: 'head' })
  writeBlockContent(doc.roots[0]!.children[0]!.children[0]!, [])
  assert.deepEqual(enterPlan(doc, 'a11', 0, 'roam'), { kind: 'outdent' })
  assert.deepEqual(enterPlan(doc, 'a11', 0, 'logseq'), { kind: 'outdent' })
})

test('Enter child 分支：新块是**第一个**子块，既有子块顺次后移且不丢', () => {
  const doc = fixture()
  const c = insertFirstChild(doc, 'a')
  assert.ok(c)
  assert.equal(doc.roots[0]!.children.length, 2)
  assert.equal(doc.roots[0]!.children[0]!.id, c.id, '新块应排在最前')
  assert.equal(doc.roots[0]!.children[1]!.id, 'a1', '既有子块应完整保留')
  assert.equal(plainText(c.content), '')
})

test('Enter sibling 分支：新块是同级，子树原地不动', () => {
  const doc = fixture()
  const b = insertSiblingAfter(doc, 'a')
  assert.ok(b)
  assert.equal(doc.roots.length, 3)
  assert.equal(doc.roots[1]!.id, b.id, '应紧跟在 a 之后')
  // 子树没被搬走
  assert.equal(doc.roots[0]!.children.length, 1)
  assert.equal(doc.roots[0]!.children[0]!.id, 'a1')
  assert.equal(doc.roots[0]!.children[0]!.children[0]!.id, 'a11')
})

test('Enter sibling 分支：深层块也建同级（不跳到顶层）', () => {
  const doc = fixture()
  const b = insertSiblingAfter(doc, 'a11')
  assert.ok(b)
  const loc = locate(doc, b.id)!
  assert.equal(loc.parent!.id, 'a1')
  assert.equal(loc.index, 1)
})

test('Enter（第三次修订）split：左半进**上方同级新块**，原块保 id/右半/子树', () => {
  const doc = fixture()
  const r = splitBlockBefore(doc, 'a', 1)!
  assert.equal(r.kept, 'a', '原块保留 id')

  const inserted = locate(doc, r.inserted)!
  assert.equal(plainText(inserted.block.content), 'a', '左半进新块')
  assert.equal(inserted.parent, null, '新块与 a 同级（同在 roots）')
  assert.equal(inserted.index, 0, '新块排在 a 之前（视觉上的上一行）')

  const kept = locate(doc, 'a')!
  assert.equal(plainText(kept.block.content), 'bc', '原块保留右半')
  assert.equal(kept.index, 1, '原块下移一行')
  assert.equal(kept.block.children[0]!.id, 'a1', '子树留在原块（隐式不变量）')
})

test('Enter（第三次修订）split：叶子块也拆成同级，不加深', () => {
  const doc = fixture()
  const r = splitBlockBefore(doc, 'b', 0)!
  assert.equal(r.kept, 'b')
  const inserted = locate(doc, r.inserted)!
  assert.equal(inserted.parent, null)
  assert.equal(plainText(inserted.block.content), '', 'offset=0 ⇒ 上方插空块')
  assert.equal(inserted.index, 1, 'b 前面、a 后面')
  assert.equal(plainText(locate(doc, 'b')!.block.content), 'b', '原块文本原样')
})

test('Enter（第三次修订）split：offset=0 退化成「在上方插空块」', () => {
  const doc = fixture()
  const r = splitBlockBefore(doc, 'a', 0)!
  const inserted = locate(doc, r.inserted)!
  assert.equal(plainText(inserted.block.content), '')
  assert.equal(plainText(locate(doc, 'a')!.block.content), 'abc')
  assert.equal(locate(doc, 'a')!.block.children[0]!.id, 'a1')
  assert.equal(inserted.index, 0)
})

test('Enter（值属性随前半）split：值属性与自有槽搬进上方新块，原块只留身份', () => {
  const doc = fixture()
  doc.roots[0]!.props = { 'p-task': 'choice-done', _ownProps: ['p-task'], _aliases: ['foo'] }
  const r = splitBlockBefore(doc, 'a', 2)!
  const front = locate(doc, r.inserted)!.block
  const kept = locate(doc, 'a')!.block
  assert.deepEqual(front.props, { 'p-task': 'choice-done', _ownProps: ['p-task'] }, '值属性与槽随前半走')
  assert.deepEqual(kept.props, { _aliases: ['foo'] }, '身份属性留在原块')
})

test('Enter 块首拆：前半没有字 ⇒ 属性原地不动，上方空块不带任何属性', () => {
  // 块首 Enter 只是想在上方补一行空块；没有「前半那句话」，值属性就没有可指的句子。
  // 若照搬「随前半走」，原块的方框／字段会飞进上方空块，留下一个带任务状态的幽灵行。
  const doc = fixture()
  doc.roots[0]!.props = { 'p-task': 'choice-done', _ownProps: ['p-task'], _aliases: ['foo'] }
  const r = splitBlockBefore(doc, 'a', 0)!
  const front = locate(doc, r.inserted)!.block
  const kept = locate(doc, 'a')!.block
  assert.equal(front.props, undefined, '上方新块是空块，不带属性')
  assert.deepEqual(kept.props, { 'p-task': 'choice-done', _ownProps: ['p-task'], _aliases: ['foo'] }, '属性原地不动，全部留在原块')
})

test('Enter（第四次修订）空块 + 缩进 ≥ 2 层 ⇒ outdent（Enter 反缩进，不建块）', () => {
  const doc = fixture()
  writeBlockContent(doc.roots[0]!.children[0]!.children[0]!, []) // a11（深度 2）
  for (const style of ['roam', 'logseq'] as const) assert.deepEqual(enterPlan(doc, 'a11', 0, style), { kind: 'outdent' })
})

test('Enter（第四次修订）顶层内容块 / 根块不反缩进；非空块块首是 head', () => {
  const doc = fixture()
  writeBlockContent(doc.roots[0]!, []) // a 是根块
  assert.deepEqual(enterPlan(doc, 'a', 0, 'roam'), { kind: 'tail', site: 'child' })
  writeBlockContent(doc.roots[0]!.children[0]!, []) // a1 深度 1（父是根）
  assert.deepEqual(enterPlan(doc, 'a1', 0, 'logseq'), { kind: 'tail', site: 'child' })
  writeBlockContent(doc.roots[0]!.children[0]!.children[0]!, textRuns('x')) // a11 非空
  assert.deepEqual(enterPlan(doc, 'a11', 0, 'roam'), { kind: 'head' })
})

test('Enter（第四次修订）outdent 只搬自己（含子树），不做文本交换', () => {
  const doc = fixture()
  const a11 = doc.roots[0]!.children[0]!.children[0]!
  writeBlockContent(a11, [])
  assert.equal(outdentBlock(doc, 'a11'), true)
  const loc = locate(doc, 'a11')!
  assert.equal(loc.parent!.id, 'a', 'a11 应从 a1 下升到 a 下')
  assert.equal(loc.index, 1, '应插在 a1 之后')
  assert.equal(plainText(loc.block.content), '')
  assert.equal(a11.id, 'a11', 'id 不变')
})

test('父级同级落点：孙块向上跳一层＝父块的下一兄弟位；父是装载根时无落点', () => {
  const doc = fixture()
  const slot = parentSiblingSlot(doc, 'a11')!
  assert.deepEqual(slot, { parentId: 'a', index: 1 }, 'a11 的父 a1 的下一兄弟位＝a 下 index 1')
  assert.deepEqual(outdentMove(doc, 'a11'), slot, '插入与反缩进共用同一条落点判据')
  assert.equal(parentSiblingSlot(doc, 'a1'), null, '父是装载根 a 时无落点（写回去会丢）')
  assert.equal(parentSiblingSlot(doc, 'a'), null, '根块自己没有父')
})

test('Enter split 分支只改两处：左半新块 + 原块右半，子树留在原块', () => {
  const doc = fixture()
  const before = flatten(doc).map((b) => `${b.id}:${plainText(b.content)}`).sort()
  splitBlockBefore(doc, 'a', 1)
  const after = flatten(doc).map((b) => `${b.id}:${plainText(b.content)}`).sort()
  const changed = after.filter((x) => !before.includes(x))
  assert.equal(changed.length, 2, `应只改两处：${JSON.stringify(changed)}`)
  assert.ok(changed.includes('a:bc'), '原块应变右半')
  assert.equal(changed.filter((x) => x.endsWith(':a')).length, 1, '多出来的应是左半新块')
  assert.equal(locate(doc, 'a')!.block.children[0]!.id, 'a1', '子树留在原块')
})

test('Enter（第五次修订）section 根块中拆：左半留根，右半成**首个子块**', () => {
  const doc = fixture()
  const nRoots = doc.roots.length
  const r = splitBlockIntoFirstChild(doc, 'a', 1)!
  assert.equal(r.kept, 'a')
  assert.equal(plainText(doc.roots[0]!.content), 'a', '左半留在根里')
  const first = doc.roots[0]!.children[0]!
  assert.equal(first.id, r.inserted)
  assert.equal(plainText(first.content), 'bc', '右半成为首个子块')
  assert.equal(doc.roots[0]!.children[1]!.id, 'a1', '既有子块保留在第二位')
  assert.equal(doc.roots.length, nRoots, '不新增根')
})

test('Enter（第五次修订）section 根 offset=0 不拆（避免清空根文本）', () => {
  const doc = fixture()
  assert.equal(splitBlockIntoFirstChild(doc, 'a', 0), null)
  assert.equal(plainText(doc.roots[0]!.content), 'abc')
  assert.equal(doc.roots[0]!.children[0]!.id, 'a1')
})

test('Enter 根块判据：根没有兄弟位（段中⇒首子块；其余⇒空首子块）', () => {
  const doc = fixture()
  assert.equal(locate(doc, 'a').parent, null)
  for (const style of ['roam', 'logseq'] as const) {
    assert.deepEqual(enterPlan(doc, 'a', 1, style), { kind: 'split', kept: 'left', site: 'child' })
    assert.deepEqual(enterPlan(doc, 'a', 0, style), { kind: 'tail', site: 'child' })
    assert.deepEqual(enterPlan(doc, 'a', 3, style), { kind: 'tail', site: 'child' })
  }
})

test('Enter 建块不搬 anchors：只加空块，既有块的 id/文本原样', () => {
  for (const fn of [insertSiblingAfter, insertFirstChild]) {
    const doc = fixture()
    const before = flatten(doc).map((b) => `${b.id}:${plainText(b.content)}`).sort()
    fn(doc, 'a')
    const after = flatten(doc).map((b) => `${b.id}:${plainText(b.content)}`).sort()
    const extra = after.filter((x) => !before.includes(x))
    assert.equal(extra.length, 1, `${fn.name} 应只多一条记录：${JSON.stringify(extra)}`)
    assert.match(extra[0]!, /:$/, '多出来的应是空文本块')
  }
})

/* ---------------- 块首 Enter：原块保 id/正文/子树（多露面在看着这个 id） ---------------- */

test('块首 Enter ⇒ 上方新建**空**块，原块 id/正文/子树一字不动', () => {
  // 其他露面（镜像/查询结果/反链）按 id 看着这一块；把内容迁到新 id，
  // 外部视图会落到一个空块上。块首 Enter 的正确形状：新块在上、是空的。
  const doc = fixture()
  assert.deepEqual(enterPlan(doc, 'a1', 0, 'roam'), { kind: 'head' }, '块首有文字 ⇒ 上方空块，原块不动')
  const r = splitBlockBefore(doc, 'a1', 0)!
  assert.equal(r.kept, 'a1', '原块保 id')
  assert.equal(r.inserted !== 'a1', true, '新块是新 id')
  const loc = locate(doc, 'a1')!
  assert.equal(plainText(loc.block.content), 'a1', '原块正文不动')
  assert.equal(loc.block.children[0]!.id, 'a11', '原块子树不动')
  const above = locate(doc, r.inserted)!
  assert.equal(plainText(above.block.content), '', '新块是空块')
  assert.equal(above.parent!.id, 'a', '新块与原块同级，在上方')
  assert.equal(above.index, locate(doc, 'a1')!.index - 1, '新块紧贴在原块之前')
})

test('section 根的块首 Enter ⇒ 只插空的首子块，根 id/正文不动', () => {
  // 根的正文是名字/投影（页/日记），不能被搬空；调用方（editor.split）在块首
  // 走「插空首子块」。core 侧的契约：offset=0 的拆分拒绝执行。
  const doc = fixture()
  assert.equal(splitBlockIntoFirstChild(doc, 'a', 0), null, 'offset=0 不许把根文本搬进子块')
  // editor.split 对根不走非根规则：parent === null 的分支在块首插**空的首子块**
  // 模拟 editor.split 的根分支：插一个空首子块
  const c = insertFirstChild(doc, 'a')!
  assert.equal(plainText(doc.roots[0]!.content), 'abc', '根正文不动')
  assert.equal(plainText(c.content), '', '新块是空的首子块')
  assert.equal(doc.roots[0]!.children[1]!.id, 'a1', '既有首子块顺次后移且不丢')
})

/* ---------------- Logseq 空行例外：中间空行在同级下方插空块 ---------------- */

function middleBlankDoc(over: { before?: string; after?: string; trailing?: string } = {}): Doc {
  const parent = mk('a', 'A', [
    mk('b', over.before ?? 'B'),
    mk('blank', ''),
    mk('c', over.after ?? 'C'),
    ...(over.trailing !== undefined ? [mk('tail', over.trailing)] : []),
  ])
  return { roots: [mk('page', 'page', [parent])] }
}

test('Logseq 空行例外：父 A 子项 B/空行/C 时中间空行 Enter 在同级下方插空块，光标回新块', () => {
  const doc = middleBlankDoc()
  assert.deepEqual(enterPlan(doc, 'blank', 0, 'logseq'), { kind: 'tail', site: 'sibling' })
})

test('Logseq 空行例外只在上下都有内容时触发：末行保留反缩进', () => {
  const doc = middleBlankDoc({ trailing: '' })
  // blank 的后方还有空 tail（没有内容）⇒ 不算「下有内容」
  assert.deepEqual(enterPlan(doc, 'tail', 0, 'logseq'), { kind: 'outdent' }, '最后一行保留原退层行为')
  const docNoAfter = middleBlankDoc()
  docNoAfter.roots[0]!.children[0]!.children = [mk('b', 'B'), mk('blank', '')]
  assert.deepEqual(enterPlan(docNoAfter, 'blank', 0, 'logseq'), { kind: 'outdent' }, '下方无内容仍反缩进')
  const docNoBefore = middleBlankDoc({ before: '' })
  assert.deepEqual(enterPlan(docNoBefore, 'blank', 0, 'logseq'), { kind: 'outdent' }, '上方只有空行不算有内容')
})

test('空行例外不动 Roam：同形仍是 outdent', () => {
  const doc = middleBlankDoc()
  assert.deepEqual(enterPlan(doc, 'blank', 0, 'roam'), { kind: 'outdent' })
})

