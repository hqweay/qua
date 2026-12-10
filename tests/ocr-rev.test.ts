/**
 * **`OCR_REV` 从产物算，不靠手记**。
 *
 * 换模型／改管线常量必须换 rev，否则新旧文本混在同一列里、谁都不知道哪份是哪份。
 * 这条断言就是「忘了重跑生成脚本」的机器判据：提交进来的常量必须等于现算的值。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { computeOcrRev, OCR_ARTIFACTS, OCR_MODEL_DIR, readGenerated } from '../scripts/gen-ocr-rev.mjs'
import { OCR_ARTIFACT_SIZES, OCR_REV, OCR_REV_DIGEST } from '../src/core/ocr/rev.generated.ts'

test('生成的 OCR_REV 与「模型字节 + pipeline 常量」现算的一致', async () => {
  const computed = await computeOcrRev()
  const generated = readGenerated()
  assert.equal(generated.rev, computed.rev)
  assert.equal(generated.digest, computed.digest)
  assert.equal(OCR_REV, computed.rev)
  assert.equal(OCR_REV_DIGEST, computed.digest)
})

test('随包文件就是生成时那一份（字节数对得上）', () => {
  const sizes: Record<string, number> = {
    detonnx: statSync(join(OCR_MODEL_DIR, 'det.onnx')).size,
    reconnx: statSync(join(OCR_MODEL_DIR, 'rec.onnx')).size,
    dicttxt: statSync(join(OCR_MODEL_DIR, 'dict.txt')).size,
  }
  assert.deepEqual({ ...OCR_ARTIFACT_SIZES }, sizes)
  for (const name of OCR_ARTIFACTS) assert.ok(statSync(join(OCR_MODEL_DIR, name)).size > 0)
})
