/**
 * 复选框块（`core/checkbox`）的核心判据：类型声明、勾选态、转换、撤销与 Markdown 往返。
 *
 * 这些断言钉住的是「块类型 + 自己的一格勾选态」这条模型契约，不依赖 DOM：
 * 编辑器里的创建/回车/空项退出由冒烟覆盖，模型层的转换与持久化在这里钉死。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CHECKBOX_TYPE,
  CHECKED_PROP,
  blockLabel,
  blockTypeOf,
  canConvertBlockType,
  canWriteText,
  checkedOf,
  faceOf,
  iconOf,
  linePlaceholderOf,
  mkBlock,
  parseMarkdown,
  blocksOfParsed,
  markdownOutlineOfRoots,
  prop,
  setBlockType,
  setChecked,
  takeoverProps,
  TYPE_DECLS,
} from '../src/core/index.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { forestFingerprint } from '../src/core/kb/diff.ts'
import { systemPropViolation } from '../src/core/props/system-props.ts'
import { BINDINGS } from '../src/core/infra/bindings.ts'
import { t, MSG } from '../src/core/infra/msg.ts'
import { MSG_EN } from '../src/core/infra/msg-en.ts'
import type { Block } from '../src/core/model/model.ts'
import { plainText } from '../src/core/model/runs.ts'

const cb = (text = '', checked = false): Block => {
  const b = mkBlock(text, { props: { _type: CHECKBOX_TYPE } })
  if (checked) setChecked(b, true)
  return b
}

test('类型声明：复选框块可写、可挂子块、可互相转换', () => {
  const decl = TYPE_DECLS[CHECKBOX_TYPE]
  assert.ok(decl)
  assert.equal(decl.children, 'content')
  assert.equal(decl.text, 'editable')
  assert.notEqual(decl.multiline, true)
  assert.equal(decl.line, undefined, '复选框是段落行，不是分割线那种标签行')
  assert.equal(canWriteText(cb('买菜')), true)
  assert.equal(canConvertBlockType(cb('买菜')), true)
  assert.equal(canConvertBlockType(mkBlock('买菜')), true, '普通正文行可以转为复选框块')
})

test('勾选态只落 true、缺键即未勾选；形状判据与系统键登记同一份', () => {
  const b = mkBlock('买菜', { props: { _type: CHECKBOX_TYPE } })
  assert.equal(checkedOf(b), false)
  assert.equal(setChecked(b, true), true)
  assert.equal(checkedOf(b), true)
  assert.equal(prop(b, CHECKED_PROP), true)
  assert.equal(setChecked(b, true), false, '重复勾选是 no-op')
  assert.equal(setChecked(b, false), true)
  assert.equal(checkedOf(b), false)
  assert.equal(CHECKED_PROP in (b.props ?? {}), false, '未勾选删键，不落 false 空壳')
  assert.equal(setChecked(b, false), false, '已经未勾选是 no-op')

  assert.equal(systemPropViolation(CHECKED_PROP, true), null)
  assert.equal(systemPropViolation(CHECKED_PROP, false), null)
  assert.match(systemPropViolation(CHECKED_PROP, 'yes') ?? '', /invalid value/)
})

test('换骨架：转进复选框从零开始、转出时清掉勾选态，正文始终保留', () => {
  const plain = mkBlock('买菜')
  assert.equal(setBlockType(plain, CHECKBOX_TYPE), true)
  assert.equal(blockTypeOf(plain), CHECKBOX_TYPE)
  assert.equal(checkedOf(plain), false)
  assert.equal(plainText(plain.content), '买菜')

  setChecked(plain, true)
  assert.equal(setBlockType(plain, 'outline'), true)
  assert.equal(blockTypeOf(plain), 'outline')
  assert.equal(plainText(plain.content), '买菜', '转回正文不丢字')
  assert.equal(CHECKED_PROP in (plain.props ?? {}), false, '勾选态只属于复选框骨架')

  // 已经是复选框时不重复写，也不被 setBlockType 误清掉勾选态
  const done = cb('洗碗', true)
  assert.equal(setBlockType(done, CHECKBOX_TYPE), false)
  assert.equal(checkedOf(done), true)
})

test('脸、可读名与空行：不挂占位文案，走声明里的词条', () => {
  const b = cb('')
  assert.equal(faceOf(b), 'lucide:list-todo')
  assert.equal(iconOf(b), 'lucide:list-todo')
  assert.equal(blockLabel(b), t('ui.checkbox.untitled'))
  assert.equal(linePlaceholderOf(b, false), null, '空复选框不挂占位文案')
  assert.equal(linePlaceholderOf(b, true), null)
  assert.equal(linePlaceholderOf(mkBlock('待办事项', { props: { _type: CHECKBOX_TYPE } }), false), null, '有用户文本也不另挂占位')
  const explicit = cb('x')
  explicit.props = { ...(explicit.props ?? {}), _icon: 'lucide:star' }
  assert.equal(faceOf(explicit), 'lucide:star', '显式 _icon 永远赢过结构旗')
})

test('中英文都不再有待办事项占位文案；命令名与无障碍标签保留', () => {
  assert.equal('ui.checkbox.placeholder' in MSG, false)
  assert.equal('ui.checkbox.placeholder' in MSG_EN, false)
  assert.equal(MSG['menu.label.checkbox'], '待办')
  assert.equal(MSG_EN['menu.label.checkbox'], 'To-do')
  assert.equal(MSG['ui.checkbox.checkTip'], '勾选')
  assert.equal(MSG_EN['ui.checkbox.checkTip'], 'Mark done')
  assert.equal(MSG['ui.checkbox.uncheckTip'], '取消勾选')
  assert.equal(MSG_EN['ui.checkbox.uncheckTip'], 'Mark not done')
})

test('用户输入的同名文本绝不清除：待办事项 / To-do item 原样跨转换与勾选', () => {
  for (const text of ['待办事项', 'To-do item']) {
    const b = mkBlock(text)
    setBlockType(b, CHECKBOX_TYPE)
    assert.equal(plainText(b.content), text, '转成复选框不丢用户文字')
    setChecked(b, true)
    setChecked(b, false)
    assert.equal(plainText(b.content), text, '勾选/取消不碰正文')
    setBlockType(b, 'outline')
    assert.equal(plainText(b.content), text, '转回正文仍保留原字')
  }
})

test('撤销/重做：勾选一次一步，回到勾选前/后', () => {
  const b = cb('买菜')
  const store = new BlockStore([b])
  const kb = new MemoryKb(store, { now: () => 1000 })
  const before = forestFingerprint(store.blocks)
  const r = kb.tx((tx) => tx.patch(b.id, (x) => setChecked(x, true)))
  store.record(r.undo, null, 'other', 1)
  assert.equal(checkedOf(store.find(b.id)!), true)
  const after = forestFingerprint(store.blocks)
  assert.notEqual(after, before)

  store.undo('test', null)
  assert.equal(checkedOf(store.find(b.id)!), false, '撤销回到未勾选')
  assert.equal(forestFingerprint(store.blocks), before)
  store.redo('test', null)
  assert.equal(checkedOf(store.find(b.id)!), true, '重做回到已勾选')
  assert.equal(forestFingerprint(store.blocks), after)
})

test('Markdown 往返：任务列表落成复选框块，勾选态与正文一起往返', () => {
  const source = '- [ ] 买菜\n- [x] 洗碗\n  - 擦桌子'
  const parsed = parseMarkdown(source)
  assert.deepEqual(parsed.unsupported, [])
  assert.equal(parsed.blocks[0]!.kind, 'checkbox')
  assert.equal(parsed.blocks[1]!.kind, 'checkbox')
  assert.equal(parsed.blocks[1]!.checked, true)
  const forest = blocksOfParsed(parsed.blocks, { find: () => undefined })
  assert.equal(blockTypeOf(forest[0]!), CHECKBOX_TYPE)
  assert.equal(checkedOf(forest[0]!), false)
  assert.equal(plainText(forest[0]!.content), '买菜')
  assert.equal(blockTypeOf(forest[1]!), CHECKBOX_TYPE)
  assert.equal(checkedOf(forest[1]!), true)
  assert.equal(plainText(forest[1]!.content), '洗碗')
  assert.equal(plainText(forest[1]!.children[0]!.content), '擦桌子')

  const out = markdownOutlineOfRoots(forest, { find: () => undefined })
  const again = blocksOfParsed(parseMarkdown(out).blocks, { find: () => undefined })
  const project = (b: Block): unknown => ({
    type: blockTypeOf(b),
    text: plainText(b.content),
    checked: checkedOf(b),
    children: b.children.map(project),
  })
  assert.deepEqual(again.map(project), forest.map(project))
})

test('入口：斜杠创建、块菜单转换与勾选命令都在绑定表里', () => {
  const slash = BINDINGS.find(
    (b) => b.kind === 'slash' && b.command === 'core.editor/insert-block' && (b.args as { type?: string } | undefined)?.type === 'checkbox',
  )
  assert.ok(slash, '斜杠菜单应有创建复选框块的一行')
  const convert = BINDINGS.find(
    (b) => b.kind === 'menu' && b.group === 'blockKind/1' && (b.args as { type?: string } | undefined)?.type === CHECKBOX_TYPE,
  )
  assert.ok(convert, '块菜单「转为…」应有复选框块')
  const toggle = BINDINGS.find((b) => b.kind === 'menu' && b.command === 'core.block/toggle-checkbox')
  assert.ok(toggle && (toggle.when ?? '').includes('blockIsCheckbox'), '复选框块的勾选菜单行应按类型显示')
})

test('接管归并：粘到空行的复选框块带走勾选态', () => {
  const target = mkBlock('')
  const first = cb('洗碗', true)
  const props = takeoverProps(target, first)
  assert.equal(props?.[CHECKED_PROP], true)
  assert.equal(prop({ ...target, props } as Block, CHECKED_PROP), true)
  assert.equal(takeoverProps(target, mkBlock('正文'))?.[CHECKED_PROP], undefined, '首块不是复选框时不带勾选态')
})
