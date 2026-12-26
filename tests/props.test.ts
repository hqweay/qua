/**
 * **字段定义（prop-def）与属性区派生**。
 *
 * 验收口径：
 *   ③ 定义是**独立块**（住森林顶层，`role:'schema'`，`propId` ＝ 块 id），
 *      可被两个标签同时声明；删掉其中一个标签，定义仍在、另一个声明仍有效。
 *   ⑥ `fieldsOf` 只算**直接标签**：只打 `#演员` 不会冒出 `#人物` 的字段。
 *   ④ 同一 `propId` 只显示一次、来源完整；块自有字段（无标签声明）也在。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/core/index.ts'
import { hasList } from '../src/core/index.ts'
import { seedWorkspace } from '../src/core/infra/seed.ts'
import { plainText, textRuns } from '../src/core/model/runs.ts'
import {
  cleanableDeclarationMemberIds,
  cleanableValues,
  declareField,
  declareOwnProp,
  declaredFieldIds,
  declaredFields,
  choicesOf,
  DEFAULT_PROP,
  EXCLUSIVE_TO_PROP,
  FIELD_HIDDEN_PROP,
  hiddenFieldIds,
  isFieldHidden,
  moveDeclaredField,
  setFieldHidden,
  canTagUseDef,
  exclusiveTagOf,
  isExclusiveDef,
  ensureTag,
  fieldIdsOf,
  fieldRows,
  fieldTableOf,
  gutterFieldsFor,
  gutterFieldsOf,
  hasTag,
  hasValue,
  isPropDef,
  mkBlock,
  mkPropDef,
  ownPropIds,
  mkTagBlock,
  readField,
  setChoices,
  TASK_STATUS_ABANDONED_ID,
  TASK_STATUS_DONE_ID,
  TASK_STATUS_DOING_ID,
  TASK_STATUS_PROP_ID,
  TASK_STATUS_TODO_ID,
  hasAnyFieldOf,
  undeclareField,
  UI_POSITION_PROP,
  uiPositionOf,
} from '../src/core/index.ts'

/** 给块打上这些标签（归属在块上：`props._tags`，顺序＝打的先后） */
const tag = (block: Block, ...tagIds: string[]): Block => {
  block.props = { ...(block.props ?? {}), _tags: [...((block.props?._tags as string[] | undefined) ?? []), ...tagIds] }
  return block
}

test('③ 定义是独立块：森林顶层、`_kind` 是身份、正文＝label、propId＝块 id', () => {
  const def = mkPropDef('评分', 'number')
  const forest: Block[] = [def]
  assert.equal(forest[0], def, '直接住森林顶层 —— 不是任何标签的子块')
  assert.ok(isPropDef(def))
  assert.equal(plainText(def.content), '评分')
  assert.equal(def.props?._kind, 'number')
  assert.equal(def.children.length, 0)
  assert.ok(def.id.length > 0, 'propId 就是它自己的 id')
})

test('③ 定义可被两个标签同时声明；删其一，定义仍在、另一声明仍有效', () => {
  const def = mkPropDef('评分', 'number')
  const book = mkTagBlock('书')
  const film = mkTagBlock('电影')
  const forest: Block[] = [def, book, film]

  assert.equal(declareField(book, def.id), true)
  assert.equal(declareField(film, def.id), true)
  assert.deepEqual(declaredFieldIds(book), [def.id])
  assert.deepEqual(declaredFieldIds(film), [def.id])
  assert.equal(declareField(book, def.id), false, '幂等：同一标签不重复声明')

  // 删掉 #书（整个标签块）
  forest.splice(forest.indexOf(book), 1)
  assert.equal(forest.includes(def), true, '定义不随使用者消失')
  assert.deepEqual(declaredFields(film, forest).map((d) => d.id), [def.id], '#电影 的声明仍有效')
})

