/**
 * 块标签键盘导航：方向键逐枚选中、越界回正文、删除后下一枚；
 * 以及样式契约（强调环 / 正文 caret 隐藏 / 入场只动 transform、opacity、取时长 token、reduced-motion 降级）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  cellIndexOfRun,
  isModifierKeyName,
  isNavigableRefKind,
  isNavigableRefRun,
  navigableAtomAtCell,
  tagNavAfterRemove,
  tagNavStep,
  tagNavValidIndex,
} from '../src/view/editor/tag-nav-core.ts'
import {
  BINDINGS,
  REF_NAV_OPEN_COMMAND,
  isRefNavOpenKey,
  resolveKey,
  setKeyActions,
  setLibraryKeys,
  setUserKeys,
} from '../src/core/infra/bindings.ts'
import { COMMANDS } from '../src/core/commands/decls.ts'
import type { Content } from '../src/core/model/runs.ts'
import type { CtxKeys } from '../src/core/index.ts'

test('tagNavStep：逐枚前进/后退，越界标 exit（回正文）', () => {
  assert.deepEqual(tagNavStep(0, 2, 1), { kind: 'select', index: 1 })
  assert.deepEqual(tagNavStep(1, 2, 1), { kind: 'exit' })
  assert.deepEqual(tagNavStep(1, 2, -1), { kind: 'select', index: 0 })
  assert.deepEqual(tagNavStep(0, 2, -1), { kind: 'exit' })
  assert.deepEqual(tagNavStep(0, 1, 1), { kind: 'exit' })
  assert.deepEqual(tagNavStep(0, 1, -1), { kind: 'exit' })
  assert.deepEqual(tagNavStep(0, 0, 1), { kind: 'exit' }, '没有标签不进入也不挪')
  assert.deepEqual(tagNavStep(99, 3, -1), { kind: 'select', index: 1 }, '坏下标先夹回合法范围')
})

test('tagNavAfterRemove：摘中间选接替者、摘末位选前一格、摘空 exit', () => {
  assert.deepEqual(tagNavAfterRemove(0, 1), { kind: 'select', index: 0 }, '摘第一枚后下一枚补位')
  assert.deepEqual(tagNavAfterRemove(1, 1), { kind: 'select', index: 0 }, '摘最后一枚回前一格')
  assert.deepEqual(tagNavAfterRemove(2, 1), { kind: 'select', index: 0 }, '越界夹回')
  assert.deepEqual(tagNavAfterRemove(0, 0), { kind: 'exit' }, '全部摘完回正文')
  assert.equal(tagNavValidIndex(0, 2), 0)
  assert.equal(tagNavValidIndex(2, 2), null)
})

const css = readFileSync(new URL('../src/styles/blocks.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

function blockOf(selector: string): string {
  const i = css.indexOf(selector)
  assert.ok(i >= 0, `应存在规则 ${selector}`)
  const start = css.indexOf('{', i)
  const end = css.indexOf('}', start)
  return css.slice(start + 1, end)
}

test('块标签选中样式：强调环 + data-tag-nav 行隐藏正文 caret', () => {
  const selected = blockOf(".tag-chip[data-tag-selected='1']::after")
  assert.match(selected, /border:\s*2px solid var\(--ui-accent\)/)
  assert.match(selected, /animation:\s*tag-selected-in var\(--ui-dur-1\) var\(--ui-ease-out\)/)
  const caret = blockOf(".blk[data-tag-nav='1'] .tx")
  assert.match(caret, /caret-color:\s*transparent/)
})

test('标签入场/选中动效：≤300ms token、只动 transform/opacity、reduced-motion 只留淡入', () => {
  const enter = blockOf(".tag-chip[data-tag-enter='1']")
  assert.match(enter, /animation:\s*tag-chip-in var\(--ui-dur-2\) var\(--ui-ease-out\)/)
  const keyframes = css.slice(css.indexOf('@keyframes tag-chip-in'), css.indexOf('@keyframes tag-chip-in') + 260)
  assert.ok(!/transition|width|height|padding|margin|top:|left:/.test(keyframes), '入场只动 transform/opacity')
  assert.match(keyframes, /transform:/)
  assert.match(keyframes, /opacity:/)
  // 直接在全文里找 reduced-motion 段里的降级规则（不含位移/缩放，只有淡入）
  const rm = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)', css.indexOf(".tag-chip[data-tag-enter='1']")))
  assert.match(rm, /\.tag-chip\[data-tag-selected='1'\]::after,\s*\n\s*\.tag-chip\[data-tag-enter='1'\]/)
  assert.match(rm, /animation:\s*tag-chip-fade var\(--ui-dur-1\) linear both/)
  assert.ok(!/scale|translate/.test(rm.slice(0, 260)), 'reduced-motion 去掉位移与缩放')
})

test('行内原子引用判据：仅普通块引用/行内标签/实例胶囊可导航，排除图片/外链/数学式', () => {
  assert.equal(isNavigableRefKind('page'), true)
  assert.equal(isNavigableRefKind('tag'), true)
  assert.equal(isNavigableRefKind('obj'), true)
  assert.equal(isNavigableRefKind('asset'), false)
  assert.equal(isNavigableRefKind('link'), false)
  assert.equal(isNavigableRefKind('math'), false)
  assert.equal(isNavigableRefKind(undefined), false)
  for (const k of ['Shift', 'Control', 'Alt', 'Meta', 'OS', 'AltGraph']) assert.equal(isModifierKeyName(k), true)
  for (const k of ['Enter', ' ', 'a', 'ArrowRight']) assert.equal(isModifierKeyName(k), false)

  const content: Content = [
    { t: 'text', v: 'ab' },
    { t: 'ref', id: 'r-page', to: 'p1', label: 'P1' },
    { t: 'ref', id: 'r-tag', to: 't1', flavor: 'tag', label: 'T1' },
    { t: 'ref', id: 'r-obj', to: 'o1', flavor: 'obj', label: 'O1' },
    { t: 'link', id: 'l1', url: 'https://example.com', v: 'ex' },
    { t: 'text', v: 'cd' },
  ]
  assert.equal(isNavigableRefRun(content[0]), false)
  assert.equal(isNavigableRefRun(content[1]), true)
  assert.equal(isNavigableRefRun(content[2]), true)
  assert.equal(isNavigableRefRun(content[3]), true)
  assert.equal(isNavigableRefRun(content[4]), false)
  assert.equal(cellIndexOfRun(content, 'r-page'), 2)
  assert.equal(cellIndexOfRun(content, 'r-tag'), 3)
  assert.equal(cellIndexOfRun(content, 'r-obj'), 4)
  assert.equal(cellIndexOfRun(content, 'missing'), -1)
  assert.equal(navigableAtomAtCell(content, 1), null)
  assert.equal(navigableAtomAtCell(content, 2)?.id, 'r-page')
  assert.equal(navigableAtomAtCell(content, 3)?.id, 'r-tag')
  assert.equal(navigableAtomAtCell(content, 4)?.id, 'r-obj')
  assert.equal(navigableAtomAtCell(content, 5), null, '外链不纳入引用导航')
  assert.equal(navigableAtomAtCell(content, 6), null)
  const arrow = { t: 'card', id: 'arrow', dir: 'both' } as const
  assert.equal(navigableAtomAtCell([...content, arrow], 8), arrow)
  assert.equal(navigableAtomAtCell([arrow], -1), null)
})

test('三表绑定：仅 refNavSelected 为真时消费 Enter/Space/Ctrl+Enter/Ctrl+Space（含 mac Cmd/Ctrl），且压过自动化 mod+enter', () => {
  assert.ok(COMMANDS.some((d) => d.name === REF_NAV_OPEN_COMMAND), '命令表应声明 core.ref/open-selected')
  const rows = BINDINGS.filter((b) => b.kind === 'keymap' && b.command === REF_NAV_OPEN_COMMAND)
  assert.ok(rows.every((b) => b.when === 'refNavSelected'), '所有打开绑定均仅在原子选中态生效')

  const ev = (key: string, mods: Partial<KeyboardEvent> = {}) =>
    ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, ...mods }) as KeyboardEvent
  const selCtx = { editorTextFocus: true, refNavSelected: true } as CtxKeys
  const plainCtx = { editorTextFocus: true, refNavSelected: false } as CtxKeys

  // 选中态：Enter / Space 当前打开；Ctrl+Enter / Ctrl+Space 新标签打开（Windows + Mac）
  for (const isMac of [false, true]) {
    assert.equal(resolveKey(ev('Enter'), selCtx, isMac).hit?.command, REF_NAV_OPEN_COMMAND)
    assert.equal((resolveKey(ev('Enter'), selCtx, isMac).hit?.args as { newTab?: boolean } | undefined)?.newTab, undefined)
    assert.equal(resolveKey(ev(' '), selCtx, isMac).hit?.command, REF_NAV_OPEN_COMMAND)
    assert.equal((resolveKey(ev(' '), selCtx, isMac).hit?.args as { newTab?: boolean } | undefined)?.newTab, undefined)
    assert.equal(resolveKey(ev('Enter', { ctrlKey: true }), selCtx, isMac).hit?.command, REF_NAV_OPEN_COMMAND)
    assert.deepEqual(resolveKey(ev('Enter', { ctrlKey: true }), selCtx, isMac).hit?.args, { newTab: true })
    assert.equal(resolveKey(ev(' ', { ctrlKey: true }), selCtx, isMac).hit?.command, REF_NAV_OPEN_COMMAND)
    assert.deepEqual(resolveKey(ev(' ', { ctrlKey: true }), selCtx, isMac).hit?.args, { newTab: true })
    assert.equal(isRefNavOpenKey(ev('Enter'), isMac), true)
    assert.equal(isRefNavOpenKey(ev(' ', { ctrlKey: true }), isMac), true)
    assert.equal(isRefNavOpenKey(ev('Enter', { shiftKey: true }), isMac), false, 'Shift+Enter 不误伤')
    assert.equal(isRefNavOpenKey(ev('z', { ctrlKey: true }), isMac), false, '撤销键不误伤')
    assert.equal(isRefNavOpenKey(ev('Enter', { isComposing: true }), isMac), false, 'IME 组合期不消费')
  }

  // 未选中态：不抢普通 Enter / Space / Ctrl+Enter / Ctrl+Space（也不抢镜像元素框选态）
  assert.equal(resolveKey(ev('Enter'), plainCtx, false).hit?.command, 'core.editor/split-block')
  assert.equal(resolveKey(ev(' '), plainCtx, false).hit, null)
  assert.equal(resolveKey(ev('Enter', { ctrlKey: true }), plainCtx, false).hit, null)
  assert.equal(resolveKey(ev(' ', { ctrlKey: true }), plainCtx, false).hit, null)

  // 种子库态自动化 mod+enter 在选中态让位给打开新标签，未选中态仍归自动化
  const autoId = 'core.automation/run|{"automationId":"status-rule"}'
  setKeyActions([{ id: autoId, command: 'core.automation/run', title: '任务切换', args: { automationId: 'status-rule' }, defaultKey: null, scope: 'library' }])
  setLibraryKeys({ [autoId]: 'mod+enter' })
  setUserKeys({})
  try {
    assert.equal(resolveKey(ev('Enter', { ctrlKey: true }), selCtx, false).hit?.command, REF_NAV_OPEN_COMMAND)
    assert.deepEqual(resolveKey(ev('Enter', { ctrlKey: true }), selCtx, false).hit?.args, { newTab: true })
    assert.equal(resolveKey(ev('Enter', { ctrlKey: true }), plainCtx, false).hit?.command, 'core.automation/run')
    assert.equal(resolveKey(ev('Enter', { metaKey: true }), selCtx, true).hit?.command, REF_NAV_OPEN_COMMAND)
    assert.equal(resolveKey(ev('Enter', { metaKey: true }), plainCtx, true).hit?.command, 'core.automation/run')
  } finally {
    setKeyActions([])
    setLibraryKeys({})
    setUserKeys({})
  }
})

test('行内原子选中样式：复用 tag-selected-in 强调环与 reduced-motion 降级', () => {
  const atomSelected = blockOf(".atom[data-atom-selected='1']::after")
  assert.match(atomSelected, /border:\s*2px solid var\(--ui-accent\)/)
  assert.match(atomSelected, /animation:\s*tag-selected-in var\(--ui-dur-1\) var\(--ui-ease-out\)/)
})
