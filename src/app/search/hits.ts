/**
 * 一条命中怎么**说**：高亮片段、住哪（祖先链）、来路。
 *
 * 单独成一份的原因：⌘K 浮层与中心搜索面是**同一份搜索的两个尺寸**——
 * 行怎么说只有这一份答案；两处各拼一遍，高亮口径与「住哪」的兜底迟早分叉。
 */
import { blockLabel, copyTextOf, isLibraryDoc, type Block } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { KbClient } from '../../core/kb/types.ts'
import { searchPathLabel } from '../../core/relations/ref.ts'
import { tagNamesOf } from '../../core/search/document.ts'
import { identityFacetOf } from '../../core/search/identity-name.ts'
import { matchedNameOf, matchSourcesOf } from '../../core/search/match-source.ts'
import { assetHashesOf } from '../../core/search/ocr-source.ts'
import { termMatchesText } from '../../core/search/pinyin-match.ts'
import { highlightSnippet, markNameParts, scanTerms, termsMatch } from '../../core/search/query.ts'
import type { FtsSource } from '../../core/search/sources.ts'
import type { SearchHit } from './service.ts'

export interface HitView {
  blockId: string
  /**
   * 高亮片段。正文命中 ⇒ 正文片段；**别名命中** ⇒ 命中的那个名字（正文里没有查询词，
   * 片段不换行就高亮落空）；正文为空 ⇒ 整行用块名——顶层块没有正文，否则看起来像坏了。
   */
  parts: { text: string; mark?: boolean }[]
  /** 住哪：祖先链；顶层块没有祖先，用它自己的名字（否则行里只剩一段正文，认不出出处） */
  hint: string
  /**
   * 命中的来路。
   *
   * 两个来源，按可靠性分先后：FTS 命中时索引已经告诉我们哪一行命中了（`SearchHit.source`）；
   * 扫描降级没有这一格 ⇒ **按同一份来源投影现算**（`matchSourcesOf`）。
   * 不这样做的话，同一个词在 web 与桌面端会得到两种「经由」——一份是答案，一份是空白。
   */
  source?: FtsSource
  /**
   * 结果分组：**页/标签身份命中**（含名字命中与经由正文/属性等来路命中）。
   * 名字命中行已显自己的名字，hint 不再回显；正文等来路命中行仍需 hint 报身份名。
   */
  group?: 'identity'
  /**
   * 贡献了这次命中的**全部来源**（正文、别名、属性…，按来源顺序）。
   *
   * 多词可以分散在不同来源行：正文含「天气」、属性含「游玩」，块级 AND 成立但没有任何
   * 单行含全部词。行尾「经由」按这份清单说话，而不是只报第一个来源。
   */
  sources?: FtsSource[]
  /** 只认单张图能独立解释的词，来源行可能由多张图拼成。 */
  ocrHashes?: string[]
  /**
   * 这一行是**按发音**命中的（拼音全拼或首字母），字面文本里没有查询词。
   *
   * 判据只在 FTS 命中上成立：有索引来路、查询里有拉丁词、而至少一个拉丁词在
   * 字面来源里找不到它（查询混汉字时，汉字词可有字面来源，拉丁词照样只走发音）。
   * 行里要据此标一个「拼音」——否则用户看到一条没有高亮的命中，会怀疑搜错了；
   * 「晋升为查询块」也要据此拒绝：`{text}` 是字面谓词，转过去会静默漏结果。
   */
  byPinyin?: boolean
}

