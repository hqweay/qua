/**
 * **值表达式核**：来源经四则运算组合，带类型而不是裸值——一份判据、一个求值器，
 * 供两个消费者共用（此前各住在自动化形状层与执行层，公式属性是第二个消费者时收敛到这里）：
 *   · **自动化步骤参数**（写时求值：把算出的值写进目标格，`core/automation/run.ts`）；
 *   · **属性公式 `_formula`**（读时求值：值不落盘，`core/props/formula.ts`）。
 *
 * 类型为什么_belong_-在这里说清：中间值有**时刻／时长／数／文本／标识／布尔**六种
 * （`ValueKind`），裸数分不清「开始 + 7」里的 7 是天数还是分钟——单位只在时刻／时长
 * 语义里生效（`unit`），类型表（`opResultKind`）是唯一一份成立性判据：
 * 编辑面按它过滤菜单、求值按它抛错、属性公式按它判能不能落进目标格——三处不许各写一份。
 *
 * 本模块纯函数、零 DOM；时刻解析走 `timeValueOf`（唯一入口），折算回日期串走
 * `dateOfMs`／本地时刻串（与自动化原有折算逐字同一份实现，搬家不改语义）。
 */
import { dateOfMs } from '../identity/journal.ts'
import { timeValueOf } from '../views/time-value.ts'

/** 时间运算的单位：时长操作数与时长结果的读法（只在时刻／时长语义时生效） */
export type ValueUnit = 'minute' | 'hour' | 'day'

/** 值表达式的来源：执行时刻、目标块自己的某个属性（run 开始快照）、写死的字面量 */
export type ValueSource =
  | { from: 'now' }
  | { from: 'prop'; prop: string }
  | { from: 'lit'; value: string | number | boolean | null }

/**
 * 值表达式：来源经四则运算组合（操作数可以再是表达式）。
 * 相对偏移（±N 天）只是 `op` 配字面量操作数的特例，不另立形状——
 * 任务安排的推算（单价×数量、开始+工时、结束−开始=工期）全是这一份形状。
 * `unit` 声明这条运算的时间读法：时刻±时长时操作数按它换算成时长；
 * 时长−时长得到时长、时刻−时刻得到时长，结果折成普通数时也按它输出。
 * UI 只产生一层（op 两侧是来源），深层嵌套是数据形状预留，编辑面日后补。
 */
export type ValueExpr =
  | ValueSource
  | { op: '+' | '-' | '*' | '/'; left: ValueExpr; right: ValueExpr; unit?: ValueUnit }

/**
 * 值表达式的类型：求值中间值与编辑面过滤共用这一份词表。
 * `id` 与 `str` 必须分家：选择/引用/资产的值是标识符不是自由文本——
 * 标识符不能拼接、不能落进文本格当内容，只能在同类格子之间整体拷贝。
 */
export type ValueKind = 'moment' | 'duration' | 'num' | 'str' | 'id' | 'bool'

/**
 * 运算的类型表（唯一一份）：时刻±时长（普通数按 unit 读成时长）=时刻、时刻−时刻=时长、
 * 时长±时长=时长、数四则、文本仅 `+` 拼接；其余组合（如时刻+时刻、文本×数字）返回 `null`。
 * 求值时用它抛错、编辑面用它过滤菜单——两头禁止各写一份，不然规则迟早分叉。
 * `unit` 不影响成立与否、只影响换算，故不在表里。
 */
export function opResultKind(op: '+' | '-' | '*' | '/', l: ValueKind, r: ValueKind): ValueKind | null {
  const durLike = (k: ValueKind): boolean => k === 'duration' || k === 'num'
  if (op === '+' || op === '-') {
    if (l === 'moment' && r === 'moment') return op === '-' ? 'duration' : null
    if (l === 'moment' && durLike(r)) return 'moment'
    if (r === 'moment' && durLike(l)) return op === '+' ? 'moment' : null
    if (durLike(l) && durLike(r)) return l === 'num' && r === 'num' ? 'num' : 'duration'
    if (op === '+' && l === 'str' && r === 'str') return 'str'
    return null
  }
  return l === 'num' && r === 'num' ? 'num' : null
}