test('只有**标签**能声明字段；普通块与页都不行（页的声明没有消费方）', () => {
  const def = mkPropDef('评分')
  const plain: Block = { id: 'p', content: textRuns('普通块'), children: [] }
  assert.equal(declareField(plain, def.id), false, '普通块没有成员，声明没有获得方')
  // ⚠️ 页曾能声明，但那一格**没有消费方**（子块不会因此获得那些字段）⇒ v29 起拒写
  const page: Block = { id: 'pg', content: textRuns('页'), children: [], props: { _aliases: ['页'], _lists: ['page'] } }
  assert.equal(declareField(page, def.id), false, '页不能声明：写了也永远不会生效')
  const tag = mkTagBlock('任务')
  assert.equal(declareField(tag, def.id), true, '标签的成员会继承它，这条声明有获得方')
})

test('声明给成员与块自有是两个槽：声明不长自己的行，自己的值不写声明', () => {
  const def = mkPropDef('状态')
  const task = mkTagBlock('任务')
  declareField(task, def.id)
  const forest = [def, task]

  assert.deepEqual(fieldRows(task, forest), [], '声明是给成员的，标签自己不会凭空长出一行')
  assert.deepEqual(declaredFieldIds(task), [def.id])

  assert.equal(declareOwnProp(task, def.id), true, '标签自己也可以有这条属性的值槽')
  assert.deepEqual(ownPropIds(task), [def.id])
  assert.deepEqual(fieldRows(task, forest).map((r) => r.propId), [def.id], '给自己加完才出现这一行')
  assert.deepEqual(declaredFieldIds(task), [def.id], '给自己加值不该动声明清单')
})

test('④ 同一 propId 被两标签声明 ⇒ 只出现一行、来源完整', () => {
  const def = mkPropDef('评分', 'number')
  const book = mkTagBlock('书')
  const film = mkTagBlock('电影')
  declareField(book, def.id)
  declareField(film, def.id)
  const target: Block = tag({ id: 'b', text: '西游记', children: [], props: { [def.id]: 9 } }, book.id, film.id)
  const forest: Block[] = [def, book, film, target]

  const rows = fieldRows(target, forest)
  const scored = rows.filter((r) => r.propId === def.id)
  assert.equal(scored.length, 1, '同一个字段只显示一次')
  assert.deepEqual(scored[0]!.sources.map((s) => plainText(s.content)), ['书', '电影'], '来源按正文里标签的先后')
  assert.equal(scored[0]!.value, 9)
  assert.equal(scored[0]!.filled, true)
})

test('④ 块自有属性是正常来源：没有标签声明时标「本块自有」（sources 为空）', () => {
  const def = mkPropDef('状态')
  const target: Block = { id: 'b', text: '一块', children: [], props: { [def.id]: '已完成' } }
  const forest: Block[] = [def, target]
  const rows = fieldRows(target, forest)
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0]!.sources, [])
  assert.equal(rows[0]!.label, '状态')
  assert.equal(rows[0]!.value, '已完成')
})

test('声明了但没填 ⇒ 行还在（「待填」），filled=false', () => {
  const def = mkPropDef('评分')
  const task = mkTagBlock('任务')
  declareField(task, def.id)
  const target: Block = tag({ id: 'b', text: '一块', children: [] }, task.id)
  const rows = fieldRows(target, [def, task, target])
  assert.equal(rows.length, 1)
  assert.equal(rows[0]!.filled, false)
  assert.equal(hasValue(target, def.id), false)
})

test('⑥ fieldsOf 只算直接标签：只打 #演员 不含 #人物 的字段', () => {
  const name = mkPropDef('姓名')
  const people = mkTagBlock('人物')
  const actor = mkTagBlock('演员') // 包含关系（_parentTags）在 tag-tree 里；这里只证明「字段不跟祖先走」
  declareField(people, name.id)
  const target: Block = tag({ id: 'b', text: '某人', children: [] }, actor.id)
  const forest: Block[] = [name, people, actor, target]
  assert.deepEqual(fieldIdsOf(target, forest), [], '#演员 没声明字段 ⇒ 属性区没有它')
})

