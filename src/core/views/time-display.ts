/**
 * 时间值的**显示投影**：把「一个时刻 / 一个文明日」画成某个面上的读者要的答案。
 *
 * 判据只有一条：**显示读值形状**（有没有刻、是不是只有一天），不读属性定义的
 * `_format`——格式管编辑器写什么，投影不造时刻、也不吞时刻。
 *
 * 时间显示一共三档，各自回答一个独立问题（同一个判据不抄第二份）：
 *   · 精确（冲突/检视）：`clockLabel`（`identity/journal.ts`）——完整到秒；
 *   · 这条什么时候（元数据行/表格）：`stampTimeMs` / `stampTimeValue`——同年省年、
 *     有刻才画刻、永不画秒；
 *   · 这是哪一天（日记身份）：`journalDateLabel`——默认保留年/月/日（可配写法；
 *     省掉某一段后不同的天可以显示成同一个名字，身份仍按 `_date`，见 `journal.ts`）。
 *
 * 为什么这两档不给用户一个格式串：字段序/月名/12-24 时由 locale 给（`intlLocale()`），
 * 精度由值形状给，宽度由面给——没有留给格式串的自由度。日记那一档不同：它问的是
 * 「哪一天」这一条身份怎么读，用户可以用 `journalDateFormat` 改写法（见
 * `identity/journal.ts`）；把它和「什么时候」混成一个全局写法，就会让元数据行
 * 跟着日记一起变形。
 */
import { intlLocale } from '../infra/locale.ts'
import { pad } from '../model/ids.ts'
import { timeValueOf } from './time-value.ts'

/**
 * 年/月/日走系统长格式，与 `clockLabel` 同一套写法；**同年省年**。
 *
 * 同年省年不会歧义成「分不清哪一年」：别的年份的行自带年，同一个 `M月D日`
 * 只可能读作当年。
 */
function dayPart(at: number, now: Date): string {
  const d = new Date(at)
  const sameYear = d.getFullYear() === now.getFullYear()
  return new Intl.DateTimeFormat(intlLocale(), {
    ...(sameYear ? {} : { year: 'numeric' }),
    month: 'long',
    day: 'numeric',
  }).format(d)
}

/** 日值不画时钟；带刻值画到分钟（秒不进这一档：它只服务「什么时候」而不是「精确到哪一秒」） */
function stampAt(at: number, dayOnly: boolean, now: Date): string {
  const day = dayPart(at, now)
  if (dayOnly) return day
  const d = new Date(at)
  return `${day} ${pad(d.getHours(), 2)}:${pad(d.getMinutes(), 2)}`
}

/** 引擎字段（created/modified）的「什么时候」：总是带刻，不画秒 */
export function stampTimeMs(ms: number, now: Date = new Date()): string {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  return stampAt(ms, false, now)
}

/**
 * 属性值的「什么时候」：按值形状解析（`YYYY-MM-DD` 是日值，带 `T` 的有时刻）。
 *
 * 认不出的形状返回 `undefined` —— 兜底归调用方（原样显示，数据不静默消失）。
 */
export function stampTimeValue(value: unknown, now: Date = new Date()): string | undefined {
  const t = timeValueOf(value)
  return t ? stampAt(t.at, t.dayOnly, now) : undefined
}
