/**
 * **用户覆盖键位**（设备态注入绑定层）的纯逻辑测试。
 *
 * 这里钉的是三件界面上很难看清的事：
 *   ① 覆盖在读的时候生效：resolveKey 按新键命中、摘掉的按键不再命中；
 *   ② 身份＝命令＋参数：同一条命令因参数不同而有的多个动作各改各的；
 *   ③ 校验判据：裸键与保留键进不来（设置了也白设的键位不发发给用户）。
 */
import {
  BINDINGS,
  bindingIdOf,
  canonKey,
  effectiveKey,
  eventKeyId,
  keymapRows,
  keymapSettingsRows,
  keyOwnerOf,
  matchKeySettingsRow,
  resolveKey,
  setKeyActions,
  setLibraryKeys,
  setUserKeys,
  validateUserKey,
  type Binding,
} from '../src/core/infra/bindings.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { CtxKeys } from '../src/core/index.ts'

const keyOf = (command: string, args?: unknown): Binding | undefined =>
  BINDINGS.find((b) => b.kind === 'keymap' && b.command === command && JSON.stringify(b.args ?? null) === JSON.stringify(args ?? null))

/** 键位解析的上下文：给一个「编辑器聚焦」的最小集（undo 的 when 只问这一件事） */
const ctx = (extra: Partial<CtxKeys> = {}): CtxKeys => ({ editorTextFocus: true, ...extra }) as CtxKeys

test('覆盖在读时生效：换键按新键命中，摘掉不再命中', () => {
  setUserKeys({})
  const undo = keyOf('core.history/undo')!
  assert.ok(undo)
  const ev = (key: string) => ({ key, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }) as KeyboardEvent

  // 换键：⌘Z 让给别人，undo 改到 ⌘U
  setUserKeys({ [bindingIdOf(undo)]: 'mod+u' })
  assert.equal(resolveKey(ev('u'), ctx(), true).hit?.command, 'core.history/undo')
  assert.equal(resolveKey(ev('z'), ctx(), true).hit, null, '旧键不再命中（覆盖是替换，不是追加）')

  // 摘掉：按键落空
  setUserKeys({ [bindingIdOf(undo)]: null })
  assert.equal(resolveKey(ev('u'), ctx(), true).hit, null)

  setUserKeys({})
  assert.equal(resolveKey(ev('z'), ctx(), true).hit?.command, 'core.history/undo', '清掉覆盖回到表里的键')
})

test('身份＝命令＋参数：同一条命令的多个动作各改各的', () => {
  setUserKeys({})
  // insert-block 有「待办」（args.type=todo）与「分割线」（args.type=divider）两条键位同族，
  // 但 keymap 里它们没绑键位——用 journal/review（3 天与 7 天两条、args 不同）当试金石
  const three = keyOf('core.journal/review', { days: 3 })!
  const seven = keyOf('core.journal/review', { days: 7 })!
  assert.ok(three && seven)
  assert.notEqual(bindingIdOf(three), bindingIdOf(seven))

  setUserKeys({ [bindingIdOf(three)]: 'mod+alt+3' })
  assert.equal(effectiveKey(three), 'mod+alt+3')
  assert.equal(effectiveKey(seven), seven.key, '另一档的键位不受牵连')

  setUserKeys({ [bindingIdOf(three)]: null })
  assert.equal(effectiveKey(three), null)
  assert.equal(effectiveKey(seven), seven.key)
  setUserKeys({})
})

test('键位速查与设置清单都按生效值报（同一身份覆盖后只念一行）', () => {
  setUserKeys({})
  const redo = keyOf('core.history/redo')! // 表里两条：⌘⇧Z 与 ⌘Y，同一身份
  const rows0 = keymapRows().filter((r) => r.command === 'core.history/redo')
  assert.equal(rows0.length, 2, '前置：redo 在表里就是两条')

  setUserKeys({ [bindingIdOf(redo)]: 'mod+r' })
  const rows = keymapRows().filter((r) => r.command === 'core.history/redo')
  assert.deepEqual(rows, [{ key: 'mod+r', command: 'core.history/redo', when: redo.when, layer: redo.layer }], '覆盖后速查表一行一个键')
  const setting = keymapSettingsRows().find((r) => r.id === bindingIdOf(redo))!
  assert.deepEqual(setting.keys, ['mod+r'])
  assert.equal(setting.override, 'mod+r')

  setUserKeys({ [bindingIdOf(redo)]: null })
  const removed = keymapSettingsRows().find((r) => r.id === bindingIdOf(redo))!
  assert.deepEqual(removed.keys, [], '摘掉后清单给空数组（界面上标「已摘掉」）')
  assert.equal(keymapRows().some((r) => r.command === 'core.history/redo'), false, '速查表不再报这条键位')
  setUserKeys({})
})