test('移除声明清理：只算成员块上有槽 ∩ 剩余标签都不声明 ∩ 非成员自有槽', () => {
  const shared = mkPropDef('评分')
  const onlyBook = mkPropDef('页数')
  const book = mkTagBlock('书')
  const film = mkTagBlock('电影')
  declareField(book, shared.id)
  declareField(book, onlyBook.id)
  declareField(film, shared.id)
  const plain = tag({ id: 'm1', text: '带上值', children: [], props: { [onlyBook.id]: 300 } }, book.id)
  const sharedMember = tag({ id: 'm2', text: '共享字段', children: [], props: { [shared.id]: 9 } }, book.id, film.id)
  const own = tag(
    { id: 'm3', text: '自有槽', children: [], props: { [onlyBook.id]: 5, _ownProps: [onlyBook.id] } },
    book.id,
  )
  const emptyStored = tag({ id: 'm4', text: '空串槽', children: [], props: { [onlyBook.id]: '' } }, book.id)
  const stranger = tag({ id: 'm5', text: '非成员', children: [], props: { [onlyBook.id]: 7 } }, film.id)
  const forest: Block[] = [shared, onlyBook, book, film, plain, sharedMember, own, emptyStored, stranger]
  assert.deepEqual(
    cleanableDeclarationMemberIds(book, onlyBook.id, forest),
    [plain.id, emptyStored.id],
    '共享字段仍被别的标签声明、自有槽与空串槽按各自判据收口',
  )
  assert.deepEqual(cleanableDeclarationMemberIds(book, shared.id, forest), [], '剩余标签仍声明 ⇒ 不清')
})

test('摘标签清理：只算「有值 ∩ 被摘标签声明 ∩ 剩余标签都不声明 ∩ 非本块自有」', () => {
  const shared = mkPropDef('评分')
  const onlyBook = mkPropDef('页数')
  const book = mkTagBlock('书')
  const film = mkTagBlock('电影')
  declareField(book, shared.id)
  declareField(book, onlyBook.id)
  declareField(film, shared.id)
  const target: Block = tag(
    {
      id: 'b',
      text: '一块',
      children: [],
      props: { [shared.id]: 9, [onlyBook.id]: 300 },
    },
    book.id,
    film.id,
  )
  const forest: Block[] = [shared, onlyBook, book, film, target]
  assert.deepEqual(cleanableValues(target, book, forest), [onlyBook.id], '评分还被 #电影 声明 ⇒ 不清')

  declareOwnProp(target, onlyBook.id)
  assert.deepEqual(cleanableValues(target, book, forest), [], '用户自己加的那条字段不随标签清')
})

test('解除声明只动这一条，值留在块上（值留存）', () => {
  const def = mkPropDef('评分')
  const book = mkTagBlock('书')
  declareField(book, def.id)
  const target: Block = { id: 'b', text: '一块', children: [], props: { [def.id]: 5 } }
  const forest: Block[] = [def, book, target]
  assert.equal(undeclareField(book, def.id), true)
  assert.equal(target.props![def.id], 5)
  assert.deepEqual(fieldRows(target, forest).map((r) => r.propId), [def.id], '值落到「本块自有」')
})

test('悬空声明：定义进回收站后读路径跳过（不画「未知属性」），恢复定义自动接回', () => {
  const def = mkPropDef('评分', 'number', {}, 'def-score')
  const book = mkTagBlock('书')
  declareField(book, def.id)
  const target = tag({ id: 'b', text: '一块', children: [], props: { [def.id]: 5 } }, book.id)
  const forest: Block[] = [def, book, target]

  assert.deepEqual(fieldRows(target, forest).map((r) => r.propId), [def.id], '定义在 ⇒ 声明行在')
  def.props = { ...(def.props ?? {}), _deletedAt: 1 }
  assert.deepEqual(fieldRows(target, forest), [], '定义进回收站 ⇒ 悬空声明休眠，值也不冒充本块自有')
  delete def.props!._deletedAt
  assert.deepEqual(fieldRows(target, forest).map((r) => r.propId), [def.id], '恢复定义 ⇒ 声明行接回')
  assert.equal(fieldRows(target, forest)[0]!.value, 5, '值一直留在块上')

  // 清理掉声明才算真的退场：值落回本块自有（可见、可删），不再是摘不掉的声明行
  def.props = { ...(def.props ?? {}), _deletedAt: 1 }
  undeclareField(book, def.id)
  const own = fieldRows(target, forest)
  assert.deepEqual(own.map((r) => r.propId), [def.id], '解除悬空声明后值落回自有')
  assert.deepEqual(own[0]!.sources, [], '来源不再是标签声明')
  assert.equal(own[0]!.def, undefined, '定义仍缺 ⇒ 按未知属性兜底，但有删除键')
})