/** 来源的静态类型：按源属性的定义 kind 定型，不看运行时的值长相 */
export function sourceKindOf(src: ValueSource, kindOfProp: (propId: string) => string | undefined): ValueKind {
  if (src.from === 'now') return 'moment'
  if (src.from === 'lit') {
    return typeof src.value === 'number' ? 'num' : typeof src.value === 'boolean' ? 'bool' : 'str'
  }
  const k = kindOfProp(src.prop)
  if (k === 'date') return 'moment'
  if (k === 'number') return 'num'
  if (k === 'checkbox') return 'bool'
  if (k === 'select' || k === 'ref' || k === 'asset') return 'id'
  return 'str'
}

/** 表达式的静态结果类型；任一运算不合规返回 `null` */
export function exprResultKind(
  e: ValueExpr,
  kindOfProp: (propId: string) => string | undefined,
): ValueKind | null {
  if ('from' in e) return sourceKindOf(e, kindOfProp)
  const l = exprResultKind(e.left, kindOfProp)
  const r = exprResultKind(e.right, kindOfProp)
  if (!l || !r) return null
  return opResultKind(e.op, l, r)
}

/**
 * 结果能不能落进目标属性（折算接受表）：时刻→日期／数字（毫秒）、时长→数字（按 unit 出数）、
 * 数→数字、文本→文本与日期（值闸只认字符串，日期形状不对时读侧落进无日期、不静默写坏）、
 * 标识→同类标识格、布尔→勾选。与运行时的折算（`foldTypedValue`）同源，编辑面先用它拦、运行时的值闸兜底。
 */
export function foldAccepts(result: ValueKind, targetKind: string): boolean {
  switch (result) {
    case 'moment': return targetKind === 'date' || targetKind === 'number'
    case 'duration': return targetKind === 'number'
    case 'num': return targetKind === 'number'
    case 'str': return targetKind === 'text' || targetKind === 'date'
    case 'id': return targetKind === 'select' || targetKind === 'ref' || targetKind === 'asset'
    case 'bool': return targetKind === 'checkbox'
  }
}

/**
 * 这个目标属性存不存在「算出来的值」：任一运算的结果类型能被目标接受即 true。
 * 勾选只有整体拷贝没有运算、标识格只有整体拷贝——「计算…」行按这一条推导出现与否，
 * 不按 kind 硬编码名单（新 kind 进来时表一扩就自动对）。
 */
export function calcAvailable(targetKind: string): boolean {
  const kinds: ValueKind[] = ['moment', 'duration', 'num', 'str', 'id', 'bool']
  const ops = ['+', '-', '*', '/'] as const
  return ops.some((op) => kinds.some((l) => kinds.some((r) => {
    const rk = opResultKind(op, l, r)
    return rk !== null && foldAccepts(rk, targetKind)
  })))
}

/** 表达式嵌套深度上限：UI 只产生一层，这是给落盘数据的护栏（读侧防御，不让病态嵌套撑爆求值栈） */
const VALUE_EXPR_MAX_DEPTH = 8

export function isValueExpr(v: unknown, depth = 0): v is ValueExpr {
  if (!v || typeof v !== 'object' || Array.isArray(v) || depth > VALUE_EXPR_MAX_DEPTH) return false
  const o = v as { from?: unknown; prop?: unknown; value?: unknown; op?: unknown; left?: unknown; right?: unknown; unit?: unknown }
  if (o.from === 'now') return true
  if (o.from === 'prop') return typeof o.prop === 'string' && o.prop !== ''
  if (o.from === 'lit') {
    return o.value === null || typeof o.value === 'string' || typeof o.value === 'boolean' ||
      (typeof o.value === 'number' && Number.isFinite(o.value))
  }
  if (o.op === '+' || o.op === '-' || o.op === '*' || o.op === '/') {
    if (o.unit !== undefined && o.unit !== 'minute' && o.unit !== 'hour' && o.unit !== 'day') return false
    return isValueExpr(o.left, depth + 1) && isValueExpr(o.right, depth + 1)
  }
  return false
}

