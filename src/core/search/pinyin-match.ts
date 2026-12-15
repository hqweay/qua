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

/** 查询词项切法（NFKC → 小写 → 空白切分）：扫描、高亮、候选面共用的一份拆法 */
export function termsOf(input: string): string[] {
  return input
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
}

interface PinyinForms {
  joined: string
  initials: string
  /** joined 中每个音节的结束位置（含 0）：词必须从这里开始才算一段发音的前缀 */
  bounds: ReadonlySet<number>
}

const FORMS_CACHE_MAX = 20000
const formsCache = new Map<string, PinyinForms>()

function formsFromSyllables(syllables: readonly string[]): PinyinForms {
  let joined = ''
  let initials = ''
  const bounds = new Set<number>([0])
  for (const s of syllables) {
    joined += s
    initials += s[0]!
    bounds.add(joined.length)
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

/** 一个拉丁词在文本里的发音命中（全拼／部分音节／首字母，皆从某音节起头） */
export function pinyinTermHit(text: string, term: string): boolean {
  const t = term.trim().toLowerCase()
  if (!/^[a-z]+$/.test(t)) return false
  const f = formsOf(text)
  let at = f.joined.indexOf(t)
  while (at >= 0) {
    if (f.bounds.has(at)) return true
    at = f.joined.indexOf(t, at + 1)
  }
  return f.initials.includes(t)
}

/** 一词在一段文本里成立：字面子串或发音命中（二选一，字面先行省掉转拼音的钱） */
function termInText(text: string, term: string): boolean {
  return text.toLowerCase().includes(term) || pinyinTermHit(text, term)
}

/** 唯一核心：每词在文本集的**任一段**里成立（空查询恒真）。三个公开谓词都是它的形状。 */
function everyTermInTexts(texts: readonly string[], query: string): boolean {
  const terms = termsOf(query)
  if (terms.length === 0) return true
  return terms.every((t) => texts.some((text) => text !== '' && termInText(text, t)))
}

/** 名字级判据：每词在**这段文本里**字面或发音成立（空查询恒真，与 `termsMatch` 同口径） */
export function nameTermsMatch(text: string, query: string): boolean {
  return everyTermInTexts([text], query)
}

/** 多字段判据：每词在任一字段里字面或发音成立（菜单行 label/hint/command/search 同级） */
export function fieldsTermsMatch(fields: readonly string[], query: string): boolean {
  return everyTermInTexts(fields, query)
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
