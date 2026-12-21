/**
 * 选区跨上下文恢复：切回编辑页签与关闭浮层（搜索/命令面板/查找条）都要恢复
 * 原选区两端、方向、跨块与阅读位置；插入光标/无选区不造选区，失效目标不覆盖。
 *
 * 选区模型 `Sel` 仍按文档序归一（既有 `readSel`/T33 语义不动）；方向作为视图
 * 状态随 ViewState / editor 内部记录补回，恢复统一走既有 `restoreSel` / `reprojectSel`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const editor = read('src/view/editor/editor.ts')

test('ViewState 携带方向而不改选区模型两端；captureViewState 按当前 DOM 记录方向', () => {
  assert.match(
    editor,
    /export interface ViewState \{\s*scroll: ScrollAnchor \| null\s*sel: Sel \| null\s*\/\*\*[\s\S]*?selBackward\?: boolean\s*\}/,
    'ViewState 增加可选方向；Sel 本身保持原四字段模型',
  )
  assert.match(
    editor,
    /captureViewState\(\): ViewState \{[\s\S]*?const live = this\.readSel\(\)[\s\S]*?selBackward = liveMatches \? this\.domSelectionBackward\(\) : this\.selectionBackwardFor\(sel\)[\s\S]*?\.\.\.\(selBackward \? \{ selBackward: true \} : \{\}\)/,
    '捕获时优先读活 DOM 方向，失焦/外部选区时回落已记录的选区方向',
  )
  assert.match(
    editor,
    /private domSelectionBackward\([\s\S]*?anchor === focus\) return sel\.anchorOffset > sel\.focusOffset[\s\S]*?comparePoint\(focus, sel\.focusOffset\) < 0/,
    '方向由 anchor/focus 相对顺序判定（同节点比 offset，跨节点用 comparePoint）',
  )
})

test('恢复用 setBaseAndExtent 保留两端与方向；跨块同一条路径', () => {
  assert.match(
    editor,
    /private applySelRange\(s: Sel, backward: boolean\): void \{[\s\S]*?this\.posAt\(s\.aBlock, s\.aOff\)[\s\S]*?this\.posAt\(s\.hBlock, s\.hOff\)[\s\S]*?if \(backward\) sel\.setBaseAndExtent\(h\.node, h\.off, a\.node, a\.off\)\s*\n\s*else sel\.setBaseAndExtent\(a\.node, a\.off, h\.node, h\.off\)/,
    '反向选 anchor 在文档后侧；跨块走同一对端点，不走只支持文档序的 Range.addRange',
  )
  assert.doesNotMatch(
    editor.slice(editor.indexOf('private applySelRange'), editor.indexOf('private restoreSel')),
    /addRange\(/,
    '恢复路径不再用 addRange 丢方向',
  )
  assert.match(
    editor,
    /reprojectSel\(\): void \{[\s\S]*?this\.applySelRange\(s, this\.selectionBackwardFor\(s\)\)[\s\S]*?this\.bsel\.paintTextCoverage\(\)[\s\S]*?this\.events\.selChange\?\.\(\)/,
    '重投影同一条路径，保留方向并重算气泡',
  )
})

test('恢复前校验两端；插入光标只落光标；恢复后重算气泡；失效目标不动当前 DOM', () => {
  assert.match(
    editor,
    /private selEndpointsValid\(s: Sel\): boolean \{[\s\S]*?b\.id === s\.aBlock[\s\S]*?b\.id === s\.hBlock[\s\S]*?canWriteText\(a\)[\s\S]*?canWriteText\(h\)[\s\S]*?s\.aOff > plainLen\(a\.content\)[\s\S]*?s\.hOff > plainLen\(h\.content\)[\s\S]*?this\.txEl\(s\.aBlock\)[\s\S]*?this\.txEl\(s\.hBlock\)/,
    '两端块存在、可写、偏移在正文内、正文槽已挂载',
  )
  assert.match(
    editor,
    /private restoreSel\(\): void \{[\s\S]*?if \(!this\.selEndpointsValid\(s\)\) \{[\s\S]*?只有块结构本身失效才清掉模型记忆[\s\S]*?return\s*\n\s*\}\s*\n\s*if \(isCollapsed\(s\)\) \{\s*\n\s*this\.placeCaret\(s\.aBlock, s\.aOff\)\s*\n\s*return\s*\n\s*\}\s*\n\s*this\.applySelRange\(s, this\.selectionBackwardFor\(s\)\)[\s\S]*?this\.events\.selChange\?\.\(\)/,
    '失效目标先返回（不覆盖 DOM）；塌缩只落插入光标；恢复后广播让气泡重开',
  )
  assert.match(
    editor,
    /const dom = document\.getSelection\(\)\s*\n\s*if \(\(!dom \|\| dom\.rangeCount === 0\) && this\.sel && this\.ownFocus\(\)\) \{\s*\n\s*this\.restoreSel\(\)/,
    '焦点回到正文且 DOM 选区被浮层清掉时沿用既有 restoreSel 入口',
  )
})

test('restoreViewState 恢复方向与两端并要求两端可写；滚动位仍在选区后校回', () => {
  assert.match(
    editor,
    /const selBlock = sel[\s\S]*?const selBlockEnd = sel[\s\S]*?const known = Boolean\(sel && selBlock && selBlockEnd && canWriteText\(selBlock\) && canWriteText\(selBlockEnd\)\)/,
    '保存的选区两端都必须仍在可写块上',
  )
  assert.match(
    editor,
    /this\.selDirection = isCollapsed\(sel\)\s*\n\s*\? null\s*\n\s*: \{ key: selectionKey\(sel\), backward: state\.selBackward === true \}/,
    '恢复时带回捕获的方向；塌缩选区不记方向',
  )
  assert.match(
    editor,
    /restoreViewState\([\s\S]*?this\.restoreScrollAnchor\(state\.scroll\)\s*\n\s*this\.events\.selChange\?\.\(\)\s*\n\s*\}/,
    '选区恢复之后仍校回阅读位置，再广播气泡重算',
  )
})

test('方向随选区键绑定失效：同步、setSel、换页均不沿用旧方向', () => {
  assert.match(
    editor,
    /this\.sel = s\s*\n\s*this\.rememberSelDirection\(s\)/,
    'syncSel 从活 DOM 读选区时记录方向',
  )
  assert.match(
    editor,
    /private selectionBackwardFor\(s: Sel\): boolean \{[\s\S]*?this\.selDirection\.key === selectionKey\(s\)[\s\S]*?this\.selDirection\.backward/,
    '方向只在选区键完全一致时生效（命令/新选区换键即失效）',
  )
  assert.match(
    editor,
    /const backward = this\.selectionBackwardFor\(s\)[\s\S]*?this\.placeRange\(s, backward\)[\s\S]*?this\.selDirection = isCollapsed\(s\) \? null : \{ key: selectionKey\(s\), backward \}/,
    'setSel 与 ref picker 恢复沿用模型端点并保留已记录方向',
  )
  assert.match(editor, /loadPage\([\s\S]*?this\.selDirection = null/, '换页清掉旧方向')
})

test('浮层关闭焦点归还编辑器时，空气泡按当前选区重算一次', () => {
  const retrieval = read('src/app/wiring/retrieval.ts')
  assert.match(
    retrieval,
    /document\.addEventListener\('focusin',[\s\S]*?if \(selBarEditor === null\) \{[\s\S]*?ed\.container\.contains\(target\)\) refreshSelectionBar\(\)[\s\S]*?return\s*\n\s*\}/,
    '查找条等覆盖层关闭后焦点回到编辑器，气泡按恢复后的 DOM 选区重新打开',
  )
})
