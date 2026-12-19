/**
 * **一片森林引用到的资产**：三个来源一个都不能漏。
 *
 * 判据：**只被 asset 类属性引用的文件，必须进同步集合**——否则它从没上传过，
 * 新设备拉到的是「资产缺失」，而字节还在原机器上。这条是 2026-12-03 补的缺陷：
 * 收集器原先只认 `_asset` 与正文原子，asset 类属性（注册 kind，值即 hash）被漏掉。
 *
 * 另两条边界：
 *   · 外链（`http(s)://…`）不收——不需要搬字节，与显示面共用 `assetRefKindOf` 的判据；
 *   · 软删的块照收——块在回收站里、也会被恢复，它的资产不该在新设备上缺失。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import { normalizeOrds } from '../src/core/model/order.ts'
import { assetRefsOfForest } from '../src/core/sync/asset-refs.ts'
import { blockRefsAsset } from '../src/core/props/props.ts'
import { coverAssetOf } from '../src/core/views/cover.ts'

const H1 = 'a'.repeat(32)
const H2 = 'b'.repeat(32)
const H3 = 'c'.repeat(32)

/** 只把 `assetField` 当作 asset 类属性（模拟定义表） */
const isAssetProp = (name: string): boolean => name === 'assetField'

function forest(...blocks: Block[]): Block[] {
  normalizeOrds(blocks)
  return blocks
}

test('图片块的身体（`_asset`）进集合', () => {
  const b = mkBlock('图')
  b.props = { _asset: H1 }
  assert.deepEqual(assetRefsOfForest(forest(b)), [H1])
})

test('正文里的行内原子进集合', () => {
  const b = mkBlock([{ id: 'r1', t: 'asset', asset: H2 }])
  assert.deepEqual(assetRefsOfForest(forest(b)), [H2])
})

test('asset 类属性（单值）进集合 —— 只被它引用的文件也不再漏', () => {
  const b = mkBlock('块')
  b.props = { assetField: H3 }
  // 不给判据 ⇒ 收不到（诚实降级）；给了 ⇒ 必须收到
  assert.deepEqual(assetRefsOfForest(forest(b)), [], '没有定义表时只收前两个来源')
  assert.deepEqual(assetRefsOfForest(forest(b), { isAssetProp }), [H3], '有定义表时收得到')
})

test('asset 类属性（多值）逐项进集合', () => {
  const b = mkBlock('块')
  b.props = { assetField: [H1, H2] }
  assert.deepEqual(assetRefsOfForest(forest(b), { isAssetProp }).sort(), [H1, H2].sort())
})

test('非 asset 类属性里的字符串不当资产（不猜形状）', () => {
  const b = mkBlock('块')
  b.props = { note: H1, assetField: H2 }
  assert.deepEqual(assetRefsOfForest(forest(b), { isAssetProp }), [H2], '只有 assetField 那格被收')
})

test('外链不收：不需要搬字节', () => {
  const b = mkBlock('块')
  b.props = { _asset: 'https://example.com/pic.png', assetField: 'http://example.com/a.png' }
  assert.deepEqual(assetRefsOfForest(forest(b), { isAssetProp }), [])
})

test('软删的块照收：回收站里的块也会被恢复', () => {
  const b = mkBlock('图')
  b.props = { _asset: H1, _deletedAt: 1000 }
  assert.deepEqual(assetRefsOfForest(forest(b)), [H1])
})

test('去重：同一 hash 被多处引用只出现一次', () => {
  const a = mkBlock('图')
  a.props = { _asset: H1, assetField: H1 }
  const b = mkBlock([{ id: 'r1', t: 'asset', asset: H1 }])
  assert.deepEqual(assetRefsOfForest(forest(a, b), { isAssetProp }), [H1])
})

test('子树里的块也收（不是只扫顶层）', () => {
  const child = mkBlock('子')
  child.props = { _asset: H2 }
  const parent = mkBlock('父')
  parent.children.push(child)
  assert.deepEqual(assetRefsOfForest(forest(parent)), [H2])
})

test('画廊封面钉在 asset 栏：封面读到的 owned 资产也进同步集合', () => {
  const card = mkBlock('卡')
  card.props = { assetField: H3 }
  assert.equal(coverAssetOf(card, 'assetField'), H3, '封面取钉栏的第一枚引用')
  assert.deepEqual(assetRefsOfForest(forest(card), { isAssetProp }), [H3])
})

test('嵌入目标里的资产：目标块在森林里（含子块与软删）就进集合', () => {
  const target = mkBlock('被嵌入')
  target.props = { _asset: H1, _deletedAt: 9 }
  const embed = mkBlock('露面')
  embed.props = { _embed: { block: target.id, view: '' } }
  const parent = mkBlock('父')
  parent.children.push(embed, target)
  assert.deepEqual(assetRefsOfForest(forest(parent)), [H1])
})

test('blockRefsAsset：三种露面共用一条判据（身体槽／正文原子／属性值）', () => {
  /**
   * 判据是「画面上有没有引用这份字节」，不是「这种块类型通常怎么引用」：
   * 三处重画面（装配层扫森林、卡片视图、平表）必须对同一块给出同一答案，
   * 否则图到了而某一面不重画——症状就是「刷新后才显示」的那一类。
   */
  const body = mkBlock('图')
  body.props = { _asset: H1 }
  const inline = mkBlock([{ id: 'r1', t: 'asset', asset: H2 }])
  const prop = mkBlock('块')
  prop.props = { note: H3, many: [H2] }

  assert.equal(blockRefsAsset(body, H1), true, '图片块的身体槽')
  assert.equal(blockRefsAsset(inline, H2), true, '正文行内原子')
  assert.equal(blockRefsAsset(prop, H3), true, '单值属性')
  assert.equal(blockRefsAsset(prop, H2), true, '多值属性里的一项')
  assert.equal(blockRefsAsset(prop, H1), false, '没引用的 hash 不算')
})
