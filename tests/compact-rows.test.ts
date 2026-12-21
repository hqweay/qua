import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Row } from '../src/ui/overlay/layers.ts'
import { compactHashRows, hashFooter } from '../src/app/retrieval/compact-rows.ts'
import { t } from '../src/core/infra/msg.ts'

const row = (id: string, pick: Row['pick'], icon?: string): Row => ({
  id,
  label: `#${id}`,
  hint: 'hint',
  icon,
  group: 'retrieval/2-tag',
  keyHint: 'old repeated key',
  parts: [{ text: '#' }, { text: id, mark: true }],
  pick,
})

test('compactHashRows：保留原序、pick 与命中高亮，只换成类型图标并去掉逐行键位', () => {
  const rows = [
    row('tag', { kind: 'tag', id: 't1', name: 'tag' }, 'lucide:tag'),
    row('page', { kind: 'tag', id: 'p1', name: 'page', promote: true }, 'lucide:file'),
    row('obj', { kind: 'instance', id: 'r1', name: 'obj', tag: 'tag', tagId: 't1' }),
    row('member-page', { kind: 'instance', id: 'p2', name: 'page-member', tag: 'tag', tagId: 't1' }, 'lucide:file'),
    row('new', { kind: 'newTag', name: 'new' }, 'lucide:plus'),
  ]
  const out = compactHashRows(rows)
  assert.deepEqual(out.map((r) => r.id), ['tag', 'page', 'obj', 'member-page', 'new'], '顺序不变')
  assert.deepEqual(out.map((r) => r.pick), rows.map((r) => r.pick), 'pick 对象原样保留')
  assert.deepEqual(out.map((r) => r.icon), ['lucide:hash', 'lucide:file', 'lucide:square-dashed', 'lucide:file', 'lucide:plus'], '成员行按目标身份图标')
  assert.deepEqual(out.map((r) => r.parts), rows.map((r) => r.parts), '命中高亮片段不改')
  assert.ok(out.every((r) => r.keyHint === undefined), '逐行重复快捷键清掉')
  assert.equal(rows[0]?.keyHint, 'old repeated key', '源行不被就地改写')
})

test('hashFooter：底部共用一行，保留截断/未穷尽计数并平台化键位', () => {
  const mac = hashFooter('已显示 10 / 20+（未扫描全部）', 'tag', { enter: '↵', alt: '⌥↵', shift: '⇧↵' })
  assert.ok(mac.includes('已显示 10 / 20+（未扫描全部）'), '未穷尽计数保留')
  assert.ok(mac.includes(t('ui.retrieval.keys.tag', { enter: '↵', alt: '⌥↵', shift: '⇧↵' })))
  const win = hashFooter(undefined, 'tag', { enter: 'Enter', alt: 'Alt+Enter', shift: 'Shift+Enter' })
  assert.equal(win, t('ui.retrieval.keys.tag', { enter: 'Enter', alt: 'Alt+Enter', shift: 'Shift+Enter' }))
  assert.equal(
    hashFooter(undefined, 'instance', { enter: '↵', alt: '⌥↵', shift: '⇧↵' }),
    t('ui.retrieval.keys.instance', { enter: '↵', alt: '⌥↵', shift: '⇧↵' }),
  )
})
