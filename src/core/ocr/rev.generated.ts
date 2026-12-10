/**
 * **生成文件，不要手改** —— `node scripts/gen-ocr-rev.mjs`（`pnpm gen:ocr-rev`）。
 *
 * `OCR_REV` = sha256(模型文件 + 字典 + `pipeline.ts` 的导出值) 的前 32 位。换模型／改管线常量
 * 之后重跑本脚本并提交；`tests/ocr-rev.test.ts` 断言它与随包产物一致。
 */
export const OCR_REV = 942812240
export const OCR_REV_DIGEST = '38322c5057cdeab242c7342f80498ff584bd31e68ee47bb05289e6c9d92f77b3'
/** 随包文件字节数（开着就是这份快照；用来在诊断里快速认出「模型被换过」） */
export const OCR_ARTIFACT_SIZES = {
  detonnx: 9880512,
  reconnx: 21159378,
  dicttxt: 74947,
} as const
