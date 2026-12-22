/**
 * `#` / `##` 触发表的别名口径与成员检索（`app/retrieval/triggers.ts`）。
 *
 * 钉住用户真实场景：标签块主名「番剧」、别名「看番记录」。用户用别名找它时——
 *   · 标签行显别名，副字说明它指向主名；`Alt+Enter` 插入的行内标签读别名（anchor），
 *     `Enter` 默认归类不吃 anchor（chip 的脸是主名）；
 *   · `#` 只检索标签与页面（混排去重、同等相关度标签优先），不列普通成员实例；
 *   · `##` 独立检索全部打了块标签的成员（普通块/页面/标签都入选），`Enter` 插入显式实例胶囊引用；
 *   · 按键默认见 `tag-keys.ts`（`#`/`##` 所有行 `⌥↵` 显式行内标签，`⇧↵` 保留成员搜索/创建；
 *     仅 `#` 默认归类、`##` 默认插入 `flavor:'obj'` 胶囊）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  blockLabel,
  copyTextOf,
  fieldRows,
  findInForest,
  membersOf,
  mkPropDef,
  refRunKind,
  refRunVisibleText,
  resolveRef,
  tagIdsOf,
  tagMemberIds,
  tagsById,
  tagsOf,
  textRuns,
  type Block,
  type CtxKeys,
} from '../src/core/index.ts'
import { parseWorkspaceValue, WORKSPACE_VERSION } from '../src/core/storage/shape.ts'
import { t } from '../src/core/infra/msg.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { ensureTagAppearanceInTx } from '../src/core/kb/ensure-tag.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { createTriggers, hashResultOf, type TriggerDeps } from '../src/app/retrieval/triggers.ts'
import { hashTagKeyAction } from '../src/app/retrieval/tag-keys.ts'
import { HASH_GROUP_CAP, resultCountFooter } from '../src/app/retrieval/hash-ranking.ts'
import type { PickMods, RowPick } from '../src/ui/overlay/layers.ts'

const tag = (id: string, aliases: string[]): Block => ({
  id,
  content: textRuns(aliases[0] ?? ''),
  children: [],
  created: 1,
  modified: 1,
  props: { _aliases: aliases, _lists: ['tag'] },
})

const record = (id: string, text: string, tags: string[]): Block => ({
  id,
  content: textRuns(text),
  children: [],
  created: 1,
  modified: 1,
  props: { _tags: tags },
})

test('# 别名命中：标签行显别名并指向主名；## 成员行也用命中的别名自证', () => {
  const forest = [
    tag('t1', ['番剧', '看番记录']),
    tag('t2', ['其他', '看番记录簿']),
    record('r1', '今天看了一集', ['t2', 't1']),
  ]
  const triggers = createTriggers(hashDeps(forest))

  const rows = triggers.get('#')!.source('看番记录')
  assert.ok(rows.length > 0 && rows.every((r) => r.pick?.kind === 'tag'), '# 只列标签与页面，不列成员实例')

  const tagRow = rows.find((r) => r.pick?.kind === 'tag' && r.pick.id === 't1')
  assert.equal(tagRow?.label, '#看番记录', '行显点名的别名，不换回主名')
  assert.equal(
    tagRow?.hint,
    t('ui.nameChoice.aliasOf', { alias: '看番记录', name: '番剧' }),
    '副字说明这个别名指向哪个主名',
  )
  assert.deepEqual(
    tagRow?.pick,
    { kind: 'tag', id: 't1', name: '番剧', anchor: '看番记录' },
    '落点报主名；正文那一处写点名的别名',
  )

  const memberRows = hashResultOf('看番记录', hashDeps(forest), { instanceOnly: true }).rows
  const instance = memberRows.find((r) => r.pick?.kind === 'instance' && r.pick.id === 'r1')
  assert.equal(instance?.hint, '#看番记录、#看番记录簿', '实例行写命中的别名，逐字命中的排在前面')
  const instancePick = instance?.pick
  assert(instancePick?.kind === 'instance')
  assert.equal(instancePick.tag, '番剧', '实例行成员搜索/所属标签落点仍是主名')
  assert.equal(instancePick.tagId, 't1', '⌥↵/⇧↵ 落到逐字点名的那个标签，不是块上排第一的标签')
})

test('## 成员行：兼位为标签的成员也列出（候选集合同成员栏）', () => {
  const host = tag('t1', ['人物'])
  const sub = tag('t2', ['演员'])
  sub.props = { ...sub.props, _tags: ['t1'] }
  const triggers = hashTriggers([host, sub])
  const rows = triggers.get('#')!.result!('人物', { instanceOnly: true }).rows
  const instance = rows.find((r) => r.pick?.kind === 'instance')
  assert.ok(instance, `打了标的标签块应作为成员行出现：${JSON.stringify(rows.map((r) => r.label))}`)
  assert.equal(instance!.label, '#演员')
  assert.equal(instance!.pick?.kind, 'instance')
})

const pageBlock = (id: string, aliases: string[]): Block => ({
  id,
  content: textRuns(aliases[0] ?? ''),
  children: [],
  created: 1,
  modified: 1,
  props: { _aliases: aliases, _lists: ['page'] },
})

function hashTriggers(forest: Block[]) {
  return createTriggers({
    forest: () => forest,
    ctx: () => ({} as CtxKeys),
    keyHints: () => new Map(),
    shortcutHint: '⌥↵',
    newPageAltHint: '',
    selfBlockId: () => null,
    refCount: () => 0,
    recentIds: () => [],
    slashAutomations: () => [],
  })
}

test('# 部分命中纯页面：给页面行（promote 标记 + 明示 hint），新建行仍在', () => {
  const triggers = hashTriggers([pageBlock('p1', ['看番记录']), tag('t9', ['电影'])])
  const rows = triggers.get('#')!.source('看番')
  const pageRow = rows.find((r) => r.group === 'retrieval/2-page')
  assert.ok(pageRow, `部分命中应给页面行：${JSON.stringify(rows.map((r) => r.id))}`)
  assert.equal(pageRow!.label, '#看番记录')
  assert.ok(pageRow!.hint?.includes(t('ui.retrieval.pageAsTagHint')), '行上明示选中将成为标签')
  assert.deepEqual(pageRow!.pick, { kind: 'tag', id: 'p1', name: '看番记录', promote: true })
  assert.ok(rows.some((r) => r.pick?.kind === 'newTag'), '非精确命中 ⇒ 新建标签行仍可达（用户可能真想建「看番」）')
})

test('# 精确命中纯页面：页面行在场且不再给「新建标签」行（同一目标不给两张脸）', () => {
  const triggers = hashTriggers([pageBlock('p1', ['看番记录'])])
  const rows = triggers.get('#')!.source('看番记录')
  assert.ok(rows.some((r) => r.group === 'retrieval/2-page'), '精确命中给出页面行本身')
  assert.ok(!rows.some((r) => r.pick?.kind === 'newTag'), '精确同名 ⇒ 不给新建标签行')
})

test('# 空查询不倒页面：纯页面不进候选（空查询是类别清单，不是对象清单）', () => {
  const triggers = hashTriggers([pageBlock('p1', ['看番记录']), tag('t9', ['电影'])])
  const rows = triggers.get('#')!.source('')
  assert.ok(!rows.some((r) => r.group === 'retrieval/2-page'), '空查询不列页面行')
  assert.ok(rows.some((r) => r.pick?.kind === 'tag' && r.pick.id === 't9'), '真标签照旧列')
})

const mods = (m: Partial<PickMods> = {}): PickMods => ({
  altKey: false,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  ...m,
})

test('# 按键分派：#/## 所有行默认按原 id 块标签、Alt+Enter 行内；仅成员二级保留引用', () => {
  const tagPick: RowPick = { kind: 'tag', id: 't1', name: '番剧', anchor: '看番记录' }
  assert.deepEqual(hashTagKeyAction(tagPick, mods()), { kind: 'assign', id: 't1', name: '番剧' }, '默认 Enter 归类')
  assert.deepEqual(
    hashTagKeyAction(tagPick, mods({ altKey: true })),
    { kind: 'ref', to: 't1', label: '番剧', flavor: 'tag', anchor: '看番记录' },
    'Alt+Enter 行内标签读别名',
  )
  assert.deepEqual(
    hashTagKeyAction(tagPick, mods({ shiftKey: true })),
    { kind: 'member', tagId: 't1', name: '番剧' },
    'Shift+Enter 进成员搜索',
  )

  const newTagPick: RowPick = { kind: 'newTag', name: '新标签' }
  assert.deepEqual(hashTagKeyAction(newTagPick, mods()), { kind: 'newTag', name: '新标签', action: 'assign' })
  assert.deepEqual(
    hashTagKeyAction(newTagPick, mods({ altKey: true })),
    { kind: 'newTag', name: '新标签', action: 'inline' },
  )
  assert.deepEqual(
    hashTagKeyAction(newTagPick, mods({ shiftKey: true })),
    { kind: 'newTag', name: '新标签', action: 'instance' },
  )

  const pagePick: RowPick = { kind: 'tag', id: 'p1', name: '看番记录', promote: true }
  assert.deepEqual(
    hashTagKeyAction(pagePick, mods()),
    { kind: 'assign', id: 'p1', name: '看番记录' },
    '纯页面行默认 Enter 按原 id 归类',
  )
  assert.deepEqual(
    hashTagKeyAction(pagePick, mods({ altKey: true })),
    { kind: 'ref', to: 'p1', label: '看番记录', flavor: 'tag' },
    '纯页面行 Alt+Enter 插显式行内标签（不改目标露面）',
  )
  assert.deepEqual(hashTagKeyAction(pagePick, mods({ shiftKey: true })), {
    kind: 'member',
    tagId: 'p1',
    name: '看番记录',
  })

  const instPick: RowPick = { kind: 'instance', id: 'r1', name: '第一话', tag: '番剧', tagId: 't1' }
  assert.deepEqual(
    hashTagKeyAction(instPick, mods()),
    { kind: 'assign', id: 'r1', name: '第一话' },
    '实例行默认 Enter 归类选中实例本身，不贴父标签',
  )
  assert.deepEqual(
    hashTagKeyAction(instPick, mods({ altKey: true })),
    { kind: 'ref', to: 'r1', label: '第一话', flavor: 'tag' },
    '实例行 Alt+Enter 显式行内标签（不晋升目标）',
  )
  assert.deepEqual(hashTagKeyAction(instPick, mods({ shiftKey: true })), { kind: 'member', tagId: 't1', name: '番剧' })

  assert.deepEqual(
    hashTagKeyAction(instPick, mods(), { instanceOnly: true }),
    { kind: 'ref', to: 'r1', label: '第一话', flavor: 'obj' },
    '## 实例行默认 Enter 插入显式实例胶囊引用（不加块标签）',
  )
  assert.deepEqual(
    hashTagKeyAction(instPick, mods({ altKey: true }), { instanceOnly: true }),
    { kind: 'ref', to: 'r1', label: '第一话', flavor: 'tag' },
    '## 实例行 Alt+Enter 显式行内标签',
  )
  assert.deepEqual(
    hashTagKeyAction(instPick, mods(), { member: true }),
    { kind: 'ref', to: 'r1', label: '第一话', flavor: '#' },
    '第二段成员搜索选中已有实例保持引用语义',
  )
  assert.deepEqual(hashTagKeyAction(instPick, mods({ altKey: true }), { member: true }), {
    kind: 'ref',
    to: 'r1',
    label: '第一话',
    flavor: 'tag',
  })

  assert.equal(hashTagKeyAction({ kind: 'newObj', name: 'x', tagId: 't1', tag: '番剧' }, mods({ altKey: true })), null)
})

test('# 按 id 补 tag 露面：只动 _lists；无别名因形状不变量不加露面但按 id 仍可归属/显示/搜回', () => {
  const page: Block = {
    id: 'p1',
    content: textRuns('页面描述'),
    children: [],
    created: 1,
    modified: 1,
    props: {
      _aliases: ['看番记录', '别名'],
      _lists: ['page'],
      _display: 'alias',
      _tags: ['t1'],
      _belongsTo: ['t1'],
      custom: 'keep',
    },
  }
  const noAlias = record('r1', '无别名实例', ['t1'])
  const duplicate = {
    ...record('r2', '无别名实例', ['t1']),
    props: { _tags: ['t1'], _display: 'text' },
  }
  const store = new BlockStore([tag('t1', ['电影']), page, noAlias, duplicate])
  const kb = new MemoryKb(store)
  let promotedPage = false
  let promotedNoAlias = false
  let promotedDuplicate = false
  kb.tx((tx) => {
    promotedPage = ensureTagAppearanceInTx(tx, kb.get('p1')) !== null
    promotedNoAlias = ensureTagAppearanceInTx(tx, kb.get('r1')) !== null
    promotedDuplicate = ensureTagAppearanceInTx(tx, kb.get('r2')) !== null
  })
  assert.equal(promotedPage, true)
  assert.equal(promotedNoAlias, true)
  assert.equal(promotedDuplicate, true, '同名实例不得因撞名被拒，按原 id 各自补露面')
  const after = kb.get('p1')
  assert.deepEqual(after?.props?._lists, ['page', 'tag'], '给原 id 增加 tag 露面，保留 page')
  assert.deepEqual(after?.props?._aliases, ['看番记录', '别名'], '别名原样保留')
  assert.deepEqual(after?.props?._tags, ['t1'], '成员归属原样保留')
  assert.deepEqual(after?.props?._belongsTo, ['t1'], '上级归属原样保留')
  assert.equal(after?.props?._display, 'alias', '原 _display 不动')
  assert.equal(after?.props?.custom, 'keep', '其它属性不动')
  const r1 = kb.get('r1')
  assert.deepEqual(r1?.content, textRuns('无别名实例'), '无别名实例正文不得被改写')
  assert.equal(r1?.props?._aliases, undefined, '无别名实例不得新造别名/抢地址')
  assert.equal(r1?.props?._display, undefined, '无显式显示模式的实例不得被写 _display')
  assert.equal(r1?.props?._lists, undefined, '无别名块不写 tag 露面（形状不变量：在列表 ⇒ 有别名）')
  assert.deepEqual(r1?.props?._tags, ['t1'], '实例的父标签成员归属保留')
  const r2 = kb.get('r2')
  assert.deepEqual(r2?.content, textRuns('无别名实例'), '同名实例正文不动')
  assert.equal(r2?.props?._aliases, undefined, '同名实例不造别名、不因重名被拒')
  assert.equal(r2?.props?._display, 'text', '原有 _display 保留')
  assert.equal(r2?.props?._lists, undefined, '同名无别名实例同样不写 tag 露面')
  assert.deepEqual(r2?.props?._tags, ['t1'], '旧归属原样保留')

  // 无别名块不写 tag 露面（否则重启 parse corrupt），但 chip 文字与按 id 搜回仍成立
  const tagMap = tagsById(store.blocks)
  assert.equal(tagMap.get('r1'), undefined, '无别名块不进 tag 目录（形状不变量）')
  assert.equal(blockLabel(r1!), '无别名实例', '无别名 chip 文字读正文投影')
  const found = hashResultOf('无别名实例', hashDeps(store.blocks), { instanceOnly: true })
  assert.equal(found.rows.filter((r) => r.pick?.kind === 'instance').length, 2, '无别名成员可再次搜回（含同名两条）')
})

test('# 补 tag 露面只写 _lists，可一步撤销回原状（保留原别名/_display/旧归属）', () => {
  const rec: Block = {
    ...record('r1', '正文描述', ['t1']),
    props: { _aliases: ['有别名实例'], _tags: ['t1'], _display: 'text', _belongsTo: ['t1'] },
  }
  const store = new BlockStore([rec])
  const kb = new MemoryKb(store)
  const res = kb.tx((tx) => ensureTagAppearanceInTx(tx, kb.get('r1')))
  assert.ok(res.result, '事务成功')
  assert.deepEqual(kb.get('r1')?.props?._lists, ['tag'], '写入 tag 露面')
  assert.deepEqual(kb.get('r1')?.props?._aliases, ['有别名实例'], '别名不动')
  assert.equal(kb.get('r1')?.props?._display, 'text', '_display 不动')
  const propOps = res.ops.filter((o) => o.e === 'prop' && o.name === '_lists')
  assert.equal(propOps.length, 1, `应恰好产出 _lists 一条写 op：${JSON.stringify(res.ops)}`)
  assert.ok(!res.ops.some((o) => o.e === 'prop' && (o.name === '_aliases' || o.name === '_display' || o.name === '_tags' || o.name === '_belongsTo')), `不得写别名/_display/旧归属：${JSON.stringify(res.ops)}`)
  store.record(res.undo, null, 'other', Date.now())
  store.undo(null, null)
  const restored = kb.get('r1')
  assert.equal(restored?.props?._lists, undefined, '撤销后 _lists 回到未露面')
  assert.deepEqual(restored?.props?._aliases, ['有别名实例'], '撤销后别名原样')
  assert.equal(restored?.props?._display, 'text', '撤销后 _display 原样')
  assert.deepEqual(restored?.props?._tags, ['t1'], '旧归属原样保留')
  assert.deepEqual(restored?.props?._belongsTo, ['t1'], '旧上级归属原样保留')
  assert.deepEqual(restored?.content, textRuns('正文描述'), '正文原样保留')
})

test('# 无别名实例按原 id 作块标签：宿主归属按 id 解析标签/字段/成员/查询/重开，且不改目标身份、不影响 @ 普通引用', () => {
  const def = mkPropDef('入榜理由', 'text', {}, 'p-reason')
  const parent = tag('t1', ['番剧'])
  const target: Block = {
    ...record('r1', '无别名实例', ['t1']),
    props: { _tags: ['t1'], _fieldDefs: [def.id] },
  }
  const host: Block = {
    id: 'h1',
    content: textRuns('宿主'),
    children: [],
    created: 1,
    modified: 1,
    props: { _tags: ['r1'] },
  }
  const forest = [parent, target, host, def]
  const find = (id: string) => findInForest(forest, id)

  assert.deepEqual(tagsById(forest).get('r1'), undefined, '标签目录仍只收 _lists:tag（不自动改目录）')
  assert.deepEqual(tagsOf(host, forest).map((b) => b.id), ['r1'], '宿主的 _tags 按原 id 解析到无别名实例')
  assert.deepEqual(
    fieldRows(host, forest).map((row) => row.propId),
    [def.id],
    '按原 id 归属的标签声明直接由宿主继承',
  )
  assert.deepEqual([...tagMemberIds('r1', forest)], ['h1'], '标签成员按 _tags 的 id 反查')
  assert.deepEqual([...membersOf('r1', forest)], ['h1'], '标签层级成员闭包包含无 tag 露面的按 id 目标')
  const kb = new MemoryKb(new BlockStore(forest))
  assert.deepEqual(kb.query({ where: { tag: 'r1' } }, {}).map((h) => h.blockId), ['h1'], '查询 {tag} 按 id 命中宿主')
  assert.deepEqual(
    kb.query({ where: { tag: { id: 'r1', desc: true } } }, {}).map((h) => h.blockId),
    ['h1'],
    '查询 {tag, desc} 同样按 id 命中',
  )

  const shape = parseWorkspaceValue({ version: WORKSPACE_VERSION, blocks: forest, activeId: host.id })
  assert.equal(shape.status, 'ok', '宿主 _tags 指向无别名实例仍满足落盘形状，重开可读')
  assert.equal(target.props?._aliases, undefined, '不得要求造别名')
  assert.equal(target.props?._lists, undefined, '不得补非法 tag 露面')
  assert.equal(target.props?._display, undefined, '不得改 _display')
  assert.deepEqual(tagIdsOf(target), ['t1'], '原父标签归属保留')
  assert.deepEqual(target.content, textRuns('无别名实例'), '不改写目标正文')

  const atRun = { id: 'at1', t: 'ref' as const, to: 'r1', label: '无别名实例' }
  const historyRun = { id: 'it1', t: 'ref' as const, to: 'r1', label: '无别名实例', flavor: '#' as const }
  const explicitRun = { id: 'it2', t: 'ref' as const, to: 'r1', label: '无别名实例', flavor: 'tag' as const }
  const capsuleRun = { id: 'it3', t: 'ref' as const, to: 'r1', label: '无别名实例', flavor: 'obj' as const }
  assert.equal(resolveRef(find, atRun).label, '无别名实例')
  assert.equal(refRunKind(atRun, resolveRef(find, atRun)), 'page', '@ 普通引用仍按页/块引用显示')
  assert.equal(resolveRef(find, historyRun).label, '无别名实例')
  assert.equal(refRunKind(historyRun, resolveRef(find, historyRun)), 'obj', '历史 # 提及指向带归属实例仍是实例胶囊（不重分类）')
  assert.equal(refRunKind(explicitRun, resolveRef(find, explicitRun)), 'tag', '显式 flavor:tag 不看目标身份，始终行内标签')
  assert.equal(refRunVisibleText(explicitRun, resolveRef(find, explicitRun)), '#无别名实例')
  assert.equal(copyTextOf([explicitRun], find), '#无别名实例')
  assert.equal(refRunKind(capsuleRun, resolveRef(find, capsuleRun)), 'obj', '显式 flavor:obj 不看目标身份，始终实例胶囊')
  assert.equal(refRunVisibleText(capsuleRun, resolveRef(find, capsuleRun)), '无别名实例')
  assert.equal(copyTextOf([capsuleRun], find), '无别名实例')
  const capsuleTagRun = { id: 'it4', t: 'ref' as const, to: parent.id, label: '番剧', flavor: 'obj' as const }
  const explicitTagRun = { id: 'it5', t: 'ref' as const, to: parent.id, label: '番剧', flavor: 'tag' as const }
  assert.equal(refRunKind(capsuleTagRun, resolveRef(find, capsuleTagRun)), 'obj', '显式胶囊指向标签/页面身份也强制呈胶囊')
  assert.equal(refRunVisibleText(capsuleTagRun, resolveRef(find, capsuleTagRun)), '番剧')
  assert.equal(copyTextOf([capsuleTagRun], find), '番剧')
  assert.equal(refRunKind(explicitTagRun, resolveRef(find, explicitTagRun)), 'tag', '显式行内标签指向标签身份仍是行内标签')
  assert.equal(copyTextOf([explicitTagRun], find), '#番剧')
})

test('## 任意成员目标 Enter 落点都是 flavor:obj（不贴宿主标签/不建页），Alt 仍是显式行内标签', () => {
  const mods = (m = {}) => ({ altKey: false, metaKey: false, ctrlKey: false, shiftKey: false, ...m })
  const picks = [
    { kind: 'instance', id: 'p-page', name: '页面成员', tag: '电影', tagId: 't-movie' },
    { kind: 'instance', id: 't-tag', name: '标签成员', tag: '电影', tagId: 't-movie' },
    { kind: 'instance', id: 'r-obj', name: '普通成员', tag: '电影', tagId: 't-movie' },
  ] as const
  for (const pick of picks) {
    assert.deepEqual(hashTagKeyAction(pick, mods(), { instanceOnly: true }), {
      kind: 'ref',
      to: pick.id,
      label: pick.name,
      flavor: 'obj',
    })
    assert.deepEqual(hashTagKeyAction(pick, mods({ altKey: true }), { instanceOnly: true }), {
      kind: 'ref',
      to: pick.id,
      label: pick.name,
      flavor: 'tag',
    })
  }
})

function hashDeps(forest: Block[], extra: Partial<TriggerDeps> = {}): TriggerDeps {
  return {
    forest: () => forest,
    ctx: () => ({} as CtxKeys),
    keyHints: () => new Map(),
    shortcutHint: '↵ ⌥↵ ⇧↵',
    newPageAltHint: '',
    selfBlockId: () => null,
    refCount: () => 0,
    recentIds: () => [],
    slashAutomations: () => [],
    ...extra,
  }
}

test('#电影：只列标签与页面，混排同等相关度标签先于页面；普通成员实例不入选', () => {
  const tMovie = tag('t-movie', ['电影'])
  const tOther = tag('t-other', ['片单'])
  const pZhang = pageBlock('p-zhang', ['张三电影'])
  const iLi = record('i-li', '李四电影', ['t-movie'])
  const iOther = record('i-other', '王五电影', ['t-other'])
  const iByTagOnly = record('i-tag', '盗梦空间', ['t-movie'])

  const res = hashResultOf('电影', hashDeps([iByTagOnly, iOther, iLi, pZhang, tOther, tMovie]))
  assert.deepEqual(
    res.rows.map((r) => [r.group, r.label]),
    [
      ['retrieval/2-tag', '#电影'],
      ['retrieval/2-page', '#张三电影'],
    ],
    '标签精确 > 页面子串；普通成员实例不进 #',
  )
  assert.ok(res.rows.every((r) => r.pick?.kind === 'tag'), '# 只列标签与页面')
})

test('# 组内排名：完整名称精确 > 前缀 > 子串 > 位置 > 使用记录', () => {
  const forest = [
    tag('sub-late', ['今天看电影']),
    tag('sub-early', ['看电影']),
    tag('prefix-long', ['电影推荐清单']),
    tag('prefix-short', ['电影院']),
    tag('exact', ['电影']),
  ]
  const rows = hashResultOf('电影', hashDeps(forest, { recentIds: () => ['sub-late'] })).rows
  assert.deepEqual(
    rows.map((r) => r.label),
    ['#电影', '#电影院', '#电影推荐清单', '#看电影', '#今天看电影'],
    '档位与匹配位置优先于 recentIds；recentIds 只在同档同位置内破平局',
  )

  const tied = [
    tag('a', ['电A']),
    tag('b', ['电B']),
  ]
  const tiedRows = hashResultOf('电', hashDeps(tied, { recentIds: () => ['b'] })).rows.filter(
    (r) => r.group === 'retrieval/2-tag',
  )
  assert.deepEqual(tiedRows.map((r) => r.label), ['#电B', '#电A'], '同档同位置时 recentIds 靠前')
})

test('# 兼身份与别名去重：同块只进最高组且不重复，多别名不重复行', () => {
  const both: Block = {
    id: 'both-1',
    content: textRuns('电影'),
    children: [],
    created: 1,
    modified: 1,
    props: { _aliases: ['电影', '好电影'], _lists: ['page', 'tag'] },
  }
  const tMovie = tag('t-movie', ['电影库'])
  const pageMember: Block = {
    id: 'pm-1',
    content: textRuns('简介'),
    children: [],
    created: 1,
    modified: 1,
    props: { _aliases: ['电影笔记'], _lists: ['page'], _display: 'alias', _tags: ['t-movie'] },
  }
  const pageMemberUnmatchedName: Block = {
    id: 'pm-2',
    content: textRuns('简介'),
    children: [],
    created: 1,
    modified: 1,
    props: { _aliases: ['盗梦空间'], _lists: ['page'], _display: 'alias', _tags: ['t-movie'] },
  }

  const rows = hashResultOf('电影', hashDeps([both, tMovie, pageMember, pageMemberUnmatchedName])).rows
  assert.equal(rows.filter((r) => r.id.endsWith('/both-1')).length, 1, 'page+tag 兼位只进标签组一次，不因多别名重复')
  assert.equal(rows.find((r) => r.id.endsWith('/both-1'))?.group, 'retrieval/2-tag')
  assert.equal(rows.filter((r) => r.id.endsWith('/pm-1')).length, 1, '命中页面组的页面成员只出现一次')
  assert.equal(rows.find((r) => r.id.endsWith('/pm-1'))?.group, 'retrieval/2-page')
  assert.equal(rows.find((r) => r.id.endsWith('/pm-2'))?.group, 'retrieval/2-page', '名字未命中、仅所属标签命中的页面仍按自身资格进 #')
})

test('# 各组独立截断：标签超过上限时不淹没页面，并报告总量提示', () => {
  const tags = Array.from({ length: HASH_GROUP_CAP + 5 }, (_, i) => tag(`t-${i}`, [`电影${i}`]))
  const p = pageBlock('p-1', ['张三电影'])
  const i = record('i-1', '李四电影', ['t-0'])

  const res = hashResultOf('电影', hashDeps([...tags, p, i]))
  assert.equal(res.rows.filter((r) => r.group === 'retrieval/2-tag').length, HASH_GROUP_CAP)
  assert.equal(res.rows.filter((r) => r.group === 'retrieval/2-page').length, 1, '页面组未被标签截断淹没')
  assert.equal(res.rows.filter((r) => r.group === 'retrieval/1-instance').length, 0, '# 不列普通成员实例')
  assert.equal(res.total, HASH_GROUP_CAP + 6)
  assert.equal(res.shown, HASH_GROUP_CAP + 1)
  assert.equal(resultCountFooter(res), t('ui.filter.resultCount', { shown: res.shown, total: res.total }))
})

test('## 独立成员检索：按所属标签/属性/正文组合，普通/页面/标签成员皆可', () => {
  const tMovie = tag('t-movie', ['电影'])
  const pZhang = pageBlock('p-zhang', ['张三电影'])
  const iLiSi = record('i-lisi', '《李斯》', ['t-movie'])
  const iInception = record('i-inc', '《盗梦空间》', ['t-movie'])
  const iPageMember: Block = {
    id: 'i-pm',
    content: textRuns('简介'),
    children: [],
    created: 1,
    modified: 1,
    props: { _aliases: ['星际穿越'], _lists: ['page'], _display: 'alias', _tags: ['t-movie'] },
  }
  const tSubMember: Block = {
    id: 't-sub',
    content: textRuns('科幻'),
    children: [],
    created: 1,
    modified: 1,
    props: { _aliases: ['科幻'], _lists: ['tag'], _tags: ['t-movie'] },
  }
  const extraTags = Array.from({ length: HASH_GROUP_CAP + 5 }, (_, i) => tag(`t-extra-${i}`, [`电影${i}`]))

  const res = hashResultOf('电影', hashDeps([tMovie, pZhang, iLiSi, iInception, iPageMember, tSubMember, ...extraTags]), {
    instanceOnly: true,
  })
  assert.ok(res.rows.every((r) => r.group === 'retrieval/1-instance'), '## 只列成员行，不列标签/页面/新建标签行')
  assert.ok(!res.rows.some((r) => r.pick?.kind === 'tag' || r.pick?.kind === 'newTag'))
  const labels = res.rows.map((r) => r.label)
  assert.ok(labels.includes('#《李斯》'), `标签电影下的《李斯》必须出现：${JSON.stringify(labels)}`)
  assert.ok(labels.includes('#《盗梦空间》'), `标签电影下的《盗梦空间》必须出现：${JSON.stringify(labels)}`)
  assert.ok(labels.includes('#星际穿越'), `标签电影下的页面成员也必须出现：${JSON.stringify(labels)}`)
  assert.ok(labels.includes('#科幻'), `标签电影下的标签成员也必须出现：${JSON.stringify(labels)}`)
  assert.equal(res.total, 4)
  assert.equal(res.shown, 4)
  assert.equal(resultCountFooter(res), undefined, '未截断时不显示总量提示')

  const emptyDouble = hashResultOf('', hashDeps([tMovie, pZhang, iLiSi, iInception]), { instanceOnly: true })
  assert.ok(emptyDouble.rows.every((r) => r.group === 'retrieval/1-instance'), '## 空查询仍只列成员')
  assert.equal(emptyDouble.total, 2)
})

test('## 无匹配不意外新建或降级 #', () => {
  const tMovie = tag('t-movie', ['电影'])
  const rec = record('r1', '梦境', ['t-movie'])
  const miss = hashResultOf('不存在', hashDeps([tMovie, rec]), { instanceOnly: true })
  assert.equal(miss.rows.length, 0, '## 无匹配为空')
  assert.ok(!miss.rows.some((r) => r.pick?.kind === 'newTag' || r.pick?.kind === 'newObj'), '不新建标签/实例')
  assert.ok(!miss.rows.some((r) => r.pick?.kind === 'tag'), '不降级为 # 的标签/页面候选')
})

test('## 仅有正文无别名与纯行内引用的旧成员按可读标题投影命中', () => {
  const tOld = tag('t-old', ['旧库'])
  const refTarget = pageBlock('p-ref', ['目标页'])
  const bodyOnly = record('i-body', '电影老记录', ['t-old'])
  const inlineOnly: Block = {
    id: 'i-inline',
    content: [{ t: 'ref', id: 'r1', to: 'p-ref', anchor: '电影合同' }],
    children: [],
    created: 1,
    modified: 1,
    props: { _tags: ['t-old'] },
  }
  const rows = hashResultOf('电影', hashDeps([tOld, refTarget, bodyOnly, inlineOnly]), { instanceOnly: true }).rows
  const labels = rows.filter((r) => r.group === 'retrieval/1-instance').map((r) => r.label)
  assert.ok(labels.includes('#电影老记录'), `无别名仅正文成员应按标题投影命中：${JSON.stringify(labels)}`)
  assert.ok(labels.includes('#电影合同'), `纯行内引用成员应按摘要投影命中：${JSON.stringify(labels)}`)
})
