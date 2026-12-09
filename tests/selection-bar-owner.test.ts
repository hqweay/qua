/**
 * 划选气泡的所有权：**关闭只关自己持有的那一条**。
 *
 * 两个面（编辑器／阅读面）共用一颗全局气泡；任何一个面的 selectionchange 都会
 * 跑「更新我的气泡」——没有所有权时它会把另一个面的气泡一起关掉，且不报错。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SelectionBarOwner } from '../src/ui/overlay/selection-bar-owner.ts'

test('close 只关自己持有的那一条', () => {
  const o = new SelectionBarOwner()
  o.claim('editor')
  assert.equal(o.release('reader'), false, '阅读面不能关掉编辑器的气泡')
  assert.equal(o.owner(), 'editor', '被拒绝的 release 不改主人')
  assert.equal(o.release('editor'), true)
  assert.equal(o.owner(), null)
  assert.equal(o.release('editor'), false, '已经关掉之后再说一次也是 no-op')
})

test('新主人顶掉旧主人：同一时刻只有一条', () => {
  const o = new SelectionBarOwner()
  o.claim('editor')
  o.claim('reader')
  assert.equal(o.owner(), 'reader')
  assert.equal(o.release('editor'), false)
  assert.equal(o.release('reader'), true)
})

test('不传 owner ＝ 强制释放（关所有浮层的收口）', () => {
  const o = new SelectionBarOwner()
  o.claim('reader')
  assert.equal(o.release(), true)
  assert.equal(o.owner(), null)
  assert.equal(o.release(), true, '空的时候强制释放也不报错')
})
