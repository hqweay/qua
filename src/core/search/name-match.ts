/**
 * 一组「名字」里第一个被查询命中的名字（字符串版判据）。
 *
 * 多词 AND 只在**同一个名字**里全含，不跨名字凑词——与 `matchedNameOf`
 * （块版，认全部别名）是同一条口径，只是对象从块换成了字符串。
 * 空查询 ⇒ `null`：没有「命中名」这回事，调用方按无过滤画。
 *
 * 给不认识块的目录面用（dir-pick 的选项、快速筛选的候选）：一项的显示名
 * 之外还有一组搜索名（全部别名）时，过滤与「命中的是哪个名字」都只认这一份——
 * 只认显示名等于只认主别名，副别名写得进去却搜不到。
 */
import { fuzzyNameTermsMatch } from './pinyin-match.ts'
import { scanTerms } from './query.ts'

export function matchingNameOf(names: readonly string[], input: string): string | null {
  if (scanTerms(input).length === 0) return null
  for (const name of names) {
    if (fuzzyNameTermsMatch(name, input)) return name
  }
  return null
}
