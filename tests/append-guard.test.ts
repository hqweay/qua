/**
 * 追加根的退回判据（`view/editor/append-guard.ts`）的纯单测。
 *
 * 钉住「什么时候不许省掉整页对账」：新块带身份、或与已装块有任何方向的引用边。
 * 汇总域只可能是宿主后代或透传引用门：顶层追加碰不到后代，透传门必有新块→旧宿主边，
 * 所以 outgoing 这条同时兜住了 rollup 触达已装行的路径。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, type Block, type Index } from '../src/core/index.ts'
import { appendTouchesExisting } from '../src/view/editor/append-guard.ts'

type GuardEdge = { from: string; to: string; kind: 'inline' }

const b = (id: string, children: Block[] = []): Block => {
  const x = mkBlock('')
  x.id = id
  x.children = children
  return x
}
const edge = (from: string, to: string): GuardEdge => ({ from, to, kind: 'inline' })
const indexOf = (outgoing: [string, GuardEdge[]][], relations: [string, GuardEdge[]][]) =>
  ({ outgoing: new Map(outgoing), relations: new Map(relations) }) as unknown as Pick<Index, 'outgoing' | 'relations'>

test('追加守卫：纯普通块的新天可增量', () => {
  const day = b('d1', [b('c1'), b('c2')])
  assert.equal(appendTouchesExisting(indexOf([], []), [day]), false)
})

test('追加守卫：新块有身份（页/标签/定义）⇒ 退回整页', () => {
  const page = mkBlock('页')
  page.id = 'p1'
  page.props = { _lists: ['page'] }
  const day = b('d1', [page])
  assert.equal(appendTouchesExisting(indexOf([], []), [day]), true)
})

test('追加守卫：新块→旧宿主的引用边（含透传引用门/rollup 域）⇒ 退回整页', () => {
  const day = b('d1', [b('door'), b('c')])
  const idx = indexOf([['door', [edge('door', 'old-host')]]], [])
  assert.equal(appendTouchesExisting(idx, [day]), true)
})

test('追加守卫：旧块→新块的入向边 ⇒ 退回整页；只在新天内部互指可不退', () => {
  const day = b('d1', [b('c1'), b('c2')])
  const incoming = indexOf([], [['c1', [edge('old-ref', 'c1')]]])
  assert.equal(appendTouchesExisting(incoming, [day]), true)
  const internal = indexOf(
    [['c1', [edge('c1', 'c2')]]],
    [['c2', [edge('c1', 'c2')]]],
  )
  assert.equal(appendTouchesExisting(internal, [day]), false)
})
