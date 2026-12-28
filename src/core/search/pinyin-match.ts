/**
 * **同步拼音谓词**：候选面（`@`/`#`/斜杠/命令面板/目录/值选择器）与扫描降级共用的
 * 发音匹配，与 FTS 索引同一套切法（`PINYIN_OPTS`）、同一份来源文本（`searchSourcesOf`）。
 *
 * 为什么不把这些面改走异步 FTS：浮层定死同步（打字路径不能等 IPC＋竞态处理），
 * 候选面的文本是名字与短文本，同步转拼音的成本是「按文本缓存一次、之后近零」——
 * 语义与 ⌘F 的词级组对齐（每词字面或发音，各自在块内任意来源成立），排序仍归各面
 * 既有档位。FTS 只是同一语义在全库尺度的执行与排序，不是第二套答案。
 *
 * 形态（每段文本一份，按文本串缓存）：音节序列拼成的 joined 串、首字母串、
 * joined 里的音节边界位置集合。拉丁词命中 = joined 中在某音节边界处出现该词
 * （即任意连续音节序列以它开头），或首字母串包含它（任意连续音节的首字母序列）。
 */
import { pinyin } from 'pinyin-pro'
import { syllablesOf } from './tokenizer.ts'
import type { FtsSource } from './sources.ts'

/**
 * 查询词项切法（NFKC → 小写 → 空白切分）：扫描、高亮、候选面共用的一份拆法。
 *
 * 同一个空白词里汉字与拉丁／数字混写（`鼠标712`、`日本rb`）拆成各自成分，与 FTS
 * 词级 AND 同义：`鼠标` 与 `712` 必须在块内各自成立（可落在不同来源行），不能把
 * 整串当一个字面词（扫描会静默 0），也不能当成 OR（数字输什么都命中）。纯中文或
 * 纯拉丁/数字词保持原样，标点不拆。
 */
export function termsOf(input: string): string[] {
  const raw = input
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
  const out: string[] = []
  for (const term of raw) {
    if (/\p{Script=Han}/u.test(term) && /[a-z0-9_]/.test(term)) {
      for (const m of term.matchAll(/\p{Script=Han}+|[A-Za-z0-9_]+/gu)) out.push(m[0])
      continue
    }
    out.push(term)
  }
  return out
}

interface PinyinForms {
  joined: string
  initials: string
  /** joined 中每个音节的结束位置（含 0）：词必须从这里开始才算一段发音的前缀 */
  bounds: Uint32Array
}

/**
 * 上限要大过真实的库：装满就整表清掉，库比它大时每搜一次都会把全库重转一遍拼音
 * （5 万条实测每次 1.1 秒）。`bounds` 用定长数组也是为了这个——`Set` 一条占几 KB，上限放不开。
 */
const FORMS_CACHE_MAX = 200000
const formsCache = new Map<string, PinyinForms>()

/** Lowercase search offsets back to complete source characters (e.g. `İ` expands to two code units). */
export function lowercaseWithRanges(text: string): {
  lower: string
  originalRange: (start: number, end: number) => [number, number]
} {
  const lower = text.toLowerCase()
  if (lower.length === text.length) {
    return { lower, originalRange: (start, end) => [start, end] }
  }
  const starts: number[] = []
  const ends: number[] = []
  let originalAt = 0
  for (const ch of text) {
    const originalEnd = originalAt + ch.length
    for (let i = 0; i < ch.toLowerCase().length; i++) {
      starts.push(originalAt)
      ends.push(originalEnd)
    }
    originalAt = originalEnd
  }
  return {
    lower,
    originalRange(start, end) {
      return [starts[start] ?? start, ends[end - 1] ?? end]
    },
  }
}

function formsFromSyllables(syllables: readonly string[]): PinyinForms {
  let joined = ''
  let initials = ''
  const bounds = new Uint32Array(syllables.length + 1)
  for (let i = 0; i < syllables.length; i++) {
    joined += syllables[i]!
    initials += syllables[i]![0]!
    bounds[i + 1] = joined.length
  }
  return { joined, initials, bounds }
}

