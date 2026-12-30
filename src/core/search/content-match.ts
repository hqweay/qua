/**
 * **「内容含…」**：一块的正文、名字、标签、属性、引用名里，有没有这几个词。
 *
 * 问的范围就是检索文档（`searchSourcesOf`），与全库搜索同一份来源；词可以分散在不同来源，
 * 但每个词都得有着落。两档：
 *   · 缺省：原字、拼音、漏一两个字都算；
 *   · `exact`：必须一字不差地出现（不分大小写）。
 */
import { authoredTextOf, type Block } from '../model/model.ts'
import { searchSourcesOf, type FindBlock } from './document.ts'
import { nearTermRanges, pinyinMatchRange, pinyinTermHit, termsOf } from './pinyin-match.ts'

export interface ContentMatch {
  /** 空格分词；带空格的整句用引号括起来 */
  match: string
  exact?: true
}

/** 一串输入 → 词：空格分开，引号里的不拆。同一种引号配对，配不上再认混着打的（`“…"`） */
export function matchWords(input: string): string[] {
  const out: string[] = []
  for (const m of input.matchAll(/"([^"]*)"|“([^”]*)”|["“”]([^"“”]*)["“”]|[^\s"“”]+/g)) {
    const word = (m[1] ?? m[2] ?? m[3] ?? m[0]).trim()
    if (word !== '') out.push(word)
  }
  return out
}

/** `matchWords` 的逆：带空白或引号的词用它里面没有的那种引号包住，否则存下去再读回来就散了 */
export function joinMatchWords(words: readonly string[]): string {
  return words
    .map((w) => {
      if (!/[\s"“”]/.test(w)) return w
      if (!w.includes('"')) return `"${w}"`
      return /[“”]/.test(w) ? `"${w.replaceAll('"', '')}"` : `“${w}”`
    })
    .join(' ')
}

const fold = (s: string): string => s.normalize('NFKC').toLowerCase()

interface Compiled {
  exact: boolean
  terms: readonly string[]
}

const compiled = new WeakMap<ContentMatch, Compiled>()

/** 与 `contentMatches` 同一份拆词结果（候选计划只读词，不改判定） */
export function contentMatchTerms(m: ContentMatch): readonly string[] {
  return compile(m).terms
}

function compile(m: ContentMatch): Compiled {
  const hit = compiled.get(m)
  if (hit) return hit
  const exact = m.exact === true
  // 带空格的词是整句，不再拆；其余与全库搜索同一份拆法（`日本rb` 拆成两个词）
  const terms = matchWords(m.match).flatMap((w) => (exact || /\s/.test(w) ? [fold(w)] : termsOf(w)))
  const made = { exact, terms }
  compiled.set(m, made)
  return made
}

const loose = (text: string, term: string): boolean => pinyinTermHit(text, term) || nearTermRanges(text, term).length > 0

/** 一块的检索来源文本（原字与折叠各一份）；按块缓存，避免候选逐键重搜时反复投影 */
export interface SearchTexts {
  /** 正文折叠投影；逐键计数时不必每条重新 fold(authoredTextOf(block)) */
  readonly body: string
  readonly raw: readonly string[]
  readonly folded: readonly string[]
  /** 来源投影是否已展开（正文已判过、需要查标签/属性时才会补） */
  readonly resolved: boolean
}

function searchTextsOf(block: Block, find: FindBlock, body: string): SearchTexts {
  const raw = searchSourcesOf(block, find).map((s) => s.text)
  return { body, raw, folded: raw.map(fold), resolved: true }
}

export function contentMatches(
  block: Block,
  m: ContentMatch,
  find: FindBlock,
  cache?: Map<string, SearchTexts>,
): boolean {
  const { exact, terms } = compile(m)
  if (terms.length === 0) return false
  let texts = cache?.get(block.id)
  if (texts === undefined) {
    const body = fold(authoredTextOf(block))
    texts = { body, raw: [], folded: [], resolved: false }
    cache?.set(block.id, texts)
  }
  // 先只看正文：绝大多数命中在这里就定了，不必为它们去查标签和属性的名字
  let left = terms.filter((t) => !texts!.body.includes(t))
  if (left.length === 0) return true
  if (!texts!.resolved) {
    texts = searchTextsOf(block, find, texts!.body)
    cache?.set(block.id, texts)
  }
  left = left.filter((t) => !texts!.folded.some((x) => x.includes(t)))
  if (left.length === 0) return true
  return !exact && left.every((t) => texts!.raw.some((x) => loose(x, t)))
}

/** 一段显示文字里该标出来的区间（与 `contentMatches` 同一套判据，原字优先） */
export function contentMatchRanges(text: string, m: ContentMatch): [number, number][] {
  const { exact, terms } = compile(m)
  // 折叠后长度变了（全角、合字）位置就对不上：宁可不标，也不标错字
  const low = fold(text)
  const out: [number, number][] = []
  for (const t of terms) {
    const before = out.length
    if (low.length === text.length) {
      for (let at = low.indexOf(t); at >= 0; at = low.indexOf(t, at + t.length)) out.push([at, at + t.length])
    }
    if (exact || out.length > before) continue
    const py = pinyinMatchRange(text, t)
    if (py) out.push(py)
    else out.push(...nearTermRanges(text, t))
  }
  return out.sort((a, b) => a[0] - b[0])
}
