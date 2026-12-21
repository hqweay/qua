/**
 * 划选气泡生命周期：离开编辑上下文必须立即收口，不靠下一次 selectionchange。
 *
 * 覆盖场景：进入设置/搜索/助手/回收站/日历/空白等表面、打开阅读/播放面、同页签换页。
 * 约束：收口只摘气泡与展开态，不动模型选区（选区恢复仍走既有路径）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('离开编辑面：统一可见性同步口撤掉编辑器气泡与颜色值轴', () => {
  const main = read('src/main.ts')
  const retrieval = read('src/app/wiring/retrieval.ts')
  assert.match(
    retrieval,
    /function dismissSelectionBar\(\): void \{[\s\S]*?selBarEditor = null[\s\S]*?layers\.closeSelectionBar\('editor'\)[\s\S]*?selColorAxis = null/,
    '收口只关 editor 所有权的气泡并清掉展开中的颜色轴',
  )
  assert.match(
    main,
    /function syncCenterHeadVisibility\(\): void \{[\s\S]*?const visible = editorFaceActive\(listTabs\(\)\)[\s\S]*?if \(assistantToggleEl\) assistantToggleEl\.hidden = !visible[\s\S]*?if \(!visible\) dismissSelectionBar\(\)/,
    '非编辑面统一同步口同时撤掉气泡',
  )
  for (const hook of ['onTabsChanged', 'onSurface', 'onReader', 'onPlayer']) {
    assert.match(
      main,
      new RegExp(`${hook}:[\\s\\S]*?syncCenterHeadVisibility\\(\\)`),
      `${hook} 换面时刷新编辑上下文`,
    )
  }
})

test('焦点/选区离开编辑上下文收口，但工具条自身与组合期例外', () => {
  const retrieval = read('src/app/wiring/retrieval.ts')
  assert.match(
    retrieval,
    /document\.addEventListener\('focusin',[\s\S]*?target\.closest\('\.selbar'\)[\s\S]*?if \(ed\.probe\.isComposing\) return[\s\S]*?if \(selBarEditor === null\) \{[\s\S]*?ed\.container\.contains\(target\)\) refreshSelectionBar\(\)[\s\S]*?if \(ed === selBarEditor && ed\.container\.contains\(target\)\) return[\s\S]*?dismissSelectionBar\(\)/,
    '焦点去工具条/颜色二级不拆；去别处且不在组合期则收口',
  )
  assert.match(
    retrieval,
    /document\.addEventListener\('selectionchange',[\s\S]*?if \(ed\.probe\.isComposing\) return[\s\S]*?active\.closest\('\.selbar'\)[\s\S]*?if \(ed !== selBarEditor \|\| !inside\) dismissSelectionBar\(\)/,
    '选区被浮层清掉或落到别的编辑器时收口，仍认工具条内焦点',
  )
})

test('气泡只锚在本编辑器内：隐藏/换面后残留的外部 Range 不配拿到矩形', () => {
  const editor = read('src/view/editor/editor.ts')
  assert.match(
    editor,
    /selectionRect\(\): DOMRect \| null \{[\s\S]*?if \(!this\.container\.contains\(range\.startContainer\) \|\| !this\.container\.contains\(range\.endContainer\)\) return null[\s\S]*?if \(r\.width === 0 && r\.height === 0\) return null/,
    '选区两端都必须落在本编辑器容器内',
  )
})

test('同页签换页：旧页有划选时装载后立即重算气泡', () => {
  const editor = read('src/view/editor/editor.ts')
  assert.match(
    editor,
    /loadPage\([\s\S]*?const hadTextSelection = this\.selectionRect\(\) !== null/,
    '换页前记录旧选区是否在划选',
  )
  assert.match(
    editor,
    /this\.events\.change\?\.\('load'\)\s*\n\s*\/\/[^\n]*\n\s*if \(hadTextSelection\) this\.events\.selChange\?\.\(\)/,
    '装载后只对曾经有划选的情况补发 selChange',
  )
})