test('ensureTag 返回的块可以立刻声明字段（标签是普通块）', () => {
  const forest: Block[] = []
  const { block } = ensureTag(forest, '任务')
  const def = mkPropDef('状态')
  forest.push(def)
  assert.ok(block)
  assert.equal(declareField(block!, def.id), true)
})

test('④ 顺序只影响呈现：字段集合与标签先后无关；行序按正文里标签出现顺序', () => {
  const a1 = mkPropDef('甲一')
  const a2 = mkPropDef('甲二')
  const b1 = mkPropDef('乙一')
  const A = mkTagBlock('A')
  const B = mkTagBlock('B')
  declareField(A, a1.id)
  declareField(A, a2.id)
  declareField(B, b1.id)
  const abBlock: Block = tag({ id: 'b', text: '一块', children: [] }, A.id, B.id)
  const baBlock: Block = tag({ id: 'b', text: '一块', children: [] }, B.id, A.id)
  const forest = [a1, a2, b1, A, B]
  const ab = fieldRows(abBlock, [...forest, abBlock]).map((r) => r.label)
  const ba = fieldRows(baBlock, [...forest, baBlock]).map((r) => r.label)
  assert.deepEqual(ab, ['甲一', '甲二', '乙一'])
  assert.deepEqual(ba, ['乙一', '甲一', '甲二'])
  assert.deepEqual([...ab].sort(), [...ba].sort(), '集合相同：顺序只影响行序')
})

test('_uiPosition：缺省是 panel；只有声明 block-left 的定义归 gutter', () => {
  const task = mkPropDef('任务状态', 'checkbox', { [UI_POSITION_PROP]: 'block-left' })
  const score = mkPropDef('评分', 'number')
  assert.equal(uiPositionOf(task), 'block-left')
  assert.equal(uiPositionOf(score), 'panel', '没写就是 panel')
  assert.equal(uiPositionOf(undefined), 'panel', '定义缺失也不得让面板整段消失')
})

test('gutterFieldsOf：收「定义归 gutter」的那些，**有没有值都收**', () => {
  const task = mkPropDef('任务状态', 'checkbox', { [UI_POSITION_PROP]: 'block-left' })
  const score = mkPropDef('评分', 'number')
  const host: Block = { id: 'b', text: '一块', children: [], props: { [task.id]: true, [score.id]: 9 } }
  const forest = [task, score, host]
  const rows = gutterFieldsOf(host, forest)
  assert.deepEqual(rows.map((r) => r.propId), [task.id], '评分在面板里，不归 gutter')
  assert.equal(rows[0]!.value, true)
  assert.equal(rows[0]!.filled, true)
  assert.equal(rows[0]!.def, task)

  // 打了标签但**还没填值** ⇒ 入口照样在（这才是 gutter 存在的意义）
  //
  // ⚠️ 必须是「打了标签」而不是「任何块」：字段来自「声明 ∪ 自有」，
  //    一个既没有标签、也没有属性值的块本来就没有任何字段。若这里断言
  //    「任意空块也显示该字段」，等于说「所有块都显示所有字段」—— 那是另一套设计。
  const taskTag = mkTagBlock('任务')
  declareField(taskTag, task.id)
  const empty: Block = tag({ id: 'c', text: '空', children: [] }, taskTag.id)
  const emptyRows = gutterFieldsOf(empty, [task, score, taskTag, empty])
  assert.deepEqual(emptyRows.map((r) => r.propId), [task.id], '声明来的字段没有值，入口照样在')
  assert.equal(emptyRows[0]!.filled, false)
  assert.equal(emptyRows[0]!.value, undefined)
})