/**
 * 把一个参数值归一成值表达式：新形状原样，旧 `{ref:'now'|'prop', offsetMinutes}` 形状
 * 翻译成 `op±lit`（位移为零只剩来源）。不是表达式形状（裸字面量、target 引用、选项数组）返回 `null`。
 * 求值与 canonical 共用这一份——旧定义读得出来、编辑后写回新形状，不静默丢规则。
 */
export function valueExprOf(v: unknown): ValueExpr | null {
  if (isValueExpr(v)) return v
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const r = (v as { ref?: unknown }).ref
  if (r !== 'now' && r !== 'prop') return null
  const propId = (v as { prop?: unknown }).prop
  if (r === 'prop' && (typeof propId !== 'string' || propId === '')) return null
  const src: ValueSource = r === 'now' ? { from: 'now' } : { from: 'prop', prop: propId as string }
  const off = (v as { offsetMinutes?: unknown }).offsetMinutes
  if (typeof off !== 'number' || !Number.isFinite(off) || off === 0) return src
  return { op: off > 0 ? '+' : '-', left: src, right: { from: 'lit', value: Math.abs(off) }, unit: 'minute' }
}

/* ------------------------------------------------------------ 求值（类型化中间值） */

/**
 * 求值中间值（带类型标签）：时刻与时长都是毫秒裸数，不定型就分不清
 * 「开始 + 7」里的 7 是工期天数还是分钟。源属性按其定义 kind 定型（不看值串长相：
 * 日期串长得像日期不代表它没有时刻语义之外的内容）。
 */
export type TypedValue =
  | { k: 'moment'; ms: number; dayOnly: boolean }
  | { k: 'duration'; ms: number; unit?: ValueUnit }
  | { k: 'num'; v: number }
  | { k: 'str'; v: string }
  | { k: 'id'; v: string }
  | { k: 'bool'; v: boolean }

export const VALUE_UNIT_MS: Readonly<Record<ValueUnit, number>> = { minute: 60_000, hour: 3_600_000, day: 86_400_000 }

/**
 * 运算的执行：合法性先问类型表（`opResultKind`，与编辑面过滤同一份），
 * 不合法当场抛错（预检拦截）；合法再按结果类型算——普通数在时间运算里按 unit 读成时长。
 * 报错文本是开发者面（英文）：写时消费者（自动化）把它上抛为步骤错误，
 * 读时消费者（属性公式）捕获后降级为「不可用」，不把英文抛到界面上。
 */
export function applyArith(op: '+' | '-' | '*' | '/', unit: ValueUnit | undefined, l: TypedValue, r: TypedValue): TypedValue {
  const rk: ValueKind | null = opResultKind(op, l.k, r.k)
  if (!rk) throw new Error(`value expression: cannot apply "${op}" to ${l.k} and ${r.k}`)
  const asDurationMs = (t: TypedValue): number =>
    t.k === 'duration' ? t.ms : t.k === 'num' ? t.v * VALUE_UNIT_MS[unit ?? 'minute'] : 0
  if (rk === 'moment') {
    const m = (l.k === 'moment' ? l : r) as Extract<TypedValue, { k: 'moment' }>
    const o = l.k === 'moment' ? r : l
    const minus = l.k === 'moment' && op === '-'
    return { k: 'moment', ms: m.ms + (minus ? -asDurationMs(o) : asDurationMs(o)), dayOnly: false }
  }
  if (rk === 'duration') {
    if (l.k === 'moment' && r.k === 'moment') return { k: 'duration', ms: l.ms - r.ms, unit }
    const lm = asDurationMs(l)
    const rm = asDurationMs(r)
    return { k: 'duration', ms: op === '-' ? lm - rm : lm + rm, unit }
  }
  if (rk === 'num') {
    const ln = (l as Extract<TypedValue, { k: 'num' }>).v
    const rn = (r as Extract<TypedValue, { k: 'num' }>).v
    if (op === '*') return { k: 'num', v: ln * rn }
    if (op === '/') {
      if (rn === 0) throw new Error('value expression: division by zero')
      return { k: 'num', v: ln / rn }
    }
    return { k: 'num', v: op === '+' ? ln + rn : ln - rn }
  }
  const ls = (l as Extract<TypedValue, { k: 'str' }>).v
  const rs = (r as Extract<TypedValue, { k: 'str' }>).v
  return { k: 'str', v: ls + rs }
}

