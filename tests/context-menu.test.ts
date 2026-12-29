/**
 * 系统原生右键菜单的**模板结构**，外加中文复制项文案。
 *
 * 这里钉的主要是「哪几行在、哪几行不在」——那才是会静默出错的东西：
 * 只读正文里多一条「剪切」按下去没反应、非 macOS 多一节空「服务」子菜单，
 * 都是看起来对、真机上误一次的存在。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contextSelectionHasContent, textMenuTemplate, type MenuEntry } from '../electron/context-menu.ts'
import { getLocale, setLocale, t as realT } from '../src/core/infra/msg.ts'

/** 词典桩：返回 id 本身，断言只关心结构与 role 的顺序 */
const t = (id: string): string => id

const roles = (x: MenuEntry[]) => x.map((e) => (e.type === 'separator' ? '|' : e.role))

test('正文选区判据：只有换行（macOS 空段落右键）不算选区；空白字符仍算', () => {
  assert.equal(contextSelectionHasContent(''), false)
  assert.equal(contextSelectionHasContent('\n'), false)
  assert.equal(contextSelectionHasContent('\r\n\n'), false)
  assert.equal(contextSelectionHasContent(' '), true)
  assert.equal(contextSelectionHasContent('字\n'), true)
  assert.equal(contextSelectionHasContent('\n字'), true)
})

test('末行跨块右键：Windows 的空 selectionText 可按 canCopy 补判，不吞 macOS 的空段落规则', () => {
  const win = { platform: 'win32', isEditable: true, mediaType: 'none', canCopy: true }
  assert.equal(contextSelectionHasContent('', win), true)
  assert.equal(contextSelectionHasContent('', { ...win, canCopy: false }), false)
  assert.equal(contextSelectionHasContent('', { ...win, isEditable: false }), false)
  assert.equal(contextSelectionHasContent('', { ...win, mediaType: 'image' }), false)
  assert.equal(contextSelectionHasContent('', { ...win, platform: 'darwin' }), false)
  assert.equal(contextSelectionHasContent('\n', win), false)
  assert.equal(contextSelectionHasContent('\r\n', { ...win, platform: 'darwin' }), false)
  assert.equal(contextSelectionHasContent('字\n', win), true)
})

test('正文选区·可写：剪切/拷贝/粘贴/粘贴并匹配，无「全选」（原生全选在块编辑器里失效），macOS 末尾多「服务」', () => {
  const mac = textMenuTemplate({ isTextInput: false, isEditable: true, hasSelection: true, canPaste: true, platform: 'darwin' }, t)
  assert.deepEqual(roles(mac), ['cut', 'copy', 'paste', 'pasteAndMatchStyle', '|', 'services'])
  const win = textMenuTemplate({ isTextInput: false, isEditable: true, hasSelection: true, canPaste: true, platform: 'win32' }, t)
  assert.deepEqual(roles(win), ['cut', 'copy', 'paste', 'pasteAndMatchStyle'])
  // 非 macOS 不摆「服务」：那是 macOS 的系统概念，别的平台写上去就是一条空子菜单
  assert.ok(!roles(win).includes('services'))
  // 正文划选后右键不摆「全选」：原生 selectAll 在含 contenteditable=false 的块编辑器里退化成空选区
  assert.ok(!roles(mac).includes('selectAll'))
  assert.ok(!roles(win).includes('selectAll'))
})

test('正文选区·只读：只有拷贝，没有剪切/粘贴/全选（按下去必然无效的行不摆）', () => {
  const rows = textMenuTemplate({ isTextInput: false, isEditable: false, hasSelection: true, canPaste: true, platform: 'darwin' }, t)
  assert.deepEqual(roles(rows), ['copy', '|', 'services'])
})

test('文本框·可写：是表单控件的最小闭环（不含服务子菜单）', () => {
  const rows = textMenuTemplate({ isTextInput: true, isEditable: true, hasSelection: false, canPaste: true, platform: 'darwin' }, t)
  assert.deepEqual(roles(rows), ['cut', 'copy', 'paste', 'pasteAndMatchStyle', '|', 'selectAll'])
})

test('文本框·只读：只剩拷贝与全选', () => {
  const rows = textMenuTemplate({ isTextInput: true, isEditable: false, hasSelection: false, canPaste: false, platform: 'darwin' }, t)
  assert.deepEqual(roles(rows), ['copy', 'selectAll'])
})

test('中文词典：Windows 文字选区右键菜单的复制项 label 是「复制」，不是「拷贝」', () => {
  const prev = getLocale()
  setLocale('zh')
  try {
    for (const isTextInput of [true, false]) {
      for (const isEditable of [true, false]) {
        const ctx = { isTextInput, isEditable, hasSelection: true, canPaste: true, platform: 'win32' }
        const copy = textMenuTemplate(ctx, realT).find((e) => e.role === 'copy')
        assert.equal(copy?.label, '复制', `文字选区右键菜单复制项应叫「复制」：${JSON.stringify(ctx)}`)
      }
    }
  } finally {
    setLocale(prev)
  }
})

test('每一行要么有 role、要么是分隔线（拼错 role 会被 Electron 静默丢掉）', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    for (const isTextInput of [true, false]) {
      for (const isEditable of [true, false]) {
        for (const hasSelection of [true, false]) {
          for (const canPaste of [true, false]) {
            for (const e of textMenuTemplate({ isTextInput, isEditable, hasSelection, canPaste, platform }, t)) {
              assert.ok(e.type === 'separator' ? !e.role : typeof e.role === 'string', JSON.stringify({ platform, isTextInput, isEditable, hasSelection, canPaste, e }))
            }
          }
        }
      }
    }
  }
})

test('正文空插入点：只有 renderer 确认可粘贴时才出现 Paste', () => {
  assert.deepEqual(
    roles(textMenuTemplate({ isTextInput: false, isEditable: true, hasSelection: false, canPaste: true, platform: 'win32' }, t)),
    ['paste'],
  )
  assert.deepEqual(
    textMenuTemplate({ isTextInput: false, isEditable: true, hasSelection: false, canPaste: false, platform: 'win32' }, t),
    [],
  )
  assert.deepEqual(
    textMenuTemplate({ isTextInput: false, isEditable: false, hasSelection: false, canPaste: true, platform: 'win32' }, t),
    [],
  )
})
