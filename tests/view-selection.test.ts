/**
 * 视图选择态：**身份集快照**，不是 DOM 行。
 *
 * 这里钉的是批量条赖以成立的三条：
 *   · 行序由渲染器给（Shift 连选按用户看见的顺序，不按 id 字典序）；
 *   · 结果集变了只摘掉没了的人，没变的选择一个不丢；
 *   · 同一集合重复推（大纲每次光标移动都会回调）不触发重画。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { ViewSelection } from '../src/ui/query/view-selection.ts'

test('toggle：单击切换并更新锚点', () => {
  const s = new ViewSelection(() => {})
  s.toggle('a')
  assert.equal(s.has('a'), true)
  assert.deepEqual(s.idsNow(), ['a'])
  s.toggle('b')
  assert.deepEqual(s.idsNow().sort(), ['a', 'b'])
  s.toggle('a')
  assert.equal(s.has('a'), false)
})

test('extendTo：从锚点到目标的可见区间（两个方向都成立）', () => {
  const s = new ViewSelection(() => {})
  const order = ['a', 'b', 'c', 'd', 'e']
  s.toggle('b')
  s.extendTo('d', order)
  assert.deepEqual(order.filter((id) => s.has(id)), ['b', 'c', 'd'])
  s.toggle('a')
  s.extendTo('c', order)
  assert.deepEqual(order.filter((id) => s.has(id)), ['a', 'b', 'c', 'd'])
})

test('extendTo：没有锚点/目标不在行序里 ⇒ 退化成单击', () => {
  const s = new ViewSelection(() => {})
  s.extendTo('b', ['a', 'b'])
  assert.deepEqual(s.idsNow(), ['b'])
  s.extendTo('gone', ['a', 'b'])
  assert.deepEqual(s.idsNow(), ['b', 'gone'])
})

test('selectAll/allOf/someOf：全选以当时 order 为准（快照）', () => {
  const s = new ViewSelection(() => {})
  const order = ['a', 'b', 'c']
  s.selectAll(order)
  assert.equal(s.size, 3)
  assert.equal(s.allOf(order), true)
  assert.equal(s.someOf(order), true)
  // 结果集后来变了：选择是快照，不会自动多出 d
  assert.equal(s.has('d'), false)
  assert.equal(s.allOf(['a', 'b', 'c', 'd']), false)
  s.clear()
  assert.equal(s.size, 0)
  assert.equal(s.someOf(order), false)
})

test('setFromEditor：同一集合不回调；变了整份替换', () => {
  let n = 0
  const s = new ViewSelection(() => n++)
  s.setFromEditor(['a', 'b'])
  assert.equal(n, 1)
  s.setFromEditor(['b', 'a'])
  assert.equal(n, 1, '集合相同 ⇒ 不重画（光标每动一次都会推一次）')
  s.setFromEditor(['c'])
  assert.deepEqual(s.idsNow(), ['c'])
  assert.equal(n, 2)
})

test('prune：摘掉结果集里没了的人，只回调一次', () => {
  let n = 0
  const s = new ViewSelection(() => n++)
  s.selectAll(['a', 'b', 'c'])
  n = 0
  const changed = s.prune(new Set(['a', 'c']))
  assert.equal(changed, true)
  assert.deepEqual(s.idsNow().sort(), ['a', 'c'])
  assert.equal(n, 1)
  assert.equal(s.prune(new Set(['a', 'c'])), false)
  assert.equal(n, 1)
})

test('prune：锚点落了也一起换到剩下的第一项', () => {
  const s = new ViewSelection(() => {})
  s.toggle('a')
  s.toggle('b')
  s.prune(new Set(['b']))
  s.extendTo('b', ['b'])
  assert.deepEqual(s.idsNow(), ['b'])
})

test('批量选择是一种模式，不是「选中数 > 0」：刚进来一条没选也算在选', () => {
  let paints = 0
  const s = new ViewSelection(() => paints++)
  assert.equal(s.picking, false)
  s.begin()
  assert.deepEqual([s.picking, s.size, paints], [true, 0, 1])
  s.begin()
  assert.equal(paints, 1, '已经在里面就不重画')
  s.toggle('a')
  s.toggle('a')
  assert.deepEqual([s.picking, s.size], [true, 0], '点掉最后一条仍留在批量选择里')
  s.clear()
  assert.equal(s.picking, false, '完成＝清空并退出')
})

test('选中的都从结果里消失了就退出；一条没选时结果变化不踢人', () => {
  const s = new ViewSelection(() => {})
  s.begin()
  s.prune(new Set(['b']))
  assert.equal(s.picking, true)
  s.toggle('a')
  s.prune(new Set(['b']))
  assert.equal(s.picking, false)
})

test('大纲块选区推过来的也算进入；推空就退出', () => {
  const s = new ViewSelection(() => {})
  s.setFromEditor(['a'])
  assert.equal(s.picking, true)
  s.setFromEditor([])
  assert.equal(s.picking, false)
})

test('结果空了就退出：不对着空白说「点一条，选一条」', () => {
  const s = new ViewSelection(() => {})
  s.begin()
  assert.equal(s.prune(new Set()), true)
  assert.equal(s.picking, false)
})
