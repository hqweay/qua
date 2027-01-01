import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import {
  BlockStore, blockSpanPlan, flatten, mkBlock, normSel, plainText, textRuns, treeProbe, writeBlockContent,
  type Content, type Sel,
} from '../src/core/index.ts'
import { applyBlockSpanPlan } from '../src/core/kb/block-span.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import type { UndoCapture } from '../src/core/kb/scoped.ts'
import { ClipboardOps } from '../src/view/editor/clipboard-ops.ts'
import { bindEditorEvents, type EditorBridge } from '../src/view/editor/editor-events.ts'
import type { BlockEditor } from '../src/view/editor/editor.ts'

function fixture(t: TestContext, backward = false) {
  class Surface extends EventTarget {
    closest() { return null }
    hasAttribute() { return false }
  }
  const container = new Surface()
  const env = {
    Element: Surface, document: Object.assign(new EventTarget(), { getSelection: () => null }),
    window: new EventTarget(), MutationObserver: class { observe() {} disconnect() {} },
  }
  const globals = Object.entries(env).map(([key, value]) => {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    return [key, old] as const
  })

  const head = mkBlock('头甲'), middle = mkBlock('乙'), tail = mkBlock('丙尾'), outside = mkBlock('外')
  const keep = mkBlock('保留子项'), child = mkBlock('末块子项')
  head.children.push(keep)
  tail.children.push(child)
  const store = new BlockStore([head, middle, tail, outside])
  const kb = new MemoryKb(store)
  const doc = { roots: store.blocks }
  const sel = { aBlock: head.id, aOff: 1, hBlock: tail.id, hOff: 1 }
  const selection = backward ? { aBlock: tail.id, aOff: 1, hBlock: head.id, hOff: 1 } : sel
  let composing = false
  let capture: UndoCapture | null = null
  const finishes: boolean[] = []
  const editor = {
    doc, store, viewEpoch: 0, sel: selection as Sel | null,
    collapseSelection(_type?: string, _opts?: unknown, runs?: Content, range?: Sel | null) {
      assert.ok(range)
      const r = normSel(doc, range)
      const plan = blockSpanPlan(doc, r.startBlock, r.startOff, r.endBlock, r.endOff, runs)
      assert.ok(plan)
      capture = kb.tx((tx) => applyBlockSpanPlan(tx, plan)).undo
      return plan.headId
    },
  }
  const clip = new ClipboardOps(editor as unknown as BlockEditor)
  const dispose = bindEditorEvents({
    container, blankArea: container, clearDropTarget() {}, clearTagNav() {}, syncSel() {},
    blockOf: () => selection.aBlock, selectionSnapshot: () => editor.sel,
    blockContent: (id: string) => store.find(id)?.content ?? [],
    pasteTarget: () => clip.pasteTarget(), collapseSelection: editor.collapseSelection,
    composing: () => composing, noteComposition(step: string) { composing = step !== 'end' },
    beginCompositionUndo() {}, finishCompositionUndo(cancelled: boolean) {
      finishes.push(cancelled)
      if (!cancelled) store.record(capture, selection, 'other', Date.now())
    },
    restoreSelection(range: Sel, valid: boolean) { editor.sel = valid ? range : null },
    onChange() {}, emitTrigger() {}, composedMarker() {},
  } as unknown as EditorBridge)
  t.after(() => {
    dispose()
    for (const [key, old] of globals) {
      if (old) Object.defineProperty(globalThis, key, old)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  const send = (type: string, data: string, inputType?: string, isComposing = false) => {
    container.dispatchEvent(Object.assign(new Event(type), { data, inputType, isComposing }))
  }
  const preedit = () => send('input', backward ? 'にほん' : 'ni', 'insertCompositionText', true)
  const start = () => {
    send('compositionstart', '')
    preedit()
  }
  const commit = (data: string) => send('input', data, 'insertFromComposition')
  const finish = (data: string, byInput = false) => {
    if (byInput) commit(data)
    send('compositionend', data)
  }
  const edit = (id: string) => kb.tx((tx) => tx.patch(id, (b) => writeBlockContent(b, textRuns('新内容'))))
  const rows = () => flatten(doc).map((b) => [b.id, plainText(b.content)])
  return { head, middle, tail, outside, child, keep, clip, kb, store, editor, edit, selection, start, preedit, commit, finish, finishes, rows }
}

const interruptions: Record<string, (f: ReturnType<typeof fixture>) => void> = {
  插入中间行: (f) => f.kb.tx((tx) => tx.insert(mkBlock('新增'), null, 1)),
  修改中间行: (f) => f.edit(f.middle.id),
  修改首行: (f) => f.edit(f.head.id),
  修改末行: (f) => f.edit(f.tail.id),
  末块新子项: (f) => f.kb.tx((tx) => tx.insert(mkBlock('孙项'), f.child.id, 0)),
  修改后代属性: (f) => f.kb.tx((tx) => tx.patch(f.child.id, (b) => { b.props = { _icon: '🍊' } })),
  换视图: (f) => { f.editor.viewEpoch++ },
  改动后重复开始组合: (f) => { f.edit(f.middle.id); f.start() },
}

for (const backward of [false, true]) {
  const direction = backward ? '反选' : '正选'
  for (const [change, interrupt] of Object.entries(interruptions)) {
    test(`跨块组合${direction}期间${change}，终文不能删除后到的改动或新增撤销步`, (t) => {
      const f = fixture(t, backward)
      f.start()
      interrupt(f)
      const before = structuredClone(f.store.blocks)
      f.finish(backward ? '日本語' : '你', backward)
      assert.deepEqual(f.store.blocks, before)
      assert.deepEqual(f.finishes, [true])
      assert.equal(f.store.undoStack.depth(), 0)
      assert.equal(f.editor.sel, null)
    })
  }

  test(`跨块组合${direction}允许选区外和首块保留子项变化，确认、撤销、重做各一次`, (t) => {
    const f = fixture(t, backward)
    const word = backward ? '日本語' : '你好'
    f.start()
    f.edit(f.outside.id)
    f.edit(f.keep.id)
    const before = f.rows()
    f.finish(word, backward)
    const after = [[f.head.id, '头' + word + '尾'], [f.keep.id, '新内容'], [f.outside.id, '新内容']]
    assert.deepEqual(f.rows(), after)
    assert.deepEqual(f.finishes, [false])
    assert.equal(f.store.undoStack.depth(), 1)
    assert.deepEqual(f.store.undo('ime', null)?.sel, f.selection)
    assert.deepEqual(f.rows(), before)
    f.store.redo('ime', null)
    assert.deepEqual(f.rows(), after)
  })
}

test('仅由已提交 input 收口后，再次开始组合会捕获新的跨块范围', (t) => {
  const f = fixture(t)
  f.start()
  f.commit('你')
  assert.deepEqual(f.store.undo('ime', null)?.sel, f.selection)
  f.edit(f.middle.id)
  f.start()
  f.finish('日本語')
  assert.equal(plainText(f.store.find(f.head.id)?.content ?? []), '头日本語尾')
  assert.deepEqual(f.finishes, [false, false])
})

test('跨块候选逐字更新不展平文档，取消只还原选区，不留下撤销步', (t) => {
  const f = fixture(t)
  const before = f.rows()
  f.start()
  const baseline = treeProbe.flattenCalls
  for (let i = 0; i < 20; i++) f.preedit()
  assert.equal(treeProbe.flattenCalls, baseline)
  f.finish('')
  assert.deepEqual(f.rows(), before)
  assert.deepEqual(f.editor.sel, f.selection)
  assert.deepEqual(f.finishes, [true])
  assert.equal(f.store.undoStack.depth(), 0)
})

for (const target of ['首块', '末块']) {
  test(`延迟链接粘贴前${target}子项变动，只有将被移除的子树会阻止替换`, (t) => {
    const f = fixture(t)
    const saved = f.clip.pasteTarget()
    assert.ok(saved)
    f.edit(target === '首块' ? f.keep.id : f.child.id)
    const before = f.rows()
    f.clip.pasteLinkAt(saved, { url: 'https://example.com/', text: '示例', autoTitle: false })
    if (target === '末块') assert.deepEqual(f.rows(), before)
    else {
      assert.equal(plainText(f.store.find(f.keep.id)?.content ?? []), '新内容')
      assert.equal(f.store.find(f.head.id)?.content.some((r) => r.t === 'link'), true)
    }
  })
}
