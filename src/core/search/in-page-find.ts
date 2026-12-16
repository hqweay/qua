/**
 * 页内查找的匹配器（纯函数，零 DOM）。
 *
 * 与全文检索不同：这里按当前视图的行序做字面／正则匹配，只回答「哪一行、哪几个字」，
 * 不建索引、不排序、不跨行。偏移是**这一行显示文本**的偏移（由调用方把正文与行内原子的
 * 可见文本拼好递进来；见 `inlineVisibleTextOf`），与屏幕上画的字逐个对应。
 */
export interface FindFlags {
  caseSensitive: boolean
  wholeWord: boolean
  regex: boolean
}

export const DEFAULT_FIND_FLAGS: Readonly<FindFlags> = {
  caseSensitive: false,
  wholeWord: false,
  regex: false,
}

export interface FindRow {
  blockId: string
  /** 这一行在屏幕上读出来的字（正文 ＋ 行内原子可见文本） */
  text: string
}

export interface FindMatch {
  /** 行在传入 `rows` 里的下标（决定上下跳的顺序） */
  row: number
  blockId: string
  /** 显示文本里的偏移（UTF-16 码元）与半开区间 [start, end) */
  start: number
  end: number
}

export type FindResult =
  | { ok: true; matches: FindMatch[] }
  | { ok: false; reason: 'invalid-regex'; matches: [] }

export interface TextSpan {
  start: number
  end: number
}

/**
 * 全词的「词字符」按拉丁词形（ASCII 字母数字下划线）判：CJK 没有词间空格，
 * 把汉字也当词字符会让全词模式下的中文检索恒空；标点与汉字都不构成词边界。
 */
const WORD_CHAR = /[A-Za-z0-9_]/

/** 全词匹配：只对命中串首尾的「词字符」一侧要求边界（标点收尾不苛求） */
function wholeWordOk(text: string, start: number, end: number): boolean {
  const word = (i: number): boolean => i >= 0 && i < text.length && WORD_CHAR.test(text[i]!)
  if (word(start) && word(start - 1)) return false
  if (word(end - 1) && word(end)) return false
  return true
}

export type FindCompiler =
  | { ok: true; scan: (text: string) => TextSpan[] }
  | { ok: false; reason: 'invalid-regex' }

export function compileFind(query: string, flags: FindFlags): FindCompiler {
  if (query === '') return { ok: true, scan: () => [] }
  let re: RegExp
  try {
    re = new RegExp(flags.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags.caseSensitive ? 'g' : 'gi')
  } catch {
    return { ok: false, reason: 'invalid-regex' }
  }
  const wholeWord = flags.wholeWord
  return {
    ok: true,
    scan: (text: string): TextSpan[] => {
      const out: TextSpan[] = []
      re.lastIndex = 0
      for (;;) {
        const m = re.exec(text)
        if (m === null) break
        const start = m.index
        const end = start + m[0].length
        if (end === start) {
          // 零宽命中不产生区间；手动前进一格并防越界，避免 lastIndex 原地打转
          if (re.lastIndex <= start) re.lastIndex = start + 1
          if (re.lastIndex > text.length) break
          continue
        }
        if (!wholeWord || wholeWordOk(text, start, end)) out.push({ start, end })
        if (re.lastIndex <= start) re.lastIndex = end
      }
      return out
    },
  }
}

export function findMatchesInRows(rows: readonly FindRow[], query: string, flags: FindFlags): FindResult {
  const compiled = compileFind(query, flags)
  if (!compiled.ok) return { ok: false, reason: compiled.reason, matches: [] }
  if (query === '') return { ok: true, matches: [] }
  const matches: FindMatch[] = []
  for (let row = 0; row < rows.length; row++) {
    const { blockId, text } = rows[row]!
    for (const span of compiled.scan(text)) {
      matches.push({ row, blockId, start: span.start, end: span.end })
    }
  }
  return { ok: true, matches }
}
