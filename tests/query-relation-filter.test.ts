import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, rules } from '../docs/relation-filter/model.ts'
import { sample, tagId } from '../docs/relation-filter/sample.ts'
import { displayNameOf } from '../src/core/identity/alias.ts'
import { rebuild, relationsFrom } from '../src/core/infra/index-port.ts'
import { mkBlock, type Block } from '../src/core/model/model.ts'

function block(id: string, props: Block['props'] = {}, children: Block[] = [], refs: string[] = []): Block {
  const b = mkBlock(id, { props })
  b.id = id
  b.children = children
  refs.forEach((to, i) => b.content.push({ t: 'ref', id: id + i, to }))
  return b
}

function fixture() {
  const root = block('t', { _aliases: ['番剧'], _lists: ['tag'] }, [block('tc', {}, [block('tg')])])
  const page = block('p', { _aliases: ['作品', '副名'], _lists: ['page'], _tags: ['t', 'genre'] }, [
    block('r'), block('a', { _aliases: ['有名下级'] }, [block('r2')]),
    block('gone', { _deletedAt: 1 }, [block('hidden', { field: 'p' })]),
  ], ['out', 'note', 'out', 'missing'])
  const mention = block('mention')
  mention.content.push({ t: 'ref', id: 'hash', to: 't', flavor: 'tag' })
  const inline = block('ip', { _aliases: ['只有名字的内容块'] }, [], ['p', 'thirdP'])
  inline.content.push({ t: 'ref', id: 'repeat', to: 'p', anchor: '副名' })
  return [
    root, page, inline,
    block('parent', {}, [mention, block('ref', {}, [], ['t'])]),
    block('notes', {}, [block('child-ref', {}, [], ['s', 'deep']), block('deep-ref', { field: 'deep' })]),
    block('s', { _lists: ['tag'], _belongsTo: ['t'] }),
    block('deep', { _lists: ['tag'], _belongsTo: ['s'] }),
    block('m', { _tags: ['s'] }), block('m2', { _tags: ['deep'] }),
    block('genre', { _aliases: ['科幻'], _lists: ['tag'] }),
    block('q', { _aliases: ['第二页'], _lists: ['page'], _tags: ['t'] }, [block('x')]),
    block('not-page', { _aliases: ['只有地址'], _tags: ['t'] }, [block('noise')]),
    block('not-member', { _lists: ['page'], _belongsTo: ['t'] }, [block('stray')]),
    block('plain', { _kind: 'text' }), block('番剧', { plain: 't' }), block('field', { _kind: 'ref' }),
    block('at', { field: 't' }), block('ac', { field: 'tg' }),
    block('out', { _lists: ['page'] }), block('note', { _aliases: ['有名的普通块'] }),
    block('ap', { _lists: ['page'], field: 'p' }), block('tp', { _lists: ['tag'], field: 'p' }),
    block('deepA', { field: 'a' }), block('secondT', { field: 'tp' }), block('viaBlock', { field: 'ip' }),
    block('secondP', { field: 'ap' }, [], ['ip', 'ap', 'secondP']), block('thirdP', {}, [], ['secondP']),
    block('ir', {}, [], ['r']), block('ar', { field: 'r2' }),
    block('secondR', {}, [], ['ir', 'ar']), block('thirdR', {}, [], ['secondR']),
  ]
}

const expected = [
  ['parent', 'notes'], ['ref', 'mention', 'at', 'child-ref', 'deep-ref'], ['ref', 'mention'], ['at'], ['ac'],
  ['r', 'a', 'x'], ['r', 'a', 'r2', 'x'], ['out'], ['genre'], ['note'],
  ['secondP', 'secondT'], ['ap', 'tp'], ['ir', 'ar', 'deepA'], ['ir', 'ar', 'deepA', 'secondR', 'thirdR'],
  ['ip', 'ap', 'tp', 'secondP', 'secondT', 'viaBlock', 'thirdP'], ['secondP', 'secondT', 'viaBlock'], ['secondR'],
]

test('17 个入口各有一个稳定编号，每个编号只出现一次', () => {
  assert.deepEqual(rules.map(r => r.id), expected.map((_, i) => i + 1))
  assert.equal(new Set(rules.map(r => r.name)).size, 17)
})

for (const [i, ids] of expected.entries()) {
  test(`${i + 1} · ${rules[i]?.name} · 仅返回约定终点，路径从标签到结果，汇合与重复引用不增行`, () => {
    const hits = evaluate(rebuild(fixture()), 't', i + 1)
    assert.deepEqual(hits.map(h => h.id).sort(), [...ids].sort())
    for (const { id, path } of hits) {
      assert.equal(path[0].id, 't')
      assert.equal(path.at(-1)?.id, id)
      assert.ok(path.slice(1).every(step => step.via.trim()))
      assert.equal(new Set(path.map(step => step.id)).size, path.length)
    }
  })
}

