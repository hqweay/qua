/**
 * `#` 触发表的别名口径（`app/retrieval/triggers.ts`）。
 *
 * 钉住用户真实场景：标签块主名「番剧」、别名「看番记录」。用户用别名找它时——
 *   · 标签行显别名，副字说明它指向主名；`Alt+Enter` 插入的行内标签读别名（anchor），
 *     `Enter` 默认归类不吃 anchor（chip 的脸是主名）；
 *   · 实例行的 hint 也要用命中的别名自证，而不是只写主名；
 *   · 实例行的归类落点仍报主名（`.tag`），身份是同一个标签块。
 * 实例行先于标签类的既有口径不在这条里改（它有自己的冒烟）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { textRuns, type Block, type CtxKeys } from '../src/core/index.ts'
import { t } from '../src/core/infra/msg.ts'
import { createTriggers } from '../src/app/retrieval/triggers.ts'
import { hashTagKeyAction } from '../src/app/retrieval/tag-keys.ts'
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

test('# 别名命中：标签行显别名并指向主名；实例行也用命中的别名自证', () => {
  const forest = [
    tag('t1', ['番剧', '看番记录']),
    tag('t2', ['其他', '看番记录簿']),
    record('r1', '今天看了一集', ['t2', 't1']),
  ]
  const triggers = createTriggers({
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

  const rows = triggers.get('#')!.source('看番记录')
  assert.equal(rows[0]?.pick?.kind, 'instance', '实例行仍排在标签类之前（既有口径）')

  const tagRow = rows.find((r) => r.pick?.kind === 'tag')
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

  const instance = rows.find((r) => r.pick?.kind === 'instance')
  assert.equal(instance?.hint, '#看番记录、#看番记录簿', '实例行写命中的别名，逐字命中的排在前面')
  const instancePick = instance?.pick
  assert(instancePick?.kind === 'instance')
  assert.equal(instancePick.tag, '番剧', '实例的归类落点仍是主名')
  assert.equal(instancePick.tagId, 't1', '⌥↵/⇧↵ 落到逐字点名的那个标签，不是块上排第一的标签')
})

test('# 第一段实例行：兼位为标签的成员也列出（候选集合同成员栏）', () => {
  const host = tag('t1', ['人物'])
  const sub = tag('t2', ['演员'])
  sub.props = { ...sub.props, _tags: ['t1'] }
  const triggers = hashTriggers([host, sub])
  const rows = triggers.get('#')!.source('人物')
  const instance = rows.find((r) => r.pick?.kind === 'instance')
  assert.ok(instance, `打了标的标签块应作为实例行出现：${JSON.stringify(rows.map((r) => r.label))}`)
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

test('# 按键分派：已有/新建标签行默认块标签、Alt+Enter 行内；实例与纯页面保持旧映射', () => {
  const tagPick: RowPick = { kind: 'tag', id: 't1', name: '番剧', anchor: '看番记录' }
  assert.deepEqual(hashTagKeyAction(tagPick, mods()), { kind: 'assign', name: '番剧' }, '默认 Enter 归类')
  assert.deepEqual(
    hashTagKeyAction(tagPick, mods({ altKey: true })),
    { kind: 'ref', to: 't1', label: '番剧', flavor: '#', anchor: '看番记录' },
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
    { kind: 'ref', to: 'p1', label: '看番记录', flavor: '#', promoteTag: '看番记录' },
    '纯页面行默认仍行内并同笔晋升',
  )
  assert.deepEqual(hashTagKeyAction(pagePick, mods({ altKey: true })), { kind: 'assign', name: '看番记录' })

  const instPick: RowPick = { kind: 'instance', id: 'r1', name: '第一话', tag: '番剧', tagId: 't1' }
  assert.deepEqual(hashTagKeyAction(instPick, mods()), { kind: 'ref', to: 'r1', label: '第一话', flavor: '#' })
  assert.deepEqual(hashTagKeyAction(instPick, mods({ altKey: true })), { kind: 'assign', name: '番剧' })
  assert.deepEqual(hashTagKeyAction(instPick, mods({ shiftKey: true })), { kind: 'member', tagId: 't1', name: '番剧' })

  assert.equal(hashTagKeyAction({ kind: 'newObj', name: 'x', tagId: 't1', tag: '番剧' }, mods({ altKey: true })), null)
})
