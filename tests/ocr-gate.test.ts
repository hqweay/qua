/**
 * OCR 的两个谓词：**该不该算**（needsOcr）与**能不能算**（eligibleOcr）。
 *
 * 它们是同一件事的两个粒度（单 hash 与整库游标）：SQL 里的缺口游标是这两个谓词的
 * 批量形态。这里钉住语义边界，不钉 SQL 字符串。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { eligibleOcr, needsOcr } from '../src/core/ocr/gate.ts'
import { MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS } from '../src/core/infra/assets.ts'

test('needsOcr：行不在 / 没算过 / rev 不符 ⇒ 要算；算过且 rev 相等 ⇒ 不算', () => {
  assert.equal(needsOcr(undefined, 7), true)
  assert.equal(needsOcr({ text: null, rev: null }, 7), true)
  assert.equal(needsOcr({ text: '字', rev: 6 }, 7), true)
  assert.equal(needsOcr({ text: '字', rev: 7 }, 7), false)
  // 空串是 done（空白图），不是「没算过」
  assert.equal(needsOcr({ text: '', rev: 7 }, 7), false)
  // rev 记着但文本空 ⇒ 仍然是 done
  assert.equal(needsOcr({ text: null, rev: 7 }, 7), true)
})

test('eligibleOcr：只认图片、字节与像素都有上限；缺尺寸不算不合格（布局提示不是判据）', () => {
  assert.equal(eligibleOcr({ mime: 'image/png', size: 1024 }), true)
  assert.equal(eligibleOcr({ mime: 'image/jpeg', size: 1024, w: 100, h: 100 }), true)
  assert.equal(eligibleOcr({ mime: 'application/pdf', size: 1024 }), false)
  assert.equal(eligibleOcr({ mime: 'image/png', size: MAX_IMAGE_BYTES + 1 }), false)
  assert.equal(eligibleOcr({ mime: 'image/png', size: 1024, w: 10_000, h: 10_000 }), false)
  assert.equal(
    eligibleOcr({ mime: 'image/png', size: 1024, w: 1, h: MAX_IMAGE_PIXELS }),
    true,
  )
})