test('种子库自带核心词汇：任务状态定义（顶层、归 gutter、select ＋ 缺省）＋ #任务 声明它', () => {
  const ws = seedWorkspace()
  const def = ws.blocks.find((b) => b.id === TASK_STATUS_PROP_ID)
  assert.ok(def, '定义块应在森林顶层（不在任何页的子树里）')
  assert.equal(plainText(def!.content), '任务状态')
  assert.equal(def!.props?._kind, 'select')
  assert.equal(uiPositionOf(def), 'block-left')
  // 选项＝定义块上的记录（不进森林），id 是核心词汇（代码按 id 认「完成」，不按显示名）
  assert.deepEqual(
    choicesOf(def!).map((c) => c.id),
    [TASK_STATUS_TODO_ID, TASK_STATUS_DOING_ID, TASK_STATUS_DONE_ID, TASK_STATUS_ABANDONED_ID],
  )
  assert.equal(def!.children.length, 0, '选项不是块：定义块没有子块')
  assert.equal(def!.props?._default, TASK_STATUS_TODO_ID, '缺省读出「待办」：刚挂上的任务不用先点一格')
  // 任务状态是普通 select：没有用途、没有勾选框映射。
  assert.equal('_use' in (def!.props ?? {}), false, '不是 closure 用途')
  assert.equal('_check' in (def!.props ?? {}), false, '没有勾选框映射')
  const done = choicesOf(def!).find((c) => c.id === TASK_STATUS_DONE_ID)
  assert.equal(done?.icon, 'lucide:circle-check', '每个值有自己的图标（非方框，读作状态）')

  const task = ws.blocks.find((b) => hasList(b, 'tag') && plainText(b.content) === '任务')
  assert.ok(task, '标签块应在森林顶层')
  assert.deepEqual(declaredFieldIds(task!), [TASK_STATUS_PROP_ID])

  // 样本块必须**真的打上 #任务**（边）并写了值，否则 gutter 上什么都看不到：
  // 「有标签」与「有值」是两件事，缺一个就只剩一个看不见的开关。
  // 第五个是「写作示范」的多标签样本行：显式完成态，避免被缺省读成待办、污染该页的待办查询。
  const hosts = ws.blocks.flatMap(function flat(b) {
    return [b, ...b.children.flatMap(flat)]
  })
  const withValue = hosts.filter((b) => b.props?.[TASK_STATUS_PROP_ID] !== undefined)
  assert.equal(withValue.length, 5, '假数据里应有 5 个带任务状态的块')
  for (const b of withValue) {
    assert.equal(hasTag(b, task!.id), true, `样本块应带 #任务 归属：${plainText(b.content)}`)
  }
  assert.equal(withValue.filter((b) => b.props?.[TASK_STATUS_PROP_ID] === TASK_STATUS_DONE_ID).length, 3, '完成三条（两页各一条 + 多标签样本行）')
})

test('hasAnyFieldOf：标签声明/自有槽才算有 body；标签自己的声明不算它自己的字段', () => {
  const def = mkPropDef('评分', 'number')
  const tagBlock = mkTagBlock('书')
  declareField(tagBlock, def.id)
  const tagged = tag(mkBlock('成员'), tagBlock.id)
  const own = mkBlock('自有')
  declareOwnProp(own, def.id)
  const plain = mkBlock('普通')
  const forest = [def, tagBlock, tagged, own, plain]
  const find = (id: string) => forest.find((b) => b.id === id)
  assert.equal(hasAnyFieldOf(tagged, find), true, '标签声明给成员 ⇒ 有字段（哪怕没填）')
  assert.equal(hasAnyFieldOf(own, find), true, '自有槽也算')
  assert.equal(hasAnyFieldOf(plain, find), false, '没有声明/槽 ⇒ 没有 body')
  assert.equal(hasAnyFieldOf(tagBlock, find), false, '标签自己的 _fieldDefs 是给成员的，不是它自己的字段')
})

