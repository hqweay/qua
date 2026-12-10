/**
 * 「什么算可搜索文本」——**core 独占的判据**。
 *
 * 端口交回来的行是模型的产物（上游 `calculateBox` 已经按 `mean ≥ 0.5` 过滤并合并同中线）。
 * 这里仍再过一次：模型或管线升级后阈值组合会变，
 * 而「什么进索引」不该随库的实现漂移——口径只在这一处。
 *
 * 三件事，都在这里：
 *   · 低置信度行丢弃（`ocr.minConfidence`）；
 *   · 去空白行（模型对图里的线框也会吐一行空串）；
 *   · 按行 join（一图一列文本；行序由 worker 按纵向位置排好）。
 *
 * 返回 `''` ＝ 算过、确实没有可搜索的字（空白图）。调用方据此写 `ocr_text=''`，
 * 那是 done 的一种，不是失败。
 */
import { OCR_MIN_CONFIDENCE } from './pipeline.ts'
import type { OcrLine } from './port.ts'

export function ocrTextFromLines(lines: readonly OcrLine[]): string {
  const kept: string[] = []
  for (const line of lines) {
    const text = line.text.trim()
    if (text === '') continue
    if (!(line.confidence >= OCR_MIN_CONFIDENCE)) continue
    kept.push(text)
  }
  return kept.join('\n')
}
