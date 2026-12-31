import test from 'node:test'
import assert from 'node:assert/strict'
import { BlockStore, blockSpanPlan, flatten, mkBlock, plainOutlineOfRoots, plainText, textRuns, walkForest, writeBlockContent, type Block, type Doc, type Sel, type UndoKind } from '../src/core/index.ts'
import { applyBlockSpanPlan } from '../src/core/kb/block-span.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { mergeCapture, type UndoCapture } from '../src/core/kb/scoped.ts'
import { ClipboardOps } from '../src/view/editor/clipboard-ops.ts'
import { clipboardCandidates } from '../src/view/editor/clipboard-route.ts'
import { buildCopyHtml } from '../src/view/editor/clipboard-flavor.ts'
import type { BlockEditor } from '../src/view/editor/editor.ts'
import { inlineSelectionSnapshot } from '../src/view/editor/clipboard-selection.ts'

function harness() {
  const roots = [mkBlock('before'), mkBlock('middle'), mkBlock('after')]
  const selection: Sel = { aBlock: roots[0]!.id, aOff: 3, hBlock: roots[2]!.id, hOff: 2 }
  const snapshot = inlineSelectionSnapshot({ roots }, selection, (id) => roots.find((block) => block.id === id))
  const selectionFingerprint = snapshot ? JSON.stringify({ ids: snapshot.ids, lines: snapshot.lines }) : ''
  const calls: Array<{ inputType: string | undefined; runs: readonly unknown[] | undefined; selection: Sel | undefined }> = []
  const titleIds: string[] = []
  const editor = {
    viewEpoch: 0,
    doc: { roots } satisfies Doc,
    sel: selection,
    store: { blocks: roots, find: (id: string) => roots.find((block) => block.id === id) },
    events: { onPastedLinkTitle: (id: string) => titleIds.push(id) },
    structuralScope: 'roots',
    collapseSelection: (inputType: string | undefined, _opts: unknown, runs: readonly unknown[] | undefined, captured: Sel | undefined) => {
      calls.push({ inputType, runs, selection: captured })
      return roots[0]!.id
    },
  }
  return { ops: new ClipboardOps(editor as unknown as BlockEditor), editor, roots, selection, selectionFingerprint, snapshotText: snapshot?.text ?? '', calls, titleIds }
}

function blockSelectionHarness(structuralScope: 'document' | 'roots') {
  const target = mkBlock(structuralScope === 'roots' ? 'query result' : 'document row')
  const roots = [target]
  const inserts = { count: 0 }
  const editor = {
    doc: { roots } satisfies Doc,
    sel: null,
    store: { blocks: roots, find: (id: string) => roots.find((block) => block.id === id) },
    structuralScope,
    presentation: 'outline',
    bsel: {
      hasBlockSelection: () => true,
      selectedRootIds: () => [target.id],
      paintBlockSel() {},
    },
    beginUndoEntry() {},
    finishUndoEntry() {},
    emitChange() {},
    write(apply: (tx: { insert(block: Block, parentId: string | null, index: number): void }) => unknown) {
      apply({
        insert(block, parentId, index) {
          inserts.count++
          const parent = parentId === null ? undefined : roots.find((candidate) => candidate.id === parentId)
          ;(parent ? parent.children : roots).splice(index, 0, block)
        },
      })
    },
    structTail() {},
  }
  return { ops: new ClipboardOps(editor as unknown as BlockEditor), roots, inserts }
}

test('block selection reports missing cut sources only after inserting the text fallback', () => {
  const { ops, roots, inserts } = blockSelectionHarness('document')
  const refs = { ids: ['gone'], move: true }
  assert.equal(ops.pasteIntoSelection(refs, 'one\r\n**two**'), 'gone')
  assert.deepEqual(roots.slice(1).map((b) => plainText(b.content)), ['one', '**two**'])
  assert.equal(ops.pasteIntoSelection(refs, '\n '), 'refused')
  roots.shift()
  assert.equal(ops.pasteIntoSelection(refs, 'stale target'), 'refused')
  assert.equal(inserts.count, 2)
  const query = blockSelectionHarness('roots')
  assert.equal(query.ops.pasteIntoSelection(refs, 'one'), 'refused')
  assert.equal(query.inserts.count, 0)
})

