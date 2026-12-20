/**
 * **树投影的批级判据**（渲染热路径的等价性钉）。
 *
 * `RowDerive` 只是「一批共用一次扫库」，**结果必须与不传时逐字相同**——
 * 防「缓存了一份不等于现算的东西」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  belowFieldsFor,
  declareField,
  gutterFieldsFor,
  mkBlock,
  mkPropDef,
  mkTagBlock,
  quoteTailIds,
  rowDeriveOf,
  sectionTailIds,
  setValue,
  visibleRows,
  QUOTE_TYPE,
  type Block,
  type Doc,
} from '../src/core/index.ts'

const mk = (id: string, children: Block[] = [], props: Block['props'] = {}): Block => {
  const b = mkBlock(id, { props })
  b.id = id
  b.children = children
  return b
}

const doc = (roots: Block[]): Doc => ({ roots })

test('RowDerive 共用扫库结果，派生值与逐次现算逐字相同', () => {
  const def = mkPropDef('评分', 'number', { _uiPosition: 'block-left' })
  const tagB = mkTagBlock('书')
  assert.equal(declareField(tagB, def.id), true)
  const b = mk('b', [], { _tags: [tagB.id] })
  setValue(b, def.id, 5)
  const forest = [def, tagB, b]

  const derive = rowDeriveOf(forest)

  assert.deepEqual(
    gutterFieldsFor([b], forest, derive),
    gutterFieldsFor([b], forest),
    'gutter：带 derive 与不带 derive 必须相同',
  )
  assert.deepEqual(
    belowFieldsFor([b], forest, undefined, undefined, {}, derive),
    belowFieldsFor([b], forest),
    '块下属性行：带 derive 与不带 derive 必须相同',
  )
})

test('③ 引述组尾：只标「下一行不属于同一组」的那一行', () => {
  const quote = (id: string, children: Block[] = []): Block => mk(id, children, { _type: QUOTE_TYPE })
  const tails = (roots: Block[]): string[] =>
    [...quoteTailIds(visibleRows(doc(roots)))].sort()

  // 一个引述组后面接普通块：组尾＝组里最后一行
  assert.deepEqual(tails([quote('q', [mk('a'), mk('b')]), mk('n')]), ['b'])

  // 两个引述块相邻：两组各自收尾——第一组的最后一行不能被第二组的抬头「续上」
  assert.deepEqual(tails([quote('q1', [mk('a')]), quote('q2', [mk('b')])]), ['a', 'b'])

  // 嵌套引述：内层自成一组，外层在「内层抬头」之前先收尾
  assert.deepEqual(tails([quote('outer', [mk('c'), quote('inner', [mk('d')])])]), ['c', 'd'])

  // 没有引述就没有组尾（普通块相邻不需要缺口）
  assert.deepEqual(tails([mk('x'), mk('y')]), [])
})

test('段尾：每一段的最后一个可见行都是尾块（页面单段／日记流多段／折叠后）', () => {
  const ids = (roots: Block[], folded?: Record<string, boolean>): string[] =>
    [
      ...sectionTailIds(
        visibleRows({ roots, ...(folded ? { folded } : {}) }).filter((r) => !r.hidden),
      ),
    ].sort()
  // 单段页面：最后一行是尾块
  assert.deepEqual(ids([mk('p', [mk('c'), mk('tail')])]), ['tail'])
  // 多段日记流：每一段（天）各自有尾块，不是只看全屏最后一行
  assert.deepEqual(
    ids([mk('today', [mk('t-c'), mk('t-tail')]), mk('past', [mk('p-c'), mk('p-tail')]), mk('old')]),
    ['old', 'p-tail', 't-tail'],
  )
  // 折叠后子行不可见：折叠段的尾块退到根行自己
  assert.deepEqual(
    ids([mk('today', [mk('t-c'), mk('t-tail')]), mk('past', [mk('p-c'), mk('p-tail')])], { today: true }),
    ['p-tail', 'today'],
  )
  // 空文档没有尾块
  assert.deepEqual(ids([]), [])
})
