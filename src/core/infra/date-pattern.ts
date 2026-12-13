/**
 * 日期**写法**：一串 CLDR 风格的占位符 → 某一天的可读串。
 *
 * 为什么是占位符而不是几档预设：日记的日期行同时要在窄引用 chip、面包屑、正文里读，
 * 「要不要年份／周几在哪一段／月写数字还是名字」是一个组合问题，预设只能覆盖常见的那几个。
 * 语法只收日期这一半（没有时/分/秒）：时刻的精度是**值形状**给的（有刻才画刻），
 * 不该被一个全局写法改写。
 *
 * 为什么模板里不直接用 `Intl` 的整串输出：`Intl` 会把「月」「日」「年」这些单位词
 * 揉进每个字段（`{month:'numeric'}` 在 zh 下是「12月」）。写法要能自由组合，所以这里只取
 * **字段值**，单位词由用户在模板里写；月份名／周几名这类**语言给的词**仍交给 `Intl`。
 *
 * 语法（大小写敏感；连续同一个字母算一段）：
 *   · `yyyy`／`y` 年，`yy` 两位年
 *   · `M` 月数字，`MM` 补零，`MMM` 月短名，`MMMM` 月长名
 *   · `d` 日数字，`dd` 补零
 *   · `EEE` 周几短名（`E`／`EE` 同义），`EEEE` 长名
 *   · 其余字符原样输出；要输出字母（或单引号）用 `'…'` 包起来，`''` 是一个单引号
 *
 * 不认识的字母段返回问题而不是猜：猜错一次，用户看到的是一个「合法但不对」的日期。
 */

export interface DatePatternIssue {
  code: 'unknown-token'
  token: string
}

type Field = 'year' | 'month' | 'day' | 'weekday'

type Part =
  | { kind: 'literal'; text: string }
  | { kind: 'field'; field: Field; width: number }

const FIELDS: Readonly<Record<string, Field | undefined>> = {
  y: 'year',
  M: 'month',
  d: 'day',
  E: 'weekday',
}

/** 每个字段合法的连续长度；越界与「不认识的字母」走同一条出路（写法不合法） */
const MAX_WIDTH: Readonly<Record<Field, number>> = { year: 4, month: 4, day: 2, weekday: 4 }

function parse(pattern: string): { parts: Part[] } | DatePatternIssue {
  const parts: Part[] = []
  let i = 0
  while (i < pattern.length) {
    const ch = pattern[i]!
    if (ch === "'") {
      let text = ''
      i++
      while (i < pattern.length) {
        if (pattern[i] !== "'") {
          text += pattern[i]!
          i++
          continue
        }
        // 两个连续单引号 = 一个字面单引号，不结束引文
        if (pattern[i + 1] === "'") {
          text += "'"
          i += 2
          continue
        }
        i++
        break
      }
      if (text !== '') parts.push({ kind: 'literal', text })
      continue
    }
    if (/[A-Za-z]/.test(ch)) {
      let end = i + 1
      while (end < pattern.length && pattern[end] === ch) end++
      const token = pattern.slice(i, end)
      const field = FIELDS[ch]
      if (!field || token.length > MAX_WIDTH[field]) return { code: 'unknown-token', token }
      parts.push({ kind: 'field', field, width: token.length })
      i = end
      continue
    }
    const last = parts[parts.length - 1]
    if (last?.kind === 'literal') last.text += ch
    else parts.push({ kind: 'literal', text: ch })
    i++
  }
  return { parts }
}

/** 写法有问题 ⇒ 返回问题；没问题 ⇒ `null`（空串是合法写法：跟随系统） */
export function datePatternIssue(pattern: string): DatePatternIssue | null {
  const r = parse(pattern)
  return 'code' in r ? r : null
}

/** `Intl` 的构造比格式化贵一个数量级：按（语言, 选项）缓存，日期行是列表里的热路径 */
const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${options.month ?? ''}|${options.weekday ?? ''}`
  let f = formatters.get(key)
  if (!f) {
    f = new Intl.DateTimeFormat(locale, options)
    formatters.set(key, f)
  }
  return f
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/**
 * 按写法渲染一天。写法不合法 ⇒ `null`（调用方回落到默认写法，不半对半错地输出）。
 *
 * `at` 只看它的本地日历日；模板里没有时区概念（日期是文明日，不是时刻）。
 */
export function formatDatePattern(at: Date, pattern: string, locale: string): string | null {
  const parsed = parse(pattern)
  if ('code' in parsed) return null
  let out = ''
  for (const part of parsed.parts) {
    if (part.kind === 'literal') {
      out += part.text
      continue
    }
    switch (part.field) {
      case 'year':
        out += part.width === 2 ? pad2(at.getFullYear() % 100) : String(at.getFullYear())
        break
      case 'month':
        out +=
          part.width <= 2
            ? part.width === 2
              ? pad2(at.getMonth() + 1)
              : String(at.getMonth() + 1)
            : formatter(locale, { month: part.width === 3 ? 'short' : 'long' }).format(at)
        break
      case 'day':
        out += part.width === 2 ? pad2(at.getDate()) : String(at.getDate())
        break
      case 'weekday':
        out += formatter(locale, { weekday: part.width >= 4 ? 'long' : 'short' }).format(at)
        break
    }
  }
  return out
}