test('块选区后插入缩进树，混用 Tab 时逐行保留空白而不携带 CR', () => {
  const outline = '项目调研\n  访谈用户\n  整理纪要\n    归纳结论\n执行落地'
  for (const text of [outline, outline.replace('  访谈', '\t访谈')]) {
    const { ops, roots } = blockSelectionHarness('document')
    assert.equal(ops.pasteIntoSelection(null, text.replaceAll('\n', '\r\n')), 'pasted')
    assert.equal(plainText(roots[0]!.content), 'document row')
    assert.equal(roots.length, text === outline ? 3 : 6)
    assert.equal(plainOutlineOfRoots(roots.slice(1)), text)
  }
})

const fiveLines = '项目调研\n  访谈用户\n  整理纪要\n    归纳结论\n执行落地'
for (const mode of ['完整提纲', '保留首尾', '只许字面', '不可接管', '单行替换']) {
  test('旧首行、回车、旧末行后立即跨块粘贴，撤销和重做保住文字、层级与身份：' + mode, () => {
    const text = mode === '单行替换' ? mode : fiveLines
    const head = mkBlock('')
    const tail = mkBlock('')
    const parent = mkBlock('根')
    parent.children = [head]
    if (mode === '不可接管') head.children = [mkBlock('原有子树')]
    const store = new BlockStore([parent])
    const kb = new MemoryKb(store)
    const doc = { roots: store.blocks }
    const rows = () => flatten(doc).slice(1).map((b) => [b.id, plainText(b.content)])
    const type = (b: Block, value: string, at: number) => {
      const edit = kb.tx((tx) => tx.patch(b.id, (row) => writeBlockContent(row, textRuns(value))))
      store.record(edit.undo, null, 'insert', at)
    }
    type(head, '旧首行', 1000)
    store.record(kb.tx((tx) => tx.insert(tail, parent.id, 1)).undo, null, 'structural', 1010)
    type(tail, '旧末', 1020)
    type(tail, '旧末行', 1030)
    assert.equal(store.undoStack.depth(), 3)
    const before = rows()
    const partial = mode === '保留首尾'
    const sel = { aBlock: head.id, aOff: partial ? 1 : 0, hBlock: tail.id, hOff: partial ? 2 : 3 }
    let capture: UndoCapture | null = null
    const editor = {
      doc, store, sel,
      grouped: false,
      beginUndoGroup() { this.grouped = true },
      beginUndoEntry() {},
      finishUndoEntry() {},
      renderAll() {},
      placeCaret() {},
      structTail() {},
      emitChange() {},
      write(fn: Parameters<MemoryKb['tx']>[0]) {
        const { undo } = kb.tx(fn)
        capture = capture ? mergeCapture(capture, undo) : undo
      },
      endUndoGroup(kind: UndoKind, opts?: { standalone?: boolean }) {
        store.record(capture, sel, kind, 1040, opts)
      },
      collapseSelection(_type: string, opts: { standalone?: boolean }, runs: ReturnType<typeof textRuns>) {
        const plan = blockSpanPlan(doc, head.id, sel.aOff, tail.id, sel.hOff, runs)
        assert.ok(plan)
        this.write((tx) => applyBlockSpanPlan(tx, plan))
        this.sel = { ...sel, hBlock: head.id, hOff: sel.aOff }
        if (!this.grouped) store.record(capture, sel, 'insert', 1040, opts)
        return head.id
      },
    }
    const cand = clipboardCandidates({ refs: null, text }, mode === '只许字面' ? 'plain' : undefined)
    new ClipboardOps(editor as unknown as BlockEditor).pasteAt(head.id, sel.aOff, text, null, { outline: cand.outline })
    const after = rows()
    const expected = partial ? '旧' + text + '行' : mode === '不可接管' ? text.replace('项目调研', '项目调研\n  原有子树') : text
    assert.equal(plainOutlineOfRoots(parent.children), expected)
    const depths = () => {
      const out: number[] = []
      walkForest(parent.children, (_, { path }) => { out.push(path.length - 1) })
      return out
    }
    const expectedDepths = mode === '完整提纲' ? [0, 1, 1, 2, 0] : mode === '不可接管' ? [0, 1, 0, 0, 0, 0] : text.split('\n').map(() => 0)
    assert.deepEqual(depths(), expectedDepths)
    const undone = store.undo('me', null)
    assert.deepEqual(rows(), before)
    assert.deepEqual(undone?.sel, sel)
    store.redo('me', null)
    assert.deepEqual(rows(), after)
    assert.deepEqual(depths(), expectedDepths)
  })
}