test('校验：裸键与保留键进不来；带修饰键的归一化通过', () => {
  assert.equal(validateUserKey('u').ok, false, '裸键归打字')
  assert.equal(validateUserKey('shift+u').ok, false, '只有 shift 也不算修饰')
  assert.equal(validateUserKey('escape').ok, false)
  assert.equal(validateUserKey('mod+q').ok, false, '退出归窗口')
  assert.equal(validateUserKey('mod+w').ok, true, '⌘W 归应用（关闭页签），不再是保留键')
  assert.equal(validateUserKey('mod+shift+w').ok, false, '⇧⌘W 归窗口（关闭窗口）')
  assert.equal(validateUserKey('mod+n').ok, false, '新窗归窗口')
  const ok = validateUserKey('mod+alt+u')
  assert.equal(ok.ok, true)
  assert.equal(ok.ok && ok.key, canonKey('mod+alt+u'))
})

test('装配注入的动作表：无默认键配了就能命中；投影归库态、两份覆盖互不盖', () => {
  const plainId = 'core.view/axis-up|null'
  const autoId = 'core.automation/run|{"automationId":"auto-1"}'
  setUserKeys({})
  setLibraryKeys({})
  setKeyActions([
    { id: plainId, command: 'core.view/axis-up', title: '进一档', defaultKey: null, scope: 'device' },
    { id: autoId, command: 'core.automation/run', title: '每周整理', args: { automationId: 'auto-1' }, defaultKey: null, scope: 'library' },
  ])
  const ev = (key: string, mods: Partial<KeyboardEvent> = {}) =>
    ({ key, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, ...mods }) as KeyboardEvent
  const before = keymapSettingsRows()
  assert.deepEqual(before.map((r) => [r.id, r.scope, r.keys]), [
    [plainId, 'device', []],
    [autoId, 'library', []],
  ], '设置面按动作表列全部可配键行，无默认键给空')
  assert.equal(resolveKey(ev('w', { altKey: true }), ctx(), true).hit, null, '没配之前按不动')

  // 静态命令写设备态、投影写库态：身份不同，两份覆盖都按读取时生效
  setUserKeys({ [plainId]: 'mod+alt+w' })
  setLibraryKeys({ [autoId]: 'mod+alt+r' })
  assert.equal(resolveKey(ev('w', { altKey: true }), ctx(), true).hit?.command, 'core.view/axis-up')
  const autoEv = { key: 'r', metaKey: true, ctrlKey: false, altKey: true, shiftKey: false } as KeyboardEvent
  assert.deepEqual(resolveKey(autoEv, ctx(), true).hit?.args, { automationId: 'auto-1' })
  assert.equal(keyOwnerOf('mod+alt+r'), autoId, '冲突提示报出绑定身份')

  // 换库：设备那份还在，库那份换掉（装配层注入新表即可，这里验两份互不覆盖）
  setLibraryKeys({})
  assert.equal(resolveKey(autoEv, ctx(), true).hit, null, '库态摘掉后投影行按不动')
  assert.equal(resolveKey(ev('w', { altKey: true }), ctx(), true).hit?.command, 'core.view/axis-up', '设备态不受影响')

  setKeyActions([])
  setUserKeys({})
  setLibraryKeys({})
})

test('设置页检索：名字／命令／别名／键位双形（canonical 与平台字形）都命中，空词全过', () => {
  setUserKeys({})
  setLibraryKeys({})
  setKeyActions([
    {
      id: 'core.history/undo|null',
      command: 'core.history/undo',
      title: '撤销',
      keywords: ['undo', 'rollback'],
      defaultKey: 'mod+z',
      scope: 'device',
    },
    {
      id: 'core.automation/run|{"automationId":"auto-1"}',
      command: 'core.automation/run',
      title: '每周整理',
      defaultKey: null,
      scope: 'library',
    },
  ])
  setLibraryKeys({ 'core.automation/run|{"automationId":"auto-1"}': 'mod+alt+r' })
  const rows = keymapSettingsRows()
  const undo = rows.find((r) => r.command === 'core.history/undo')!
  const auto = rows.find((r) => r.command === 'core.automation/run')!

  assert.equal(matchKeySettingsRow(undo, '', true), true, '空词不过滤')
  assert.equal(matchKeySettingsRow(undo, '撤销', true), true, '按显示名')
  assert.equal(matchKeySettingsRow(undo, 'UNDO', true), true, '按别名且大小写不敏感')
  assert.equal(matchKeySettingsRow(undo, 'core.history', true), true, '按命令 id')
  assert.equal(matchKeySettingsRow(undo, 'mod+z', true), true, '按 canonical 键形')
  assert.equal(matchKeySettingsRow(undo, '⌘Z', true), true, '按 mac 字形')
  assert.equal(matchKeySettingsRow(undo, 'Ctrl+Z', false), true, '按非 mac 字形')
  assert.equal(matchKeySettingsRow(auto, '每周整理', true), true, '自动化按名（投影行标题）')
  assert.equal(matchKeySettingsRow(auto, 'mod+alt+r', true), true, '自动化按已绑 chord 的 canonical 形')
  assert.equal(matchKeySettingsRow(auto, '⌘⌥R', true), true, '自动化按已绑 chord 的字形')
  assert.equal(matchKeySettingsRow(undo, '每周整理', true), false, '不相干的词不命中')
  assert.equal(matchKeySettingsRow(auto, '撤销', true), false, '别的行的词不串扰')

  setKeyActions([])
  setUserKeys({})
  setLibraryKeys({})
})

