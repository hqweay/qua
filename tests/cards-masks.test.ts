/** 图片遮挡：框是卡、复制是新图、落盘形状挡坏数据、旧库照样打得开。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cardsOf } from '../src/core/cards/card.ts'
import { isMaskList, isQuiz, maskFrom, masksOf, moveMask, quizRestOf, sizeMask, type Mask } from '../src/core/cards/masks.ts'
import { normalizeCardPrefs } from '../src/core/cards/prefs.ts'
import { cardRowsOf } from '../src/core/cards/rows.ts'
import { addReview } from '../src/core/cards/write.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { migrateWorkspace } from '../src/core/migrations/workspace.ts'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { cloneSubtree } from '../src/core/model/tree.ts'

const mask = (id: string, x = 0.1): Mask => ({ id, x, y: 0.2, w: 0.3, h: 0.1 })
const image = (...ids: string[]): Block => mkBlock('', { props: { _type: 'core/asset', _asset: 'h', _masks: ids.map((id, i) => mask(id, i / 10)) } })
const rowsOf = (kb: MemoryKb) => cardRowsOf(kb.store.blocks, 0.9, (id) => kb.get(id), () => '页')

test('一个框一张卡；各记各的进度；删掉一个框，别的不受影响', () => {
  const b = image('m1', 'm2')
  const kb = new MemoryKb(new BlockStore([b]))
  assert.deepEqual(cardsOf(b, []).map((c) => [c.id, c.kind]), [['m1', 'mask'], ['m2', 'mask']])
  kb.tx((tx) => addReview(tx, kb.get(b.id)!, 'm2', 3, 1000, 0.9))
  assert.deepEqual(rowsOf(kb).map((r) => r.memory !== undefined), [false, true])
  kb.tx((tx) => tx.setProp(b.id, '_masks', [mask('m2')]))
  assert.deepEqual(rowsOf(kb).map((r) => [r.id, r.memory !== undefined]), [['m2', true]])
  assert.match(rowsOf(kb)[0]!.front, /1/)
})

test('复制一张图：框换新 id，从零学起，原图不动', () => {
  const b = image('m1', 'm2')
  const copy = cloneSubtree(b).block
  assert.equal(new Set([...masksOf(b), ...masksOf(copy)].map((m) => m.id)).size, 4)
  assert.deepEqual(masksOf(copy).map((m) => [m.x, m.w]), masksOf(b).map((m) => [m.x, m.w]))
  assert.equal(isMaskList(copy.props!._masks), true)
})

test('落盘形状：空表、重 id、出界、零大小都不收；读的时候坏一个只丢一个', () => {
  assert.equal(isMaskList([mask('a'), mask('b')]), true)
  for (const bad of [[], [mask('a'), mask('a')], [{ ...mask('a'), x: 1.2 }], [{ ...mask('a'), w: 0 }], [{ ...mask('a'), y: NaN }], 'x']) assert.equal(isMaskList(bad), false)
  assert.deepEqual(masksOf(mkBlock('', { props: { _masks: [mask('a'), { id: 'b' }] } })).map((m) => m.id), ['a'])
  assert.deepEqual([isQuiz({ rest: 'hide' }), isQuiz({ rest: 'x' }), isQuiz([]), isQuiz(null)], [true, false, false, false])
})

test('抽法：块上定过的优先，没定就是 undefined 跟着设置；设置坏值回默认', () => {
  assert.equal(quizRestOf(mkBlock('', { props: { _quiz: { rest: 'show' } } })), 'show')
  assert.equal(quizRestOf(mkBlock('')), undefined)
  const d = normalizeCardPrefs({ maskRest: 'show', clozeRest: 9 })
  assert.deepEqual([d.maskRest, d.clozeRest], ['show', 'show'])
  assert.equal(normalizeCardPrefs({}).maskRest, 'hide')
})

test('画框：反着拖一样，拖出图外收在边上，点一下不算；移动和改大小都不出图', () => {
  assert.deepEqual(maskFrom(0.5, 0.75, 0.25, 0.5), { x: 0.25, y: 0.5, w: 0.25, h: 0.25 })
  assert.deepEqual(maskFrom(0.75, 0.75, 2, 2), { x: 0.75, y: 0.75, w: 0.25, h: 0.25 })
  assert.equal(maskFrom(0.5, 0.5, 0.501, 0.9), null)
  const far = moveMask(mask('a'), 9, -9)
  assert.deepEqual([far.x, far.y], [0.7, 0])
  const big = sizeMask({ id: 'a', x: 0.5, y: 0.5, w: 0.25, h: 0.25 }, 9, -9)
  assert.equal(big.w, 0.5)
  assert.ok(big.h > 0 && big.h < 0.05)
  assert.equal(isMaskList([far, { ...big, id: 'b' }]), true)
})

test('上一版的库无损抬版', () => {
  const blocks = [mkBlock('原样')]
  assert.deepEqual(migrateWorkspace({ version: 61, blocks }, 63), { version: 63, blocks })
})
