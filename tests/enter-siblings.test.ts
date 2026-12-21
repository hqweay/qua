/**
 * **Enter 的落点与拆块归属规则**。
 *
 * 这条规则翻过多次，必须有断言钉住，否则下次又被悄悄改掉而门禁全绿：
 *   · 块中/块尾共用落点：展开且有活子块 ⇒ 首个子块；折叠或无子块 ⇒ 下一同级；
 *   · 非根段中拆：**左半留原块**（ID、标签/属性、原有子树、折叠状态全部不动），
 *     只有右侧富文本（runs/annos）进新块；光标落新块 0 位；
 *   · 行首（offset=0，非空块）：原块一字不动，上方同级插空块；
 *   · 空块 + 缩进 ≥ 2 层 ⇒ outdent（Enter 不建块）；
 *   · section 根无兄弟位：无身份内容根段中 ⇒ 左半留根、右半成首个子块（并展开）；
 *     身份根/块首/块尾 ⇒ 空首子块。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  enterKind,
  enterPlacementOf,
  flatten,
  insertFirstChild,
  insertSiblingAfter,
  locate,
  outdentBlock,
  outdentMove,
  parentSiblingSlot,
  splitBlockIntoFirstChild,
  splitBlockOnEnter,
} from '../src/core/model/tree.ts'
import { writeBlockContent } from '../src/core/model/model.ts'
import type { Block, Doc } from '../src/core/model/model.ts'
import { plainText, textRuns } from '../src/core/model/runs.ts'

const mk = (id: string, text = '', children: Block[] = []): Block => ({ id, content: textRuns(text), children })

/** `a`（abc）→ `a1`（a1）→ `a11`；`b`（b）是 `a` 的兄弟 */
function fixture(): Doc {
  const a11 = mk('a11', 'a11')
  const a1 = mk('a1', 'a1', [a11])
  const a = mk('a', 'abc', [a1])
  const b = mk('b', 'b')
  return { roots: [a, b] }
}

test('Enter 落点：块中/块尾共用同一判据（展开有子块 ⇒ child，无子块/折叠 ⇒ sibling）', () => {
  const doc = fixture()
  assert.equal(enterPlacementOf(doc, 'a'), 'child', '有子块且展开 ⇒ 首个子块')
  assert.equal(enterPlacementOf(doc, 'b'), 'sibling', '无子块 ⇒ 下一同级')
  assert.equal(enterPlacementOf(doc, 'a11'), 'sibling', '深层叶子 ⇒ 自己的下一同级')
  doc.folded = { a: true }
  assert.equal(enterPlacementOf(doc, 'a'), 'sibling', '折叠态必须建同级，否则新块插进不可见的层')
  assert.equal(enterKind(doc, 'a'), 'sibling', '折叠 ⇒ 同级（块中与块尾同一判据）')
})