export interface ValueExprDeps {
  /** `now` 来源与偏移的基准（写时＝执行开始定格；读时＝读取那一刻） */
  nowMs: number
  /** 读一个源属性的原始值（缺席 ⇒ undefined；调用方决定是快照还是读路径归一后的值） */
  readProp: (propId: string) => unknown
  /** 源属性的类型（按定义判——与 `sourceKindOf` 同一份口径） */
  kindOfProp: (propId: string) => string | undefined
}

/** 值表达式求值：返回 `null` ＝ 某个源头没值（缺席跳过，不写空）；类型不合抛错由调用方处置 */
export function evaluateValueExpr(e: ValueExpr, deps: ValueExprDeps): TypedValue | null {
  if ('from' in e) {
    if (e.from === 'now') return { k: 'moment', ms: deps.nowMs, dayOnly: false }
    if (e.from === 'lit') {
      const v = e.value
      if (v === null) return null
      if (typeof v === 'number') return { k: 'num', v }
      if (typeof v === 'boolean') return { k: 'bool', v }
      return { k: 'str', v }
    }
    const raw = deps.readProp(e.prop)
    if (raw === undefined || raw === null) return null
    // 多值源头没有标量读法：当缺席跳过（不拿 String(数组) 拼垃圾值），编辑面也不会把它列进来
    if (Array.isArray(raw)) return null
    const srcKind = deps.kindOfProp(e.prop)
    if (srcKind === 'date' && typeof raw === 'string') {
      const t = timeValueOf(raw)
      if (t) return { k: 'moment', ms: t.at, dayOnly: t.dayOnly }
      return { k: 'str', v: raw }
    }
    if (srcKind === 'select' || srcKind === 'ref' || srcKind === 'asset') return { k: 'id', v: String(raw) }
    if (typeof raw === 'number') return { k: 'num', v: raw }
    if (typeof raw === 'boolean') return { k: 'bool', v: raw }
    return { k: 'str', v: String(raw) }
  }
  const l = evaluateValueExpr(e.left, deps)
  if (!l) return null
  const r = evaluateValueExpr(e.right, deps)
  if (!r) return null
  return applyArith(e.op, e.unit, l, r)
}

/** 本地日期＋时刻串（`YYYY-MM-DDTHH:mm`）：datetime 格式的值形状，编辑器写回的同一形状 */
export function localDateTimeOf(ms: number): string {
  const d = new Date(ms)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${dateOfMs(ms)}T${p(d.getHours())}:${p(d.getMinutes())}`
}

/**
 * 求值结果按目标折算：时刻按目标格式折算（只有日期的时刻对方是 datetime 时仍写日期串——
 * 不把「只有一天」编造成午夜，读侧按值形状仍认得它是全天）；时长写进数字属性时按运算
 * 的 unit 输出（工期天数）；其余原样交给值闸。
 */
export function foldTypedValue(tv: TypedValue, target: { kind?: string; format?: string }): unknown {
  if (tv.k === 'moment') {
    if (tv.dayOnly) return dateOfMs(tv.ms)
    if (target.kind === 'date') return target.format === 'datetime' ? localDateTimeOf(tv.ms) : dateOfMs(tv.ms)
    return tv.ms
  }
  if (tv.k === 'duration') {
    if (target.kind === 'number') return tv.ms / VALUE_UNIT_MS[tv.unit ?? 'minute']
    return tv.ms
  }
  return tv.v
}
