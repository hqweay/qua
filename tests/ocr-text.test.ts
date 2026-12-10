/**
 * 「什么算可搜索文本」：core 独占的判据（端口只给行与置信度）。
 *
 * 三条边界：低于阈值的行丢掉（模型噪声）、空白行丢掉（线框也吐空行）、
 * 一行都没有时是 `''`（空图 = done，不是失败）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OCR_MIN_CONFIDENCE } from '../src/core/ocr/pipeline.ts'
import { ocrTextFromLines } from '../src/core/ocr/text.ts'

test('低置信度行丢弃，其余按行 join', () => {
  const text = ocrTextFromLines([
    { text: '合同号 123', confidence: 0.9 },
    { text: '噪声', confidence: OCR_MIN_CONFIDENCE - 0.01 },
    { text: '甲方：某公司', confidence: OCR_MIN_CONFIDENCE },
  ])
  assert.equal(text, '合同号 123\n甲方：某公司')
})

test('空白行与纯空白文本不产行', () => {
  assert.equal(ocrTextFromLines([{ text: '   ', confidence: 1 }, { text: '', confidence: 1 }]), '')
  assert.equal(ocrTextFromLines([{ text: ' 字 ', confidence: 1 }]), '字')
})

test('一行都没有 ⇒ 空串（算过、没有字）', () => {
  assert.equal(ocrTextFromLines([]), '')
})
