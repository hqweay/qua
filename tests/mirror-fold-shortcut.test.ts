/**
 * 自动镜像元素框选态的折叠快捷键：
 * 只改当前宿主镜像岛的折叠快照（折/展源块自己的子树），源折叠位与其他摆放不动；
 * 沿用既有折叠命令绑定（自定义键同样生效），不改镜像 Enter/空格等语义与额外键让路。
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
import {
  inheritedMirrorFolded,
  isFolded,
  mirrorSubtreeIds,
  readMirrorFolded,
  toggleCollapsed,
  withMirrorFolded,
  type Block,
  type CtxKeys,
  type Doc,
  type FoldState,
} from '../src/core/index.ts'
import { textRuns } from '../src/core/model/runs.ts'

const mk = (id: string, content: Block['content'], children: Block[] = []): Block => ({
  id,
  content,
  children,
  created: 1000,
  modified: 1000,
})

test('镜像框选态折叠快捷键：只在当前宿主快照里折/展源根，源位与其他摆放不变', () => {
  const target = mk('t', textRuns('目标'), [mk('c1', textRuns('子1')), mk('c2', textRuns('子2'))])
  const subtree = mirrorSubtreeIds(target)
  const sourceFold: FoldState = { t: true, outside: true }
  const host1 = 'mirror-host-1'
  const host2 = 'mirror-host-2'
  const otherOwned = withMirrorFolded(sourceFold, host2, { c1: true })
  // 当前宿主镜像岛首次继承源折叠位（源根 t 收起）
  const island: Doc = { roots: [target], folded: inheritedMirrorFolded(otherOwned, host1, subtree, target.id) }
  assert.equal(isFolded(island, 't'), true)

  assert.equal(toggleCollapsed(island, 't'), true)
  assert.equal(isFolded(island, 't'), false, '第一次按在当前镜像下展开源根正文')
  const expanded = withMirrorFolded(otherOwned, host1, island.folded ?? {})
  assert.equal(expanded.t, true, '源折叠位不变')
  assert.equal(expanded.outside, true)
  assert.deepEqual(inheritedMirrorFolded(expanded, host1, subtree), {})
  assert.deepEqual(inheritedMirrorFolded(expanded, host2, subtree), { c1: true }, '其他摆放的独立快照不变')
  assert.deepEqual(inheritedMirrorFolded(expanded, 'fresh-host', subtree), { t: true }, '其他未独立宿主仍继承源')

  assert.equal(toggleCollapsed(island, 't'), true)
  assert.equal(isFolded(island, 't'), true, '再按可折回')
  const collapsed = withMirrorFolded(expanded, host1, island.folded ?? {})
  assert.equal(collapsed.t, true)
  assert.deepEqual(inheritedMirrorFolded(collapsed, host1, subtree, target.id), { t: true })
  assert.deepEqual(readMirrorFolded(collapsed, host2), { c1: true })
})

test('首次拷贝镜像：源根已展开且子项有折叠 ⇒ 新宿主根默认收起、子项折叠继承；已有自身记录不强制收起', () => {
  const target = mk('t', textRuns('目标'), [mk('c1', textRuns('子1')), mk('c2', textRuns('子2'))])
  const subtree = mirrorSubtreeIds(target)
  const sourceFold: FoldState = { c1: true, outside: true }
  const first = inheritedMirrorFolded(sourceFold, 'fresh-host', subtree, target.id)
  assert.deepEqual(first, { c1: true, t: true }, '源根默认收起，源内部子项折叠保留')
  const saved = withMirrorFolded(sourceFold, 'fresh-host', {})
  assert.deepEqual(inheritedMirrorFolded(saved, 'fresh-host', subtree, target.id), {}, '已有自身快照不强制收起')
  assert.equal(saved.t, undefined, '源根折叠位不被镜像写入')
  assert.equal(saved.c1, true, '源子项折叠位保持原样')
  assert.equal(sourceFold.c1, true)
})

const ev = (key: string, mods: Partial<KeyboardEvent> = {}) =>
  ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, ...mods }) as KeyboardEvent

test('镜像框选态折叠快捷键沿用既有命令：默认与自定义折叠绑定都触发，Enter/空格与额外键让路不变', () => {
  setUserKeys({})
  setLibraryKeys({})
  setKeyActions([])
  const foldBinding = BINDINGS.find((b) => b.kind === 'keymap' && b.command === 'core.editor/toggle-collapse')!
  const plain = { editorTextFocus: true, selectionEmpty: true, blockSelection: false, axisActive: false }
  const mirror = { ...plain, mirrorElementSelected: true } as CtxKeys
  try {
    for (const isMac of [false, true]) {
      const modDot = isMac
        ? ev('.', { metaKey: true })
        : ev('.', { ctrlKey: true })
      assert.equal(resolveKey(modDot, mirror, isMac).hit?.command, 'core.editor/toggle-collapse', '默认折叠键在镜像框选态仍命中')
    }
    assert.equal(resolveKey(ev('Enter'), mirror, false).hit?.command, 'core.mirror/edit-title')
    assert.equal(resolveKey(ev(' '), mirror, false).hit?.command, 'core.mirror/open-target')
    assert.equal(resolveKey(ev('ArrowUp'), mirror, false).hit?.when, 'mirrorElementSelected')

    setUserKeys({ [bindingIdOf(foldBinding)]: 'mod+alt+.' })
    const custom = resolveKey(ev('.', { metaKey: true, altKey: true }), mirror, true)
    assert.equal(custom.hit?.command, 'core.editor/toggle-collapse', '自定义折叠绑定在镜像框选态同样命中')
    assert.equal(resolveKey(ev('.', { metaKey: true }), mirror, true).hit, null, '旧键被覆盖后不再命中')

    const actionId = 'core.view/axis-up|null'
    setKeyActions([{ id: actionId, command: 'core.view/axis-up', title: '进一档', defaultKey: null, scope: 'device' }])
    setUserKeys({ [bindingIdOf(foldBinding)]: 'mod+alt+.', [actionId]: 'mod+alt+m' })
    assert.equal(resolveKey(ev('m', { metaKey: true, altKey: true }), mirror, true).hit, null, '镜像框选态额外键仍让路')
  } finally {
    setKeyActions([])
    setUserKeys({})
    setLibraryKeys({})
  }
})