test('收窄到指定页面时不能沿别的页面扩散，也不能把普通归属当成打标签', () => {
  const forest = fixture()
  assert.deepEqual(evaluate(rebuild(forest), 't', 7, 'q').map(h => h.id), ['x'])
  assert.deepEqual(evaluate(rebuild(forest), 't', 15, 'q'), [])
  assert.deepEqual(evaluate(rebuild(forest), 't', 6, 'not-member'), [])
  assert.deepEqual(evaluate(rebuild(forest), 'missing', 7), [])
})

test('恰好两跳允许有另一条更短路径，不能用最短距离等于二代替', () => {
  const forest = [...fixture(), block('both', {}, [], ['p', 'ip'])]
  const paths = evaluate(rebuild(forest), 't', 16).filter(hit => hit.id === 'both')
  assert.deepEqual(paths.map(h => h.path.map(step => step.id)), [['t', 'p', 'ip', 'both']])
})

test('属性只认引用字段，递归一次只经过页或标签，普通块取了名字也不能充当别名', () => {
  const forest = fixture()
  const ids = (n: number) => evaluate(rebuild(forest), 't', n).map(h => h.id).sort()
  assert.deepEqual(ids(11), ['secondP', 'secondT'])
  const named = forest.find(b => b.id === 'ip')!
  named.props = { ...named.props, _lists: ['page', 'tag'] }
  assert.deepEqual(ids(11), ['secondP', 'secondT', 'viaBlock'])
  forest.find(b => b.id === 'field')!.props = { _kind: 'text' }
  for (const n of [4, 5, 11, 12]) assert.deepEqual(ids(n), [])
})

test('别名条件同时接受标签成员和页面成员，页面条件不会把标签当页，只有名字的块两边都不混入', () => {
  const forest = [
    ...fixture(),
    block('topic', { _lists: ['tag'], _tags: ['t'] }, [block('topic-body')]),
    block('summary', { _lists: ['page'], field: 'topic' }), block('note-summary', { field: 'summary' }),
    block('named-noise', { field: 'not-page' }),
  ]
  const ids = (n: number) => evaluate(rebuild(forest), 't', n, 'topic').map(h => h.id).sort()
  assert.deepEqual(ids(7), [])
  assert.deepEqual(ids(11), ['note-summary'])
  assert.deepEqual(ids(12), ['summary'])
  assert.deepEqual(ids(15), ['note-summary', 'summary'])
  assert.deepEqual(ids(16), ['note-summary'])
  assert.ok(!evaluate(rebuild(forest), 't', 12).some(h => h.id === 'named-noise'))
})

test('番剧样例中每个条件都有命中，解释中的每一步都能在真实块树或关系索引找到', () => {
  const index = rebuild(sample)
  const linked = (a: string, b: string) =>
    index.parentOf.get(a) === b || relationsFrom(index, a).some(edge => edge.to === b)
  for (const rule of rules) {
    const hits = evaluate(index, tagId, rule.id)
    assert.ok(hits.length > 0, rule.name)
    assert.equal(new Set(hits.map(h => h.id)).size, hits.length, rule.name)
    for (const { id, path } of hits) {
      assert.ok(displayNameOf(index.blocks.get(id)!), `${rule.name} · ${id} 缺少可读的样例正文`)
      assert.equal(path[0].id, tagId)
      assert.equal(path.at(-1)?.id, id)
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1].id, b = path[i].id
        assert.ok(linked(a, b) || linked(b, a), `${rule.name} · ${a} → ${b}`)
      }
    }
  }
})

test('多起点时另一个起点也可能是合法引用者，递归必须包含直接及恰好两跳的结果', () => {
  const forest = fixture()
  const p = forest.find(b => b.id === 'p')!
  p.children.push(block('also-seed', {}, [], ['r']))
  forest.find(b => b.id === 'q')!.content.push({ t: 'ref', id: 'cross-page', to: 'p' })
  for (const [data, tag] of [[forest, 't'], [sample, tagId]] as const) {
    const index = rebuild(data)
    for (const [subset, recursive] of [[13, 14], [17, 14], [16, 15]]) {
      const all = new Set(evaluate(index, tag, recursive).map(h => h.id))
      for (const { id } of evaluate(index, tag, subset)) {
        assert.ok(all.has(id), `${subset} → ${recursive} 漏掉 ${id}`)
      }
    }
  }
})
