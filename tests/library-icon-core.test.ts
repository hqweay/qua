import test from 'node:test'
import assert from 'node:assert/strict'
import { CORE_ICON_PATHS } from '../src/view/icon-core.ts'
import { ICON_PATHS } from '../src/view/icon-catalog.ts'

test('资料库的文档与文件夹图标是同步核心图标，不经问号占位', () => {
  for (const name of ['file-text', 'folder', 'folder-open', 'square-stack'] as const) {
    assert.ok(Object.hasOwn(CORE_ICON_PATHS, name))
    assert.equal(CORE_ICON_PATHS[name], ICON_PATHS[name])
    assert.notEqual(CORE_ICON_PATHS[name], CORE_ICON_PATHS['circle-help'])
  }
})
