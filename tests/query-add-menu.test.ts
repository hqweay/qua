/**
 * **添加条件菜单的两层模型**：值层封顶 ＋ 六个一级维度 ＋ 真有下一选才开二级；
 * 搜索把子项拉平（同一枚标签在现成值与二级里同 id，只留一条）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ASSET_KINDS } from '../src/core/infra/assets.ts'
import { IDENTITY_ROLES, ROLE_KINDS, treeNodeOfRow, type TreeRow } from '../src/core/index.ts'
import { t } from '../src/core/infra/msg.ts'
import { dirHitOptions } from '../src/ui/chrome/dir-pick.ts'
import {
  ADD_GROUP,
  READY_PER_FAMILY,
  addMenuModel,
  type FieldOption,
  type TagOption,
  type TreeSuggestion,
} from '../src/ui/query/add-menu.ts'

const sug = (id: string, label: string, row: TreeRow, count: number, extra: Partial<TreeSuggestion> = {}): TreeSuggestion => ({
  id,
  label,
  group: 'dir/0-tags',
  hint: t('ui.query.count', { count }),
  count,
  row,
  ...extra,
})

const TYPE_CHOICES = (id: string): readonly { id: string; label: string }[] =>
  id === '_type'
    ? [
        ...IDENTITY_ROLES.map((r) => ({ id: r, label: r })),
        { id: 'outline', label: t('ui.query.type.outline') },
        { id: 'divider', label: t('ui.query.type.divider') },
      ]
    : []

const field = (id: string, label: string, extra: Partial<FieldOption> = {}): FieldOption => ({ id, label, ...extra })

test('一级六个维度：顺序固定、每个都带下一选、没有直接去向', () => {
  const m = addMenuModel({ ready: [], fields: [field('_date', '日记日期')], choices: TYPE_CHOICES })
  const axes = m.options.filter((o) => o.group === ADD_GROUP.axes)
  assert.deepEqual(
    axes.map((o) => o.id),
    ['axis:content', 'axis:tag', 'axis:prop', 'axis:relation', 'axis:time', 'axis:identity'],
  )
  assert.deepEqual(
    axes.map((o) => o.label),
    [
      t('ui.query.axis.content'),
      t('ui.query.axis.tag'),
      t('ui.query.axis.prop'),
      t('ui.query.axis.relation'),
      t('ui.query.axis.time'),
      t('ui.query.axis.identity'),
    ],
  )
  assert.ok(axes.every((o) => (o.children?.length ?? 0) > 0), '六维都要有下一选，不然不该占一级一行')
  assert.ok(axes.every((o) => !m.actions.has(o.id)), '一级维度只是门，选中是开子层，不落行')
  // 一个属性都没有（字段名单为空）⇒ 属性维度没有下一选，不摆空壳行
  const bare = addMenuModel({ ready: [], fields: [], choices: TYPE_CHOICES })
  assert.ok(!bare.options.some((o) => o.id === 'axis:prop'))
})

test('值层：每族封顶、只收有计数的；族序＝标签、属性值、引用、页', () => {
  const ready = [
    sug('dir/0-tags:t1', '设计', { kind: 'tag', value: 't1' }, 5),
    sug('dir/0-tags:t2', '项目', { kind: 'tag', value: 't2' }, 4),
    sug('dir/0-tags:t3', '读书', { kind: 'tag', value: 't3' }, 3),
    sug('dir/0-tags:t0', '零条', { kind: 'tag', value: 't0' }, 0),
    sug('dir/0-values:p1:c1', '状态 进行中', { kind: 'prop', field: 'p1', op: 'eq', value: 'c1' }, 4),
    sug('dir/0-values:p1:c2', '状态 完成', { kind: 'prop', field: 'p1', op: 'eq', value: 'c2' }, 3),
    sug('dir/0-refs:r1', '计划', { kind: 'ref', target: 'r1' }, 2),
    sug('page:q1', '页一', { kind: 'is', target: 'q1' }, 1, { dir: 'up' }),
    sug('page:q2', '页二', { kind: 'is', target: 'q2' }, 1, { dir: 'up' }),
  ]
  const m = addMenuModel({ ready, fields: [], choices: TYPE_CHOICES })
  const top = m.options.filter((o) => o.group === ADD_GROUP.ready).map((o) => o.id)
  assert.deepEqual(top, [
    'dir/0-tags:t1',
    'dir/0-tags:t2',
    'dir/0-values:p1:c1',
    'dir/0-values:p1:c2',
    'dir/0-refs:r1',
    'page:q1',
    'page:q2',
  ])
  assert.equal(READY_PER_FAMILY, 2)
  assert.deepEqual(m.actions.get('page:q1'), {
    row: { kind: 'is', target: 'q1' },
    dir: 'up',
  })
  // 没计数的建议不进值层（空结果的旧回落不再冒充「现成的」）；字段为空时属性维度也不占位
  const bare = [{ ...sug('dir/0-tags:tx', '裸标签', { kind: 'tag', value: 'tx' }, 1), count: undefined, hint: undefined }]
  const bareModel = addMenuModel({ ready: bare, fields: [], choices: TYPE_CHOICES })
  assert.ok(!bareModel.options.some((o) => o.group === ADD_GROUP.ready), '无计数不进值层')
  assert.equal(bareModel.options.length, 5, '五个有下一选的维度，属性没有字段不占位')
})

test('标签二级：现成排前带条数，全库补齐，任意标签压轴，id 与现成值同形', () => {
  const ready = [sug('dir/0-tags:t1', '设计', { kind: 'tag', value: 't1' }, 5)]
  const allTags: TagOption[] = [
    { id: 't2', label: '项目', names: ['设计项目'] },
    { id: 't1', label: '设计' },
  ]
  const m = addMenuModel({ ready, fields: [], allTags, choices: TYPE_CHOICES })
  const kids = m.options.find((o) => o.id === 'axis:tag')!.children!
  assert.deepEqual(kids.map((k) => k.id), ['dir/0-tags:t1', 'dir/0-tags:t2', 'axis:tag:any'])
  assert.equal(kids[0].hint, t('ui.query.count', { count: 5 }))
  assert.equal(kids[1].hint, undefined, '当前结果里没有的标签不标 0 条')
  assert.deepEqual(kids[1].names, ['设计项目'], '标签别名要能搜')
  assert.deepEqual(m.actions.get('dir/0-tags:t2'), { row: { kind: 'tag', value: 't2' } })
  assert.deepEqual(m.actions.get('axis:tag:any'), { row: { kind: 'tag', value: '' } })
  assert.equal(m.actions.get('axis:tag:any')!.row.kind, 'tag')
})

test('输入标签名或别名时追加页面笔记快捷项，歧义不猜且普通标签默认顺序不变', () => {
  const allTags: TagOption[] = [
    { id: 'anime', label: '番剧', names: ['娱乐/追番', '共用别名'] },
    { id: 'anime', label: '番剧旧名', names: ['共用别名'] },
    { id: 'other', label: '另一个', names: ['重名'] },
    { id: 'other2', label: '重名' },
    { id: 'hash', label: '#番剧' },
  ]
  const m = addMenuModel({ ready: [], fields: [], allTags, choices: TYPE_CHOICES })
  const ordinary = m.options.find((o) => o.id === 'axis:tag')!.children!
  assert.equal(ordinary[0].id, 'dir/0-tags:anime', '常规标签选项仍在原位置')
  const quick = m.compose(' 娱乐 / 追番 ')
  assert.deepEqual(quick.map((o) => o.id), ['text', 'notes:anime'])
  assert.equal(quick[0].label, t('ui.query.tree.addText', { q: ' 娱乐 / 追番 ' }))
  assert.equal(quick[0].icon, 'lucide:type')
  assert.equal(quick[1].label, t('ui.query.path.quickNotes', { tag: '番剧' }))
  assert.deepEqual(m.actions.get('notes:anime'), {
    row: { kind: 'ref', target: 'anime', path: 'pageDescendants' },
  })
  assert.deepEqual(m.compose('重名').map((o) => o.id), ['text'], '多个标签精确重名时不猜')
  assert.deepEqual(m.compose('共用别名').map((o) => o.id), ['text', 'notes:anime'], '同一标签重复声明别名仍唯一')
  assert.deepEqual(m.compose('#番剧').map((o) => o.id), ['text', 'notes:hash'], '真实名称带 # 时优先精确匹配')
  assert.deepEqual(m.compose('未命中').map((o) => o.id), ['text'])
})

test('只有现成标签建议时也可按 #标签名直达', () => {
  const ready = [sug('dir/0-tags:anime', '番剧', { kind: 'tag', value: 'anime' }, 2)]
  const m = addMenuModel({ ready, fields: [], choices: TYPE_CHOICES })
  assert.deepEqual(m.compose('#番剧').map((o) => o.id), ['text', 'notes:anime'])
})

test('属性二级：属性／系统两节；块类型让位给「身份 → 块类型」，不在属性里列第二遍', () => {
  const fields = [
    field('p1', '状态', { count: 2, total: 5 }),
    field('_type', '块类型'),
    field('_date', '日记日期'),
    field('_aliases', '别名'),
  ]
  const m = addMenuModel({ ready: [], fields, choices: TYPE_CHOICES })
  const kids = m.options.find((o) => o.id === 'axis:prop')!.children!
  assert.deepEqual(kids.map((k) => k.id), ['axis:prop:p1', 'axis:prop:_date', 'axis:prop:_aliases'])
  assert.equal(kids[0].group, 'dir/1-props')
  assert.equal(kids[1].group, 'dir/2-system')
  assert.equal(kids[0].label, '状态（2／5）')
  assert.deepEqual(m.actions.get('axis:prop:_date'), { row: { kind: 'prop', field: '_date', op: 'eq', value: '' } })
})

test('身份二级：身份角色值 ＋ 块类型（去掉身份角色）＋ 资产类型；选值即完整条件', () => {
  const m = addMenuModel({ ready: [], fields: [], choices: TYPE_CHOICES })
  const kids = m.options.find((o) => o.id === 'axis:identity')!.children!
  const roleRows = kids.filter((k) => k.group === ADD_GROUP.identity)
  assert.deepEqual(roleRows.map((k) => k.id), ROLE_KINDS.map((r) => `axis:identity:role:${r}`))
  assert.equal(roleRows.length, 8)
  const typeRows = kids.filter((k) => k.group === ADD_GROUP.blockType)
  assert.deepEqual(typeRows.map((k) => k.id), ['axis:identity:type:outline', 'axis:identity:type:divider'])
  assert.equal(typeRows.length, 2, '_type 值域里的身份角色不重复列')
  const assetRows = kids.filter((k) => k.group === ADD_GROUP.assetType)
  assert.deepEqual(assetRows.map((k) => k.id), ASSET_KINDS.map((a) => `axis:identity:asset:${a}`))
  assert.deepEqual(m.actions.get('axis:identity:role:page'), { row: { kind: 'role', role: 'page' } })
  assert.deepEqual(m.actions.get('axis:identity:type:divider'), {
    row: { kind: 'prop', field: '_type', op: 'eq', value: 'divider' },
  })
  for (const k of kids) {
    assert.notEqual(treeNodeOfRow(m.actions.get(k.id)!.row), null, `${k.id} 应一选即得完整条件`)
  }
})

test('内容／关系／时间叶子：一选即完成的直接完成，还要接着填的落未完成行', () => {
  const m = addMenuModel({ ready: [], fields: [], choices: TYPE_CHOICES })
  const row = (id: string): TreeRow => m.actions.get(id)!.row
  assert.deepEqual(m.options.find((o) => o.id === 'axis:content')!.children!.map((k) => k.id), [
    'axis:content:text',
    'axis:content:mark',
    'axis:content:link',
  ])
  assert.deepEqual(row('axis:content:text'), { kind: 'text', value: '', how: 'smart' })
  assert.equal(treeNodeOfRow(row('axis:content:text')), null, '含文字：落行后进词槽接着填')
  assert.deepEqual(row('axis:content:mark'), { kind: 'mark', value: {} })
  assert.equal(treeNodeOfRow(row('axis:content:mark')), null, '带格式：落行后挑标记')
  assert.deepEqual(row('axis:content:link'), { kind: 'link', url: '' })
  assert.notEqual(treeNodeOfRow(row('axis:content:link')), null, '有外链：一选即完成')

  assert.deepEqual(m.options.find((o) => o.id === 'axis:relation')!.children!.map((k) => k.id), [
    'axis:relation:ref',
    'axis:relation:children',
    'axis:relation:is',
  ])
  assert.deepEqual(row('axis:relation:ref'), { kind: 'ref', target: '' })
  assert.notEqual(treeNodeOfRow(row('axis:relation:ref')), null, '引用了…：空目标＝有引用')
  assert.deepEqual(row('axis:relation:children'), { kind: 'children' })
  assert.notEqual(treeNodeOfRow(row('axis:relation:children')), null)
  assert.deepEqual(row('axis:relation:is'), { kind: 'is', target: '' })
  assert.equal(treeNodeOfRow(row('axis:relation:is')), null, '这一块是…：落行后选块')

  assert.deepEqual(m.options.find((o) => o.id === 'axis:time')!.children!.map((k) => k.id), [
    'axis:time:day',
    'axis:time:stamp',
  ])
  assert.deepEqual(row('axis:time:day'), { kind: 'day', date: '', rel: 0 })
  assert.notEqual(treeNodeOfRow(row('axis:time:day')), null, '某一天：默认今天')
  assert.equal(row('axis:time:stamp').kind, 'stamp')
  assert.notEqual(treeNodeOfRow(row('axis:time:stamp')), null, '时间范围：默认创建时间·就在今天')
})

test('搜索拉平：子项直接可搜；一级按名字／说明命中仍带子层；同 id 先到者胜', () => {
  const ready = [sug('dir/0-tags:t1', '设计', { kind: 'tag', value: 't1' }, 5)]
  const allTags: TagOption[] = [
    { id: 't1', label: '设计' },
    { id: 't2', label: '工时' },
  ]
  const m = addMenuModel({ ready, fields: [field('p1', '状态')], allTags, choices: TYPE_CHOICES })
  assert.equal(dirHitOptions(m.options, ''), m.options, '空词原样返回（保留子层）')
  const hit = (q: string): string[] => dirHitOptions(m.options, q).map((o) => o.id)
  assert.deepEqual(hit('设计'), ['dir/0-tags:t1'], '同一枚标签（同 id）只留一条')
  assert.deepEqual(hit('工时'), ['dir/0-tags:t2'], '当前结果外的标签也能搜')
  assert.deepEqual(hit('状态'), ['axis:prop:p1'], '字段名在二级也要搜得到')
  const rel = dirHitOptions(m.options, '位置')
  assert.deepEqual(rel.map((o) => o.id), ['axis:relation'], '说明里带「位置」⇒ 一级关系被搜到')
  assert.ok((rel[0].children?.length ?? 0) > 0, '一级命中仍带子层，Enter 进去挑')
  const tag = hit('标签')
  assert.ok(tag.includes('axis:tag') && tag.includes('axis:tag:any'), `标签：${JSON.stringify(tag)}`)
})