export function describeHit(
  kb: KbClient,
  hit: SearchHit,
  term: string,
  /**
   * OCR 文本的同步查表（命中批次已由查询侧预取）。省略 ⇒ 不产「图内文字」来路，
   * 与「这一路还没算」同一副样子——不假装命中过。
   */
  ocrTextOf?: (hash: string) => string | undefined,
): HitView | null {
  const b: Block | undefined = kb.get(hit.blockId)
  if (!b) return null
  const kbGet = (id: string) => kb.get(id)
  /**
   * 命中行是**给人读的摘要**，不是机器投影：引用要显示锚文本/目标现算名，
   * 外链要显示文字，图片要显示文件名。`plainText` 有意让原子贡献 0（搜索/引文
   * 的机器口径），拿它画行会让 `[[同步]]一下` 只剩「一下」。用 `copyTextOf` 而不是
   * `summaryText`：行内 `#标签` 的 `#` 是命中标签时不可缺的可读标记。
   */
  const text = copyTextOf(b.content, kbGet).trim()
  const hasLineHit = term.trim() !== '' && termsMatch(text, term)
  /**
   * 来路：FTS 命中时索引已经告诉我们哪一行命中了；扫描降级没有这一格 ⇒ **按同一份
   * 来源投影现算**（走门面的 id 查表，不遍历森林）。多词、混合词与拼音命中都可能
   * 跨来源，服务层此时不归因到单一行，这里就得把每个贡献词的来源都算出来。
   */
  const needSourceText = term.trim() !== '' && (hit.source === undefined || !hasLineHit)
  const queryTerms = scanTerms(term)
  const ocrHashes: string[] = []
  const readOcr = ocrTextOf && ((hash: string) => {
    const value = ocrTextOf(hash)
    if (value && queryTerms.some((t) => termMatchesText(value, t))) ocrHashes.push(hash)
    return value
  })
  const matches = needSourceText ? matchSourcesOf(kbGet, b.id, term, readOcr) : []
  // 正文已能解释整句时跳过了来源投影，索引给出的 OCR 来路仍须逐图核实。
  if (hasLineHit && hit.source === 'ocr' && readOcr) assetHashesOf(b, kbGet).forEach(readOcr)
  /**
   * 来源清单：索引直给的来源优先，其后是可搜文本里确实含词的来源。
   * 多词跨来源时没有单一来源能代表整次命中——清单交给渲染层拼「经由正文·属性」。
   */
  const sources: FtsSource[] = []
  const addSource = (s: FtsSource | undefined): void => {
    if (s !== undefined && !sources.includes(s)) sources.push(s)
  }
  addSource(hit.source)
  for (const m of matches) addSource(m.source)
  const source = sources[0]
  // 别名命中 ⇒ 行显**命中的名字**（高亮落在它上面），不是不含词的正文片段——
  // 用户搜的是这个名字，正文里没有它；「住哪」一栏仍给主名（块名的唯一现算处）。
  const named = source === 'alias' ? matchedNameOf(b, term) : null
  /**
   * 片段底稿：正文摘要是主句；正文为空时退块名。代码身体/公式源这类不在摘要里的
   * content 命中把来源原文整句换到前面——否则命中词在行上没有落点。
   */
  let base = text.trim() !== '' ? text : blockLabel(b, kbGet)
  const contentMatch = matches.find((m) => m.source === 'content')
  if (contentMatch) {
    const hitTerms = [...contentMatch.terms, ...(contentMatch.pinyinTerms ?? [])]
    if (hitTerms.some((t) => !termMatchesText(base, t)) && contentMatch.text.trim() !== '') {
      base = contentMatch.text.trim()
    }
  }
  /**
   * 多来源命中的补充片段：某个非正文来源贡献的词在主句里找不到落点时，把它的
   * 来源原文（标签读成 `#名`）接在句尾并同样打上高亮——否则「经由正文·标签」
   * 却只显示正文，用户看不出标签为什么算命中。主句已经能解释的词不重复附，
   * 避免行内 `#标签` 被显示两遍。标签名逐个按 `#名` 拼，不能拿空格拼接的
   * tag 行原文冒充可读形式。
   */
  const contextParts: string[] = []
  const allTagNames = matches.some((m) => m.source === 'tag') ? tagNamesOf(b, kbGet) : []
  for (const m of matches) {
    if (m.source === 'content') continue
    if (m.source === 'alias' && named !== null) continue
    const hitTerms = [...new Set([...m.terms, ...(m.pinyinTerms ?? [])])]
    const unexplained = hitTerms.filter((t) => !termMatchesText(base, t))
    if (unexplained.length === 0) continue
    if (m.source === 'tag') {
      const matched = allTagNames.filter((name) => hitTerms.some((t) => termMatchesText(name, t)))
      const names = matched.length > 0 ? matched : allTagNames
      const shown = names.filter((name) => unexplained.some((t) => termMatchesText(name, t)))
      if (shown.length > 0) contextParts.push(shown.map((name) => `#${name}`).join(' '))
      continue
    }
    if (m.source === 'prop') {
      // 属性源把属性名与可读值并成一行；命中行只附含未解释词的那几段，避免把属性名重复成噪声
      const tokens = m.text.trim().split(/\s+/)
      const matched = tokens.filter((tok) => unexplained.some((t) => termMatchesText(tok, t)))
      if (matched.length > 0) contextParts.push(matched.join(' '))
      continue
    }
    if (m.text.trim() !== '') contextParts.push(m.text.trim())
  }
  /** 相邻同标态片段并成一段：分来源打的标在行上仍读作一句 */
  const merged = (input: { text: string; mark?: boolean }[]): { text: string; mark?: boolean }[] => {
    const out: { text: string; mark?: boolean }[] = []
    for (const p of input) {
      if (p.text === '') continue
      const last = out[out.length - 1]
      if (last && (last.mark === true) === (p.mark === true)) {
        last.text += p.text
      } else {
        out.push(p.mark === true ? { text: p.text, mark: true } : { text: p.text })
      }
    }
    return out
  }
  let rawParts = named ? markNameParts(named.text, term) : highlightSnippet(base, term)
  for (const ctx of contextParts) {
    const separator = rawParts.some((p) => p.text !== '') ? ' · ' : ''
    rawParts = [
      ...rawParts.filter((p) => p.text !== ''),
      ...(separator === '' ? [] : [{ text: separator }]),
      ...highlightSnippet(ctx, term),
    ]
  }
  const parts = merged(rawParts)
  const path = kb.pathOf(b.id)
  const trail = path
    .slice(0, -1)
    .map((x) => searchPathLabel(x, kbGet))
    .filter((x) => x !== '')
  const identity = hit.group === 'identity' || identityFacetOf(b) !== null
  // 只有行上已经显示块名（名字命中）的顶层页/标签才省掉 hint；正文/属性命中的片段不含名字，仍要报出身份名
  const where = trail.length > 0 ? trail.join(' › ') : identity && named !== null ? '' : blockLabel(b, kbGet)
  // 资料库的文档和大纲分开放：同一个词两边都命中时，来路要一眼分得出
  const hint = isLibraryDoc(path[0] ?? b) ? `${t('ui.lib.searchTag')} › ${where}` : where
  /**
   * 拼音命中：查询里有拉丁词，而**至少一个查询词**只能靠发音命中（字面来源里没有它）。
   * 多词可以一个走字面、一个走拼音，查询混汉字也不例外（`日本 rb` 的 rb 只走发音；
   * `sb 712` 的 sb 在标签上按首字母命中）。扫描降级与 FTS 用同一份来源投影判据，
   * 扫描本来就走同一套发音谓词，不能给它贴相反标签。
   */
  const literalTerms = new Set(matches.flatMap((m) => m.terms))
  const missingLiteral = queryTerms.some((t) => !literalTerms.has(t))
  const hasPinyinHit = matches.some((m) => (m.pinyinTerms?.length ?? 0) > 0)
  const byPinyin =
    queryTerms.length > 0 &&
    /[a-z]/i.test(term) &&
    !hasLineHit &&
    missingLiteral &&
    hasPinyinHit
  return {
    blockId: b.id,
    parts,
    hint,
    ...(source ? { source } : {}),
    ...(identity ? { group: 'identity' as const } : {}),
    ...(sources.length > 0 ? { sources } : {}),
    ...(ocrHashes.length > 0 ? { ocrHashes } : {}),
    ...(byPinyin ? { byPinyin: true } : {}),
  }
}
