import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Sel } from '../src/core/index.ts'
import { bindEditorEvents, type EditorBridge } from '../src/view/editor/editor-events.ts'
import type { PasteLinkCandidate } from '../src/view/editor/clipboard-link.ts'
import type { PasteTarget } from '../src/view/editor/clipboard-ops.ts'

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

function fakePasteBinding() {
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
  } as unknown as EditorBridge
  const unbind = bindEditorEvents(bridge)
  const dispatchPaste = (): void => {
    const event = new Event('paste', { cancelable: true })
    Object.defineProperties(event, {
      clipboardData: { value: { items: [], getData: (kind: string) => kind === 'text/plain' ? 'https://example.com/' : '' } },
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
    dispatchPaste,
    pasted,
    resolve: (link: PasteLinkCandidate) => resolve(link),
    reject: (error: unknown) => reject(error),
    unbind,
    restore,
  }
}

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
