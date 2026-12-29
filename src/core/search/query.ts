/**
 * 查询编译：用户输入 → FTS5 `MATCH` 表达式；以及**扫描降级**要的同一套词项。
 *
 * 一条硬规则（实测得来）：`chars` 列是逐字 token，查 `chars : 笔记` 会**静默 0 命中**；
 * 唯一正确写法是 `chars : "笔 记"`。所以这里的编译器对 CJK 永远产 phrase，
 * 并把它与 `seg` 词级匹配 OR 起来 —— `seg` 单用会漏「词中字」（`人口` 被 `人口密度` 吞），
 * `chars` 单用会过匹配（丢标点后相邻）。两条一起才是召回和精度都够的默认路径。
 *
 * 为什么查询编译是纯函数：web 扫描、FTS、以及单测都要**同一套词项**；
 * 各写一份就会得到「同一个词，两种结果」。
 */
import { charsOf, hasHan, latinRuns } from './tokenizer.ts'
import { isPropDefBlock, type Block } from '../model/model.ts'
import { walkForest } from '../model/walk.ts'
import { searchSourcesOf } from './document.ts'
import { fuzzyLiteralRanges, lowercaseWithRanges, pinyinMatchRange, sourcesTermsMatch, termsOf } from './pinyin-match.ts'

/** FTS5 字符串字面量：引号内的 `"` 要翻倍，否则查询语法会当场报错 */
function q(s: string): string {
  return `"${s.replace(/"/g, '""')}"`
}

/**
 * 一段汉字 → 词级候选。
 *
 * 这里刻意**不**在查询端跑 jieba：分词器在 worker 里，查询是同步输入路径，
 * 为了编译一条查询去等一次 worker 往返只会让每个字都卡一下。用「整段 OR 相邻二字」
 * 覆盖词级：整段命中 jieba 没拆开的词，二字命中常用词；召回不够时还有 `chars` 兜底。
 */
function hanSegAlternatives(run: string): string {
  const parts: string[] = [`seg : ${q(run)}`]
  if (run.length >= 2) {
    const bigrams: string[] = []
    const cap = Math.min(run.length - 1, 8)
    for (let i = 0; i < cap; i++) bigrams.push(`seg : ${q(run.slice(i, i + 2))}`)
    parts.push(`(${bigrams.join(' AND ')})`)
  }
  return `(${parts.join(' OR ')})`
}

/** 一段拉丁／数字 → 词级候选（前缀，边打边搜） */
function latinSegAlternative(run: string): string {
  return `seg : ${q(run)}*`
}

/**
 * 一个空白分隔的词 → 若干条 FTS 子句**数组**。
 *
 * 数组元素之间是 AND（块级按行求交）：同一词里的汉字成分与拉丁／数字成分各自成立
 * 才算命中——`鼠标712` 要求 `鼠标` 与 `712` 都满足（可跨来源行），不能把数字并进
 * 汉字那一组的 OR 里让「鼠标999」照样命中。只含一种文字的普通词仍只产一条子句。
 *
 * 单条子句内部是行级 OR（各文字段的字面／逐字／拼音支）。拉丁段在**任何**词里都
 * 带拼音支（纯拉丁、混合、无空格混合同一口径）：空格在拼音输入里同时可能是词界与
 * 音节界（`zc rb` 是两个词，`ri ben` 是一个词的两个音节），输入形状分不开这两种
 * 读法——词级组按「词界」读（每词字面或发音，各自在块内求交），整串短语/去空格组
 * 按「音节界」读（相邻、同行），两支并存互不替代。
 */
