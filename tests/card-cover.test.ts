/**
 * **卡片的脸**（`core/views/cover.ts`）：这一块拿哪一张图当封面。
 *
 * 断言的是**判据**，不是渲染：一块有四个投影（行／身体槽／属性值／子块），脸取
 * 「离块最近的那一枚图」。图片块的图在身体槽里——只扫正文会把它画成一张文字卡，
 * 而卡片视图存在的意义正好相反。
 *
 * ⚠️ 子块里的图**不在这里**：工作集模式下子级可能还没装载，扫它就是「这次有封面、
 *    下次没有」。这条留白是有意的（要它得先给装载一条维度）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { coverAssetOf, mkBlock } from '../src/core/index.ts'

/** 资产 hash 的形状判据是「16 位以上十六进制」（与资产库同一份） */
const H = (c: string): string => c.repeat(16)

test('图片块：身体槽就是脸，说明行里的图不抢', () => {
  const b = mkBlock(
    [
      { id: 'r1', t: 'text', v: '这一行是说明' },
      { id: 'r2', t: 'asset', asset: H('a') },
    ],
    { props: { _type: 'core/asset', _asset: H('b') } },
  )
  assert.equal(coverAssetOf(b), H('b'), '块本身就是那张图：脸来自身体，不是行')
})

test('文字块：说明行里贴了图就取第一枚', () => {
  const b = mkBlock([
    { id: 'r1', t: 'text', v: '正文' },
    { id: 'r2', t: 'asset', asset: H('c') },
    { id: 'r3', t: 'asset', asset: H('d') },
  ])
  assert.equal(coverAssetOf(b), H('c'))
})

test('没有图就没有脸（不留空框）', () => {
  assert.equal(coverAssetOf(mkBlock('纯文字')), '')
})

test('钉一栏：只认那一栏，多值取第一枚', () => {
  const b = mkBlock(
    [
      { id: 'r1', t: 'text', v: '页' },
      { id: 'r2', t: 'asset', asset: H('a') },
    ],
    { props: { pCover: [H('c'), H('d')] } },
  )
  assert.equal(coverAssetOf(b, 'pCover'), H('c'), '钉了就只认那一栏（行里那张不算）')
})

test('钉的栏空了就没有封面：不退回自动', () => {
  const b = mkBlock([{ id: 'r1', t: 'asset', asset: H('a') }], { props: { pCover: '' } })
  assert.equal(coverAssetOf(b, 'pCover'), '', '退回自动会谎称脸来自那一栏')
})

test('钉的栏是外链：外链地址本身就是脸', () => {
  const b = mkBlock('书', { props: { pCover: 'https://example.com/cover.png' } })
  assert.equal(coverAssetOf(b, 'pCover'), 'https://example.com/cover.png')
})