test('gutter 派生：select 带当前选项的图标与完成档；未填退回定义图标', () => {
  const def = mkPropDef(
    '优先级',
    'select',
    { [UI_POSITION_PROP]: 'block-left', _icon: 'lucide:flag' },
    'p-prio',
  )
  setChoices(def, [
    { id: 'p-hi', label: '高', icon: 'lucide:arrow-up' },
    { id: 'p-lo', label: '低', icon: 'lucide:arrow-down' },
  ])
  const host: Block = { id: 'h', text: '', children: [], props: { 'p-prio': 'p-hi' } }
  const f = gutterFieldsOf(host, [def, host])[0]!
  assert.equal(f.icon, 'lucide:arrow-up', '选项自己的图标优先')
  assert.equal(f.choice?.id, 'p-hi', '当前值指向的选项跟着派生出来')

  const empty: Block = { id: 'e', text: '', children: [], props: { _ownProps: ['p-prio'] } }
  const e = gutterFieldsOf(empty, [def, empty])[0]!
  assert.equal(e.filled, false)
  assert.equal(e.icon, 'lucide:flag', '未填 ⇒ 定义块的图标，入口不因没有值而消失')
})

test('多值 select：值读成数组、名字按兄弟序', () => {
  const def = mkPropDef('标签集', 'select', { _cardinality: 'many' }, 'p-multi')
  setChoices(def, [
    { id: 'c1', label: '甲' },
    { id: 'c2', label: '乙' },
    { id: 'c3', label: '丙' },
  ])
  const host: Block = {
    id: 'h',
    content: textRuns('带多值'),
    children: [],
    created: 1,
    modified: 1,
    props: { 'p-multi': ['c3', 'c1'] },
  }
  const rows = fieldRows(host, [def, host])
  const row = rows.find((r) => r.propId === 'p-multi')!
  assert.equal(row.cardinality, 'many')
  assert.deepEqual(row.currentChoiceLabels, ['甲', '丙'], '顺序＝选项序，不是勾选序')
  assert.deepEqual(row.currentChoices?.map((c) => c.id), ['c1', 'c3'])
})

test('标签声明的字段：成员自动拿到这一栏，读侧缺省「待办」', () => {
  /**
   * `#任务` 用 `declareField` 把「任务状态」给到成员，块上一个字节都没写。
   * 渲染看的是「有没有这一栏」，值按定义缺省读出「待办」。
   */
  const def = mkPropDef(
    '任务状态',
    'select',
    {
      [UI_POSITION_PROP]: 'block-left',
      [DEFAULT_PROP]: TASK_STATUS_TODO_ID,
    },
    TASK_STATUS_PROP_ID,
  )
  setChoices(def, [
    { id: TASK_STATUS_TODO_ID, label: '待办' },
    { id: TASK_STATUS_DONE_ID, label: '完成' },
  ])
  const tagBlock = mkTagBlock('任务')
  declareField(tagBlock, TASK_STATUS_PROP_ID)
  const host = tag(mkBlock('打上 #任务、一次没点过'), tagBlock.id)
  const forest = [def, tagBlock, host]

  const mark = gutterFieldsFor([host], forest).get(host.id)?.find((f) => f.propId === TASK_STATUS_PROP_ID)
  assert.ok(mark, '成员自动获得这一栏')
  assert.equal(mark!.filled, false, '一次没点过 ⇒ 未填')
  assert.equal(readField(host, TASK_STATUS_PROP_ID, fieldTableOf(forest)).value, TASK_STATUS_TODO_ID)
})

test('readField 的 `_default`：只对写了自己的缺省的定义生效；声明未填读缺省，别家未填仍是未填', () => {
  const withDefault = mkPropDef('状态', 'select', { [DEFAULT_PROP]: 'choice-x' }, 'p-with')
  const noDefault = mkPropDef('优先级', 'select', {}, 'p-no')
  const tagBlock = mkTagBlock('组')
  declareField(tagBlock, 'p-with')
  declareField(tagBlock, 'p-no')
  const member = tag(mkBlock('两个声明都拿到、一个值都没写'), tagBlock.id)
  const fields = fieldTableOf([withDefault, noDefault, tagBlock, member])

  const withRead = readField(member, 'p-with', fields)
  assert.equal(withRead.declared, true)
  assert.equal(withRead.value, 'choice-x', '声明了、没填 ⇒ 读缺省（查询／分组同一答案）')
  const noRead = readField(member, 'p-no', fields)
  assert.equal(noRead.declared, true)
  assert.equal(noRead.value, undefined, '没有 `_default` 的定义：未填仍是未填（看板落「未设置」列）')
})

