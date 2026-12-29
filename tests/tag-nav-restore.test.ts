/**
 * 方向键选中的块标签 / 行内引用原子（TagNav）随页签、历史与每屏位置恢复：
 * 捕获走现有 ViewState/mirrors，失焦暂存只服务「鼠标点页签先 blur」，
 * 显式取消/目标删除改动不复活，镜像标题/源内与普通行同一份状态，不抢其他控件。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const editor = read('src/view/editor/editor.ts')
const tagNav = read('src/view/editor/tag-nav.ts')
const editorEvents = read('src/view/editor/editor-events.ts')
const embedBody = read('src/ui/block-ui/embed-body.ts')
const mirrorTitle = read('src/ui/block-ui/mirror-title.ts')
const pages = read('src/app/wiring/pages.ts')
const viewHandler = read('src/app/handlers/view.ts')

test('ViewState 携带 tagNav：capture 走现有捕获、restore 校验后恢复，保留滚动校回', () => {
  assert.match(
    editor,
    /export interface ViewState \{[\s\S]*?tagNav\?: TagNavState[\s\S]*?selBackward\?: boolean\s*\}/,
    'ViewState 增加可选 tagNav，不改 Sel/镜像模型',
  )
  assert.match(
    editor,
    /const tagNav = this\.tagNav\.captureSnapshot\(\)[\s\S]*?\.\.\.\(tagNav \? \{ tagNav \} : \{\}\)/,
    'captureViewState 捕获当前或刚失焦暂存的选中态',
  )
  assert.match(
    editor,
    /const savedTagNav = state\.tagNav \?\? null\s*\n\s*const wantTagNav = savedTagNav !== null && this\.tagNav\.canRestore\(savedTagNav\)/,
    'restoreViewState 先校验目标仍成立',
  )
  assert.match(
    editor,
    /if \(wantTagNav && \(focus \|\| this\.ownsCaretSurface\(\)\)\) \{\s*\n\s*this\.tagNav\.restore\(savedTagNav\)/,
    '有焦点或本来就聚焦时才恢复键盘选中态',
  )
  assert.match(
    editor,
    /if \(savedTagNav && !wantTagNav && !state\.sel\) \{[\s\S]*?this\.restoreScrollAnchor\(state\.scroll\)\s*\n\s*this\.events\.selChange\?\.\(\)\s*\n\s*return/,
    '目标失效且无选区时只回视口，不造假光标也不抢焦点',
  )
})

test('TagNav 失焦暂存与显式取消：blur 可暂存，Esc/输入/点按/换页清掉，旧暂存不复活', () => {
  assert.match(
    tagNav,
    /captureSnapshot\(\): TagNavState \| null \{[\s\S]*?if \(this\.state\) return \{ \.\.\.this\.state \}[\s\S]*?return this\.remembered \? \{ \.\.\.this\.remembered \} : null/,
    '捕获读当前或暂存快照',
  )
  assert.match(
    tagNav,
    /clear\(\): void \{\s*\n\s*this\.forgetRemembered\(\)\s*\n\s*this\.clearLive\(\)/,
    '显式取消同时清掉暂存',
  )
  assert.match(
    tagNav,
    /rememberAndClear\(\): void \{\s*\n\s*if \(this\.state\) \{\s*\n\s*this\.remembered = \{ \.\.\.this\.state \}[\s\S]*?this\.rememberedHadPointer = this\.ed\.pointerDownNow\(\)[\s\S]*?this\.armRememberCleanup\(\)/,
    '失焦暂存当前选中并记下是否指针手势',
  )
  assert.match(
    tagNav,
    /document\.addEventListener\('pointerdown', forget, true\)\s*\n\s*document\.addEventListener\('keydown', forget, true\)\s*\n\s*document\.addEventListener\('click', afterClick\)/,
    '全局指针/键盘按下清旧暂存；click 清理在冒泡阶段等导航捕获完再判',
  )
  assert.match(editorEvents, /on\(c, 'focusout'[\s\S]*?br\.clearTagNav\(true\)/, 'focusout 暂存而非硬清')
  assert.match(
    editorEvents,
    /on\(c, 'focus', \(\) => \{[\s\S]*?br\.forgetMirrorRemembers\(\)\s*\n\s*br\.forgetTagNavRemembered\(\)/,
    '焦点回正文清掉暂存',
  )
  assert.match(editorEvents, /on\(c, 'mousedown'[\s\S]*?br\.clearTagNav\(\)/, '点按是显式取消')
})

test('真实窗口失焦→激活恢复 TagNav：只认 window 自身事件，指针点走/其他输入框不复活', () => {
  assert.match(tagNav, /stashForWindow\(\): void \{[\s\S]*?const snapshot = this\.state \?\? \(this\.rememberedHadPointer \? null : this\.remembered\)/, '窗口失焦只暂存非指针手势的选中')
  assert.match(
    tagNav,
    /restoreForWindow\(\): boolean \{[\s\S]*?this\.windowStash = null[\s\S]*?const ownEditable = active !== null && active\.isContentEditable === true && this\.ed\.container\.contains\(active\)[\s\S]*?if \(!allowed\) \{\s*\n\s*this\.clearLive\(\)\s*\n\s*return false/,
    '窗口激活先校验目标与焦点归属；其他输入框持有焦点时不抢',
  )
  assert.match(tagNav, /this\.ed\.mirrorSel !== null/, '镜像蓝框在场时不恢复 TagNav')
  assert.match(editor, /pointerDownNow\(\): boolean \{\s*\n\s*return this\.reloader\.pointerDownNow\(\)/, '编辑器暴露指针按下判据')
  assert.match(
    editorEvents,
    /const onWindow = \(type: 'blur' \| 'focus', fn: \(\) => void\): void => \{\s*\n\s*const listener = \(e: Event\): void => \{\s*\n\s*if \(e\.target === window\) fn\(\)/,
    'window blur/focus 只认 target===window（不截页内元素失焦）',
  )
  assert.match(editorEvents, /onWindow\('blur', \(\) => \{\s*\n\s*br\.stashMirrorForWindow\(\)\s*\n\s*br\.stashTagNavForWindow\(\)/, '窗口失焦同时暂存镜像蓝框与 TagNav')
  assert.match(editorEvents, /onWindow\('focus', \(\) => \{\s*\n\s*br\.restoreMirrorForWindow\(\)\s*\n\s*br\.restoreTagNavForWindow\(\)/, '窗口激活同时恢复镜像蓝框与 TagNav')
  assert.match(
    editor,
    /stashTagNavForWindow: \(\) => this\.tagNav\.stashForWindow\(\),\s*\n\s*restoreTagNavForWindow: \(\) => this\.tagNav\.restoreForWindow\(\),/,
    '编辑器桥接窗口暂存/恢复',
  )
})

test('TagNav 按块/run/tag 身份校验：同块多项与重复引用不串、删除/改动不恢复假选中', () => {
  assert.match(
    tagNav,
    /canRestore\(state: TagNavState\): boolean \{[\s\S]*?this\.ed\.store\.find\(state\.blockId\)[\s\S]*?isReadonlyBlock\(block\)[\s\S]*?!canWriteText\(block\)/,
    '目标块必须存在且可写',
  )
  assert.match(
    tagNav,
    /if \(state\.kind === 'tag'\) \{\s*\n\s*return this\.chipsOf\(state\.blockId\)\.some\(\(c\) => c\.dataset\.tagId === state\.tagId\)\s*\n\s*\}\s*\n\s*return this\.atomElOf\(state\.blockId, state\.runId\) !== null/,
    '块标签按 tagId、行内引用按 runId 精确校验（同块多项/重复引用不串）',
  )
  assert.match(
    tagNav,
    /restore\(state: TagNavState \| null \| undefined\): boolean \{\s*\n\s*this\.forgetRemembered\(\)\s*\n\s*if \(!state \|\| !this\.canRestore\(state\)\) \{\s*\n\s*this\.clearLive\(\)\s*\n\s*return false/,
    '失效目标不留下假选中',
  )
})

test('镜像标题/源内焦点携带 tagNav：恢复真实焦点与视觉，离开页签清掉岛内选中', () => {
  assert.match(editor, /\| \{ kind: 'title'; targetId\?: string; offset: number; tagNav\?: TagNavState \}/, '标题焦点带 tagNav')
  assert.match(editor, /\| \{ kind: 'source'; targetId\?: string; sel: Sel; selBackward\?: boolean; tagNav\?: TagNavState \}/, '源内焦点带 tagNav')
  assert.match(embedBody, /if \(titleHandle\?\.isEditing\(\)\) \{[\s\S]*?const tn = island\?\.ed\?\.tagNav\.current\(\)[\s\S]*?tn && tn\.blockId === targetId \? \{ tagNav: tn \}/, '标题捕获带当前块标签选中')
  assert.match(embedBody, /const tn = island\?\.ed\?\.tagNav\.captureSnapshot\(\)[\s\S]*?tn && tn\.blockId === targetId \? \{ tagNav: tn \}/, '失焦快照也带 tagNav')
  assert.match(embedBody, /const restoredTagNav = Boolean\(ed && focus\.tagNav && ed\.tagNav\.restore\(focus\.tagNav\)\)\s*\n\s*const ok = titleHandle\.restoreFocus\(focus\.offset, \{ keepTagNav: restoredTagNav \}\)/, '标题恢复先恢复 tagNav 再聚焦')
  assert.match(mirrorTitle, /const restoreFocus = \(offset: number, opts: \{ keepTagNav\?: boolean \} = \{\}\): boolean => \{[\s\S]*?if \(opts\.keepTagNav !== true\) deps\.getEditor\(\)\?\.tagNav\.clear\(\)/, '标题恢复支持保留 tagNav')
  assert.match(embedBody, /kind: 'source',[\s\S]*?\.\.\.\(state\.tagNav \? \{ tagNav: state\.tagNav \} : \{\}\)/, '源内捕获带 tagNav')
  assert.match(embedBody, /\.\.\.\(focus\.tagNav \? \{ tagNav: focus\.tagNav \} : \{\}\)/, '源内恢复透传 tagNav')
  assert.match(embedBody, /suspendVisual: \(\) => \{[\s\S]*?island\?\.ed\?\.tagNav\.clear\(\)/, '离开页签收掉岛内选中视觉')
  assert.match(editor, /suspendMirrorVisuals\(\): void \{[\s\S]*?this\.tagNav\.clear\(\)/, '离开页签收掉主编辑器选中视觉')
})

test('不抢其他控件与导航返回：refNavSelected 要求编辑面聚焦；切页签/历史键放行；open-selected 不清掉待捕获状态', () => {
  assert.match(
    editor,
    /refNavSelected:\s*\n\s*this\.tagNav\.selectedTarget\(\) !== null &&\s*\n\s*this\.tagNav\.surfaceFocused\(\) &&\s*\n\s*!this\.bsel\.hasBlockSelection\(\) &&\s*\n\s*!this\.probe\.isComposing/,
    '焦点在输入框/按钮等控件上时选中态不抢绑定',
  )
  assert.match(tagNav, /selectedTarget\(\): TagNavTarget \| null \{\s*if \(!this\.state\) return null[\s\S]*?if \(!run \|\| run\.t !== 'ref'\) return null/, '不存在或失效的原子不能抢导航绑定')
  assert.match(
    tagNav,
    /surfaceFocused\(\): boolean \{[\s\S]*?active === this\.ed\.container[\s\S]*?active\.isContentEditable === true && this\.ed\.container\.contains\(active\)/,
    '编辑面＝正文容器或镜像标题等可编辑子面',
  )
  assert.match(tagNav, /keepsSelectionFor\(e: KeyboardEvent\): boolean \{[\s\S]*?command\.startsWith\('core\.tab\/'\) \|\| command\.startsWith\('core\.history\/'\)/, '切页签/历史快捷键保留选中态供捕获')
  assert.match(tagNav, /if \(this\.keepsSelectionFor\(e\)\) return false\s*\n\s*this\.clear\(\)/, '其余未接管键仍清掉选中')
  assert.match(viewHandler, /app\.ed\.commitLeavingLine\(\)\s*\n\s*app\.openBlock\(target, place\)/, '打开选中目标前不先清 tagNav（历史点保留）')
  assert.doesNotMatch(viewHandler, /tagNav\.clear\(\)\s*\n\s*app\.open(?:Block|Journal)/, '不丢导航前待捕获的选中态')
  assert.match(pages, /const hasMirrorFocus = \(state: ViewState\): boolean =>\s*\n\s*Boolean\(\(state\.mirrors && Object\.keys\(state\.mirrors\)\.length > 0\) \|\| state\.tagNav\)/, '历史/阅读面返回把 tagNav 算作需交回焦点')
})
