/**
 * **图片属性的取值规则与行图标**。
 *
 * 一张图片属性仍只存一份值：旧单值字符串可直接读成一张；单值定义加图是替换，
 * 多值定义按追加顺序去重并落成数组。基数只由定义配置改，值控件不碰定义。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hasIconName } from '../src/view/icons.ts'
import {
  assetGalleryAppend,
  assetGalleryMove,
  assetGalleryRemove,
  assetGalleryShape,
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

test('图片属性追加：单值定义永远是替换，不会写入第二张或升多值', () => {
  assert.deepEqual(assetGalleryAppend(undefined, [a], 'one'), { refs: [a], value: a })
  // 单值已有旧图：再选一张是替换，只取第一张
  assert.deepEqual(assetGalleryAppend(a, [b], 'one'), { refs: [b], value: b })
  assert.deepEqual(assetGalleryAppend(a, [b, c], 'one'), { refs: [b], value: b })
  assert.deepEqual(assetGalleryAppend(a, [a], 'one'), { refs: [a], value: a })

  // 多值定义：即使只有一张也写数组；重复引用不重复追加
  assert.deepEqual(assetGalleryAppend(undefined, [a], 'many'), { refs: [a], value: [a] })
  assert.deepEqual(assetGalleryAppend([a, b], [c, a], 'many'), {
    refs: [a, b, c],
    value: [a, b, c],
  })
})

test('形状归一：单值只留一张，多值去重保序', () => {
  assert.deepEqual(assetGalleryShape([a, b], 'one'), { refs: [a], value: a })
  assert.deepEqual(assetGalleryShape([a, b, a], 'many'), { refs: [a, b], value: [a, b] })
  assert.deepEqual(assetGalleryShape([], 'many'), { refs: [], value: undefined })
})

test('图片属性拖拽重排：多值按目标下标搬动并保序，单值定义不动', () => {
  assert.deepEqual(assetGalleryMove([a, b, c], 1, 0, 'many'), {
    refs: [b, a, c],
    value: [b, a, c],
  })
  assert.deepEqual(assetGalleryMove([a, b, c], 0, 2, 'many'), {
    refs: [b, c, a],
    value: [b, c, a],
  })
  assert.deepEqual(assetGalleryMove(a, 0, 1, 'one'), { refs: [a], value: a }, '单值定义不重排')
  assert.deepEqual(assetGalleryMove([a, b], 0, 0, 'many'), { refs: [a, b], value: [a, b] })
  assert.deepEqual(assetGalleryMove([a, b], 0, 5, 'many'), { refs: [a, b], value: [a, b] }, '越界是空操作')
  assert.deepEqual(assetGalleryMove([a, b], -1, 0, 'many'), { refs: [a, b], value: [a, b] })
})

test('图片属性移除：多值摘一张仍写数组，摘空即清值；单值摘掉最后一张回到空', () => {
  assert.deepEqual(assetGalleryRemove([a, b, c], 1, 'many'), {
    refs: [a, c],
    value: [a, c],
  })
  assert.deepEqual(assetGalleryRemove([a], 0, 'many'), { refs: [], value: undefined })
  assert.deepEqual(assetGalleryRemove(a, 0, 'one'), { refs: [], value: undefined })
  // 旧单值定义里已经躺着两项数组：摘成一项后按单值归一成字符串
  assert.deepEqual(assetGalleryRemove([a, b], 0, 'one'), { refs: [b], value: b })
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
