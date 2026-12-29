import { test } from 'node:test'
import assert from 'node:assert/strict'
import { STRUCT_HANDLERS } from '../src/app/handlers/block.ts'
import type { App } from '../src/core/infra/ports.ts'

test('以纯文本粘贴把原文交给当前光标块与区间落点', async () => {
  const pasted: unknown[][] = []
  const app = {
    readText: async () => '# 原文\n- **保留标记**',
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
  assert.deepEqual(pasted, [['target-block', 7, '# 原文\n- **保留标记**', { from: 7, to: 11 }]])
})
