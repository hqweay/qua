/**
 * ⌘A 渐进全选的纯规划：文本 → 同级层 → 父块子树 → 父级同级层 → … → 整屏。
 * 这里只喂 rows / 选区形态，钉住每一步选中的 id 与边界（单兄弟、根层、不可选父块、
 * 折叠/筛选、跨块文字选区、输入框焦点、到顶吞键不变）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { textRuns } from '../src/core/model/runs.ts'
import { EMBED_TYPE, QUOTE_TYPE } from '../src/core/model/types.ts'
import { EMBED_PROP } from '../src/core/views/embed.ts'
import { walkForest } from '../src/core/model/walk.ts'
import type { Block, Doc } from '../src/core/model/model.ts'
import type { Sel } from '../src/core/model/selection.ts'
import type { VisibleRow } from '../src/core/model/tree.ts'
import {
  planBlockExpansion,
  planSelectAll,
  selectAllFocusTarget,
  type SelectAllAction,
  type SelectAllInput,
} from '../src/view/editor/select-all-plan.ts'

const mk = (id: string, text = '', children: Block[] = [], props?: Record<string, unknown>): Block => ({
  id,
  content: textRuns(text),
  children,
  created: 0,
  modified: 0,
  ...(props ? { props } : {}),
})

const docOf = (...roots: Block[]): Doc => ({ roots })

function rowsOf(doc: Doc): VisibleRow[] {
  const out: VisibleRow[] = []
  walkForest(
    doc.roots,
    (b, ctx) => {
      if (ctx.hidden) return
      out.push({ block: b, depth: ctx.path.length - 1, hidden: false, hasChildren: b.children.length > 0 })
    },
    { folded: doc.folded },
  )
  return out
}

const caret = (id: string): Sel => ({ aBlock: id, aOff: 0, hBlock: id, hOff: 0 })
const full = (id: string, len: number): Sel => ({ aBlock: id, aOff: 0, hBlock: id, hOff: len })

function plan(
  doc: Doc,
  rows: readonly VisibleRow[],
  over: Partial<SelectAllInput> = {},
): SelectAllAction {
  return planSelectAll({
    doc,
    rows,
    sel: null,
    blockSelectionIds: null,
    caretBlockId: null,
    focus: 'editor',
    ...over,
  })
}

function picked(action: SelectAllAction): string[] {
  assert.equal(action.kind, 'select-blocks', `应返回块选区动作：${JSON.stringify(action)}`)
  if (action.kind !== 'select-blocks') throw new Error('unreachable')
  return action.ids
}

/* ── 基础阶梯：A→B→C，按用户确认的文本 → 同级 → 父级 → 父级同级 → 祖父 → 整屏 ── */

const ladderDoc = docOf(
  mk('G', 'g', [
    mk('A', 'a', [
      mk('B', 'b', [mk('C', 'c')]),
      mk('B2', 'b2'),
    ]),
    mk('A2', 'a2', [mk('D', 'd')]),
  ]),
)

test('基础阶梯：光标在 B 上连按 ⌘A＝B 正文 → B 的同级层（B+C、B2）→ A 子树 → A 的父级同级层 → 祖父整棵 → 到顶吞键不变', () => {
  const rows = rowsOf(ladderDoc)
  const first = plan(ladderDoc, rows, { sel: caret('B'), caretBlockId: 'B' })
  assert.deepEqual(first, { kind: 'select-text', blockId: 'B', len: 1 })

  const siblings = picked(plan(ladderDoc, rows, { sel: full('B', 1) }))
  assert.deepEqual(siblings, ['B', 'C', 'B2'], '第二次应选 B 的同级块连各自可见子树（不含父块 A）')

  const parent = picked(plan(ladderDoc, rows, { blockSelectionIds: siblings }))
  assert.deepEqual(parent, ['A', 'B', 'C', 'B2'], '第三次应选父块 A 连同整棵可见子树')

  const parentSiblings = picked(plan(ladderDoc, rows, { blockSelectionIds: parent }))
  assert.deepEqual(parentSiblings, ['A', 'B', 'C', 'B2', 'A2', 'D'], '第四次应选 A 的同级层（含 A 与兄弟各自子树，不含祖父 G）')

  const grandparent = picked(plan(ladderDoc, rows, { blockSelectionIds: parentSiblings }))
  assert.deepEqual(grandparent, ['G', 'A', 'B', 'C', 'B2', 'A2', 'D'], '第五次应选祖父 G 的整棵子树（本屏整屏）')

  assert.deepEqual(plan(ladderDoc, rows, { blockSelectionIds: grandparent }), { kind: 'swallow' }, '到顶后再按应吞键且不变')
})

