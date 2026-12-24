/** 拖一行到缝里落在哪一层：大纲、文档与目录共用的判据。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { landingDepth } from '../src/core/model/landing.ts'

const at = (want: number, o: Partial<Parameters<typeof landingDepth>[0]> = {}) =>
  landingDepth({ prev: 1, next: 1, nests: true, floor: 1, want, held: null, ...o })

test('同层两行之间：竖着拖留在原层，往右拖出一格才成为下级', () => {
  assert.deepEqual([at(1), at(1.4), at(1.7), at(5)], [1, 1, 2, 2])
})

test('上面那一行不收下级（段落）⇒ 往右拖也不缩进', () => {
  assert.equal(at(3, { nests: false }), 1)
})

test('父行与它第一个下级之间只有一个位置', () => {
  assert.deepEqual([at(0, { next: 2 }), at(5, { next: 2 })], [2, 2])
})

test('最后一个下级后面：往左拖逐层退出来，但退不过下一行、也退不出这一段', () => {
  const tail = { prev: 4, next: 2, nests: false }
  assert.deepEqual([at(4, tail), at(3, tail), at(0, tail)], [4, 3, 2])
  assert.equal(at(-3, { prev: 3, next: null, nests: false }), 1)
})

test('手停在分界上轻微抖动不来回翻', () => {
  assert.deepEqual([at(1.55, { held: 1 }), at(1.45, { held: 2 }), at(1.7, { held: 1 })], [1, 2, 2])
})
