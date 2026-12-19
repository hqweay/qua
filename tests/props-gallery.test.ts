/**
 * **图片属性的多图取值与行图标**。
 *
 * 一张图片属性仍只存一份值：旧单值字符串可直接读成一张，追加第二张才落成数组
 * 并提示把定义切到多值；顺序与去重都在纯函数里定，DOM 层不各自再判一遍。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hasIconName } from '../src/view/icons.ts'
import {
  assetGalleryAppend,
  assetGalleryRemove,
  isImageAssetRow,
} from '../src/ui/block-ui/asset-gallery.ts'
import { propRowIconOf } from '../src/ui/block-ui/props-chrome.ts'

const a = 'a'.repeat(64)
const b = 'b'.repeat(64)
const c = 'https://example.com/c.png'

test('图片属性判定：asset 缺省格式按 image 解释，file/any 与非 asset 不算', () => {
  assert.equal(isImageAssetRow({ kind: 'asset', format: undefined }), true)
  assert.equal(isImageAssetRow({ kind: 'asset', format: 'image' }), true)
  assert.equal(isImageAssetRow({ kind: 'asset', format: 'file' }), false)
  assert.equal(isImageAssetRow({ kind: 'asset', format: 'any' }), false)
  assert.equal(isImageAssetRow({ kind: 'text', format: 'image' }), false)
})

test('图片属性追加：单值定义先写字符串，加到第二张才变数组并提示升多值', () => {
  const first = assetGalleryAppend(undefined, [a], 'one')
  assert.deepEqual(first, { refs: [a], value: a, promoteMany: false })

  // 兼容旧单值字符串：读成一张，再追加第二张仍按写入顺序排
  const second = assetGalleryAppend(a, [b], 'one')
  assert.deepEqual(second, { refs: [a, b], value: [a, b], promoteMany: true })

  // 多值定义：即使只有一张也写数组；重复引用不重复追加
  assert.deepEqual(assetGalleryAppend(undefined, [a], 'many'), {
    refs: [a],
    value: [a],
    promoteMany: false,
  })
  assert.deepEqual(assetGalleryAppend([a, b], [c, a], 'many'), {
    refs: [a, b, c],
    value: [a, b, c],
    promoteMany: false,
  })
  assert.deepEqual(assetGalleryAppend(a, [a], 'one'), {
    refs: [a],
    value: a,
    promoteMany: false,
  })
})

test('图片属性移除：多值摘一张仍写数组，摘空即清值；单值摘掉最后一张回到空', () => {
  assert.deepEqual(assetGalleryRemove([a, b, c], 1, 'many'), {
    refs: [a, c],
    value: [a, c],
    promoteMany: false,
  })
  assert.deepEqual(assetGalleryRemove([a], 0, 'many'), {
    refs: [],
    value: undefined,
    promoteMany: false,
  })
  assert.deepEqual(assetGalleryRemove(a, 0, 'one'), {
    refs: [],
    value: undefined,
    promoteMany: false,
  })
  // 旧单值定义里已经躺着两项数组：摘成一项后按单值归一成字符串
  assert.deepEqual(assetGalleryRemove([a, b], 0, 'one'), {
    refs: [b],
    value: b,
    promoteMany: false,
  })
})

test('属性行图标：按 kind/format 取语义图标且都在图标 catalog 里', () => {
  const kinds = ['text', 'number', 'date', 'checkbox', 'select', 'ref', 'asset'] as const
  for (const kind of kinds) {
    const name = propRowIconOf({ propId: 'p', kind })
    assert.ok(name.startsWith('lucide:'), `${kind} 应有 lucide 图标`)
    assert.equal(hasIconName(name.slice('lucide:'.length)), true, `${kind} 的图标 ${name} 应在 catalog`)
  }
  assert.equal(propRowIconOf({ propId: 'p', kind: 'asset' }), 'lucide:image')
  assert.equal(propRowIconOf({ propId: 'p', kind: 'asset', format: 'file' }), 'lucide:paperclip')
  assert.equal(propRowIconOf({ propId: 'p', kind: 'checkbox' }), 'lucide:circle-check')
  assert.equal(propRowIconOf({ propId: 'p', kind: 'date' }), 'lucide:calendar')
  assert.equal(propRowIconOf({ propId: 'p', kind: 'text', format: 'url' }), 'lucide:link')
  assert.equal(hasIconName('image'), true)
  assert.equal(hasIconName('tag'), true)
})
