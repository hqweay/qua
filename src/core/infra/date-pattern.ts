/**
 * **日期／时刻写法**：一串 CLDR 风格的占位符 → 某一天（或某一刻）的可读串。
 *
 * 为什么是占位符而不是几档预设：日记的日期行同时要在窄引用 chip、面包屑、正文里读，
 * 「要不要年份／周几在哪一段／月写数字还是名字」是一个组合问题，预设只能覆盖常见的那几个。
 *
 * 同一台 parser 有两种模式（**词表只有一份，允许的字段不同**）：
 *   · **日期模式**（日记日期行、`{{today}}`）：只收年／月／日／周几——日记日期是文明日，
 *     没有「时刻」这一半；
 *   · **时刻模式**（文本动作的 `{{now:写法}}`）：在日期字段之外再收时／分／秒。
 *     时刻不是「日期写法」的扩展：它有自己的使用场景（插入一段带时间的文本），
 *     所以模式由调用方选，而不是让日期行偷偷接受时分。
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
  /** `unknown-token`：不认识的字母段；`time-not-allowed`：日期模式里出现了时分秒 */
  code: 'unknown-token' | 'time-not-allowed'
  token: string
}

type Field = 'year' | 'month' | 'day' | 'weekday' | 'hour' | 'minute' | 'second'

type Part =
  | { kind: 'literal'; text: string }
  | { kind: 'field'; field: Field; width: number }

const FIELDS: Readonly<Record<string, Field | undefined>> = {
  y: 'year',
  M: 'month',
  d: 'day',
  E: 'weekday',
  H: 'hour',
  m: 'minute',
  s: 'second',
}

/** 每个字段合法的连续长度；越界与「不认识的字母」走同一条出路（写法不合法） */
const MAX_WIDTH: Readonly<Record<Field, number>> = {
  year: 4,
  month: 4,
  day: 2,
  weekday: 4,
  hour: 2,
  minute: 2,
  second: 2,
}

/** 哪些字段只属于时刻模式（静态查表） */
const TIME_FIELD: Readonly<Record<Field, boolean>> = {
  year: false,
  month: false,
  day: false,
  weekday: false,
  hour: true,
  minute: true,
  second: true,
}

function parse(pattern: string, allowTime: boolean): { parts: Part[] } | DatePatternIssue {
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
      // 日期模式里出现时分秒：这是「用错模式」，不是拼错字母——给一条能指路的说明
      if (!allowTime && TIME_FIELD[field]) return { code: 'time-not-allowed', token }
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

/** 日期写法有问题 ⇒ 返回问题；没问题 ⇒ `null`（空串是合法写法：跟随系统） */
export function datePatternIssue(pattern: string): DatePatternIssue | null {
  const r = parse(pattern, false)
  return 'code' in r ? r : null
}

/** 时刻写法有问题 ⇒ 返回问题；没问题 ⇒ `null`（允许日期 + 时分秒） */
export function stampPatternIssue(pattern: string): DatePatternIssue | null {
  const r = parse(pattern, true)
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

/** 渲染已解析的字段；日期与时刻共用这一份 switch（字段允许范围由 parser 回答） */
function formatParts(parts: readonly Part[], at: Date, locale: string): string {
  let out = ''
  for (const part of parts) {
    if (part.kind === 'literal') {
      out += part.text
      continue
    }
    switch (part.field) {
      case 'year':
        out += part.width === 2 ? pad2(at.getFullYear() % 100) : String(at.getFullYear()).padStart(part.width, '0')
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
      case 'hour':
        out += part.width === 2 ? pad2(at.getHours()) : String(at.getHours())
        break
      case 'minute':
        out += part.width === 2 ? pad2(at.getMinutes()) : String(at.getMinutes())
        break
      case 'second':
        out += part.width === 2 ? pad2(at.getSeconds()) : String(at.getSeconds())
        break
    }
  }
  return out
}

/**
 * 按写法渲染一天。写法不合法（含出现时分秒）⇒ `null`（调用方回落到默认写法，
 * 不半对半错地输出）。`at` 只看它的本地日历日；模板里没有时区概念。
 */
export function formatDatePattern(at: Date, pattern: string, locale: string): string | null {
  const parsed = parse(pattern, false)
  if ('code' in parsed) return null
  return formatParts(parsed.parts, at, locale)
}

/**
 * 按写法渲染**某一刻**（日期 + 时分秒都可）。写法不合法 ⇒ `null`。
 *
 * 时刻走本地时区，与 `clockLabel` 同一口径；秒默认不出现，除非写法里写了 `s`。
 */
export function formatStampPattern(at: Date, pattern: string, locale: string): string | null {
  const parsed = parse(pattern, true)
  if ('code' in parsed) return null
  return formatParts(parsed.parts, at, locale)
}