function setForms(text: string, forms: PinyinForms): PinyinForms {
  // 粗界丢弃：缓存超过上限整表清掉——形态可随时按文本重算，留着旧值不比miss更对
  if (formsCache.size >= FORMS_CACHE_MAX) formsCache.clear()
  formsCache.set(text, forms)
  return forms
}

function formsOf(text: string): PinyinForms {
  const hit = formsCache.get(text)
  if (hit) return hit
  return setForms(text, formsFromSyllables(syllablesOf(text, pinyin as never)))
}

/**
 * 预热：索引分词（worker）已为每段来源文本算过音节，把那份结果喂进形态缓存，
 * 候选面第一次用时不再对同一文本重转一遍。已有缓存不覆盖（形态是文本的纯函数）。
 */
export function warmPinyinForms(text: string, syllables: readonly string[]): void {
  if (text === '' || formsCache.has(text)) return
  setForms(text, formsFromSyllables(syllables))
}

/** 音节边界是递增的：二分找，长文本里短词命中很多次时不必每次从头扫 */
function isBound(bounds: ArrayLike<number>, at: number): boolean {
  let lo = 0
  let hi = bounds.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const v = bounds[mid]!
    if (v === at) return true
    if (v < at) lo = mid + 1
    else hi = mid - 1
  }
  return false
}

/** joined 里词的全部音节边界起点（按出现顺序）——命中判定与高亮区间共用的同一份找法 */
function boundaryStartsOf(joined: string, bounds: ArrayLike<number>, t: string): number[] {
  const starts: number[] = []
  let at = joined.indexOf(t)
  while (at >= 0) {
    if (isBound(bounds, at)) starts.push(at)
    at = joined.indexOf(t, at + 1)
  }
  return starts
}

/** 一个拉丁词在文本里的发音命中（全拼／部分音节／首字母，皆从某音节起头） */
export function pinyinTermHit(text: string, term: string): boolean {
  const t = term.trim().toLowerCase()
  if (!/^[a-z]+$/.test(t)) return false
  const f = formsOf(text)
  return boundaryStartsOf(f.joined, f.bounds, t).length > 0 || f.initials.includes(t)
}

function codePointCount(text: string): number {
  let count = 0
  for (const _ of text) count++
  return count
}

function codePointAt(text: string, at: number): string {
  const point = text.codePointAt(at)
  return point === undefined ? '' : String.fromCodePoint(point)
}

/** 子序按 needle 的码点推进 UTF-16 偏移，避免把扩展字符拆成代理项。 */
function isSubsequence(needle: string, haystack: string): boolean {
  let from = 0
  for (const ch of needle) {
    from = haystack.indexOf(ch, from)
    if (from < 0) return false
    from += ch.length
  }
  return true
}

/**
 * 模糊命中：词是文本（或其拼音 joined/首字母串）的子序列（≥2 字符）。
 * 单字不算模糊——那就是字面包含，严格判据已覆盖。
 */
export function fuzzyTermHit(text: string, term: string): boolean {
  const t = term.trim().toLowerCase()
  if (codePointCount(t) < 2) return false
  if (isSubsequence(t, text.toLowerCase())) return true
  const f = formsOf(text)
  return isSubsequence(t, f.joined) || isSubsequence(t, f.initials)
}

/** 字面子序命中的字符位置（高亮用：贪心取最早的对齐） */
export function fuzzyLiteralRanges(text: string, term: string): [number, number][] {
  const t = term.trim().toLowerCase()
  if (codePointCount(t) < 2) return []
  const mapped = lowercaseWithRanges(text)
  const ranges: [number, number][] = []
  let at = 0
  for (const ch of t) {
    const found = mapped.lower.indexOf(ch, at)
    if (found < 0) return []
    ranges.push(mapped.originalRange(found, found + ch.length))
    at = found + ch.length
  }
  return ranges
}

/**
 * **漏了一两个字**：`反面板` 找得到「反链面板」。给整段正文用的模糊档——`fuzzyTermHit` 那种
 * 任意跳字放到长文本里几乎什么都命中，所以这里只许在很短的一截里漏字。
 *
 * 汉字至少三个字起、最多漏两个；拉丁至少四个字母、只在同一个单词里漏一个
 * （更短的词漏一个字就是另一个词了）。
 */