test('跨块文本选区：⌘A 先转成覆盖行的块选区（只收可见可选行），下一按再接块阶梯', () => {
  const rows = rowsOf(ladderDoc)
  const converted = plan(ladderDoc, rows, {
    sel: { aBlock: 'B', aOff: 1, hBlock: 'B2', hOff: 1 },
  })
  assert.deepEqual(picked(converted), ['B', 'C', 'B2'], '跨块文字选区应先变成覆盖行的块选区')

  const reversed = plan(ladderDoc, rows, {
    sel: { aBlock: 'B2', aOff: 1, hBlock: 'B', hOff: 0 },
  })
  assert.deepEqual(picked(reversed), ['B', 'C', 'B2'], '反向跨块选区同样归一成文档序行区间')

  assert.deepEqual(picked(plan(ladderDoc, rows, { blockSelectionIds: ['B', 'C', 'B2'] })), ['A', 'B', 'C', 'B2'])
})

/* ── 单兄弟：空转档跳过，不卡死、不多一次无变化 ── */

test('单兄弟：父块只有 B 一个子块时，第二次仍选 B 连同 C 的子树，第三次进父块 A', () => {
  const doc = docOf(mk('A', 'a', [mk('B', 'b', [mk('C', 'c')])]))
  const rows = rowsOf(doc)
  assert.deepEqual(plan(doc, rows, { sel: caret('B') }), { kind: 'select-text', blockId: 'B', len: 1 })
  const step2 = picked(plan(doc, rows, { sel: full('B', 1) }))
  assert.deepEqual(step2, ['B', 'C'])
  const step3 = picked(plan(doc, rows, { blockSelectionIds: step2 }))
  assert.deepEqual(step3, ['A', 'B', 'C'])
  assert.deepEqual(plan(doc, rows, { blockSelectionIds: step3 }), { kind: 'swallow' })
})

test('单兄弟且无子块：第二次切到块选区 [B]，第三次直接进父块 A（不重复选同一个 [B]）', () => {
  const doc = docOf(mk('A', 'a', [mk('B', 'b')]))
  const rows = rowsOf(doc)
  const step1 = picked(plan(doc, rows, { sel: full('B', 1) }))
  assert.deepEqual(step1, ['B'])
  const step2 = picked(plan(doc, rows, { blockSelectionIds: step1 }))
  assert.deepEqual(step2, ['A', 'B'], '与当前选区等价的同级层档应跳过')
  assert.deepEqual(plan(doc, rows, { blockSelectionIds: step2 }), { kind: 'swallow' })
})

/* ── 根级／多根／单页只有一个根 ── */

test('根级多根：B 子树 → 父根 R1 子树（不含兄弟根 R2）→ 根的同级层＝整屏 → 到顶', () => {
  const doc = docOf(mk('R1', 'r1', [mk('C1', 'c1')]), mk('R2', 'r2', [mk('C2', 'c2')]))
  const rows = rowsOf(doc)
  assert.deepEqual(picked(plan(doc, rows, { sel: full('C1', 2) })), ['C1'])
  assert.deepEqual(picked(plan(doc, rows, { blockSelectionIds: ['C1'] })), ['R1', 'C1'])
  assert.deepEqual(picked(plan(doc, rows, { blockSelectionIds: ['R1', 'C1'] })), ['R1', 'C1', 'R2', 'C2'])
  assert.deepEqual(plan(doc, rows, { blockSelectionIds: ['R1', 'C1', 'R2', 'C2'] }), { kind: 'swallow' })
})

test('根级光标：根块正文 → 根的同级层（含其它根与子树＝整屏）→ 到顶', () => {
  const doc = docOf(mk('R1', 'r1', [mk('C1', 'c1')]), mk('R2', 'r2'))
  const rows = rowsOf(doc)
  assert.deepEqual(plan(doc, rows, { sel: caret('R1') }), { kind: 'select-text', blockId: 'R1', len: 2 })
  const step2 = picked(plan(doc, rows, { sel: full('R1', 2) }))
  assert.deepEqual(step2, ['R1', 'C1', 'R2'], '根的同级层＝全部根连子树，即整屏可见行')
  assert.deepEqual(plan(doc, rows, { blockSelectionIds: step2 }), { kind: 'swallow' })
})

