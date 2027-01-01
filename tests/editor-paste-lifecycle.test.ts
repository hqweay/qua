import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, plainText, type Block, type Sel } from '../src/core/index.ts'
import { buildCopyHtml } from '../src/view/editor/clipboard-flavor.ts'
import { logicalLibraryId } from '../src/core/identity/library.ts'
import type { BlockEditor } from '../src/view/editor/editor.ts'
import { bindEditorEvents, type EditorBridge } from '../src/view/editor/editor-events.ts'
import type { PasteLinkCandidate } from '../src/view/editor/clipboard-link.ts'
import { ClipboardOps, type PasteTarget } from '../src/view/editor/clipboard-ops.ts'

class TestElement extends EventTarget {
  dataset: Record<string, string> = {}
  closest(): null { return null }
  hasAttribute(): boolean { return false }
  contains(): boolean { return false }
  querySelectorAll(): TestElement[] { return [] }
}

class TestMutationObserver {
  constructor(_callback: MutationCallback) {}
  observe(): void {}
  disconnect(): void {}
}

function fakePasteBinding(overrides: Partial<EditorBridge> = {}) {
  const oldElement = Object.getOwnPropertyDescriptor(globalThis, 'Element')
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const oldObserver = Object.getOwnPropertyDescriptor(globalThis, 'MutationObserver')
  const documentStub = Object.assign(new EventTarget(), { getSelection: () => null })
  const windowStub = new EventTarget()
  Object.defineProperty(globalThis, 'Element', { value: TestElement, configurable: true })
  Object.defineProperty(globalThis, 'document', { value: documentStub, configurable: true })
  Object.defineProperty(globalThis, 'window', { value: windowStub, configurable: true })
  Object.defineProperty(globalThis, 'MutationObserver', { value: TestMutationObserver, configurable: true })

  const container = new TestElement()
  const selection: Sel = { aBlock: 'a', aOff: 1, hBlock: 'a', hOff: 1 }
  const target: PasteTarget = {
    viewEpoch: 0, blockId: 'a', offset: 1, cut: null, selection, selectionFingerprint: '',
  }
  const pasted: PasteLinkCandidate[] = []
  let resolve!: (link: PasteLinkCandidate) => void
  let reject!: (error: unknown) => void
  const bridge = {
    container,
    blankArea: container,
    syncSel() {},
    hasBlockSelection: () => false,
    pasteTarget: () => target,
    selectionSnapshot: () => selection,
    clearDropTarget() {},
    resolvePastedLink: () => new Promise<PasteLinkCandidate>((yes, no) => { resolve = yes; reject = no }),
    pasteLinkAt: (_target: PasteTarget, link: PasteLinkCandidate) => pasted.push(link),
    ...overrides,
  } as unknown as EditorBridge
  const unbind = bindEditorEvents(bridge)
  const dispatchCopy = () => {
    const event = new Event('copy', { cancelable: true })
    const data = new Map<string, string>()
    Object.defineProperty(event, 'clipboardData', { value: { setData: (key: string, value: string) => data.set(key, value) } })
    container.dispatchEvent(event)
    assert.equal(event.defaultPrevented, true)
    return { text: data.get('text/plain')!, html: data.get('text/html')! }
  }
  const dispatchPaste = (text = 'https://example.com/', html = ''): void => {
    const event = new Event('paste', { cancelable: true })
    Object.defineProperties(event, {
      clipboardData: { value: { items: [], getData: (kind: string) => kind === 'text/plain' ? text : kind === 'text/html' ? html : '' } },
      composedPath: { value: () => [container] },
    })
    container.dispatchEvent(event)
    assert.equal(event.defaultPrevented, true)
  }
  const restore = (): void => {
    unbind()
    for (const [key, descriptor] of [
      ['Element', oldElement], ['document', oldDocument], ['window', oldWindow], ['MutationObserver', oldObserver],
    ] as const) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
  return {
    dispatchCopy,
    dispatchPaste,
    pasted,
    resolve: (link: PasteLinkCandidate) => resolve(link),
    reject: (error: unknown) => reject(error),
    unbind,
    restore,
  }
}

test('原生复制的行内引用仅在原逻辑库保留，异库划选、整块和延迟剪切都按字面落地', () => {
  const source = logicalLibraryId()
  let current: string | null = source
  const id = mkBlock().id, text = '正文 ((' + id + '))'
  const lines = [[{ t: 'ref' as const, id: mkBlock().id, to: id }]]
  const pasted: unknown[] = []
  const observations: unknown[] = []
  const h = fakePasteBinding({
    clipboardLibraryId: () => current,
    observeClipboard: (_text, _html, payload) => observations.push(payload),
    copySelectionText: () => ({ ids: [id], text, lines }),
    pasteInlineRuns: (_target, data) => { pasted.push(data); return 'pasted' },
    pasteRefsAt: (_target, refs) => { pasted.push(refs); return 'moved' },
  })
  try {
    const copied = h.dispatchCopy()
    assert.equal(copied.text, text)
    h.dispatchPaste(text, copied.html)
    assert.deepEqual(pasted.pop(), lines)
    for (current of [logicalLibraryId(), null]) {
      for (const html of [copied.html, buildCopyHtml(text, { ids: [id] }, source), buildCopyHtml(text, { ids: [id], move: true }, source)]) {
        h.dispatchPaste(text, html)
        assert.equal(observations.pop(), 'literal')
        assert.deepEqual(pasted.pop(), [mkBlock(text).content])
      }
    }
  } finally {
    h.restore()
  }
})

test('跨块文字选区同时把原文和提纲交给同一次替换，不在选区后另插树', () => {
  const text = '项目调研\n  访谈用户\n  整理纪要\n    归纳结论\n执行落地'
  const selection = { aBlock: 'a', aOff: 1, hBlock: 'b', hOff: 2 }
  const calls: string[] = []
  const h = fakePasteBinding({
    pasteTarget: () => ({ viewEpoch: 0, blockId: 'a', offset: 1, cut: null, selection, selectionFingerprint: '' }),
    pasteParsedBlocks: () => { calls.push('tree'); return true },
    insertPlainText: (_id, _offset, value, _cut, opts) => {
      calls.push(value)
      assert.equal(opts?.outline?.blocks.length, 2)
    },
  })
  try {
    h.dispatchPaste(text)
    assert.deepEqual(calls, [text])
  } finally {
    h.restore()
  }
})

test('cut with all sources gone replaces the selected text once before reporting the fallback', () => {
  const library = logicalLibraryId()
  const row = mkBlock('aXXb')
  const roots = [row]
  const calls: string[] = []
  const editor = {
    doc: { roots },
    sel: { aBlock: row.id, aOff: 1, hBlock: row.id, hOff: 3 },
    store: { blocks: roots, find: (id: string) => roots.find((b) => b.id === id) },
    structuralScope: 'document',
    beginUndoEntry() { calls.push('begin') },
    finishUndoEntry() { calls.push('finish') },
    write(fn: (tx: { patch(id: string, change: (b: Block) => void): void }) => void) {
      fn({
        patch(id, change) {
          assert.equal(id, row.id)
          change(row)
        },
      })
    },
    renderAll() {},
    placeCaret() {},
    emitChange() {},
  }
  const ops = new ClipboardOps(editor as unknown as BlockEditor)
  const h = fakePasteBinding({
    clipboardLibraryId: () => library,
    pasteTarget: () => ops.pasteTarget(),
    pasteRefsAt: (target, refs) => ops.pasteRefsAt(target, refs),
    pasteInlineRuns: (target, lines) => ops.pasteInlineRuns(target, lines),
    clipboardNotice: (kind) => calls.push(`${kind}:${plainText(row.content)}`),
  })
  try {
    const html = buildCopyHtml('**saved**', { ids: ['gone'], move: true }, library)
    h.dispatchPaste('**saved**', html)
    assert.equal(plainText(row.content), 'a**saved**b')
    assert.deepEqual(calls, ['begin', 'finish', 'move-source-gone:a**saved**b'])
    calls.length = 0
    h.dispatchPaste('  ', html)
    editor.structuralScope = 'roots'
    h.dispatchPaste('refused', html)
    editor.structuralScope = 'document'
    row.props = { _date: '2026-12-30' }
    h.dispatchPaste('read-only', html)
    assert.deepEqual(calls, [])
    assert.equal(plainText(row.content), 'a**saved**b')
  } finally {
    h.restore()
  }
})

test('delayed link resolution pastes once while binding remains active', async () => {
  const h = fakePasteBinding()
  try {
    h.dispatchPaste()
    h.resolve({ url: 'https://example.com/', text: 'Resolved title', autoTitle: false })
    await Promise.resolve()
    assert.deepEqual(h.pasted.map((link) => link.text), ['Resolved title'])
  } finally {
    h.restore()
  }
})

test('delayed link resolution failure falls back while binding remains active', async () => {
  const h = fakePasteBinding()
  try {
    h.dispatchPaste()
    h.reject(new Error('synthetic resolver failure'))
    await Promise.resolve()
    assert.deepEqual(h.pasted.map((link) => link.text), ['https://example.com/'])
  } finally {
    h.restore()
  }
})

test('delayed link resolution after event binding cleanup is ignored', async () => {
  const h = fakePasteBinding()
  try {
    h.dispatchPaste()
    h.unbind()
    h.resolve({ url: 'https://example.com/', text: 'Resolved title', autoTitle: false })
    await Promise.resolve()
    assert.equal(h.pasted.length, 0)
  } finally {
    h.restore()
  }
})