export function nearTermRanges(text: string, term: string): [number, number][] {
  const t = term.trim().toLowerCase()
  const han = /^\p{Script=Han}+$/u.test(t)
  const termLength = codePointCount(t)
  if (han ? termLength < 3 : termLength < 4 || !/^[a-z]+$/.test(t)) return []
  const mapped = lowercaseWithRanges(text)
  const low = mapped.lower
  const first = codePointAt(t, 0)
  const maxSkipped = han ? 2 : 1
  for (let start = low.indexOf(first); start >= 0; start = low.indexOf(first, start + first.length)) {
    const ranges: [number, number][] = [mapped.originalRange(start, start + first.length)]
    let termAt = first.length
    let textAt = start + first.length
    let skipped = 0
    let lastSkippedSource = -1
    while (termAt < t.length && textAt < low.length) {
      const wanted = codePointAt(t, termAt)
      const seen = codePointAt(low, textAt)
      if (!han && !/^[a-z]$/.test(seen)) break
      if (seen === wanted) {
        ranges.push(mapped.originalRange(textAt, textAt + seen.length))
        termAt += wanted.length
        lastSkippedSource = -1
      } else {
        const sourceAt = mapped.originalRange(textAt, textAt + seen.length)[0]
        if (sourceAt !== lastSkippedSource) {
          skipped++
          lastSkippedSource = sourceAt
        }
        if (skipped > maxSkipped) break
      }
      textAt += seen.length
    }
    if (termAt === t.length) return ranges
  }
  return []
}

function sourceRangeOfCodePoints(text: string, from: number, to: number, pointCount: number): [number, number] {
  if (text.length === pointCount) return [from, to]
  let start = 0
  let offset = 0
  let point = 0
  for (const ch of text) {
    if (point === from) start = offset
    if (point === to) return [start, offset]
    offset += ch.length
    point++
  }
  return [start, offset]
}

function syllableRangesOf(run: string, syllables: readonly string[]): [number, number][] | null {
  const ranges: [number, number][] = []
  let offset = 0
  for (const ch of run) {
    if (syllablesOf(ch, pinyin as never).length > 0) ranges.push([offset, offset + ch.length])
    offset += ch.length
  }
  return ranges.length === syllables.length ? ranges : null
}

/**
 * 拼音命中在文本里的字符区间（高亮用）：只对汉字段对齐——段内每字一音节，
 * 音节序与字序一一对应；拉丁段没有发音对齐对象（字面判据已覆盖），返回 null。
 * 词可结束在某音节中间（`zhanch`）⇒ 区间含到那个字为止。
 */
export function pinyinMatchRange(text: string, term: string): [number, number] | null {
  const t = term.trim().toLowerCase()
  if (!/^[a-z]+$/.test(t)) return null
  for (const m of text.matchAll(/\p{Script=Han}+/gu)) {
    const run = m[0]
    const start = m.index
    const syl = syllablesOf(run, pinyin as never)
    const runLength = codePointCount(run)
    const sourceRanges = syl.length === runLength ? null : syllableRangesOf(run, syl)
    if (syl.length !== runLength && !sourceRanges) continue
    const forms = formsFromSyllables(syl)
    // 边界出现可能不止一处（`ji` 同时是 jing 的前缀与 ji 的整音节）：先要词尾也落边界的完整对齐，
    // 没有才用词首子串的兜底——否则高亮会标错到前面那个「碰巧同前缀」的字上
    const boundaryStarts = boundaryStartsOf(forms.joined, forms.bounds, t)
    const chosen = boundaryStarts.find((p) => isBound(forms.bounds, p + t.length)) ?? boundaryStarts[0]
    if (chosen !== undefined) {
      const fromSyl = forms.bounds.indexOf(chosen)
      const endPos = chosen + t.length
      let toSyl = fromSyl + 1
      while (toSyl < forms.bounds.length && forms.bounds[toSyl]! < endPos) toSyl++
      const range: [number, number] = sourceRanges
        ? [sourceRanges[fromSyl]![0], sourceRanges[toSyl - 1]![1]]
        : sourceRangeOfCodePoints(run, fromSyl, toSyl, runLength)
      return [start + range[0], start + range[1]]
    }
    const iniAt = forms.initials.indexOf(t)
    if (iniAt >= 0) {
      const range: [number, number] = sourceRanges
        ? [sourceRanges[iniAt]![0], sourceRanges[iniAt + t.length - 1]![1]]
        : sourceRangeOfCodePoints(run, iniAt, iniAt + t.length, runLength)
      return [start + range[0], start + range[1]]
    }
  }
  return null
}

