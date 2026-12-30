/**
 * 日记：只读日期 `_date` + 一天一个的确定性 id。
 * 日期**不进 text**；模型层没有写 `_date` 的路径。
 *
 * ⚠️ 它**不是列表值**：「是不是日记」由 `_date` 在不在决定（`isJournalBlock`）。
 *    再存一个标记就是同一件事的第二份答案，而两份可以不一致。
 */

import { isJournalBlock, prop, type Block } from '../model/model.ts'
import { derivedId, pad } from '../model/ids.ts'
import { intlLocale } from '../infra/locale.ts'
import { formatDatePattern } from '../infra/date-pattern.ts'
import { walkForest } from '../model/walk.ts'
import { isEmptyContent, refRunsOf } from '../model/runs.ts'
import type { Tx } from '../kb/types.ts'

export function localDateAt(year: number, month: number, day: number): Date {
  // Date(year, ...) remaps 0..99 into 1900..1999; setFullYear keeps the literal year.
  const at = new Date(2000, 0, 1)
  at.setFullYear(year, month - 1, day)
  return at
}

export function todayISO(now: Date = new Date()): string {
  const y = String(now.getFullYear()).padStart(4, '0')
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * `_date` 必须匹配 `YYYY-MM-DD`，且对应真实公历日期。
 *
 * 这是唯一一个「格式错了会**改变身份**」的系统键——journal 的 id 由日期确定性派生，
 * 日记流/索引/落库排序全都按这一格分组。别处都能宽容，这里不能：坏日期会让
 * 「同一天」分裂成多天，而派生 id 与内容脱钩后没有路径能把它拉回来。
 */
const JOURNAL_DATE_STRING_RE = /^\d{4}-\d{2}-\d{2}$/

/** 落盘字符串形状守卫；仅证明年月日字段写成四位-两位-两位，不证明它是可用公历日。 */
export function isJournalDateString(v: unknown): v is string {
  return typeof v === 'string' && JOURNAL_DATE_STRING_RE.test(v)
}

export function isJournalDate(v: unknown): v is string {
  if (!isJournalDateString(v)) return false
  const year = Number(v.slice(0, 4))
  const month = Number(v.slice(5, 7))
  const day = Number(v.slice(8, 10))
  if (month < 1 || month > 12 || day < 1) return false
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return day <= days[month - 1]!
}

/** 日期加减天数（走本地日历：跨月/跨年/夏令时都交给 `Date`） */
export function shiftISO(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number)
  return todayISO(localDateAt(y!, m ?? 1, (d ?? 1) + days))
}

/** 日期选择移动：仅返回仍在日记模型 YYYY-MM-DD 范围内的公历日。 */
export function shiftJournalDate(date: string, days: number): string | null {
  if (!isJournalDate(date) || !Number.isInteger(days)) return null
  const shifted = shiftISO(date, days)
  return isJournalDate(shifted) ? shifted : null
}

/**
 * `(本地日) → 那一天的零点毫秒`（本地时区；夏令时交给 `Date`）。
 *
 * 时间范围条件的值存的是**绝对毫秒**，日期只是它的**值控件投影**——所以「某一天」
 * 在条件里是 `[当天零点, 次日零点)` 这个区间，而不是一个会被时区改写的日期串。
 */
export function dayStartMs(date: string): number {
  const [y, m, d] = date.split('-').map(Number)
  return localDateAt(y!, m ?? 1, d ?? 1).getTime()
}

/** 毫秒 → 本地日期（`YYYY-MM-DD`）：把绝对时刻映射回日期控件的值 */
export function dateOfMs(ms: number): string {
  return todayISO(new Date(ms))
}

/**
 * `(本地日) → id`：**确定性派生**（`derivedId('journal', date)`）。
 *
 * ⚠️ 取舍：以前这个 id 的**前 12 位是本地零点的毫秒时间戳**、尾部塞日期数字 ——
 *    看上去像「能在 id 里读出日期」。那条可读性不是任何代码依赖的东西（日期的事实源是
 *    `_date`），换来的是「id 的形状与其它 id 不一致」。改成名字哈希之后，
 *    「同一天同一个 id」这条不变量改由 `derivedId` 的纯函数性保证（同样不依赖时钟），
 *    而 id 与其它块 id 是同一类形状，落库/导出/调试看到的东西一致。
 *    旧的 id 形状不迁移：落盘版本一换，旧库重新 seed（原型不做兼容）。
 *
 * ⚠️ 这是「一天一个」的实现载体，不是新实体（仍然只是块）。
 */
export function journalId(date: string): string {
  return derivedId('journal', date)
}

export function journalDate(b: Block): string {
  return prop<string>(b, '_date') ?? ''
}

/** 一条指向某天的确定性 id 的日期引用（派生索引与内存扫描共用这一份判据）。 */
export interface JournalDateRef {
  from: string
  date: string
}

