/**
 * **Enter 的落点规则**。
 *
 * 为什么值得单测：这条规则**翻过几次**——最初定成「块尾一律同级」，但实机试下来不对：
 * 「子块展开时在块尾 Enter，新块跨过整棵树不合适，应该是子块」。⇒ 改成「有子块⇒子块」。
 * 随后又定「块中拆」：从「右半成子块」改成**同级拆**；再补「空块 + 深层 ⇒ 反缩进」，
 * 再收紧为**只有同级末块**才反缩进（非末尾空块按 Enter 仍在当前层级续写下一行）。
 * 这种「改了又改」的规则必须有断言钉住，否则下次又被悄悄改掉而门禁全绿。
 *
 * 规则：
 *   · 折叠 ⇒ 同级；无子块 ⇒ 同级；有子块且展开 ⇒ **子块**（插成首个）。
 *   · 空块 + 深层 + **同级末块**（无后续活兄弟）⇒ **反缩进**。
 *   · 块中 ⇒ **同级拆**：左半进上方新块，原块保 id／右半／子树；值属性随前半走（身份留原块）。
 *   · 块首（offset=0，前半没有字）⇒ 同级拆的退化形：上方**空**块不带属性，值属性原地不动。
 *   · 块尾 + 展开有子块 ⇒ 首个子块；块尾 + 无子块 ⇒ 同级。
 *
 * 隐式不变量：**子块永远留在原 id**。旧实现把子树搬给右半（新 id），已纠正。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { enterKind, flatten, insertFirstChild, insertSiblingAfter, locate, outdentBlock, outdentMove, parentSiblingSlot, splitBlockBefore, splitBlockIntoFirstChild } from '../src/core/model/tree.ts'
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

test('Enter 块中 Enter ⇒ split（同级拆，不再是建子块）', () => {
  const doc = fixture()
  assert.equal(enterKind(doc, 'a', 1), 'split')
  assert.equal(enterKind(doc, 'a', 2), 'split')
})

test('Enter 块尾 + 有子块且展开 ⇒ child（插首个子块）', () => {
  const doc = fixture()
  assert.equal(enterKind(doc, 'a', 3), 'child', '有子块且展开时，块尾 Enter 应建子块')
})

test('Enter 块尾 + 无子块 ⇒ sibling（同级）', () => {
  const doc = fixture()
  assert.equal(enterKind(doc, 'b', 1), 'sibling')
  assert.equal(enterKind(doc, 'a11', 3), 'sibling')
})

test('Enter 块尾 + **折叠** ⇒ sibling（子树看不见时不许往里塞）', () => {
  const doc = fixture()
  doc.folded = { a: true }
  assert.equal(enterKind(doc, 'a', 3), 'sibling', '折叠态必须建同级，否则新块插进不可见的层')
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

test('Enter（第四次修订）空块 + 缩进 ≥ 2 层 + **同级末块** ⇒ outdent（Enter 反缩进，不建块）', () => {
  const doc = fixture()
  writeBlockContent(doc.roots[0]!.children[0]!.children[0]!, []) // a11（深度 2，且是 a1 的唯一/末块）
  assert.equal(enterKind(doc, 'a11', 0), 'outdent')
})

/** `a` → `p` → 三个同级子块 `c1` / `c2` / `c3`（都在深度 2，有可反缩进父级） */
function siblingFixture(): Doc {
  const c1 = mk('c1', '')
  const c2 = mk('c2', '')
  const c3 = mk('c3', '')
  const p = mk('p', 'p', [c1, c2, c3])
  const a = mk('a', 'a', [p])
  return { roots: [a] }
}

test('Enter 非末尾空块（首块/中间块）⇒ sibling，不反缩进到上一层级', () => {
  const doc = siblingFixture()
  assert.equal(enterKind(doc, 'c1', 0), 'sibling', '同级第一个空块按 Enter 应在当前层级新建下一行')
  assert.equal(enterKind(doc, 'c2', 0), 'sibling', '同级中间空块按 Enter 应在当前层级新建下一行')
  const b = insertSiblingAfter(doc, 'c1')!
  assert.equal(locate(doc, b.id)!.parent!.id, 'p', 'sibling 落点应仍在同一父级')
  assert.equal(locate(doc, b.id)!.index, 1, '新块应紧跟在当前块之后')
})