test('批量 gutter 与逐行算**逐块等价**：批级只扫一次库，结果不许和单块路径分叉', () => {
  const ws = seedWorkspace()
  const hosts = ws.blocks.flatMap(function flat(b) {
    return [b, ...b.children.flatMap(flat)]
  })
  const batch = gutterFieldsFor(hosts, ws.blocks)
  for (const b of hosts) {
    assert.deepEqual(
      batch.get(b.id) ?? [],
      gutterFieldsOf(b, ws.blocks),
      `批量与逐行对不上：${plainText(b.content)}`,
    )
  }
  // 没有 gutter 字段的块**不出现在 map 里**（空数组与缺席同义）
  const none = hosts.find((b) => gutterFieldsOf(b, ws.blocks).length === 0)
  assert.ok(none, '种子库里应有不带 gutter 字段的块')
  assert.equal(batch.has(none!.id), false)
})

test('批量 gutter 的**行序与去重**与逐行一致：两个标签声明同一字段、自有字段排在后', () => {
  const shown = mkPropDef('开关', 'checkbox', { [UI_POSITION_PROP]: 'block-left' })
  const other = mkPropDef('评分', 'number')
  const a = mkTagBlock('甲')
  const z = mkTagBlock('乙')
  declareField(a, other.id)
  declareField(a, shown.id)
  declareField(z, shown.id)
  const target: Block = tag({ id: 't', text: '块', children: [], props: { [shown.id]: true } }, a.id, z.id, a.id)
  const forest = [shown, other, a, z, target]

  const batch = gutterFieldsFor([target], forest).get('t') ?? []
  assert.deepEqual(batch, gutterFieldsOf(target, forest))
  assert.deepEqual(batch.map((f) => f.propId), [shown.id], '只有归 gutter 的那个字段；同一字段只一行')
})

test('字段只跟**归属**走：正文里那枚行内 `#名` 不给宿主长出字段', () => {
  const forest: Block[] = []
  const tagBlock = ensureTag(forest, '咖啡').block!
  const price = mkPropDef('价格')
  forest.push(price)
  declareField(tagBlock, price.id)

  // 宿主：正文里有一枚行内提及（`flavor:'tag'`），但 `props._tags` 为空
  const inlineOnly = mkBlock('喝了一杯 ')
  inlineOnly.content = [
    ...textRuns('喝了一杯 '),
    { id: 'r1', t: 'ref', to: tagBlock.id, label: '咖啡', flavor: 'tag' },
  ]
  forest.push(inlineOnly)

  // 对照：同一段正文，另外写了块级归属
  const withChip = mkBlock('一杯 ')
  withChip.content = [
    ...textRuns('一杯 '),
    { id: 'r2', t: 'ref', to: tagBlock.id, label: '咖啡', flavor: 'tag' },
  ]
  withChip.props = { _tags: [tagBlock.id] }
  forest.push(withChip)

  // 提及不是归属：它不产生成员资格，也就不该凭空长出一排待填字段
  assert.deepEqual(fieldRows(inlineOnly, forest), [], '行内提及 ⇒ 一行字段都不该出现')
  assert.equal(fieldRows(withChip, forest).length, 1, '块级归属才带来标签声明的字段')
})

test('专属定义（`_exclusiveTo`）是定义准入，不是行的第二份适用性', () => {
  const book = mkTagBlock('书')
  const film = mkTagBlock('电影')
  const def = mkPropDef('评分', 'number', { [EXCLUSIVE_TO_PROP]: book.id })
  const forest = [book, film, def]

  assert.equal(exclusiveTagOf(def), book.id)
  assert.equal(isExclusiveDef(def), true)
  assert.equal(canTagUseDef(def, book.id), true)
  assert.equal(canTagUseDef(def, film.id), false)
  assert.equal(canTagUseDef(mkPropDef('全局'), film.id), true, '缺省＝全局，任何标签可用')

  declareField(book, def.id)
  const bookBlock = tag(mkBlock('书里的块'), book.id)
  const filmBlock = tag(mkBlock('电影里的块'), film.id)
  forest.push(bookBlock, filmBlock)
  assert.deepEqual(fieldRows(bookBlock, forest).map((r) => r.propId), [def.id])
  assert.deepEqual(fieldRows(filmBlock, forest), [], '没声明就没有这一行')

  // 数据异常（别的标签声明了专属定义）不静默改适用性：fieldRows 仍只看声明。
  declareField(film, def.id)
  assert.deepEqual(fieldRows(filmBlock, forest).map((r) => r.propId), [def.id], 'fieldRows 不读 _exclusiveTo')
})

