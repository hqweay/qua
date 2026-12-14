/**
 * 搜索结果是**检索模式**，`{text}` 是**查询谓词**；两者能互转的条件很窄。
 *
 * `{text}` 的语义是「作者文本里含这一整段子串」，所以一次搜索只有在满足下面全部条件时
 * 才能被它忠实表达：
 *   · 一个词（空白分词后只有一个；`{text}` 不认多词 AND）；
 *   · 结果来自**正文**（别名/标签/属性/链接/图内文字都不在 `authoredTextOf` 里）；
 *   · 没有拼音命中（`{text}` 不认识发音）。
 *
 * 任何一条不满足，晋升后的查询块都会**静默漏结果**（不是报错，是搜索结果变少）。
 * 判据住在 core 而不是 UI：这是「检索模式 ≠ 查询谓词」的领域规则，不是按钮的样式。
 */
import type { FtsSource } from './sources.ts'

/** 只取判定需要的三格；`HitView` 结构上满足它 */
export interface PromotionHit {
  byPinyin?: boolean
  source?: FtsSource
  sources?: readonly FtsSource[]
}

/**
 * @param term 输入框里的当前词
 * @param queriedTerm 当前结果对应的那个词（输入可能已经改了、结果还没回来）
 * @param hits 当前结果
 */
export function faithfulTextPromotion(
  term: string,
  queriedTerm: string,
  hits: readonly PromotionHit[],
): boolean {
  if (term === '' || term !== queriedTerm) return false
  if (term.trim().split(/\s+/).filter(Boolean).length !== 1) return false
  return hits.every((hit) => {
    if (hit.byPinyin === true) return false
    const sources = hit.sources ?? (hit.source ? [hit.source] : [])
    return sources.length > 0 && sources.every((source) => source === 'content')
  })
}
