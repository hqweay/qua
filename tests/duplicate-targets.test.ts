/**
 * 块菜单「复制 > 复制块（克隆）」的多选目标：菜单是同一张，选区在场时命令要作用于整组，
 * 不是只克隆被右键的那一块。判据同 `targetsOfThisCall`（导出/删除共用）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { STRUCT_HANDLERS } from '../src/app/handlers/block.ts'
import type { App } from '../src/core/infra/ports.ts'

function fakeApp(selected: string[]) {
  const duplicated: string[] = []
  const toasts: string[] = []
  const app = {
    ed: {
      bsel: {
        hasBlockSelection: () => selected.length > 0,
        inBlockSelection: (id: string) => selected.includes(id),
        selectedRootIds: () => [...selected],
        textCoverageIds: () => [],
      },
      caretBlock: () => selected[0] ?? null,
      rows: () => [],
    },
    duplicateBlock: (id: string) => {
      duplicated.push(id)
      return `copy-${id}`
    },
    toast: (text: string) => void toasts.push(text),
  } as unknown as App
  return { app, duplicated, toasts }
}

test('多选块右键菜单点「复制块」：克隆整组选中的根，不只被右键那一块', () => {
  const { app, duplicated, toasts } = fakeApp(['a', 'b'])
  assert.equal(STRUCT_HANDLERS['core.editor/duplicate-block']!({ blockId: 'b' }, app), true)
  assert.deepEqual(duplicated, ['a', 'b'])
  assert.equal(toasts.length, 1, '一次动作一句提示')
})

test('单选：显式目标在选区外（菜单已清选区）只克隆目标块', () => {
  const { app, duplicated } = fakeApp([])
  assert.equal(STRUCT_HANDLERS['core.editor/duplicate-block']!({ blockId: 'x' }, app), true)
  assert.deepEqual(duplicated, ['x'])
})
