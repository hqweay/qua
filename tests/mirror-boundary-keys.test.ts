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
import { isMirrorCollapseShortcut, isMirrorGlobalShortcut } from '../src/ui/block-ui/mirror-boundary-keys.ts'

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

test('镜像首尾边界格：全局命令复用绑定表放行，编辑器作用域键不误放行，覆盖后按新键命中', () => {
  setUserKeys({})
  setLibraryKeys({})
  setKeyActions([])
  try {
    assert.equal(isMirrorGlobalShortcut(ev('Tab', { ctrlKey: true }), false), true, 'Ctrl+Tab 走全局页签绑定')
    assert.equal(isMirrorGlobalShortcut(ev('Tab', { ctrlKey: true, shiftKey: true }), false), true, 'Ctrl+Shift+Tab 走全局页签绑定')
    assert.equal(isMirrorGlobalShortcut(ev('}', { ctrlKey: true, shiftKey: true }), false), true, 'Ctrl+Shift+] 走全局页签绑定')
    assert.equal(isMirrorGlobalShortcut(ev('Tab'), false), false, '裸 Tab 是编辑器缩进，不在首尾格放行')
    assert.equal(isMirrorGlobalShortcut(ev('b', { ctrlKey: true }), false), false, '格式键依赖 editorTextFocus，不在首尾格放行')
    assert.equal(isMirrorGlobalShortcut(ev('d', { ctrlKey: true, shiftKey: true }), false), false, '删块键依赖编辑器焦点，不在首尾格放行')
    assert.equal(isMirrorGlobalShortcut(ev('Enter'), false), false, 'Enter 归首尾格/编辑器语义')
    assert.equal(isMirrorGlobalShortcut(ev('ArrowRight'), false), false, '方向键归边界导航')
    assert.equal(isMirrorGlobalShortcut(ev('Tab', { ctrlKey: true, isComposing: true }), false), false, 'IME 组合期不放行全局键')

    const nextCtrlTab = BINDINGS.find((b) => b.kind === 'keymap' && b.command === 'core.tab/next' && b.key === 'ctrl+tab')!
    setUserKeys({ [bindingIdOf(nextCtrlTab)]: 'mod+9' })
    assert.equal(isMirrorGlobalShortcut(ev('Tab', { ctrlKey: true }), false), false, '用户改键后旧键不再命中')
    assert.equal(isMirrorGlobalShortcut(ev('9', { ctrlKey: true }), false), true, '改后的全局键按绑定表命中')
  } finally {
    setKeyActions([])
    setUserKeys({})
    setLibraryKeys({})
  }
})
