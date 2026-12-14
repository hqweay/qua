/**
 * `#` 触发表的别名口径（`app/retrieval/triggers.ts`）。
 *
 * 钉住用户真实场景：标签块主名「番剧」、别名「看番记录」。用户用别名找它时——
 *   · 标签行显别名，副字说明它指向主名；`↵` 插入的正文读别名（anchor）；
 *   · 实例行的 hint 也要用命中的别名自证，而不是只写主名；
 *   · 实例行的归类落点仍报主名（`.tag`），身份是同一个标签块。
 * 实例行先于标签类的既有口径不在这条里改（它有自己的冒烟）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { textRuns, type Block, type CtxKeys } from '../src/core/index.ts'
import { t } from '../src/core/infra/msg.ts'
import { createTriggers } from '../src/app/retrieval/triggers.ts'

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
