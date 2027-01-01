import { test } from 'node:test'
import assert from 'node:assert/strict'
import { STRUCT_HANDLERS } from '../src/app/handlers/block.ts'
import type { App } from '../src/core/infra/ports.ts'
import type { PasteTarget } from '../src/view/editor/clipboard-ops.ts'

test('以纯文本粘贴把原文交给当前光标块与区间落点', async () => {
  const pasted: unknown[][] = []
  const app = {
    readFlavors: async (mode: string) => {
      assert.equal(mode, 'text')
      return { text: '# 原文\n- **保留标记**' }
    },
    ed: {
      bsel: { hasBlockSelection: () => false },
      clip: {
        pasteTarget: () => ({ blockId: 'target-block', offset: 7, cut: { from: 7, to: 11 } }),
        pasteAt: (...args: unknown[]) => pasted.push(args),
      },
    },
    toast: () => undefined,
  } as unknown as App

  assert.equal(STRUCT_HANDLERS['core.editor/paste-plain']!({}, app), true)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(pasted.length, 1)
  assert.deepEqual(pasted[0]!.slice(0, 4), ['target-block', 7, '# 原文\n- **保留标记**', { from: 7, to: 11 }])
  assert.deepEqual(pasted[0]![4], { expectedTarget: { blockId: 'target-block', offset: 7, cut: { from: 7, to: 11 } } })
})

test('延迟读文期间切换编辑器时不把原命令写进新编辑器', async () => {
  let resolve!: (text: string) => void
  const readText = new Promise<string>((done) => { resolve = done })
  const aWrites: unknown[][] = []
  const bWrites: unknown[][] = []
  const a = {
    bsel: { hasBlockSelection: () => false },
    clip: {
      pasteTarget: () => ({ blockId: 'a-row', offset: 2, cut: null }),
      pasteAt: (...args: unknown[]) => aWrites.push(args),
    },
  }
  const b = {
    bsel: { hasBlockSelection: () => false },
    clip: {
      pasteTarget: () => ({ blockId: 'b-row', offset: 8, cut: null }),
      pasteAt: (...args: unknown[]) => bWrites.push(args),
    },
  }
  const app = { readFlavors: async () => ({ text: await readText }), ed: a, toast: () => undefined } as unknown as App
  assert.equal(STRUCT_HANDLERS['core.editor/paste-plain']!({}, app), true)
  app.ed = b as unknown as App['ed']
  resolve('late text')
  await Promise.resolve()
  await Promise.resolve()
  assert.deepEqual(aWrites, [])
  assert.deepEqual(bWrites, [], 'late completion must not write through the newly active editor')
})

test('延迟读文期间同编辑器移动选区时仍传入启动时的目标快照', async () => {
  let resolve!: (text: string) => void
  const readText = new Promise<string>((done) => { resolve = done })
  const initialTarget = { blockId: 'a-row', offset: 2, cut: { from: 2, to: 4 } }
  const movedTarget = { blockId: 'b-row', offset: 8, cut: null }
  let currentTarget: Pick<PasteTarget, 'blockId' | 'offset' | 'cut'> = initialTarget
  const pasted: unknown[][] = []
  let targetReads = 0
  const ed = {
    bsel: { hasBlockSelection: () => false },
    clip: {
      pasteTarget: () => { targetReads++; return currentTarget },
      pasteAt: (...args: unknown[]) => pasted.push(args),
    },
  }
  const app = { readFlavors: async () => ({ text: await readText }), ed, toast: () => undefined } as unknown as App
  assert.equal(STRUCT_HANDLERS['core.editor/paste-plain']!({}, app), true)
  currentTarget = movedTarget
  resolve('late text')
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(targetReads, 1, 'read the target before awaiting the clipboard')
  assert.equal(pasted.length, 1)
  assert.deepEqual(pasted[0]!.slice(0, 4), ['a-row', 2, 'late text', { from: 2, to: 4 }])
  assert.deepEqual(pasted[0]![4], { expectedTarget: initialTarget }, 'ClipboardOps receives the original target to validate')
})

test('延迟读文期间块选区改变时拒绝粘贴', async () => {
  let resolve!: (text: string) => void
  const readText = new Promise<string>((done) => { resolve = done })
  let selected = ['row-a']
  let pasteCalls = 0
  const ed = {
    bsel: {
      hasBlockSelection: () => selected.length > 0,
      selectedRootIds: () => selected,
    },
    clip: { pasteIntoSelection: () => { pasteCalls++; return 'ok' } },
  }
  const app = { readFlavors: async () => ({ text: await readText }), ed, toast: () => undefined } as unknown as App
  assert.equal(STRUCT_HANDLERS['core.editor/paste-plain']!({}, app), true)
  selected = ['row-b']
  resolve('late text')
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(pasteCalls, 0)
})

test('延迟读文期间同一编辑器换页后即使选区未变也拒绝粘贴', async () => {
  let resolve!: (text: string) => void
  const readText = new Promise<string>((done) => { resolve = done })
  let pasteCalls = 0
  const ed = {
    viewEpoch: 0,
    bsel: { hasBlockSelection: () => false },
    clip: {
      pasteTarget: () => ({ blockId: 'same-row', offset: 2, cut: null }),
      pasteAt: () => { pasteCalls++ },
    },
  }
  const app = { readFlavors: async () => ({ text: await readText }), ed, toast: () => undefined } as unknown as App
  assert.equal(STRUCT_HANDLERS['core.editor/paste-plain']!({}, app), true)
  ed.viewEpoch++
  resolve('late text')
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(pasteCalls, 0)
})