/**
 * 正文里的日期引用行：`date` 合法且 `to` 就是 `journalId(date)`。
 *
 * `to` 仍是唯一目标（反链／查询按 id 走）；`date` 只在目标块缺席时回答「这是哪一天」。
 * 只认两者对齐的 run，坏数据不会混进日记流候选。
 */
export function journalDateRefsOfBlock(b: Block): JournalDateRef[] {
  const out: JournalDateRef[] = []
  for (const r of refRunsOf(b.content)) {
    if (r.date === undefined || !isJournalDate(r.date)) continue
    if (r.to !== journalId(r.date)) continue
    out.push({ from: b.id, date: r.date })
  }
  return out
}

/** 可见森林里的日期引用（按块和 run 出现顺序；调用方按需去重）。 */
export function journalDateRefsOf(forest: readonly Block[]): JournalDateRef[] {
  const out: JournalDateRef[] = []
  walkForest(forest, (b) => {
    out.push(...journalDateRefsOfBlock(b))
  })
  return out
}

/**
 * 日记流的一条成员：`pending` ⇒ 被日期引用、但这一天还没有块（只画空天段，不写库）。
 * 升序日期；同一天只出现一次。
 */
export interface JournalFeedEntry {
  date: string
  pending: boolean
}

/**
 * 日记流成员口径：**活的天 ∪ 被引用但还没有块的天**。
 *
 * `journals` 传全库记录（含软删）：软删天保留「存在过」的身份，不再作为空引用候选，
 * 也不进流；`dateRefs` 里指向已存在/已删除天的条目被丢掉——它们由 `journals` 回答。
 */
export function journalFeedEntriesOf(
  journals: readonly { date: string; deleted?: number | null }[],
  dateRefs: readonly { date: string }[],
): JournalFeedEntry[] {
  const existing = new Set(journals.map((j) => j.date))
  const byDate = new Map<string, boolean>()
  for (const j of journals) {
    if (j.deleted !== undefined && j.deleted !== null) continue
    if (isJournalDate(j.date)) byDate.set(j.date, false)
  }
  for (const r of dateRefs) {
    if (!isJournalDate(r.date) || existing.has(r.date)) continue
    byDate.set(r.date, true)
  }
  return [...byDate.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([date, pending]) => ({ date, pending }))
}

/**
 * 一行的「日志时间」＝**它所属的那一天**：自己的 `_date`；自己不是日记就沿祖先链
 * 找最近的一天 —— 块不是「放进」那一天的，但它的位置回答了「它属于哪一天的工作流」，
 * 排序/显示要的正是这个坐标。不在任何一天下面 ⇒ `''`（调用方按缺槽处理，排最后）。
 *
 * 祖先链是**根→父**序 ⇒ 从末尾往前找，最近的那个赢（嵌套时贴着自己的那一天优先）。
 */
export function journalDateInChain(b: Block, ancestors: readonly Block[]): string {
  const own = journalDate(b)
  if (own !== '') return own
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const d = journalDate(ancestors[i]!)
    if (d !== '') return d
  }
  return ''
}

/**
 * ⚠️ 返回 **boolean** 而不是类型谓词：`b is Block` 会把 `if` 的 else 分支收窄成 `never`
 * （`Block` 减 `Block`），于是「非 journal」那条路一行都写不出来。
 */
export function isJournal(b: Block | undefined): boolean {
  return isJournalBlock(b)
}

/**
 * **库里有哪些天、各自是哪一块**（唯一口径）。
 *
 * 两件事必须只在**这一处**定义：
 *   · **走整片森林**，不是只看顶层。索引与引用解析都是整片森林口径；只看顶层，
 *     一个被嵌进子树的 journal 就会「索引认得它、日记流看不见」——同一天两个答案。
 *   · **同一天有多个块时取先序第一个**（与日期索引一致）。「一天一个」是口径，
 *     多出来的那些是坏数据，不该让两条读路径各答一半。
 *
 * ⚠️ 与「journal 必须在顶层」不冲突：那条是入口守卫，落地后这里只剩一个候选。
 */
export function journalDays(blocks: readonly Block[]): Block[] {
  const byDate = new Map<string, Block>()
  walkForest(blocks, (b) => {
    const d = isJournal(b) ? journalDate(b) : ''
    if (isJournalDate(d) && !byDate.has(d)) byDate.set(d, b)
  })
  return [...byDate.values()]
}

/** 某一天的 journal 块（**唯一口径**：与 `journalDays` 同一片森林、同一个「先序第一个」） */
export function findJournalDay(blocks: readonly Block[], date: string): Block | undefined {
  return journalDays(blocks).find((b) => journalDate(b) === date)
}

