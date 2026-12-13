/**
 * 导出目标集：多选块复制为图片时，导出的必须是**整组选中的根**，不是被右键的那一块。
 *
 * 判据来自 `targetsOfThisCall`（显式目标 → 块选区 → 单块）；这里钉的是导出 handler
 * 的接线——导出面本身早就按根序列叠多棵子树，缺的只是入口把选区读进来。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EXPORT_HANDLERS } from '../src/app/handlers/export.ts'
import type { App } from '../src/core/infra/ports.ts'

function fakeApp(opts: { selected?: string[]; roots?: string[]; caret?: string; page?: string }) {
  const images: string[][] = []
  const copied: string[][] = []
  const toasts: string[] = []
  const selected = opts.selected ?? []
  const roots = opts.roots ?? selected
  const app = {
    ed: {
      bsel: {
        hasBlockSelection: () => selected.length > 0,
        inBlockSelection: (id: string) => selected.includes(id),
        selectedRootIds: () => [...roots],
      },
      caretBlock: () => opts.caret ?? null,
      rows: () => [],
    },
    copyImage: (ids: readonly string[]) => void images.push([...ids]),
    copyBlocks: (ids: readonly string[]) => void copied.push([...ids]),
    activePageId: () => opts.page ?? '',
    toast: (text: string) => void toasts.push(text),
  } as unknown as App
  return { app, images, copied, toasts }
}

test('多选两块复制为图片：导出全部选中的根，不退回被右键的那一块', () => {
  const { app, images } = fakeApp({ selected: ['a', 'b'] })
  assert.equal(EXPORT_HANDLERS['core.export/image']!({ blockId: 'a' }, app), true)
  assert.deepEqual(images, [['a', 'b']])
})

test('父子同选：按最上层根导出，子树不会在图上出现两遍', () => {
  const { app, images } = fakeApp({ selected: ['a', 'b'], roots: ['a'] })
  assert.equal(EXPORT_HANDLERS['core.export/image']!({ blockId: 'b' }, app), true)
  assert.deepEqual(images, [['a']])
})

test('显式目标集（记录面批量菜单）照旧优先', () => {
  const { app, images } = fakeApp({ selected: ['a'], roots: ['a'] })
  assert.equal(EXPORT_HANDLERS['core.export/image']!({ targetIds: ['x', 'y'] }, app), true)
  assert.deepEqual(images, [['x', 'y']])
})

test('命令面板不带目标：导出当前页，不退光标那一块', () => {
  const { app, images } = fakeApp({ caret: 'caret-block', page: 'page-1' })
  assert.equal(EXPORT_HANDLERS['core.export/image']!({}, app), true)
  assert.deepEqual(images, [['page-1']])
})

test('多选块复制为 Markdown 大纲：同样导出整组，而不是一块', () => {
  const { app, copied } = fakeApp({ selected: ['a', 'b'] })
  assert.equal(EXPORT_HANDLERS['core.export/markdown-outline']!({ blockId: 'a' }, app), true)
  assert.deepEqual(copied, [['a', 'b']])
})