test('单页只有一个根：根正文 → 整屏（根连子树）→ 到顶；单根无子块时块档即到顶', () => {
  const doc = docOf(mk('R', 'r', [mk('C', 'c')]))
  const rows = rowsOf(doc)
  const step2 = picked(plan(doc, rows, { sel: full('R', 1) }))
  assert.deepEqual(step2, ['R', 'C'])
  assert.deepEqual(plan(doc, rows, { blockSelectionIds: step2 }), { kind: 'swallow' })

  const lone = docOf(mk('R', 'r'))
  const loneRows = rowsOf(lone)
  assert.deepEqual(picked(plan(lone, loneRows, { sel: full('R', 1) })), ['R'])
  assert.deepEqual(plan(lone, loneRows, { blockSelectionIds: ['R'] }), { kind: 'swallow' })
})

/* ── 空块／只读／嵌入宿主：第一档降级为整块选区，下一按进同级 ── */

const degradeDoc = docOf(
  mk('P', 'p', [
    mk('E', ''),
    mk('T', 'txt'),
    mk('Q', 'quote', [], { _type: QUOTE_TYPE }),
    mk('EM', 'caption', [], { _type: EMBED_TYPE, [EMBED_PROP]: { block: 'T', view: '' } }),
  ]),
)

test('空块／只读类型／嵌入宿主：第一次 ⌘A 选自己这一行（不交整屏），第二次进同级层', () => {
  const rows = rowsOf(degradeDoc)
  for (const id of ['E', 'Q', 'EM']) {
    const first = plan(degradeDoc, rows, { sel: caret(id), caretBlockId: id })
    assert.deepEqual(first, { kind: 'select-blocks', ids: [id], anchor: id }, `${id} 第一档应降级为单块选区`)
    const next = picked(plan(degradeDoc, rows, { blockSelectionIds: [id] }))
    assert.deepEqual(next, ['E', 'T', 'Q', 'EM'], `${id} 下一按应进入同级层`)
  }
})

/* ── Esc 单块选区后再按 ⌘A：进同级层，而不是直接跳父块子树 ── */

test('Esc 单选 B 后再按 ⌘A：先选 B 的同级层（B 含 C、B2），再进父块 A 子树', () => {
  const doc = docOf(mk('A', 'a', [mk('B', 'b', [mk('C', 'c')]), mk('B2', 'b2')]))
  const rows = rowsOf(doc)
  const next = picked(plan(doc, rows, { blockSelectionIds: ['B'] }))
  assert.deepEqual(next, ['B', 'C', 'B2'])
  assert.deepEqual(picked(plan(doc, rows, { blockSelectionIds: next })), ['A', 'B', 'C', 'B2'])
})

/* ── 父块不可选（日记日期／字段定义）：跳过不可选行但不卡死 ── */

test('父块不可选：日期行不进选区，子块同级层到整屏后吞键不变', () => {
  const day = mk('DAY', '', [mk('B', 'b', [mk('C', 'c')]), mk('B2', 'b2')], { _date: '2026-12-17' })
  const doc = docOf(day)
  const rows = rowsOf(doc)
  const step2 = picked(plan(doc, rows, { sel: full('B', 1) }))
  assert.deepEqual(step2, ['B', 'C', 'B2'])
  assert.deepEqual(plan(doc, rows, { blockSelectionIds: step2 }), { kind: 'swallow' }, '唯一不可选日期根：下一档等价于整屏，直接到顶')
})

test('父块不可选但祖父可选：父级同级层仍扩张（不把不可选父块行选进去），再进祖父子树', () => {
  const doc = docOf(
    mk('G', 'g', [
      mk('P', '', [mk('B', 'b', [mk('C', 'c')]), mk('B2', 'b2')], { _kind: 'text' }),
      mk('U', 'u', [mk('D', 'd')]),
    ]),
  )
  const rows = rowsOf(doc)
  const step2 = picked(plan(doc, rows, { sel: full('B', 1) }))
  assert.deepEqual(step2, ['B', 'C', 'B2'])
  const step3 = picked(plan(doc, rows, { blockSelectionIds: step2 }))
  assert.deepEqual(step3, ['B', 'C', 'B2', 'U', 'D'], '不可选父块 P 不入选，父级同级层含 U 分支')
  const step4 = picked(plan(doc, rows, { blockSelectionIds: step3 }))
  assert.deepEqual(step4, ['G', 'B', 'C', 'B2', 'U', 'D'], '祖父 G 可选，其子树补进 G')
  assert.deepEqual(plan(doc, rows, { blockSelectionIds: step4 }), { kind: 'swallow' })
})