/**
 * 相关性打分（同档内排序用，越大越好；不命中 ⇒ null）：整词相等 > 字面子串（越靠前越高）
 * > 拼音全称 > 拼音窗 > 字面子序 > 拼音子序。逐词取最高档、求和。
 */
export function matchScore(text: string, query: string): number | null {
  const terms = termsOf(query)
  if (terms.length === 0) return 0
  const low = text.toLowerCase()
  let total = 0
  for (const t of terms) {
    let s = 0
    if (low === t) s = 100
    else {
      const at = low.indexOf(t)
      if (at >= 0) s = 80 - Math.min(at, 20)
      else if (fullNamePinyinEquals(text, t)) s = 70
      else if (pinyinTermHit(text, t)) s = 60
      else if (codePointCount(t) >= 2 && isSubsequence(t, low)) s = 40
      else if (fuzzyTermHit(text, t)) s = 25
    }
    if (s === 0) return null
    total += s
  }
  return total
}

/** 一词在一段文本里严格成立：字面子串或发音命中（二选一，字面先行省掉转拼音的钱） */
export function termMatchesText(text: string, term: string): boolean {
  return text.toLowerCase().includes(term) || pinyinTermHit(text, term)
}

/** 一词在一段文本里成立：严格档之上，`fuzzy` 时子序也算 */
function termInText(text: string, term: string, fuzzy: boolean): boolean {
  return termMatchesText(text, term) || (fuzzy && fuzzyTermHit(text, term))
}

/** 唯一核心：每词在文本集的**任一段**里成立（空查询恒真）。公开谓词都是它的形状，差只在文本集与 fuzzy 档。 */
function everyTermInTexts(texts: readonly string[], query: string, fuzzy: boolean): boolean {
  const terms = termsOf(query)
  if (terms.length === 0) return true
  return terms.every((t) => texts.some((text) => text !== '' && termInText(text, t, fuzzy)))
}

/** 名字级严格判据：每词在**这段文本里**字面或发音成立（空查询恒真，与 `termsMatch` 同口径） */
export function nameTermsMatch(text: string, query: string): boolean {
  return everyTermInTexts([text], query, false)
}

/** 名字级模糊判据：在严格判据之上加子序档（候选面专用，文档级判据不走这档保 FTS 对齐） */
export function fuzzyNameTermsMatch(text: string, query: string): boolean {
  return everyTermInTexts([text], query, true)
}

/** 多字段判据：每词在任一字段里字面、发音或子序成立（菜单行 label/hint/command/search 同级） */
export function fieldsTermsMatch(fields: readonly string[], query: string): boolean {
  return everyTermInTexts(fields, query, true)
}

/**
 * 块文档判据：每词在任一**来源文本**里字面或发音成立（词可跨来源，与 ⌘F 词级组同义）。
 * `exclude` 排除的来源不参与（如锚定标签对每名成员都成立，纳入等于不过滤）。
 */
export function sourcesTermsMatch(
  sources: readonly { source: FtsSource; text: string }[],
  query: string,
  exclude?: ReadonlySet<FtsSource>,
): boolean {
  return everyTermInTexts(
    sources.filter((s) => !(exclude?.has(s.source) ?? false)).map((s) => s.text),
    query,
    false,
  )
}

/**
 * 查询词是否**恰好**是这段名字的完整发音（去空格全拼或整段首字母全等）。
 * 给「新建行」抑制用：用户打出的是已有名字的完整读音时，Enter 应选已有而不是新建同名读音的空名。
 */
export function fullNamePinyinEquals(text: string, query: string): boolean {
  const q = termsOf(query).join('')
  if (!/^[a-z]+$/.test(q)) return false
  const f = formsOf(text)
  return f.joined === q || f.initials === q
}