function compileTerm(term: string): string[] {
  const out: string[] = []

  // 汉字：整段／二字词级 OR 逐字 phrase
  const hanClauses: string[] = []
  for (const run of term.match(/\p{Script=Han}+/gu) ?? []) {
    hanClauses.push(hanSegAlternatives(run))
    const chars = charsOf(run)
    if (chars !== '') hanClauses.push(`chars : ${q(chars)}`)
  }
  if (hanClauses.length > 0) out.push(`(${hanClauses.join(' OR ')})`)

  // 拉丁／数字：原样前缀。英文词在 seg／chars 两列都有；拼音查询单独加一支
  const runs = latinRuns(term)
  if (runs.length > 0) {
    const latinClauses: string[] = []
    for (const run of runs) {
      latinClauses.push(latinSegAlternative(run))
      latinClauses.push(`chars : ${q(run)}*`)
    }
    latinClauses.push(`pinyin : ${q(runs.join('').toLowerCase())}*`)
    if (runs.length > 1) latinClauses.push(`pinyin : ${q(runs.join(' ').toLowerCase())}*`)
    out.push(`(${latinClauses.join(' OR ')})`)
  }

  return out
}

/**
 * 块级检索计划：**OR 组**，每组是一串要**同时成立**的行级 `MATCH` 表达式。
 *
 * 为什么不是一条 `MATCH`：一块的可搜文本按来源拆成多行（正文／别名／标签／属性／链接…），
 * 而 FTS5 的 `MATCH` 只在一行里求值。`天气 游玩` 若塞进一条表达式，就变成「同一行里
 * 两个字都要有」——正文只有 天气、属性只有 游玩 的块会被静默漏掉。块级语义是
 * 「每个词各自在某一来源行里命中」，只能由每个词一条表达式、再按块取交集来表达。
 *
 * 一个表达式内部仍是行级 OR（字面／逐字／拼音）；词级 AND 组的每词都带拼音支，
 * 纯拉丁查询的「音节短语」与「去空格前缀」再各自是**单表达式组**补上音节界读法，
 * 与词级组 OR 起来。
 */
export interface SearchPlan {
  /** OR 组；组内每项都必须至少命中该块的一行 */
  groups: string[][]
}

/**
 * 用户输入 → 块级检索计划；没有可检索词项 ⇒ `null`（调用方直接给空结果）。
 *
 * 先做 NFKC：全角 `ｒｉｂｅｎ` 与半角 `riben` 是同一个输入；不做的话前者连表达式都编译
 * 不出来（拉丁正则只认 ASCII）。归一化只作用于**查询**，不改正文。
 */