test('plain cross-block paste passes replacement runs and captured selection to shared collapse', () => {
  const { ops, selection, calls } = harness()
  const target = ops.pasteTarget()
  assert.ok(target)
  ops.pasteAt(target.blockId, target.offset, 'replacement', target.cut, { expectedTarget: target })
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.inputType, 'insertFromPaste')
  assert.deepEqual(calls[0]!.selection, selection)
  assert.equal((calls[0]!.runs![0]! as { v: string }).v, 'replacement')
})

test('captured paste target refuses after its selection moves', () => {
  const { ops, roots, calls, editor } = harness()
  const target = ops.pasteTarget()
  assert.ok(target)
  editor.sel = { aBlock: roots[1]!.id, aOff: 1, hBlock: roots[1]!.id, hOff: 1 }
  ops.pasteAt(target.blockId, target.offset, 'late text', target.cut, { expectedTarget: target })
  assert.equal(calls.length, 0)
})

test('captured paste target refuses after selected text changes at the same offsets', () => {
  const block = mkBlock('beforeXXafter')
  const selection: Sel = { aBlock: block.id, aOff: 6, hBlock: block.id, hOff: 8 }
  const editor = {
    doc: { roots: [block] } satisfies Doc,
    sel: selection,
    store: { blocks: [block], find: (id: string) => id === block.id ? block : undefined },
  }
  const ops = new ClipboardOps(editor as unknown as BlockEditor)
  const target = ops.pasteTarget()
  assert.ok(target)
  block.content = [{ t: 'text', v: 'beforeYYafter' }]
  ops.pasteAt(target.blockId, target.offset, 'late text', target.cut, { expectedTarget: target })
  assert.equal(plainText(block.content), 'beforeYYafter')
})

test('plain URL cross-block paste replaces selection with a link run and keeps its label', () => {
  const { ops, selection, snapshotText, calls, titleIds } = harness()
  ops.pasteAt(selection.aBlock, selection.aOff, 'https://example.com/')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0]!.selection, selection)
  assert.deepEqual(calls[0]!.runs?.map((run) => {
    const r = run as { t: string; v?: string; url?: string }
    return { t: r.t, v: r.v, url: r.url }
  }), [{ t: 'link', v: snapshotText, url: 'https://example.com/' }])
  assert.deepEqual(titleIds, [])
})

test('empty cross-block paste keeps selection untouched', () => {
  const { ops, selection, calls } = harness()
  ops.pasteAt(selection.aBlock, selection.aOff, '\n\n')
  assert.equal(calls.length, 0)
})

test('single-line whitespace remains replacement content', () => {
  const { ops, selection, calls } = harness()
  ops.pasteAt(selection.aBlock, selection.aOff, '  ')
  assert.equal(calls.length, 1)
  assert.equal((calls[0]!.runs![0]! as { v: string }).v, '  ')
})

