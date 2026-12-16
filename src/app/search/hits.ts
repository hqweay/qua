/**
 * 一条命中怎么**说**：高亮片段、住哪（祖先链）、来路。
 *
 * 单独成一份的原因：⌘K 浮层与中心搜索面是**同一份搜索的两个尺寸**——
 * 行怎么说只有这一份答案；两处各拼一遍，高亮口径与「住哪」的兜底迟早分叉。
 */
import { blockLabel, summaryText, type Block } from '../../core/index.ts'
import type { KbClient } from '../../core/kb/types.ts'
import { identityFacetOf } from '../../core/search/identity-name.ts'
import { matchedNameOf, matchSourcesOf } from '../../core/search/match-source.ts'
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
   * 的机器口径），拿它画行会让 `[[同步]]一下` 只剩「一下」。
   */
  const text = summaryText(b.content, kbGet)
  const hasLineHit = term.trim() !== '' && termsMatch(text, term)
  /**
   * 来路：FTS 命中时索引已经告诉我们哪一行命中了；扫描降级没有这一格 ⇒ **按同一份
   * 来源投影现算**（走读门面的 id 查表，不遍历森林）。
   *
   * 来源文本同时是**片段的兜底**：标签归属、属性值、代码身体这类命中的字不在行内
   * `summaryText` 里，若仍拿行画片段，查询词就没有落点。先看行；行里没有命中，
   * 才读命中来源自己的文本。别名仍单独走 `matchedNameOf`（它给的是命中名，不是整行）。
   */
  const needSourceText = term.trim() !== '' && (hit.source === undefined || !hasLineHit)
  const matches = needSourceText ? matchSourcesOf((id) => kb.get(id), b.id, term, ocrTextOf) : []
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
  const sourceText = matches.find((x) => x.source === source)?.text ?? matches[0]?.text
  // 别名命中 ⇒ 行显**命中的名字**（高亮落在它上面），不是不含词的正文片段——
  // 用户搜的是这个名字，正文里没有它；「住哪」一栏仍给主名（块名的唯一现算处）。
  const named = source === 'alias' ? matchedNameOf(b, term) : null
  /**
   * 身体选谁：非 content 来源命中时整句优先——锚文本/链接文本/图片名本来就在
   * 摘要里（`summaryText` 的逐 run 读法），拿来源碎片当身体会把元素周围的句子
   * 丢掉。摘要里没有的命中词（链接 URL、引用目标名、属性值、归属标签名、图内文字）
   * 把来源原文附在句尾，让「为什么命中」仍在行上可见且有落点可标。
   * 只有 content 来源拿来源原文当身体：那正是代码身体/公式源等不在摘要里的字。
   */
  const body = ((): string => {
    if (text.trim() === '') return sourceText?.trim() || blockLabel(b, kbGet)
    if (hasLineHit || !sourceText || sourceText.trim() === '') return text
    if (source !== 'content') {
      const low = text.toLowerCase()
      return scanTerms(term).some((t) => low.includes(t)) ? text : `${text} · ${sourceText}`
    }
    return sourceText
  })()
  const parts = named
    ? markNameParts(named.text, term)
    : highlightSnippet(body, term)
  const trail = kb
    .pathOf(b.id)
    .slice(0, -1)
    .map((x) => blockLabel(x, kbGet))
    .filter((x) => x !== '')
  const identity = hit.group === 'identity' || identityFacetOf(b) !== null
  // 只有行上已经显示块名（名字命中）的顶层页/标签才省掉 hint；正文/属性命中的片段不含名字，仍要报出身份名
  const hint = trail.length > 0 ? trail.join(' › ') : identity && named !== null ? '' : blockLabel(b, kbGet)
  /**
   * 拼音命中：有索引来路、查询里有拉丁词，而**至少一个查询词**没有任何来源在字面里含它。
   * 多词可以一个走字面、一个走拼音，查询混汉字也不例外（`日本 rb` 的 rb 只走发音）；
   * 只要缺词的来源不是「读不到」，缺的那个就是拼音命中的。
   * 扫描降级没有 `source`，不判——扫描本来就不认拼音，不能给它贴错标签。
   */
  const queryTerms = scanTerms(term)
  const literalTerms = new Set(matches.flatMap((m) => m.terms))
  const missingLiteral = queryTerms.some((t) => !literalTerms.has(t))
  const byPinyin =
    (hit.source !== undefined || hit.fts === true) &&
    queryTerms.length > 0 &&
    /[a-z]/i.test(term) &&
    !hasLineHit &&
    missingLiteral
  return {
    blockId: b.id,
    parts,
    hint,
    ...(source ? { source } : {}),
    ...(identity ? { group: 'identity' as const } : {}),
    ...(sources.length > 0 ? { sources } : {}),
    ...(byPinyin ? { byPinyin: true } : {}),
  }
}