/**
 * 这一天有没有**真正写过东西**。
 *
 * 判据是**整棵子树**，不是日期块自己的 `content`：日期的正文恒为空（它是 `_date` 的只读投影），
 * 内容都住子块。装载边界会给每天补一个空首子块，所以「有子块」不代表「有内容」。
 * 「有内容」按**块的存在**判（`isEmptyContent`）：一行只有一个引用／一张图也是内容，
 * 删除提醒不能把它当没写过——`plainText` 在这只会回答「有没有字」，那是另一个问题。
 *
 * 用途：删除一天时决定要不要提醒；查询侧「真正写过东西的天」也应当走这一份判据
 * （不要各自再写一遍「遍历子块看文本」）。
 */
export function journalHasContent(b: Block): boolean {
  if (!isEmptyContent(b.content)) return true
  let has = false
  walkForest(b.children, (x) => {
    if (isEmptyContent(x.content)) return
    has = true
    return false
  })
  return has
}

/** 复盘（固定 N 天）的缺省天数；日记流的普通窗口按视口高度算，不在这里定天数 */
export const JOURNAL_REVIEW_DEFAULT_DAYS = 3

/** 一个还没进库的日记块（`blocks` 里没有时才造它）；calendar 是角色信号，渲染时回落，不落盘 */
export function mkJournalBlock(date: string): Block {
  const now = Date.now()
  return {
    id: journalId(date),
    content: [],
    children: [],
    created: now,
    modified: now,
    props: { _date: date },
  }
}

/**
 * 新日记块的唯一落点：追加到顶层末尾。
 * 插到最前会让装载时归一化出的 ord 不落库，库里的后继仍是旧首根 ⇒ 顶层段撞车。
 */
export function insertJournalDay(tx: Tx, roots: readonly Block[], date: string): Block {
  const block = mkJournalBlock(date)
  tx.insert(block, null, roots.length)
  return block
}

/**
 * 日记日期的人类显示（只读投影；不是 `text`，也不可编辑）。
 *
 * **写法可配**（设备偏好 `journalDateFormat`）：空串＝跟随界面语言的长日期（含短周几），
 * 非空＝`date-pattern.ts` 的占位符。为什么只有一个落点：日期行的名字同时被正文、
 * 引用 chip、面包屑、Markdown 导出和「按文本提及」的查询读——它们必须读到同一个答案，
 * 否则同一个「今天」在不同面有两种叫法。
 *
 * ⚠️ 写法允许省掉年/月/日，于是不同的天**可能显示成同一个名字**：身份仍是 `_date`
 *    （查找、去重、落库都按它），这里只决定「怎么读」。所以「按文本提及」的查询会跟着
 *    用户的写法走——这是接受的可测后果，不是第二真相。
 */
let journalDatePattern = ''

/** 装配层在读到设备偏好后、首帧前调用；之后设置面每次改写法都调它 */
export function setJournalDateFormat(pattern: string): void {
  journalDatePattern = pattern.trim()
}

const defaultDateFormats = new Map<string, Intl.DateTimeFormat>()

function defaultJournalDateLabel(at: Date): string {
  const locale = intlLocale()
  let f = defaultDateFormats.get(locale)
  if (!f) {
    f = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' })
    defaultDateFormats.set(locale, f)
  }
  if (at.getFullYear() >= 1000) return f.format(at)
  return f.formatToParts(at)
    .map((part) => part.type === 'year' && at.getFullYear() < 1000 ? part.value.padStart(4, '0') : part.value)
    .join('')
}

/** `date` 的显示；写法不合法 ⇒ 回落到默认写法（不让坏写法把日期画成半个） */
export function journalDateLabelWith(date: string, pattern: string): string {
  if (!isJournalDate(date)) return date
  const [y, m, d] = date.split('-').map(Number)
  const at = localDateAt(y!, m!, d!)
  if (pattern !== '') {
    const out = formatDatePattern(at, pattern, intlLocale())
    if (out !== null) return out
  }
  return defaultJournalDateLabel(at)
}

export function journalDateLabel(date: string): string {
  return journalDateLabelWith(date, journalDatePattern)
}

/** 块的「页名」＝它的正文（**中间没有页标题**，页名就是那个块的文本） */

/**
 * **时刻的人类显示**（墙钟毫秒 → 本地时间可读串）。
 *
 * 为什么不引日期库：本仓零运行时依赖，而这里只要「某年某月某日 时:分」。
 * 为什么用手写补零而不用 `toLocaleString`：后者在不同平台上对「时:分」的补零、
 * 分隔符并不一致（`9:05` / `09:05`），只读段里的两行会跟着系统变样；
 * 而断言要能钉住。**年/月/日走界面语言的长格式**，时分秒自己拼。
 * 日记日期那一段另有可配写法（`journalDateLabelWith`）；这里是「精确到秒」的时刻档，
 * 不跟它走——否则一个全局写法会把两种不同的问题混在一起。
 */
export function clockLabel(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const d = new Date(ms)
  const day = new Intl.DateTimeFormat(intlLocale(), { year: 'numeric', month: 'long', day: 'numeric' }).format(d)
  return `${day} ${pad(d.getHours(), 2)}:${pad(d.getMinutes(), 2)}:${pad(d.getSeconds(), 2)}`
}