test('structured paste rejected by destination scope keeps cross-block selection intact', () => {
  const { ops, selection, calls } = harness()
  const result = ops.pasteParsed(
    [{ inline: [{ t: 'text', v: 'new block' }], children: [] }],
    [],
    { selection },
  )
  assert.deepEqual(result, { applied: false, unsupported: [], refused: true })
  assert.equal(calls.length, 0)
})

test('roots-scope block selection inline and plain paste refuse sibling inserts', () => {
  const { ops, roots, inserts } = blockSelectionHarness('roots')

  const inline = buildCopyHtml('pasted inline', { kind: 'inline', lines: [[{ t: 'text', v: 'pasted inline' }]] })
  const inlineResult = ops.pasteIntoSelection(null, 'pasted inline', inline)
  const plainResult = ops.pasteIntoSelection(null, 'pasted sibling', '', { force: 'plain' })

  assert.equal(inserts.count, 0)
  assert.equal(inlineResult, 'refused')
  assert.equal(plainResult, 'refused')
  assert.deepEqual(roots.map((block) => plainText(block.content)), ['query result'])
})

test('document-scope block selection plain paste still inserts a sibling', () => {
  const { ops, roots, inserts } = blockSelectionHarness('document')

  const result = ops.pasteIntoSelection(null, 'pasted sibling', '', { force: 'plain' })

  assert.equal(result, 'pasted')
  assert.equal(inserts.count, 1)
  assert.deepEqual(roots.map((block) => plainText(block.content)), ['document row', 'pasted sibling'])
})

test('rich inline payload passes marks and reference atom through the same replacement entry', () => {
  const { ops, selection, calls } = harness()
  const result = ops.pasteInlineRuns(
    { blockId: selection.aBlock, offset: selection.aOff, cut: null, selection },
    [[{ t: 'text', v: 'bold', marks: { bold: true } }, { id: 'ref-1', t: 'ref', to: 'target-1', label: '🙂' }]],
  )
  assert.equal(result, 'pasted')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0]!.selection, selection)
  assert.deepEqual(calls[0]!.runs?.map((run) => {
    const r = run as { t: string; v?: string; marks?: unknown; to?: string; label?: string }
    return r.t === 'text'
      ? { t: r.t, v: r.v, marks: r.marks }
      : { t: r.t, to: r.to, label: r.label }
  }), [
    { t: 'text', v: 'bold', marks: { bold: true } },
    { t: 'ref', to: 'target-1', label: '🙂' },
  ])
})

test('single internal reference paste replaces cross-block text with a reference atom', () => {
  const { ops, selection, calls } = harness()
  const result = ops.pasteRefsAt(
    { blockId: selection.aBlock, offset: selection.aOff, cut: null, selection },
    { ids: ['target-1'] },
  )
  assert.equal(result, 'pasted')
  assert.equal(calls.length, 1)
  assert.equal((calls[0]!.runs![0]! as { t: string }).t, 'ref')
})

test('async link uses current captured selection text and does not request an auto title', () => {
  const { ops, selection, selectionFingerprint, snapshotText, calls, titleIds } = harness()
  ops.pasteLinkAt(
    { viewEpoch: 0, blockId: selection.aBlock, offset: selection.aOff, cut: null, selection, selectionFingerprint },
    { url: 'https://example.com/', text: 'Example', autoTitle: true },
  )
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0]!.selection, selection)
  assert.deepEqual(calls[0]!.runs?.map((run) => {
    const r = run as { t: string; v?: string; url?: string }
    return { t: r.t, v: r.v, url: r.url }
  }), [{ t: 'link', v: snapshotText, url: 'https://example.com/' }])
  assert.deepEqual(titleIds, [])
})

