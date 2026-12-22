/**
 * 镜像宿主首尾边界格的折叠快捷键：复用既有绑定表（含自定义键），IME 组合期不抢。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BINDINGS,
  bindingIdOf,
  resolveKey,
  setKeyActions,
  setLibraryKeys,
  setUserKeys,
} from '../src/core/infra/bindings.ts'
import type { CtxKeys } from '../src/core/index.ts'
import {
  isMirrorCollapseShortcut,
  isMirrorDeleteBlockShortcut,
  isMirrorGlobalShortcut,
} from '../src/ui/block-ui/mirror-boundary-keys.ts'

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

test('镜像宿主删除块命令：蓝框/首尾上下文复用绑定表（含自定义键），IME 组合期不抢', () => {
  setUserKeys({})
  setLibraryKeys({})
  setKeyActions([])
  const delBinding = BINDINGS.find((b) => b.kind === 'keymap' && b.command === 'core.block/delete' && b.key === 'mod+shift+d')!
  const base = {
    editorTextFocus: true,
    selectionEmpty: true,
    blockSelection: false,
    axisActive: false,
    composing: false,
    blockCanDelete: true,
  } as CtxKeys
  const blue = { ...base, mirrorElementSelected: true } as CtxKeys
  try {
    for (const isMac of [false, true]) {
      const key = isMac ? ev('D', { metaKey: true, shiftKey: true }) : ev('D', { ctrlKey: true, shiftKey: true })
      assert.equal(resolveKey(key, blue, isMac).hit?.command, 'core.block/delete', '蓝框选中命中删除块')
      assert.equal(resolveKey(key, base, isMac).hit?.command, 'core.block/delete', '首尾格宿主上下文同样命中')
      assert.equal(isMirrorDeleteBlockShortcut(key, blue, isMac), true)
      assert.equal(isMirrorDeleteBlockShortcut(ev('Backspace'), blue, isMac), false, '退格不是删除块命令')
    }
    assert.equal(isMirrorDeleteBlockShortcut(ev('D', { ctrlKey: true, shiftKey: true, isComposing: true }), blue, false), false, 'IME 组合期不抢')

    setUserKeys({ [bindingIdOf(delBinding)]: 'mod+alt+d' })
    assert.equal(isMirrorDeleteBlockShortcut(ev('d', { ctrlKey: true, altKey: true }), base, false), true, '自定义删除块键在宿主上下文命中')
    assert.equal(isMirrorDeleteBlockShortcut(ev('D', { ctrlKey: true, shiftKey: true }), base, false), false, '旧键被覆盖后不再命中')
  } finally {
    setKeyActions([])
    setUserKeys({})
    setLibraryKeys({})
  }
})