/* ------------------------------------------------------------ 声明顺序与显示过滤 */

test('重排声明：移到 beforeId 之前；空串＝末尾；同位置/未知目标是 no-op', () => {
  const a = mkPropDef('A', 'text', {}, 'def-a')
  const b = mkPropDef('B', 'text', {}, 'def-b')
  const c = mkPropDef('C', 'text', {}, 'def-c')
  const t = mkTagBlock('任务')
  declareField(t, a.id)
  declareField(t, b.id)
  declareField(t, c.id)
  assert.deepEqual(declaredFieldIds(t), [a.id, b.id, c.id])

  assert.equal(moveDeclaredField(t, c.id, a.id), true)
  assert.deepEqual(declaredFieldIds(t), [c.id, a.id, b.id], '落到目标之前，不是之后')
  assert.equal(moveDeclaredField(t, c.id, ''), true)
  assert.deepEqual(declaredFieldIds(t), [a.id, b.id, c.id], '空串＝末尾')
  assert.equal(moveDeclaredField(t, b.id, c.id), false, '本来就在目标之前 ⇒ 不改')
  assert.equal(moveDeclaredField(t, a.id, a.id), false, '移到自身 ⇒ 不改')
  assert.equal(moveDeclaredField(t, a.id, 'missing'), false, '目标不在同一清单 ⇒ 不改')
  assert.equal(moveDeclaredField(t, 'missing', a.id), false, '未声明的字段 ⇒ 不改')
})

test('显示过滤：声明子集、幂等、空集合摘键；只认已声明字段', () => {
  const a = mkPropDef('A', 'text', {}, 'def-a')
  const b = mkPropDef('B', 'text', {}, 'def-b')
  const t = mkTagBlock('任务')
  declareField(t, a.id)
  declareField(t, b.id)

  assert.equal(isFieldHidden(t, a.id), false)
  assert.equal(setFieldHidden(t, a.id, true), true)
  assert.deepEqual(hiddenFieldIds(t), [a.id])
  assert.equal(t.props?.[FIELD_HIDDEN_PROP] instanceof Array, true)
  assert.equal(isFieldHidden(t, a.id), true)
  assert.equal(isFieldHidden(t, b.id), false)
  assert.equal(setFieldHidden(t, a.id, true), false, '同状态再写不是改动')
  assert.equal(setFieldHidden(t, a.id, false), true)
  assert.equal(t.props?.[FIELD_HIDDEN_PROP], undefined, '空集合摘键，不留空壳')
  assert.equal(setFieldHidden(t, 'missing', true), false, '未声明字段不可写')
})

test('声明与隐藏同一份生命周期：解除声明裁掉隐藏；重新声明从可见开始', () => {
  const a = mkPropDef('A', 'text', {}, 'def-a')
  const b = mkPropDef('B', 'text', {}, 'def-b')
  const t = mkTagBlock('任务')
  declareField(t, a.id)
  declareField(t, b.id)
  assert.equal(setFieldHidden(t, a.id, true), true)
  assert.equal(setFieldHidden(t, b.id, true), true)

  assert.equal(undeclareField(t, a.id), true)
  assert.deepEqual(hiddenFieldIds(t), [b.id], '只裁掉被解除的那一条')
  assert.equal(undeclareField(t, b.id), true)
  assert.equal(t.props?.[FIELD_HIDDEN_PROP], undefined, '最后一条声明没了，隐藏键也不留')

  assert.equal(declareField(t, a.id), true)
  assert.equal(isFieldHidden(t, a.id), false, '重新声明从可见开始，不复活旧状态')
})