export function compilePlan(input: string): SearchPlan | null {
  const raw = input.normalize('NFKC').trim()
  if (raw === '') return null
  const terms = raw.split(/\s+/).filter(Boolean)
  const hasHanInput = hasHan(raw)
  const clauses: string[] = []
  for (const term of terms) clauses.push(...compileTerm(term))
  if (clauses.length === 0) return null

  // 词级 AND：每个词／成分一条行级表达式；彼此可以落在不同的来源行
  const groups: string[][] = [clauses]

  /**
   * 纯拼音输入（全部词都是 ASCII 字母／撇号）：空格在拼音里不是规范分隔符，必须
   * 同时接受两种写法：
   *   · `ri ben` ⇒ 音节短语 `"ri ben"*`（相邻音节，单行）；
   *   · `riben` / `riben lvxing` / `r b` ⇒ 去空格前缀 `"riben…"*`
   *     （命中词级／整段的拼接与首字母 token，单行）。
   *
   * 含数字／字母数字混合词（`sb 712`、`mm712`）时**不**加这组：拼音列里没有数字，
   * 只取 `[a-z]+` 会把查询放宽成只剩字母那一截，数字被 OR 掉、无关块也会命中。
   * 这类查询只走词级 AND 组，两个成分都必须成立。
   */
  const pinyinOnly = !hasHanInput && terms.every((term) => /^[a-z]+(?:'[a-z]+)*$/.test(term.toLowerCase()))
  if (pinyinOnly) {
    const chunks = terms
      .flatMap((term) => term.toLowerCase().match(/[a-z]+/g) ?? [])
      .filter((x) => x !== '')
    if (chunks.length > 0) {
      groups.push([`pinyin : ${q(chunks.join(' '))}*`])
      if (chunks.length > 1) groups.push([`pinyin : ${q(chunks.join(''))}*`])
    }
  }

  return { groups }
}

/**
 * 单行 `MATCH` 的渲染：把计划摊成一条表达式。
 *
 * ⚠️ 它只保留「组内 AND、组间 OR」的**行级**形状，多词跨来源的 AND 表达不出来；
 * 生产查询必须用 `compilePlan` 走块级求值。保留它是因为单测／性能脚本与单个来源的
 * 现场诊断需要一条可读的表达式，且它必须与计划的词面完全同源（由计划反向拼出）。
 */
export function compileMatch(input: string): string | null {
  const plan = compilePlan(input)
  if (!plan) return null
  return plan.groups
    .map((group) => (group.length === 1 ? group[0]! : group.map((c) => `(${c})`).join(' AND ')))
    .map((group) => `(${group})`)
    .join(' OR ')
}

/**
 * 查询词项（NFKC → 小写 → 空白切分）：拆法只有一份（`termsOf`），扫描、高亮、
 * 候选面与拼音谓词都从这里拿词。拼音与否不在拆法里——判据层（`sourcesTermsMatch` 等）决定。
 */
export function scanTerms(input: string): string[] {
  return termsOf(input)
}


/**
 * 一段文本是否**字面**命中查询词：按空白切词、全部出现（AND）、大小写不敏感。
 * 空查询恒真。
 *
 * 这是「行内字面命中」的判据（选片段/定高亮用），候选面的命中判定已改走
 * 发音感知谓词（`nameTermsMatch`/`sourcesTermsMatch`）——两份各答一件事：
 * 「字面在不在这一行」与「这个对象算不算命中」，混成一份才会互相冒充。
 */
export function termsMatch(text: string, input: string): boolean {
  const terms = scanTerms(input)
  if (terms.length === 0) return true
  const low = text.toLowerCase()
  return terms.every((t) => low.includes(t))
}

/**
 * 扫描时这一块的可搜文本判定：**与 FTS 同一份检索文档**（`searchSourcesOf`），
 * 每词在任一来源里字面或发音成立（`sourcesTermsMatch`）——与 FTS 词级组同义，
 * 只是没有 BM25 排序。来源顺序与 FTS 行一致，分开判定不影响「哪些来源算可搜」，
 * 还免去了摊平拼接时跨来源边界凑出假子串的问题。
 */

/** 扫描替身：返回命中的块 id（森林先序，与查询的缺省顺序同一口径） */
export function scanSearch(roots: readonly Block[], input: string, limit: number): string[] {
  const terms = scanTerms(input)
  if (terms.length === 0 || limit <= 0) return []
  // 标签名住在别的块里：扫两遍森林（第一遍建查找表，第二遍匹配），仍是 O(n)
  const byId = new Map<string, Block>()
  walkForest(roots, (b) => {
    byId.set(b.id, b)
  })
  const out: string[] = []
  walkForest(roots, (b, ctx) => {
    // 属性定义的子树是「这栏能选什么」，不是内容行（与查询求值同一口径）
    if (ctx.path.slice(0, -1).some(isPropDefBlock)) return
    const sources = searchSourcesOf(b, (id) => byId.get(id))
    if (sources.length === 0) return
    if (!sourcesTermsMatch(sources, input)) return
    out.push(b.id)
    return out.length >= limit ? false : undefined
  })
  return out
}

/* ------------------------------------------------------------ 片段与高亮 */

export interface TextPart {
  text: string
  /** 这一段命中查询词，渲染端标成 `mark` */
  mark?: boolean
}

interface Range {
  start: number
  end: number
}

/** 查询词在文本里的**全部**出现位置（按起点排序；重叠的由切片时跳过） */
function termRanges(text: string, terms: readonly string[]): Range[] {
  const mapped = lowercaseWithRanges(text)
  const ranges: Range[] = []
  for (const term of terms) {
    let from = 0
    while (from < mapped.lower.length) {
      const at = mapped.lower.indexOf(term, from)
      if (at < 0) break
      const [start, end] = mapped.originalRange(at, at + term.length)
      ranges.push({ start, end })
      from = at + term.length
    }
  }
  return ranges.sort((a, b) => a.start - b.start)
}

/** 把 `[from, to)` 按命中区间切开；窗口外的省略号由调用方补 */
function partsIn(text: string, ranges: readonly Range[], from: number, to: number): TextPart[] {
  const parts: TextPart[] = []
  let cursor = from
  for (const r of ranges) {
    if (r.end <= from || r.start >= to) continue
    const s = Math.max(r.start, from)
    const e = Math.min(r.end, to)
    if (s < cursor) continue
    if (s > cursor) parts.push({ text: text.slice(cursor, s) })
    parts.push({ text: text.slice(s, e), mark: true })
    cursor = e
  }
  if (cursor < to) parts.push({ text: text.slice(cursor, to) })
  return parts
}

function splitsSurrogatePair(text: string, at: number): boolean {
  if (at <= 0 || at >= text.length) return false
  const before = text.charCodeAt(at - 1)
  const after = text.charCodeAt(at)
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
}

/**
 * 「哪些位置算命中」的一份算法：每词先取全部字面出现；没有字面的拉丁词按拼音
 * 命中区间标对应汉字；`fuzzy` 时再落空的子序命中标那些字。名字行与正文片段
 * 共用它（差只在 fuzzy 档：正文片段跟 FTS 严格对齐不吃子序，名字行吃）。
 */
function hitRanges(text: string, input: string, fuzzy: boolean): Range[] {
  const ranges: Range[] = []
  for (const term of scanTerms(input)) {
    const literal = termRanges(text, [term])
    if (literal.length > 0) {
      ranges.push(...literal)
      continue
    }
    const pin = pinyinMatchRange(text, term)
    if (pin) {
      ranges.push({ start: pin[0], end: pin[1] })
      continue
    }
    if (fuzzy) for (const [start, end] of fuzzyLiteralRanges(text, term)) ranges.push({ start, end })
  }
  return ranges.sort((a, b) => a.start - b.start)
}

/**
 * 从正文里截一段结果片段，并标出**所有**词的全部出现位置。
 *
 * 窗口按首个命中（含拼音命中区间）开：拼音打在长文尾部时片段同样开在命中处、
 * 对应汉字标出来，不再从头截一屏白字。
 */
export function highlightSnippet(text: string, input: string, max = 96): TextPart[] {
  const ranges = hitRanges(text, input, false)
  const first = ranges[0]?.start ?? 0
  let start = first > 24 ? first - 16 : 0
  if (splitsSurrogatePair(text, start)) start--
  let end = Math.min(text.length, start + max)
  if (splitsSurrogatePair(text, end)) end++
  // 不让窗口正好切在命中片段中间：命中尾巴超出时把窗口往后推
  const overflowing = ranges.find((r) => r.start < end && r.end > end)
  if (overflowing) {
    end = Math.min(text.length, overflowing.end)
    if (splitsSurrogatePair(text, end)) end++
  }

  const parts = partsIn(text, ranges, start, end)
  if (start > 0) parts.unshift({ text: '…' })
  if (end < text.length) parts.push({ text: '…' })
  return parts.length > 0 ? parts : [{ text: text.slice(start, end) }]
}

/**
 * **不截窗**的命中标记：整段文本保留，所有命中都标出（名字/标签名这类短文本）。
 *
 * 与 `highlightSnippet` 共用同一份「哪些位置算命中」——一个用来扫读长正文，
 * 一个用来标名字；它们不该对「同一个词命中哪里」给出两种答案。
 */
export function markTerms(text: string, input: string): TextPart[] {
  return partsIn(text, termRanges(text, scanTerms(input)), 0, text.length)
}

/**
 * 名字行高亮：与正文片段同一份命中区间（`hitRanges`），只是不截窗、且吃子序档——
 * 候选行必须自证为什么命中，拼音/模糊命中也不能只给白行。
 */
export function markNameParts(text: string, query: string): TextPart[] {
  return partsIn(text, hitRanges(text, query, true), 0, text.length)
}