test('真机 ⌥ 字符翻译：eventKeyId 按物理键认字符，alt＋字符组合在 mac 上能命中', () => {
  setUserKeys({})
  setLibraryKeys({})
  // 真机形状：macOS 按住 ⌥ 后 e.key 是翻译字符（√/¡/®），但 e.code 仍是物理键
  const macEv = (key: string, code: string, mods: Partial<KeyboardEvent> = {}) =>
    ({ key, code, metaKey: false, ctrlKey: false, altKey: true, shiftKey: false, ...mods }) as KeyboardEvent

  assert.equal(eventKeyId(macEv('√', 'KeyV', { metaKey: true }), true), 'mod+alt+v', '⌥V 的键身份是 V，不是 √')
  assert.equal(
    resolveKey(macEv('√', 'KeyV', { metaKey: true }), ctx(), true).hit?.command,
    'core.editor/paste-markdown',
    '⌘⌥V 真机按下要命中粘贴 Markdown',
  )
  assert.equal(eventKeyId(macEv('¡', 'Digit1', { metaKey: true }), true), 'mod+alt+1')
  assert.equal(resolveKey(macEv('¡', 'Digit1', { metaKey: true }), ctx(), true).hit?.command, 'core.dock/toggle-left')
  assert.equal(eventKeyId(macEv('®', 'KeyR', { metaKey: true, shiftKey: true }), true), 'mod+alt+shift+r')

  // 命名键不经翻译层：code 不在字符表里，原样走 e.key
  assert.equal(eventKeyId(macEv('Enter', 'Enter'), true), 'alt+enter')
  assert.equal(resolveKey(macEv('Enter', 'Enter'), ctx(), true).hit?.command, 'core.editor/insert-parent-sibling')

  // 非 mac 不变：Alt 不吞字符，认布局逻辑键（这一份只兜 mac 的字符翻译）
  assert.equal(eventKeyId(macEv('√', 'KeyV', { ctrlKey: true }), false), 'mod+alt+√')

  // 无 code 的合成事件（旧测试面）行为不变：e.key 已经是干净字符时不介入
  const synthetic = ({ key: 'v', code: '', metaKey: true, ctrlKey: false, altKey: true, shiftKey: false }) as KeyboardEvent
  assert.equal(eventKeyId(synthetic, true), 'mod+alt+v')
})

test('Shift 翻过的字符落回基键：⌘⇧[ / ⌘⇧? 按物理键命中（含非 mac），不带 ⇧ 的同键仍是另一条和弦', () => {
  setUserKeys({})
  setLibraryKeys({})
  // 真机形状：⌘⇧[ 的 e.key 是 '{'（合成事件直接给 '[' 会掩盖这条）；非 mac 同理
  const ev = (key: string, code: string, mods: Partial<KeyboardEvent> = {}) =>
    ({ key, code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods }) as KeyboardEvent
  assert.equal(eventKeyId(ev('{', 'BracketLeft', { metaKey: true, shiftKey: true }), true), 'mod+shift+[')
  assert.equal(
    resolveKey(ev('{', 'BracketLeft', { metaKey: true, shiftKey: true }), ctx({ editorTextFocus: false }), true).hit?.command,
    'core.tab/prev',
    '页签上一个：⌘⇧[ 的字符是 {，仍须命中物理键位',
  )
  assert.equal(eventKeyId(ev('{', 'BracketLeft', { ctrlKey: true, shiftKey: true }), false), 'mod+shift+[')

  // 同一条归一：表里 `?` 与 `/` 是一个和弦（显示走 canonKey，只留一种写法）
  assert.equal(canonKey('mod+shift+?'), canonKey('mod+shift+/'))
  assert.equal(
    resolveKey(ev('?', 'Slash', { metaKey: true, shiftKey: true }), ctx({ editorTextFocus: false }), true).hit?.command,
    'core/bindings/list',
  )

  // ⇧＋数字同理：槽头折卡（⌘⌥⇧1）在真机上 e.key 是 '!'
  assert.equal(eventKeyId(ev('!', 'Digit1', { metaKey: true, altKey: true, shiftKey: true }), true), 'mod+alt+shift+1')
  assert.equal(
    resolveKey(ev('!', 'Digit1', { metaKey: true, altKey: true, shiftKey: true }), ctx(), true).hit?.command,
    'core.dock/fold-all-left',
  )

  // 不带 ⇧ 的同键不串味：⌘[ 不是页签切换
  assert.equal(eventKeyId(ev('[', 'BracketLeft', { metaKey: true }), true), 'mod+[')
  assert.notEqual(
    resolveKey(ev('[', 'BracketLeft', { metaKey: true }), ctx({ editorTextFocus: false }), true).hit?.command,
    'core.tab/prev',
  )
})