/* ── 折叠／筛选：只收 rows() 里看得见且可选的行；残留隐藏 id 归一化 ── */

test('折叠：折叠 B 的子块 C 后，同级层不含 C，后续档位也不含不可见行', () => {
  const doc: Doc = { ...ladderDoc, folded: { B: true } }
  const rows = rowsOf(doc)
  assert.deepEqual(picked(plan(doc, rows, { sel: full('B', 1) })), ['B', 'B2'])
  assert.deepEqual(picked(plan(doc, rows, { blockSelectionIds: ['B', 'B2'] })), ['A', 'B', 'B2'])
})

test('筛选：筛掉 B2 后同级层只收可见的 B、C；选区残留隐藏 id 时按可见集合归一化', () => {
  const doc = ladderDoc
  const rows = rowsOf(doc).filter((r) => !['B2', 'A2', 'D'].includes(r.block.id))
  const step2 = picked(plan(doc, rows, { sel: full('B', 1) }))
  assert.deepEqual(step2, ['B', 'C'])
  assert.deepEqual(picked(plan(doc, rows, { blockSelectionIds: step2 })), ['A', 'B', 'C'])

  const folded: Doc = { ...ladderDoc, folded: { B: true } }
  const foldedRows = rowsOf(folded)
  const stale = ['G', 'A', 'B', 'C', 'B2', 'A2', 'D']
  const normalized = picked(plan(folded, foldedRows, { blockSelectionIds: stale }))
  assert.deepEqual(normalized, foldedRows.map((r) => r.block.id), '全屏选中带隐藏残留时收窄回可见行')
  assert.deepEqual(plan(folded, foldedRows, { blockSelectionIds: normalized }), { kind: 'swallow' })
})

/* ── 焦点在表单控件／里层编辑宿主：走原生全选，不扩大块选区 ── */

test('焦点在输入框／里层可编辑宿主：⌘A 归原生，即使在块选区或整段文本选区上也不动块选区', () => {
  assert.equal(selectAllFocusTarget({ onEditorContainer: true, formControl: false, contentEditableHost: false }), 'editor')
  assert.equal(selectAllFocusTarget({ onEditorContainer: false, formControl: true, contentEditableHost: false }), 'native')
  assert.equal(selectAllFocusTarget({ onEditorContainer: false, formControl: false, contentEditableHost: true }), 'native')
  assert.equal(selectAllFocusTarget({ onEditorContainer: false, formControl: false, contentEditableHost: false }), 'editor')

  const rows = rowsOf(ladderDoc)
  assert.deepEqual(plan(ladderDoc, rows, { focus: 'native', blockSelectionIds: ['B', 'C', 'B2'] }), { kind: 'native' })
  assert.deepEqual(plan(ladderDoc, rows, { focus: 'native', sel: full('B', 1) }), { kind: 'native' })
})

/* ── 大输入／深链：块档不靠逐块 pathTo，线性扫描且能收敛 ── */

test('深链与多兄弟：块选区扩张线性收敛（深链只升一级父块，多兄弟一次到整屏）', () => {
  const deepDoc = docOf(mk('n0', 'x'))
  let block = deepDoc.roots[0]!
  for (let i = 1; i < 400; i++) {
    const child = mk(`n${i}`, 'x')
    block.children.push(child)
    block = child
  }
  const deepRows = rowsOf(deepDoc)
  const deepNext = picked(planBlockExpansion(deepRows, ['n399']))
  assert.deepEqual(deepNext, ['n398', 'n399'], '深链叶子只升到直接父块子树')

  const wideDoc = docOf(mk('root', 'r', Array.from({ length: 500 }, (_, i) => mk(`w${i}`, 'w'))))
  const wideRows = rowsOf(wideDoc)
  const leaf = picked(planBlockExpansion(wideRows, ['w0']))
  assert.equal(leaf.length, 500, '500 个兄弟一次选满')
  assert.equal(leaf[0], 'w0')
  assert.equal(leaf[499], 'w499')
})