test('Enter 同级空块只有末块才 outdent；软删的后继不算末块之后的活兄弟', () => {
  const doc = siblingFixture()
  const siblings = doc.roots[0]!.children[0]!.children
  assert.equal(enterKind(doc, 'c3', 0), 'outdent', '末块空块仍保持反缩进')
  siblings[2]!.props = { _deletedAt: 1 }
  assert.equal(enterKind(doc, 'c2', 0), 'outdent', '数组后面有已删块，只要没有活兄弟仍是末块')
  assert.equal(enterKind(doc, 'c1', 0), 'sibling', 'c2 是活兄弟时 c1 不是末块')
  siblings[1]!.props = { _deletedAt: 1 }
  assert.equal(enterKind(doc, 'c1', 0), 'outdent', '后续全软删时首块成为末块')
})

test('Enter 非末尾/末尾非空块、块首/块中/块尾与折叠语义保持不变', () => {
  const doc = siblingFixture()
  const c1 = doc.roots[0]!.children[0]!.children[0]!
  const c2 = doc.roots[0]!.children[0]!.children[1]!
  writeBlockContent(c1, textRuns('abcd'))
  writeBlockContent(c2, textRuns('efgh'))

  assert.equal(enterKind(doc, 'c1', 0), 'split', '非末尾块首仍同级拆（上方空块）')
  assert.equal(enterKind(doc, 'c1', 2), 'split', '非末尾块中仍同级拆')
  assert.equal(enterKind(doc, 'c1', 4), 'sibling', '非末尾块尾无子块仍同级建块')
  assert.equal(enterKind(doc, 'c2', 4), 'sibling', '末块非空无子块仍同级建块')

  c1.children = [mk('c11', 'x')]
  assert.equal(enterKind(doc, 'c1', 4), 'child', '非末尾块尾展开有子块仍建子块')
  assert.equal(enterKind(doc, 'c1', 2), 'split', '块中不受子块影响仍同级拆')
  doc.folded = { c1: true }
  assert.equal(enterKind(doc, 'c1', 4), 'sibling', '折叠态块尾仍同级')
})

test('Enter 末块空块带子块时仍按末块反缩进；非末尾空块带子块保留原 child 语义', () => {
  const doc = siblingFixture()
  doc.roots[0]!.children[0]!.children[0]!.children = [mk('c11', 'x')]
  assert.equal(enterKind(doc, 'c1', 0), 'child', '非末尾空块展开有子块：不反缩进，保持 child 语义')
  doc.roots[0]!.children[0]!.children[2]!.children = [mk('c31', 'x')]
  assert.equal(enterKind(doc, 'c3', 0), 'outdent', '末块空块即便有子块也仍反缩进')
})

test('Enter（第四次修订）顶层内容块 / 根块不反缩进；非空块仍走 split', () => {
  const doc = fixture()
  writeBlockContent(doc.roots[0]!, []) // a 是根块
  assert.notEqual(enterKind(doc, 'a', 0), 'outdent')
  writeBlockContent(doc.roots[0]!.children[0]!, []) // a1 深度 1（父是根）
  assert.notEqual(enterKind(doc, 'a1', 0), 'outdent', '顶层内容块反缩进会离开 section')
  writeBlockContent(doc.roots[0]!.children[0]!.children[0]!, textRuns('x')) // a11 非空
  assert.equal(enterKind(doc, 'a11', 0), 'split')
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

test('Enter 判据里 core 不判「是不是首行」——那是视图层的事', () => {
  // 首行强制 child 的分支在 editor.split()；core 只按「有没有展开的子块」判。
  // 这里钉住 core 没有偷偷引入身份判断：根块无子块时，core 说 sibling。
  const doc = fixture()
  assert.equal(enterKind(doc, 'b', 1), 'sibling')
  assert.equal(locate(doc, 'b').parent, null)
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
  assert.equal(enterKind(doc, 'a1', 0), 'split', '块首也是 split（左半为空 ⇒ 上方空块）')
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
  // editor.split 对根不走 enterKind：parent === null 的分支在块首插**空的首子块**
  // 模拟 editor.split 的根分支：插一个空首子块
  const c = insertFirstChild(doc, 'a')!
  assert.equal(plainText(doc.roots[0]!.content), 'abc', '根正文不动')
  assert.equal(plainText(c.content), '', '新块是空的首子块')
  assert.equal(doc.roots[0]!.children[1]!.id, 'a1', '既有首子块顺次后移且不丢')
})
