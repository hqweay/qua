/**
 * 交叉点：自动镜像元素框选 vs 行内原子/块标签选中（同一张键位表上的优先级与用户键让路）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  REF_NAV_OPEN_COMMAND,
  resolveKey,
  setKeyActions,
  setLibraryKeys,
  setUserKeys,
} from '../src/core/infra/bindings.ts'
import type { CtxKeys } from '../src/core/index.ts'

const ev = (key: string, mods: Partial<KeyboardEvent> = {}) =>
  ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, ...mods }) as KeyboardEvent

const plain = { editorTextFocus: true, selectionEmpty: true, blockSelection: false, axisActive: false }

test('镜像元素框选：Enter 改名、Space/Ctrl+Enter 当前打开、Ctrl+Space 新页、左右进边界、上下走相邻块', () => {
  const c = { ...plain, mirrorElementSelected: true } as CtxKeys
  for (const isMac of [false, true]) {
    assert.equal(resolveKey(ev('Enter'), c, isMac).hit?.command, 'core.mirror/edit-title')
    const space = resolveKey(ev(' '), c, isMac)
    assert.equal(space.hit?.command, 'core.mirror/open-target')
    assert.deepEqual(space.hit?.args, { place: 'center' })
    const ctrlEnter = resolveKey(ev('Enter', { ctrlKey: true }), c, isMac)
    assert.equal(ctrlEnter.hit?.command, 'core.mirror/open-target')
    assert.deepEqual(ctrlEnter.hit?.args, { place: 'center' })
    const ctrlSpace = resolveKey(ev(' ', { ctrlKey: true }), c, isMac)
    assert.equal(ctrlSpace.hit?.command, 'core.mirror/open-target')
    assert.deepEqual(ctrlSpace.hit?.args, { place: 'tab' })
  }
  assert.equal(resolveKey(ev('ArrowLeft'), c, false).hit?.command, 'core.mirror/enter-edge')
  assert.deepEqual(resolveKey(ev('ArrowLeft'), c, false).hit?.args, { edge: 'head' })
  assert.equal(resolveKey(ev('ArrowRight'), c, false).hit?.command, 'core.mirror/enter-edge')
  assert.deepEqual(resolveKey(ev('ArrowRight'), c, false).hit?.args, { edge: 'tail' })
  // 镜像框选态的上下键压过普通文本/块选区同键绑定（反向解析后声明者胜）
  assert.equal(resolveKey(ev('ArrowDown'), c, false).hit?.when, 'mirrorElementSelected')
  assert.equal(resolveKey(ev('ArrowUp'), c, false).hit?.when, 'mirrorElementSelected')
})

test('原子/块标签选中：Enter/Space 当前打开、Ctrl+Enter/Ctrl+Space 新页；同时框选镜像时标签优先', () => {
  const atomCtx = { ...plain, refNavSelected: true } as CtxKeys
  // 普通原子/标签选中（含镜像内单独选中的标签：元素框选与原子选中重叠时 refNav 后声明优先）
  for (const c of [atomCtx, { ...atomCtx, mirrorElementSelected: true } as CtxKeys]) {
    for (const isMac of [false, true]) {
      const enter = resolveKey(ev('Enter'), c, isMac)
      assert.equal(enter.hit?.command, REF_NAV_OPEN_COMMAND)
      assert.equal((enter.hit?.args as { newTab?: boolean } | undefined)?.newTab, undefined)
      const space = resolveKey(ev(' '), c, isMac)
      assert.equal(space.hit?.command, REF_NAV_OPEN_COMMAND)
      assert.equal((space.hit?.args as { newTab?: boolean } | undefined)?.newTab, undefined)
      for (const key of ['Enter', ' ']) {
        const combo = resolveKey(ev(key, { ctrlKey: true }), c, isMac)
        assert.equal(combo.hit?.command, REF_NAV_OPEN_COMMAND)
        assert.deepEqual(combo.hit?.args, { newTab: true })
      }
    }
  }
  // 上下进入镜像：原子选中态不消费上下键，仍落到相邻块移动
  const down = resolveKey(ev('ArrowDown'), atomCtx, false)
  assert.equal(down.hit?.command, 'core.selection/move-down')
  assert.notEqual(down.hit?.when, 'refNavSelected')
})

test('框选态外快捷键照常；用户/库配键在镜像框选态与原子选中态让路', () => {
  setUserKeys({})
  setLibraryKeys({})
  const plainId = 'core.view/axis-up|null'
  const autoId = 'core.automation/run|{"automationId":"auto-1"}'
  setKeyActions([
    { id: plainId, command: 'core.view/axis-up', title: '进一档', defaultKey: null, scope: 'device' },
    { id: autoId, command: 'core.automation/run', title: '每周整理', args: { automationId: 'auto-1' }, defaultKey: null, scope: 'library' },
  ])
  setUserKeys({ [plainId]: 'mod+alt+m' })
  setLibraryKeys({ [autoId]: 'mod+enter' })
  try {
    const outside = { ...plain } as CtxKeys
    assert.equal(resolveKey(ev('m', { metaKey: true, altKey: true }), outside, true).hit?.command, 'core.view/axis-up', '框选态外用户键照常')
    assert.equal(resolveKey(ev('Enter', { metaKey: true }), outside, true).hit?.command, 'core.automation/run', '框选态外自动化 ⌘↵ 照常')
    assert.equal(resolveKey(ev('Enter'), outside, false).hit?.command, 'core.editor/split-block', '框选态外 Enter 仍拆块')

    const mirror = { ...plain, mirrorElementSelected: true } as CtxKeys
    assert.equal(resolveKey(ev('m', { metaKey: true, altKey: true }), mirror, true).hit, null, '镜像框选态用户键让路')
    assert.equal(resolveKey(ev('Enter', { metaKey: true }), mirror, true).hit?.command, 'core.mirror/open-target', '镜像框选态 ⌘↵ 归当前打开')
    assert.equal(resolveKey(ev('Enter'), mirror, false).hit?.command, 'core.mirror/edit-title')

    const selected = { ...plain, refNavSelected: true } as CtxKeys
    assert.equal(resolveKey(ev('Enter', { metaKey: true }), selected, true).hit?.command, REF_NAV_OPEN_COMMAND, '原子选中态 ⌘↵ 归新页打开')
    assert.equal(resolveKey(ev('m', { metaKey: true, altKey: true }), selected, true).hit?.command, 'core.view/axis-up', '原子选中态不挡无关用户键')
  } finally {
    setKeyActions([])
    setUserKeys({})
    setLibraryKeys({})
  }
})
