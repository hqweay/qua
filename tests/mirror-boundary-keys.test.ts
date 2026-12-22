/**
 * 镜像宿主首尾边界格的折叠快捷键：复用既有绑定表（含自定义键），IME 组合期不抢。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BINDINGS,
  bindingIdOf,
  setKeyActions,
  setLibraryKeys,
  setUserKeys,
} from '../src/core/infra/bindings.ts'
import type { CtxKeys } from '../src/core/index.ts'
import { isMirrorCollapseShortcut } from '../src/ui/block-ui/mirror-boundary-keys.ts'

const ev = (key: string, mods: Partial<KeyboardEvent> = {}) =>
  ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, ...mods }) as KeyboardEvent

test('镜像首尾边界格：默认与自定义折叠键复用 toggle-collapse 绑定，IME/其他键不抢', () => {
  setUserKeys({})
  setLibraryKeys({})
  setKeyActions([])
  const foldBinding = BINDINGS.find((b) => b.kind === 'keymap' && b.command === 'core.editor/toggle-collapse')!
  // 首尾格焦点不在编辑器容器上，mirrorElementSelected 为假，但输入面在编辑器内
  const boundary = { editorTextFocus: true, selectionEmpty: true, blockSelection: false, axisActive: false } as CtxKeys
  try {
    for (const isMac of [false, true]) {
      const modDot = isMac ? ev('.', { metaKey: true }) : ev('.', { ctrlKey: true })
      assert.equal(isMirrorCollapseShortcut(modDot, boundary, isMac), true, '默认折叠键在首尾格命中')
    }
    assert.equal(isMirrorCollapseShortcut(ev('.'), boundary, false), false, '未按修饰键不命中')
    assert.equal(isMirrorCollapseShortcut(ev('.', { ctrlKey: true }), boundary, false), true)
    assert.equal(isMirrorCollapseShortcut(ev('.', { ctrlKey: true, isComposing: true }), boundary, false), false, 'IME 组合期不抢')
    const composingCtx = { ...boundary, composing: true } as CtxKeys
    assert.equal(isMirrorCollapseShortcut(ev('.', { ctrlKey: true }), composingCtx, false), false, 'ctx.composing 拦截')

    setUserKeys({ [bindingIdOf(foldBinding)]: 'mod+alt+.' })
    assert.equal(isMirrorCollapseShortcut(ev('.', { ctrlKey: true, altKey: true }), boundary, false), true, '自定义折叠键命中')
    assert.equal(isMirrorCollapseShortcut(ev('.', { ctrlKey: true }), boundary, false), false, '旧键被覆盖后不命中')
  } finally {
    setKeyActions([])
    setUserKeys({})
    setLibraryKeys({})
  }
})