test('Enter 落点：空块缩进 ≥ 2 层 ⇒ outdent；顶层/非空块不反缩进', () => {
  const doc = fixture()
  writeBlockContent(doc.roots[0]!.children[0]!.children[0]!, [])
  assert.equal(enterKind(doc, 'a11'), 'outdent')
  writeBlockContent(doc.roots[0]!, [])
  assert.notEqual(enterKind(doc, 'a'), 'outdent', '根块不反缩进')
  writeBlockContent(doc.roots[0]!.children[0]!, [])
  assert.notEqual(enterKind(doc, 'a1'), 'outdent', '顶层内容块反缩进会离开 section')
  writeBlockContent(doc.roots[0]!.children[0]!.children[0]!, textRuns('x'))
  assert.equal(enterKind(doc, 'a11'), 'sibling', '非空块按落点判，不反缩进')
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

test('Enter sibling 分支：新块是同级，子树原地不动；深层块也建同级', () => {
  const doc = fixture()
  const b = insertSiblingAfter(doc, 'a')
  assert.ok(b)
  assert.equal(doc.roots.length, 3)
  assert.equal(doc.roots[1]!.id, b.id, '应紧跟在 a 之后')
  assert.equal(doc.roots[0]!.children.length, 1, '子树没被搬走')
  assert.equal(doc.roots[0]!.children[0]!.id, 'a1')
  assert.equal(doc.roots[0]!.children[0]!.children[0]!.id, 'a11')
  const deep = insertSiblingAfter(doc, 'a11')!
  const loc = locate(doc, deep.id)!
  assert.equal(loc.parent!.id, 'a1')
  assert.equal(loc.index, 1)
})

test('段中拆（展开+有子块）：原块留左半/ID/子树/折叠态，右半进首个子块', () => {
  const doc = fixture()
  doc.roots[0]!.props = { 'p-task': 'choice-done', _ownProps: ['p-task'], _aliases: ['foo'], _tags: ['tag1'] }
  doc.roots[0]!.annos = [
    { id: 'anno-l', range: { start: 0, end: 1 } },
    { id: 'anno-r', range: { start: 2, end: 3 } },
  ]
  const keptProps = JSON.stringify(doc.roots[0]!.props)
  const r = splitBlockOnEnter(doc, 'a', 1)!
  assert.equal(r.kept, 'a', '原块保留 id')
  assert.equal(r.site, 'first-child')
  const kept = locate(doc, 'a')!
  assert.equal(plainText(kept.block.content), 'a', '左半留原块')
  assert.equal(JSON.stringify(kept.block.props), keptProps, '标签/值属性/自有槽全部留原块')
  assert.equal(kept.block.children.length, 2, '原有子树保留，新子块插最前')
  assert.equal(kept.block.children[0]!.id, r.inserted, '新右半是首个子块')
  assert.equal(plainText(kept.block.children[0]!.content), 'bc', '右半富文本进新块')
  assert.equal(kept.block.children[1]!.id, 'a1', '原有子树顺次保留')
  assert.equal(kept.block.children[1]!.children[0]!.id, 'a11')
  assert.deepEqual(kept.block.annos, [{ id: 'anno-l', range: { start: 0, end: 1 } }], '左半 anno 留原块')
  assert.deepEqual(kept.block.children[0]!.annos, [{ id: 'anno-r', range: { start: 1, end: 2 } }], '右半 anno 平移进新块')
  const inserted = locate(doc, r.inserted)!
  assert.equal(inserted.parent!.id, 'a')
  assert.equal(inserted.index, 0)
  assert.equal(inserted.block.props, undefined, '新块不继承原块属性/标签')
})

test('段中拆（无子块）：右半成原块的下一同级；原块保 ID/属性/子树', () => {
  const doc = fixture()
  writeBlockContent(doc.roots[1]!, textRuns('bc'))
  doc.roots[1]!.props = { 'p-task': 'choice-done', _ownProps: ['p-task'] }
  const r = splitBlockOnEnter(doc, 'b', 1)!
  assert.equal(r.kept, 'b')
  assert.equal(r.site, 'sibling')
  const kept = locate(doc, 'b')!
  assert.equal(plainText(kept.block.content), 'b')
  assert.deepEqual(kept.block.props, { 'p-task': 'choice-done', _ownProps: ['p-task'] })
  const inserted = locate(doc, r.inserted)!
  assert.equal(inserted.parent, null)
  assert.equal(inserted.index, 2, '插在原块之后、b 的下一同级位')
  assert.equal(plainText(inserted.block.content), 'c')
  assert.equal(inserted.block.props, undefined)
})

test('段中拆（折叠+有子块）：新右半走下一同级，原块折叠状态与子树不动', () => {
  const doc = fixture()
  doc.folded = { a: true }
  const r = splitBlockOnEnter(doc, 'a', 1)!
  assert.equal(r.site, 'sibling')
  const kept = locate(doc, 'a')!
  assert.equal(plainText(kept.block.content), 'a')
  assert.equal(kept.block.children.length, 1, '折叠时原块子树仍原地保留')
  assert.equal(kept.block.children[0]!.id, 'a1')
  assert.equal(doc.folded.a, true, '原块折叠状态不被拆块改变')
  const inserted = locate(doc, r.inserted)!
  assert.equal(inserted.parent, null)
  assert.equal(inserted.index, 1, '新右半是 a 的下一同级（在 b 之前）')
  assert.equal(plainText(inserted.block.content), 'bc')
})

test('行首约束：块首 Enter 在原块上方插空块，原块 ID/正文/属性/子树/折叠一字不动', () => {
  const doc = fixture()
  doc.roots[0]!.props = { 'p-task': 'choice-done', _ownProps: ['p-task'], _aliases: ['foo'] }
  doc.folded = { a: true }
  const r = splitBlockOnEnter(doc, 'a', 0)!
  assert.equal(r.kept, 'a')
  assert.equal(r.site, 'above')
  const kept = locate(doc, 'a')!
  assert.equal(plainText(kept.block.content), 'abc', '原块正文不动')
  assert.equal(kept.block.children[0]!.id, 'a1', '原块子树不动')
  assert.equal(JSON.stringify(kept.block.props), JSON.stringify({ 'p-task': 'choice-done', _ownProps: ['p-task'], _aliases: ['foo'] }))
  assert.equal(doc.folded.a, true, '折叠状态不动')
  const above = locate(doc, r.inserted)!
  assert.equal(plainText(above.block.content), '', '上方新块是空块')
  assert.equal(above.parent, null)
  assert.equal(above.index, 0, '紧贴在原块之前')
  assert.equal(above.block.props, undefined, '上方空块不带属性')
})

test('块尾约束：块尾 Enter 建空块，落点按展开/折叠与子块判（首子或下一同级）', () => {
  const doc = fixture()
  const withKids = splitBlockOnEnter(doc, 'a', 3)!
  assert.equal(withKids.site, 'first-child')
  const a = locate(doc, 'a')!
  assert.equal(plainText(a.block.content), 'abc', '块尾左半即全文，原块不动')
  assert.equal(a.block.children.length, 2)
  assert.equal(a.block.children[0]!.id, withKids.inserted)
  assert.equal(plainText(a.block.children[0]!.content), '', '新块是空的')

  const leafDoc = fixture()
  const sock = splitBlockOnEnter(leafDoc, 'b', 1)!
  assert.equal(sock.site, 'sibling')
  assert.equal(plainText(locate(leafDoc, 'b')!.block.content), 'b')
  const next = locate(leafDoc, sock.inserted)!
  assert.equal(next.parent, null)
  assert.equal(next.index, 2)
  assert.equal(plainText(next.block.content), '')
})

test('拆块只改两处：原块左半 + 新增右半块；既有块/子树 id 不动', () => {
  const doc = fixture()
  const before = flatten(doc).map((b) => `${b.id}:${plainText(b.content)}`).sort()
  const r = splitBlockOnEnter(doc, 'a', 1)!
  const after = flatten(doc).map((b) => `${b.id}:${plainText(b.content)}`).sort()
  const changed = after.filter((x) => !before.includes(x))
  assert.equal(changed.length, 2, `应只改两处：${JSON.stringify(changed)}`)
  assert.ok(changed.includes('a:a'), '原块变左半')
  assert.ok(changed.includes(`${r.inserted}:bc`), '新块是右半')
  assert.equal(locate(doc, 'a')!.block.children[1]!.id, 'a1', '既有子树留在原块')
})

test('section 根段中拆：左半留根/属性不动，右半成首个子块并展开根', () => {
  const doc = fixture()
  doc.roots[0]!.props = { _aliases: ['root-name'], 'p-task': 'choice-done', _ownProps: ['p-task'] }
  doc.folded = { a: true }
  const nRoots = doc.roots.length
  const r = splitBlockIntoFirstChild(doc, 'a', 1)!
  assert.equal(r.kept, 'a')
  assert.equal(plainText(doc.roots[0]!.content), 'a', '左半留在根里')
  assert.deepEqual(doc.roots[0]!.props, { _aliases: ['root-name'], 'p-task': 'choice-done', _ownProps: ['p-task'] }, '根属性不动')
  const first = doc.roots[0]!.children[0]!
  assert.equal(first.id, r.inserted)
  assert.equal(plainText(first.content), 'bc', '右半成为首个子块')
  assert.equal(doc.roots[0]!.children[1]!.id, 'a1', '既有子块保留在第二位')
  assert.equal(doc.roots.length, nRoots, '不新增根')
  assert.equal(doc.folded.a, undefined, '根约束：插首子块时展开根，新块当场可见')
})

test('section 根 offset=0/块尾不拆（由调用方走插空首子块）', () => {
  const doc = fixture()
  assert.equal(splitBlockIntoFirstChild(doc, 'a', 0), null)
  assert.equal(splitBlockIntoFirstChild(doc, 'a', 3), null)
  assert.equal(plainText(doc.roots[0]!.content), 'abc')
  assert.equal(doc.roots[0]!.children[0]!.id, 'a1')
})

test('Enter 判据里 core 不判「是不是首行」——行首由视图先判，core 只按子树/折叠给落点', () => {
  const doc = fixture()
  assert.equal(enterPlacementOf(doc, 'b'), 'sibling')
  assert.equal(locate(doc, 'b').parent, null)
  assert.equal(enterPlacementOf(doc, 'a1'), 'child', '展开有子块时无论光标在块首/中/尾，落点判据都答 child')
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

test('Enter outdent 只搬自己（含子树），不做文本交换；父级同级落点判据不变', () => {
  const doc = fixture()
  const a11 = doc.roots[0]!.children[0]!.children[0]!
  writeBlockContent(a11, [])
  assert.equal(outdentBlock(doc, 'a11'), true)
  const loc = locate(doc, 'a11')!
  assert.equal(loc.parent!.id, 'a', 'a11 应从 a1 下升到 a 下')
  assert.equal(loc.index, 1, '应插在 a1 之后')
  assert.equal(plainText(loc.block.content), '')
  assert.equal(a11.id, 'a11', 'id 不变')
  const slot = parentSiblingSlot(doc, 'a11')!
  assert.deepEqual(outdentMove(doc, 'a11'), slot, '插入与反缩进共用同一条落点判据')
  assert.equal(parentSiblingSlot(doc, 'a1'), null, '父是装载根 a 时无落点')
  assert.equal(parentSiblingSlot(doc, 'a'), null, '根块自己没有父')
})
