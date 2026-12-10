#!/usr/bin/env node
/**
 * 生成 `src/core/ocr/rev.generated.ts` —— **`OCR_REV` 从产物算，不靠手记**。
 *
 * rev 是整条 `f()` 的修订号：模型文件、字典、管线常量（`pipeline.ts` 的内容）任何一项变，
 * 文本就可能变；rev 变了，存量行按缺口游标逐行补算。手记 bump 的失败形态是静默的
 * （换了模型忘了改一个数 ⇒ 新旧文本混在同一列，谁也不记得哪份是哪份），
 * 所以这里让它**不可能忘**：哈希是产物算出来的。
 *
 * 用法：`node scripts/gen-ocr-rev.mjs`（`pnpm gen:ocr-rev`）。改了模型或 `pipeline.ts`
 * 之后重跑并一起提交；`tests/ocr-rev.test.ts` 会断言「提交进来的常量 == 现算的值」。
 *
 * 为什么哈希的是 `pipeline.ts` 的**导出值**而不是源文本：注释改动不该让全库重算
 * （改了「为什么」没改「算什么」，文本不会变）。导出清单自动收集——新增一个常量
 * 而忘了写进清单这种事，不可能发生。
 */
import { createHash } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
export const OCR_MODEL_DIR = join(ROOT, 'public/ocr')
export const OCR_PIPELINE_FILE = join(ROOT, 'src/core/ocr/pipeline.ts')
export const OCR_REV_FILE = join(ROOT, 'src/core/ocr/rev.generated.ts')

/** 随包文件：名字即地址（`public/ocr/` 原样进 `dist/ocr/`） */
export const OCR_ARTIFACTS = ['det.onnx', 'rec.onnx', 'dict.txt']

export async function computeOcrRev() {
  const hash = createHash('sha256')
  // 顺序固定：文件名 + 字节；改名/换内容都会换 rev
  for (const name of OCR_ARTIFACTS) {
    const bytes = readFileSync(join(OCR_MODEL_DIR, name))
    hash.update(`artifact:${name}:${bytes.byteLength}\n`)
    hash.update(bytes)
  }
  /**
   * 管线常量按**导出值**规范化后哈希：键排序，值 JSON 化。注释改了不换 rev，
   * 数值或清单变了才换。
   */
  const pipeline = await import(new URL('../src/core/ocr/pipeline.ts', import.meta.url).href)
  const constants = Object.keys(pipeline)
    .sort()
    .map((k) => [k, pipeline[k]])
  hash.update('pipeline:\n')
  hash.update(JSON.stringify(constants))
  const digest = hash.digest('hex')
  return { rev: parseInt(digest.slice(0, 8), 16) >>> 0, digest }
}

export function readGenerated() {
  const src = readFileSync(OCR_REV_FILE, 'utf8')
  const rev = Number(/export const OCR_REV = (\d+)/.exec(src)?.[1] ?? NaN)
  const digest = /export const OCR_REV_DIGEST = '([0-9a-f]+)'/.exec(src)?.[1] ?? ''
  return { rev, digest }
}

export function renderGenerated({ rev, digest }) {
  const sizes = OCR_ARTIFACTS.map((name) => `  ${name.replace(/[^a-z]/g, '')}: ${statSync(join(OCR_MODEL_DIR, name)).size},`)
  return `/**
 * **生成文件，不要手改** —— \`node scripts/gen-ocr-rev.mjs\`（\`pnpm gen:ocr-rev\`）。
 *
 * \`OCR_REV\` = sha256(模型文件 + 字典 + \`pipeline.ts\` 的导出值) 的前 32 位。换模型／改管线常量
 * 之后重跑本脚本并提交；\`tests/ocr-rev.test.ts\` 断言它与随包产物一致。
 */
export const OCR_REV = ${rev}
export const OCR_REV_DIGEST = '${digest}'
/** 随包文件字节数（开着就是这份快照；用来在诊断里快速认出「模型被换过」） */
export const OCR_ARTIFACT_SIZES = {
${sizes.join('\n')}
} as const
`
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const computed = await computeOcrRev()
  writeFileSync(OCR_REV_FILE, renderGenerated(computed))
  console.log(`[ocr-rev] OCR_REV = ${computed.rev} (${computed.digest.slice(0, 12)}…)`)
}
