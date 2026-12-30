import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  fingerprint, incomingIds, indexInsertedSubtrees, isChecklistBlock, mkBlock, rebuild, setChecklistState,
  type Block, type EnterStyle,
} from '../src/core/index.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import type { Tx } from '../src/core/kb/types.ts'
import { mkAnno, plainText } from '../src/core/model/runs.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { StructOps } from '../src/view/editor/structure-ops.ts'

function enter(roots: Block[], block: Block, aOff: number, hOff: number, style: EnterStyle) {
  const store = new BlockStore(roots)
  const kb = new MemoryKb(store)
  const sel = { aBlock: block.id, hBlock: block.id, aOff, hOff }
  const ed = {
    doc: { roots }, store, sel,
    commitEdit: () => undefined,
    beginUndoEntry: () => undefined,
    structTail: () => undefined,
    write<R>(fn: (tx: Tx) => R) {
      const r = kb.tx(fn)
      store.record(r.undo, sel, 'structural', 1)
      return r.result
    },
  }
  new StructOps(ed as never).split(block.id, hOff, style)
  return store
}

for (const style of ['roam', 'logseq'] as const) {
  for (const [a, h, expected] of [
    [0, 2, ['', 'cdef']],
    [6, 4, ['abcd', '']],
    [0, 6, ['', '']],
    [4, 2, ['ab', 'ef']],
  ] as const) {
    test(`${style} 选中 abcdef 的 ${a}→${h} 后回车只删除选区，一次撤销和重做覆盖整笔`, () => {
      const root = mkBlock('root')
      const block = mkBlock('abcdef')
      root.children = [block]
      const store = enter([root], block, a, h, style)
      const rows = () => root.children.map((b) => plainText(b.content))
      assert.deepEqual(rows(), expected)
      assert.ok(store.undo('other', null))
      assert.deepEqual(rows(), ['abcdef'])
      assert.ok(store.redo('other', null))
      assert.deepEqual(rows(), expected)
    })
  }

  for (const sourceFirst of [false, true]) {
    test(`${style} 回车把注释搬到新块，引用在宿主${sourceFirst ? '前' : '后'}，撤销重做均与全量索引一致`, () => {
      const root = mkBlock('root')
      const block = mkBlock('abcdef')
      root.children = [block]
      const start = style === 'roam' ? 0 : 3
      const anno = mkAnno(block.content, start, start + 2)
      assert.ok(anno)
      block.annos = [anno]
      const source = mkBlock([{ id: 'r1', t: 'ref', to: anno.id }])
      const store = enter(sourceFirst ? [source, root] : [root, source], block, 3, 3, style)
      const moved = root.children.find((b) => b.id !== block.id)
      assert.ok(moved)
      const check = (host: Block) => {
        assert.equal(store.find(anno.id)?.id, host.id)
        assert.deepEqual(incomingIds(store.index, host.id), [source.id])
        assert.equal(fingerprint(store.index), fingerprint(rebuild(store.blocks)))
      }
      check(moved)
      assert.ok(store.undo('other', null))
      check(block)
      assert.ok(store.redo('other', null))
      check(moved)
      if (sourceFirst) {
        const loaded = rebuild([source])
        indexInsertedSubtrees(loaded, [{ block: root, parent: null }], store.blocks)
        assert.equal(fingerprint(loaded), fingerprint(store.index))
      }
    })
  }
}

for (const checklist of [true, false]) {
  test(`整行选中后回车，${checklist ? '退出清单' : '反缩进'}也应保留删除结果`, () => {
    const root = mkBlock('root')
    const parent = mkBlock('parent')
    const child = mkBlock('abcdef')
    root.children = [parent]
    parent.children = [child]
    if (checklist) setChecklistState(child, true)
    const store = enter([root], child, 0, 6, 'roam')
    assert.equal((checklist ? parent.children[0] : root.children[1])?.id, child.id)
    assert.equal(isChecklistBlock(child), false)
    assert.equal(plainText(child.content), '')
    assert.ok(store.undo('other', null))
    assert.equal(parent.children[0]?.id, child.id)
    assert.equal(isChecklistBlock(child), checklist)
    assert.equal(plainText(child.content), 'abcdef')
  })
}
