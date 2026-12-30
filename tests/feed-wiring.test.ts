import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkJournalBlock, type Block } from '../src/core/index.ts'
import { setupFeed } from '../src/app/wiring/feed.ts'
import type { BlockEditor } from '../src/view/editor/editor.ts'

function fakeFeedEditor(roots: Block[]) {
  const editor = {
    doc: { roots },
    layout: 'column',
    shellCols: [],
    probe: { isComposing: false },
    viewEpoch: 1,
    appended: 0,
    appendRoots() {
      this.appended++
      area.scrollHeight = 1200
    },
  }
  const area = { clientHeight: 300, scrollTop: 0, scrollHeight: 0, addEventListener() {} }
  return { editor, area }
}

test('stale feed append from a closed tab cannot enter the newly active feed', async (t) => {
  const oldRequestAnimationFrame = globalThis.requestAnimationFrame
  const frames: FrameRequestCallback[] = []
  globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => {
    frames.push(callback)
    return frames.length
  }) as typeof requestAnimationFrame
  t.after(() => { globalThis.requestAnimationFrame = oldRequestAnimationFrame })

  const current = mkJournalBlock('2026-10-20')
  const nextTabRoot = mkJournalBlock('2026-09-01')
  const { editor, area } = fakeFeedEditor([current])
  let resolveLoad!: (result: { blocks: Block[]; shells: [] }) => void
  let materialized = 0
  setupFeed({
    blankAreaEl: area as unknown as HTMLElement,
    markBooted: () => {},
    getMainEd: () => editor as unknown as BlockEditor,
    activeBlock: () => editor.doc.roots[0]!,
    isFeed: () => true,
    loadOlder: () => new Promise((resolve) => { resolveLoad = resolve }),
    materialize: () => { materialized++ },
  })

  frames.shift()?.(0)
  editor.doc = { roots: [nextTabRoot] }
  editor.viewEpoch++
  resolveLoad({ blocks: [mkJournalBlock('2026-10-19')], shells: [] })
  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(editor.appended, 0)
  assert.equal(materialized, 0)
})

test('active feed still appends the page requested by its own load', async (t) => {
  const oldRequestAnimationFrame = globalThis.requestAnimationFrame
  const frames: FrameRequestCallback[] = []
  globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => {
    frames.push(callback)
    return frames.length
  }) as typeof requestAnimationFrame
  t.after(() => { globalThis.requestAnimationFrame = oldRequestAnimationFrame })

  const current = mkJournalBlock('2026-10-20')
  const older = mkJournalBlock('2026-10-19')
  const { editor, area } = fakeFeedEditor([current])
  let materialized = 0
  setupFeed({
    blankAreaEl: area as unknown as HTMLElement,
    markBooted: () => {},
    getMainEd: () => editor as unknown as BlockEditor,
    activeBlock: () => editor.doc.roots[0]!,
    isFeed: () => true,
    loadOlder: async () => ({ blocks: [older], shells: [] }),
    materialize: () => { materialized++ },
  })

  frames.shift()?.(0)
  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(editor.appended, 1)
  assert.equal(materialized, 1)
})
