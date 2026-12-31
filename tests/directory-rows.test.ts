/**
 * 目录卡的面内过滤与显示排序判据（零 DOM）。
 *
 * 钉的是决策的形状：过滤只按块名、空白词放行；排序按一级段——根之间按名/时间、
 * 子树整段跟随，平铺面每行一段即全排；同值按 id 稳定；`default` 不改索引先序。
 * 行对象原样穿过——多父块在归属树里出现多次，按 id 重建会塌成一行。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/core/index.ts'
import { mkBlock } from '../src/core/index.ts'
import { directoryPage, directoryPageBudget, directoryRowsByKey, filterDirectoryRows, sortDirectoryRows } from '../src/core/views/directory-rows.ts'
import { belongsRowRenderSignature } from '../src/ui/cards/belongs-tree.ts'

const named = (id: string, name: string, created = 0): Block =>
  mkBlock('', { id, created, props: { _aliases: [name] } })
const rowOf = (b: Block) => ({ block: b, depth: 0 })


const ids = (rows: readonly { block: { id: string } }[]) => rows.map((r) => r.block.id)

const forest = [named('b1', 'Alpha'), named('b2', 'beta'), named('b3', 'Gamma'), named('b4', '阿尔法')].map(rowOf)
const find = (id: string) => forest.find((r) => r.block.id === id)?.block

test('目录分页：只交付请求批次，仍报告过滤结果总量并可继续', () => {
  const first = directoryPage(forest, 2)
  assert.deepEqual(ids(first.rows), ['b1', 'b2'])
  assert.deepEqual({ shown: first.shown, total: first.total, hasMore: first.hasMore }, { shown: 2, total: 4, hasMore: true })
  const last = directoryPage(forest, 20)
  assert.deepEqual(ids(last.rows), ['b1', 'b2', 'b3', 'b4'])
  assert.deepEqual({ shown: last.shown, total: last.total, hasMore: last.hasMore }, { shown: 4, total: 4, hasMore: false })
})

test('目录分页：空目录渲染后增长仍保留首批预算', () => {
  const budget = 80
  const empty = directoryPage([], directoryPageBudget(budget, 0, 80))
  assert.equal(empty.shown, 0)
  const grown = directoryPage(forest, directoryPageBudget(budget, forest.length, 80))
  assert.equal(grown.shown, forest.length, '增长后不会因空目录曾经显示 0 行而仍显示 0 行')
  assert.equal(directoryPageBudget(160, 5, 80), 80, '收缩后预算回到一批，不携带超出总量的扩页额度')
})

test('目录分页：同一块的不同归属行保留独立 key', () => {
  const block = named('shared', 'Shared')
  const rows = [
    { block, depth: 1, parentId: 'left' },
    { block, depth: 1, parentId: 'right' },
  ]
  const nested = { block: named('leaf', 'Leaf'), parentId: block.id, depth: 2 }
  const occurrences = [rows[0]!, nested, rows[1]!, { ...nested }]
  assert.deepEqual([...directoryRowsByKey(occurrences).values()], occurrences, '上级多父时，同一条下级边也出现两次')
  assert.deepEqual(directoryPage(rows, 1).rows, [rows[0]])
  assert.deepEqual(directoryPage(rows, 2).rows, rows)
})

test('目录过滤：空白词放行全部', () => {
  assert.deepEqual(ids(filterDirectoryRows(forest, '', find)), ['b1', 'b2', 'b3', 'b4'])
  assert.deepEqual(ids(filterDirectoryRows(forest, '   ', find)), ['b1', 'b2', 'b3', 'b4'])
})

test('目录过滤：只按块名、不区分大小写、命中子串', () => {
  assert.deepEqual(ids(filterDirectoryRows(forest, 'alp', find)), ['b1'])
  assert.deepEqual(ids(filterDirectoryRows(forest, 'ALP', find)), ['b1'], '大写词命中小写名')
  assert.deepEqual(ids(filterDirectoryRows(forest, '阿尔', find)), ['b4'])
})

test('目录过滤：不搜正文——正文命中而名字不含不算命中', () => {
  const bodyOnly = rowOf(mkBlock('needle in body', { id: 'bx', props: { _aliases: ['标题'] } }))
  assert.deepEqual(filterDirectoryRows([bodyOnly], 'needle', find), [])
})

const aliased = (id: string, aliases: string[]): { block: Block; depth: number } => ({
  block: mkBlock('', { id, props: { _aliases: aliases } }),
  depth: 0,
})

test('目录过滤：副别名也能搜中（地址是全部别名，不是只有主名）', () => {
  const rows = [aliased('p1', ['主名', '副别名']), aliased('p2', ['Project Plan', 'ai-notes'])]
  assert.deepEqual(ids(filterDirectoryRows(rows, '副别', undefined)), ['p1'], '副别名子串命中')
  assert.deepEqual(ids(filterDirectoryRows(rows, 'notes ai', undefined)), ['p2'], '多词在同一个副别名里全含')
  assert.deepEqual(ids(filterDirectoryRows(rows, 'ＡＩ', undefined)), ['p2'], '全角查询经 NFKC 折叠后命中副别名')
})

test('目录过滤：多词不跨别名凑词；路径段命中看全名', () => {
  const rows = [aliased('p1', ['项目', '计划表']), aliased('p2', ['其他', '组/子名'])]
  assert.deepEqual(filterDirectoryRows(rows, '项目 计', undefined), [], '一个词在主名、一个在副名 ⇒ 不凑成一页')
  assert.deepEqual(ids(filterDirectoryRows(rows, '组', undefined)), ['p2'], '命中落在全名的中间路径段')
  assert.deepEqual(ids(filterDirectoryRows(rows, '子名', undefined)), ['p2'], '命中落在叶子')
})

test('目录排序：仍按主名排——副别名只管搜得到，不管排到哪', () => {
  const rows = [aliased('z', ['Zulu', 'aaa']), aliased('a', ['Alpha', 'zzz'])]
  assert.deepEqual(ids(sortDirectoryRows(rows, 'name')), ['a', 'z'], '排位看主名，不看副别名')
})

test('目录过滤：行对象原样穿过，多父块的多行不塌成一行', () => {
  const b = named('multi', 'Shared')
  const rows = [{ block: b, depth: 0 }, { block: b, depth: 1 }]
  const out = filterDirectoryRows(rows, 'shared')
  assert.deepEqual(out.map((r) => r.depth), [0, 1])
  assert.equal(out[0], rows[0], '同一行引用')
  assert.equal(out[1], rows[1], '同一行引用')
})

test('目录排序：default 保持先序，不改数组', () => {
  const before = forest.slice()
  assert.deepEqual(ids(sortDirectoryRows(forest, 'default', find)), ['b1', 'b2', 'b3', 'b4'])
  assert.deepEqual(forest, before, '不就地改原数组')
})

test('目录排序：按名用块名，同值按 id 稳定', () => {
  const dup = [rowOf(named('z', 'Same')), rowOf(named('a', 'Same'))]
  assert.deepEqual(ids(sortDirectoryRows(dup, 'name')), ['a', 'z'])
  const mixed = [rowOf(named('1', 'beta')), rowOf(named('2', 'Alpha'))]
  assert.deepEqual(ids(sortDirectoryRows(mixed, 'name')), ['2', '1'])
})

test('目录排序：按时间用 created，同值按 id 稳定', () => {
  const timed = [rowOf(named('late', 'A', 200)), rowOf(named('early', 'B', 100)), rowOf(named('tie', 'C', 200))]
  assert.deepEqual(ids(sortDirectoryRows(timed, 'time')), ['early', 'late', 'tie'])
})

test('目录排序：一级段整段跟随根，子树内部次序不变', () => {
  // 先序：Z(root)+z1(child), A(root)+a1(child)。按名排 ⇒ A 段到前，段内仍 a1 跟 A。
  const zRoot = named('z', 'Zulu'), zKid = named('zk', 'z kid')
  const aRoot = named('a', 'Alpha'), aKid = named('ak', 'a kid')
  const rows = [
    { block: zRoot, depth: 0 },
    { block: zKid, depth: 1 },
    { block: aRoot, depth: 0 },
    { block: aKid, depth: 1 },
  ]
  assert.deepEqual(ids(sortDirectoryRows(rows, 'name')), ['a', 'ak', 'z', 'zk'])
  assert.deepEqual(sortDirectoryRows(rows, 'name').map((r) => r.depth), [0, 1, 0, 1], '每棵树的深度结构不变')
})

test('目录排序：过滤后的孤儿行留在原位，不参与排', () => {
  // 根 P 被过滤掉，只剩它的孩子 c（depth=1）在前；根 A 在后。按名排 A 仍不能越过孤儿。
  const orphan = named('c', 'aaa orphan'), root = named('a', 'zzz root')
  const rows = [{ block: orphan, depth: 1 }, { block: root, depth: 0 }]
  const out = sortDirectoryRows(rows, 'name')
  assert.deepEqual(ids(out), ['c', 'a'], '孤儿段留在最前')
})

test('目录排序：平铺面每行一段 ⇒ 全排', () => {
  const flat = [rowOf(named('1', 'beta')), rowOf(named('2', 'Alpha')), rowOf(named('3', 'mid'))]
  assert.deepEqual(ids(sortDirectoryRows(flat, 'name')), ['2', '1', '3'])
})

test('目录行复用：同毫秒改图标必须换绘制签名', () => {
  const first = mkBlock('', { id: 'icon-row', modified: 7, props: { _icon: 'lucide:star' } })
  const next = { ...first, props: { ...first.props, _icon: 'lucide:heart' } }
  assert.notEqual(
    belongsRowRenderSignature(first, '同一页', false, ''),
    belongsRowRenderSignature(next, '同一页', false, ''),
    '图标值变化不能被相同 modified 时间戳遮住',
  )
})