test('async link refuses a stale selection snapshot after covered text changes', () => {
  const { ops, roots, selection, selectionFingerprint, calls } = harness()
  roots[0]!.content = [{ t: 'text', v: 'changed' }]
  ops.pasteLinkAt(
    { viewEpoch: 0, blockId: selection.aBlock, offset: selection.aOff, cut: null, selection, selectionFingerprint },
    { url: 'https://example.com/', text: 'Example', autoTitle: true },
  )
  assert.equal(calls.length, 0)
})

test('async link refuses the same selection after the editor loads another view', () => {
  const { ops, editor, calls, titleIds } = harness()
  const target = ops.pasteTarget()
  assert.ok(target)
  editor.viewEpoch++
  ops.pasteLinkAt(target, { url: 'https://example.com/', text: 'Example', autoTitle: true })
  assert.equal(calls.length, 0)
  assert.deepEqual(titleIds, [])
})

test('deferred link result does not replace the captured range after selection moves', async () => {
  const { ops, editor, roots, calls } = harness()
  const target = ops.pasteTarget()
  assert.ok(target)
  let resolve!: (link: { url: string; text: string; autoTitle: boolean }) => void
  const pending = new Promise<{ url: string; text: string; autoTitle: boolean }>((done) => {
    resolve = done
  })
  const applied = pending.then((link) => ops.pasteLinkAt(target, link))
  editor.sel = { aBlock: roots[1]!.id, aOff: 2, hBlock: roots[1]!.id, hOff: 2 }
  resolve({ url: 'https://example.com/', text: 'Example', autoTitle: true })
  await applied
  assert.equal(calls.length, 0, 'late clipboard result must not overwrite the previous selection')
})

test('multiline paste moves suffix annotation to the final pasted block', () => {
  const line = mkBlock('preXXtail')
  line.annos = [
    { id: 'prefix', range: { start: 0, end: 3 } },
    { id: 'replaced', range: { start: 3, end: 5 }, quote: { exact: 'XX', prefix: '', suffix: '' } },
    { id: 'suffix', range: { start: 5, end: 9 } },
  ]
  const host = mkBlock('host')
  host.children.push(line)
  const doc: Doc = { roots: [host] }
  const find = (id: string): Block | undefined => {
    const pending = [...doc.roots]
    while (pending.length > 0) {
      const block = pending.pop()!
      if (block.id === id) return block
      pending.push(...block.children)
    }
    return undefined
  }
  const editor = {
    doc,
    sel: null,
    store: { blocks: doc.roots, find },
    presentation: 'outline',
    beginUndoEntry() {},
    finishUndoEntry() {},
    renderAll() {},
    placeCaret() {},
    emitChange() {},
    write(fn: (tx: {
      patch(id: string, apply: (block: Block) => void): void
      insert(block: Block, parentId: string | null, index: number): void
    }) => unknown) {
      fn({
        patch(id, apply) {
          const block = find(id)
          assert.ok(block)
          apply(block)
        },
        insert(block, parentId, index) {
          const parent = parentId === null ? undefined : find(parentId)
          const siblings = parent ? parent.children : doc.roots
          siblings.splice(index, 0, block)
        },
      })
    },
  }
  const ops = new ClipboardOps(editor as unknown as BlockEditor)

  ops.pasteAt(line.id, 3, 'A\nB', { from: 3, to: 5 })

  assert.deepEqual(host.children.map((block) => plainText(block.content)), ['preA', 'Btail'])
  assert.deepEqual(line.annos?.map((anno) => ({ id: anno.id, range: anno.range, exact: anno.quote?.exact })), [
    { id: 'prefix', range: { start: 0, end: 3 }, exact: undefined },
    { id: 'replaced', range: { start: 3, end: 5 }, exact: 'XX' },
  ])
  assert.deepEqual(host.children[1]!.annos?.map((anno) => ({ id: anno.id, range: anno.range })), [
    { id: 'suffix', range: { start: 1, end: 5 } },
  ])
  assert.equal(host.children.flatMap((block) => block.annos ?? []).filter((anno) => anno.id === 'suffix').length, 1)
})