test('翻日键在 journal 视图里、编辑器聚焦时也要命中（开日记总会落光标，要求失焦等于永远按不出来）', () => {
  setUserKeys({})
  setLibraryKeys({})
  const ev = (key: string) =>
    ({ key, code: key, metaKey: true, ctrlKey: false, altKey: true, shiftKey: false }) as KeyboardEvent

  // 聚焦态（正常打字状态）：journal 视图里 ⌘⌥←/→ 照样翻日
  assert.equal(resolveKey(ev('ArrowLeft'), ctx({ journalView: true, editorTextFocus: true }), true).hit?.command, 'core.journal/prev')
  assert.equal(resolveKey(ev('ArrowRight'), ctx({ journalView: true, editorTextFocus: true }), true).hit?.command, 'core.journal/next')
  // 失焦态同样命中（不因焦点丢这条键）
  assert.equal(resolveKey(ev('ArrowLeft'), ctx({ journalView: true, editorTextFocus: false }), true).hit?.command, 'core.journal/prev')
  // 非 journal 视图不截键：落回浏览器默认（词跳/行首尾），不翻日
  assert.equal(resolveKey(ev('ArrowLeft'), ctx({ journalView: false, editorTextFocus: true }), true).hit, null)
  assert.equal(resolveKey(ev('ArrowRight'), ctx({ journalView: false, editorTextFocus: false }), true).hit, null)
})

test('Ctrl+Tab 切页签：mac 的 ⌃Tab 与非 mac 的 Ctrl+Tab 归一到不同 chord，但都命中同一对命令', () => {
  setUserKeys({})
  setLibraryKeys({})
  const tab = (mods: Partial<KeyboardEvent> = {}) =>
    ({ key: 'Tab', code: 'Tab', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods }) as KeyboardEvent
  const idle = ctx({ editorTextFocus: false })

  // mac：物理 ⌃ 归一成 ctrl（mod 是 ⌘，⌘Tab 是系统应用切换、到不了渲染层，这一半只能靠 ctrl）
  assert.equal(eventKeyId(tab({ ctrlKey: true }), true), 'ctrl+tab')
  assert.equal(resolveKey(tab({ ctrlKey: true }), idle, true).hit?.command, 'core.tab/next')
  assert.equal(resolveKey(tab({ ctrlKey: true, shiftKey: true }), idle, true).hit?.command, 'core.tab/prev')

  // 非 mac：Ctrl 归一成 mod
  assert.equal(eventKeyId(tab({ ctrlKey: true }), false), 'mod+tab')
  assert.equal(resolveKey(tab({ ctrlKey: true }), idle, false).hit?.command, 'core.tab/next')
  assert.equal(resolveKey(tab({ ctrlKey: true, shiftKey: true }), idle, false).hit?.command, 'core.tab/prev')

  // 编辑器里光裸 Tab 仍是缩进，不串到切页签
  assert.notEqual(resolveKey(tab(), ctx(), true).hit?.command, 'core.tab/next')
})

test('任一 composing 信号为真都拦全局键位；两种信号不一致时仍不派发', () => {
  setUserKeys({})
  setLibraryKeys({})
  const tab = (isComposing: boolean) =>
    ({ key: 'Tab', code: 'Tab', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false, isComposing }) as KeyboardEvent

  assert.equal(resolveKey(tab(false), ctx({ composing: true, editorTextFocus: false }), false).hit, null, '编辑器上下文仍在组合期时拦截')
  assert.equal(resolveKey(tab(true), ctx({ composing: false, editorTextFocus: false }), false).hit, null, '事件仍在组合期时拦截')
  assert.equal(resolveKey(tab(false), ctx({ composing: false, editorTextFocus: false }), false).hit?.command, 'core.tab/next', '组合结束后快捷键照常命中')
})
