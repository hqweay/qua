import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { mkBlock } from '../../src/core/model/model.ts'
import type { PreviewPaneDeps } from '../../src/ui/search/preview-pane.ts'

const stub = 'data:text/javascript,' + encodeURIComponent(`
  export class EditableBlock {
    constructor({host}) { this.root = host; this.ed = document.ed }
    flush() {} dispose() {}
  }
  export function paintHits() { return [{ getBoundingClientRect: () => ({ top: 180 }) }] }
  export function clearHits() {}
`)
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/search/preview-pane.ts') &&
      ['../block-ui/editable-block.ts', '../../view/editor/hit-paint.ts'].includes(specifier)) {
      return { url: stub, shortCircuit: true }
    }
    return next(specifier, context)
  },
})
const { PreviewPane } = await import('../../src/ui/search/preview-pane.ts')
hooks.deregister()

test('预览只描本行可见图片，优先滚正文，换词、换块、收起、重挂都不遗留', t => {
  const body = 'a'.repeat(64), inline = 'b'.repeat(64), prop = 'c'.repeat(64)
  const first = mkBlock('正文', { props: { _asset: body } })
  const other = mkBlock('另一条')
  const row = { querySelectorAll: () => assets }
  const asset = (data: Record<string, string>, top: number, owner = row) => ({
    dataset: data,
    closest: () => owner,
    getClientRects: () => top ? [{ top }] : [],
    getBoundingClientRect: () => ({ top }),
  })
  const atom = asset({ assetHash: inline, findCurrentAsset: '1' }, 450)
  const thumb = asset({ assetRef: prop }, 550)
  const figure = asset({}, 650)
  const hidden = asset({ assetRef: prop }, 0)
  const child = asset({ assetHash: inline }, 700, { querySelectorAll: () => [] })
  const assets = [atom, thumb, figure, hidden, child]
  const marked = () => assets.filter(el => el.dataset.searchOcrHit === '1')
  const ed = {
    doc: { roots: [], folded: {} },
    loadPage(doc: unknown) { Object.assign(this.doc, doc) },
    blockEl: (id: string) => id === first.id ? row : null,
    ownFocus: () => false,
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const createElement = () => ({
    dataset: {}, clientHeight: 300, scrollTop: 0, appendChild() {}, remove() {},
    getBoundingClientRect: () => ({ top: 0 }),
    querySelectorAll: () => marked(),
  })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { ed, createElement } })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
  })
  let target = first
  let hashes = [body, inline]
  const pane = new PreviewPane(createElement() as unknown as HTMLElement, {
    kb: { get: () => target, pathOf: () => [target] },
    targetId: () => target?.id ?? '', noteOf: () => undefined, ocrHashesOf: () => hashes,
    onDispose() {}, readOnly: false, highlightKey: 'ocr-test',
  } as unknown as PreviewPaneDeps)
  pane.mount()
  pane.sync('图片')
  assert.deepEqual(marked(), [atom, figure])
  assert.equal(pane.root.scrollTop, 350)
  hashes = [prop]
  pane.sync('属性')
  assert.deepEqual(marked(), [thumb])
  assert.equal(pane.root.scrollTop, 450)
  pane.sync('正文 属性')
  assert.equal(pane.root.scrollTop, 80)
  assert.deepEqual(marked(), [thumb])
  target = other
  pane.sync('图片')
  assert.deepEqual(marked(), [])
  target = first
  pane.sync('属性')
  pane.unmount()
  assert.deepEqual(marked(), [])
  pane.mount()
  assert.deepEqual(marked(), [thumb])
  pane.setVisible(false)
  assert.deepEqual(marked(), [])
  pane.sync('属性')
  assert.deepEqual(marked(), [thumb])
  pane.sync('')
  assert.deepEqual(marked(), [])
  pane.dispose()
  assert.equal(atom.dataset.findCurrentAsset, '1')
})
