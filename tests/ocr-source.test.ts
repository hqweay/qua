/**
 * **组合投影 `ocr`**：一块的图内文字 = 它引用的每份资产文本的拼接。
 *
 * 三个来源一个都不能漏（身体槽／行内原子／asset 类属性）——漏一路的表现是
 * 「这张图明明有字，那块搜不到」，与资产同步漏 `asset` 属性是同一种病。
 * 外链不收；空文本与未算不产行；两块引用同一张图各得一份文本。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock } from '../src/core/model/model.ts'
import { mkPropDef } from '../src/core/props/props.ts'
import { assetHashesOf, ocrSourceTextOf } from '../src/core/search/ocr-source.ts'

const H1 = 'a'.repeat(64)
const H2 = 'b'.repeat(64)
const H3 = 'c'.repeat(64)

const texts = new Map([
  [H1, '第一张图的字'],
  [H2, '第二张图的字'],
])
const textOf = (hash: string): string | undefined => texts.get(hash)

test('身体槽 `_asset` 进投影', () => {
  const b = mkBlock('图')
  b.props = { _asset: H1 }
  assert.deepEqual(assetHashesOf(b), [H1])
  assert.equal(ocrSourceTextOf(b, textOf), '第一张图的字')
})

test('正文行内原子进投影', () => {
  const b = mkBlock([{ id: 'r1', t: 'asset', asset: H2 }])
  assert.deepEqual(assetHashesOf(b), [H2])
  assert.equal(ocrSourceTextOf(b, textOf), '第二张图的字')
})

test('身体与行内的大小写变体归一去重后用规范 hash 读取 OCR', () => {
  const b = mkBlock('混合大小写')
  b.props = { _asset: H1.toUpperCase() }
  b.content.push({ id: 'r1', t: 'asset', asset: `A${'a'.repeat(63)}` })
  const requested: string[] = []
  const text = ocrSourceTextOf(b, (hash) => {
    requested.push(hash)
    return textOf(hash)
  })
  assert.deepEqual(assetHashesOf(b), [H1])
  assert.deepEqual(requested, [H1])
  assert.equal(text, '第一张图的字')
})

test('asset 类属性的值进投影（单值与多值同一条读法）', () => {
  const def = mkPropDef('附件', 'asset')
  const single = mkBlock('一块')
  single.props = { [def.id]: H1 }
  const many = mkBlock('另一块')
  many.props = { [def.id]: [H2, H3] }
  const find = (id: string) => (id === def.id ? def : undefined)
  assert.deepEqual(assetHashesOf(single, find), [H1])
  assert.deepEqual(assetHashesOf(many, find), [H2, H3])
  assert.equal(ocrSourceTextOf(many, textOf, find), '第二张图的字')
})

test('外链不收、未知 hash 不产文本、空文本视作没有字', () => {
  const b = mkBlock('链接')
  b.props = { _asset: 'https://example.com/a.png' }
  assert.deepEqual(assetHashesOf(b), [])
  assert.equal(ocrSourceTextOf(b, textOf), null)

  const unknown = mkBlock('图')
  unknown.props = { _asset: H3 }
  assert.equal(ocrSourceTextOf(unknown, textOf), null)
})

test('多张图按引用序拼接（去重）', () => {
  const b = mkBlock('两张')
  b.props = { _asset: H1 }
  b.content.push({ id: 'r2', t: 'asset', asset: H2 })
  b.content.push({ id: 'r3', t: 'asset', asset: H1 })
  assert.deepEqual(assetHashesOf(b), [H1, H2])
  assert.equal(ocrSourceTextOf(b, textOf), '第一张图的字\n第二张图的字')
})

test('非 asset 类型的属性值不进投影（按定义块的 kind 分派，不按「像不像 hash」猜）', () => {
  const def = mkPropDef('备注', 'text')
  const b = mkBlock('一块')
  b.props = { [def.id]: H1 }
  const find = (id: string) => (id === def.id ? def : undefined)
  assert.deepEqual(assetHashesOf(b, find), [])
})
