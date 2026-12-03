/**
 * **同步的最小单位：格**（纯函数，零 I/O）。
 *
 * ## 一句话
 *
 * 库 = `Map<格地址, 值 ＋ 版本>`；同步 = 交换「我改过的格」；合并 = 每格按自己的代数取并集。
 * 格地址是一段字符串，所以它既能当 `Map` 键、也能当表主键、也能当日志里的排序键。
 *
 * ## 为什么是格，不是 op、不是整块
 *
 * `Op` 已经是「某个格现在是什么」的**绝对写入**（见 `kb/types.ts`）——所以格不是新概念，
 * 它只是把 op 里已经隐含的粒度**显式说出来**，好让合并能在它上面做。
 *
 * 判据只有一条：
 *
 * > **两台设备能不能各自都对？能 ⇒ 必须是两个格；不能 ⇒ 一个格。**
 *
 * 这条判据直接推出本文件最重要的一件事：**集合型属性必须拆成元素格**。
 * 块上有「工作」、另一台加「阅读」——两个动作都对，所以它们是两个格；
 * 若把 `_tags` 当成「一整个数组一格」，后写的那次会静默盖掉前一次，标签就丢了。
 *
 * ⚠️ 拆的是**同步的格**，不是模型：`props._tags` 仍是 `string[]`，
 *    读路径（`tagIdsOf` 等）一个字都不用改。数组是「元素格的投影」，不是第二套事实。
 *
 * ## 本文件只管「格怎么表示、怎么从前后态展开」；合并代数在 `merge.ts`
 *
 * 零 DOM、零持久化、零 store：能直接单测。
 */
import { ordBetween, ordsBetween } from '../model/order.ts'

/* ------------------------------------------------------------ 版本 */

/**
 * **混合逻辑时钟**：`(wall, counter, dev)` 字典序比较。
 *
 * 为什么不用墙钟：时钟漂移会让「后写的」输给「先写的」，而 LWW 的判据必须单调。
 * `dev` 只做最终 tie-break——同毫秒同计数时按设备名定序，保证两台设备算出同一个赢家。
 */
export interface Hlc {
  wall: number
  counter: number
  dev: string
}

/** 版本 ＝ 时钟 ＋ 它所在的包序号（`seq` 是因果证据，见 `merge.ts`） */
export interface CellVersion {
  hlc: Hlc
  seq: number
}

/** 一格的值 ＋ 版本 */
export interface CellValue {
  key: string
  value: unknown
  v: CellVersion
}

/** HLC 比较：先墙钟、再计数、最后设备名 */
export function compareHlc(a: Hlc, b: Hlc): number {
  if (a.wall !== b.wall) return a.wall < b.wall ? -1 : 1
  if (a.counter !== b.counter) return a.counter < b.counter ? -1 : 1
  return a.dev < b.dev ? -1 : a.dev > b.dev ? 1 : 0
}

/* ------------------------------------------------------------ 格地址 */

/**
 * 集合型属性 → 格地址里用的短名。
 *
 * 只列**真集合**（有序、可独立增删）的三格。其余属性都是标量格（整值一个格），
 * 包括自定义字段——单值属性的并发本来就只有「谁赢」，拆元素没有意义。
 *
 * ⚠️ `_aliases` 的元素是**名字**（不是块 id），另外两格的元素是**块 id**。
 *    拆格逻辑不看这个区别（都是字符串）；只有地址唯一性的处理不同（见 `merge.ts`）。
 */
export const SET_PROPS: Readonly<Record<string, string>> = {
  _tags: 'tag',
  _lists: 'list',
  _aliases: 'alias',
}

const SHORT_TO_PROP: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(SET_PROPS).map(([prop, short]) => [short, prop]),
)

/** 一格元素格的值：在不在 ＋ 它在这一层里的顺序键 */
export interface ElemValue {
  present: boolean
  ord: string
}

/** 块级标量格的地址（`b:<id>#<field>`） */
export function scalarKey(id: string, field: string): string {
  return `b:${id}#${field}`
}

/** 集合元素格的地址（`b:<id>#<set>:<elem>`） */
export function elemKey(id: string, setName: string, elem: string): string {
  return `b:${id}#${setName}:${elem}`
}

/** 拆回 `{id, setName, elem}`；不是元素格 ⇒ `null`（调用方按标量处理） */
export function parseElemKey(key: string): { id: string; setName: string; elem: string } | null {
  if (!key.startsWith('b:')) return null
  const hash = key.indexOf('#')
  if (hash < 0) return null
  const id = key.slice(2, hash)
  const rest = key.slice(hash + 1)
  const colon = rest.indexOf(':')
  if (colon < 0) return null
  const setName = rest.slice(0, colon)
  if (!(setName in SHORT_TO_PROP)) return null
  return { id, setName, elem: rest.slice(colon + 1) }
}

/** 元素格的集合短名 → 属性名（`tag` → `_tags`）；不是元素格 ⇒ `null` */
export function propOfSetName(setName: string): string | null {
  return SHORT_TO_PROP[setName] ?? null
}

/* ------------------------------------------------------------ 数组 ⇄ 元素格 */

/** 一个字符串数组去重后按原序（模型层已经保证唯一；这里只防脏输入） */
function unique(list: readonly string[]): string[] {
  return [...new Set(list)]
}

/**
 * 给「新出现的元素」生成顺序键，并尽量**复用旧键**。
 *
 * 判据是「相对顺序有没有变」：老元素之间的相对序不变 ⇒ 它们的键全部保留，
 * 新元素只在**它两侧老元素**的键之间取中点。这样「末尾追加一个标签」只脏一个格，
 * 而不是整层重铺（重铺会让 `_tags` 每加一枚就发 N 条格，同步流量与 N 成正比）。
 *
 * 相对序变了（用户拖拽重排）⇒ 整层重新铺键：那是「顺序真的变了」，脏得有道理。
 *
 * `stored` 是本地已存的顺序键（来自上一次同步的基线）：有它就用它，没有就按位置现算。
 * 这一条让「同一批元素在多次 flush 之间」保持键稳定——否则每次 flush 都会重算一遍，
 * 键一变就整层变脏。
 */
function reconcileOrds(
  before: readonly string[],
  after: readonly string[],
  stored?: ReadonlyMap<string, string>,
): Map<string, string> {
  const prev = new Map<string, string>()
  const prevKeys = stored ? null : ordsBetween(null, null, before.length)
  before.forEach((elem, i) => prev.set(elem, stored?.get(elem) ?? prevKeys![i]!))

  const common = after.filter((e) => prev.has(e))
  const commonInBefore = before.filter((e) => after.includes(e))
  const orderKept = common.length === commonInBefore.length && common.every((e, i) => e === commonInBefore[i])
  if (!orderKept) {
    const fresh = ordsBetween(null, null, after.length)
    return new Map(after.map((elem, i) => [elem, fresh[i]!]))
  }

  const out = new Map<string, string>()
  let i = 0
  while (i < after.length) {
    const elem = after[i]!
    const kept = prev.get(elem)
    if (kept !== undefined) {
      out.set(elem, kept)
      i++
      continue
    }
    // 一段连续的新元素：夹在「上一个已有键」与「下一个已有键」之间
    let j = i
    while (j < after.length && !prev.has(after[j]!)) j++
    const lo = i > 0 ? out.get(after[i - 1]!)! : null
    const hi = j < after.length ? prev.get(after[j]!)! : null
    const fresh = j - i === 1 ? [ordBetween(lo, hi)] : ordsBetween(lo, hi, j - i)
    for (let k = i; k < j; k++) out.set(after[k]!, fresh[k - i]!)
    i = j
  }
  return out
}

/**
 * **把一个集合型属性的「前后态」展开成元素格**（只发真的变了的元素）。
 *
 * 为什么吃前后态而不是只看结果：`prop.set(_tags, [a])` 单独看结果说不清
 * 「是删了 b，还是从没写过 b」——前者必须发一条 `absent`，否则另一台设备的 b 永远留着。
 * `diff` 本来就同时握着 before 与 after（`propOps` 的入参），所以这条信息是免费的。
 */
export function expandSetProp(
  id: string,
  prop: string,
  before: readonly string[] | undefined,
  after: readonly string[] | undefined,
  v: CellVersion,
  stored?: ReadonlyMap<string, string>,
): CellValue[] {
  const setName = SET_PROPS[prop]
  if (setName === undefined) return []
  const a = unique(before ?? [])
  const b = unique(after ?? [])
  const beforeOrds = reconcileOrds(a, a, stored)
  const afterOrds = reconcileOrds(a, b, stored)
  const out: CellValue[] = []
  const inAfter = new Set(b)
  for (const elem of b) {
    const ord = afterOrds.get(elem)!
    // 在场且顺序没动 ⇒ 这一格没变，不发（与「未变的不发 op」同一条完备性）
    if (beforeOrds.get(elem) === ord) continue
    out.push({ key: elemKey(id, setName, elem), value: { present: true, ord } satisfies ElemValue, v })
  }
  for (const elem of a) {
    if (inAfter.has(elem)) continue
    // 被摘掉的元素发一条 `absent`，并留住它原来的顺序键（将来重新加上去能回原位）
    out.push({ key: elemKey(id, setName, elem), value: { present: false, ord: beforeOrds.get(elem)! } satisfies ElemValue, v })
  }
  return out
}

/**
 * **把元素格折回数组**（合并后的唯一投影）。
 *
 * 入参的 `cells` 必须是**已经定过胜负的**（每个 key 只剩一个值，见 `merge.ts`）：
 * 这里不做 LWW，只做「在场的按 `(ord, 元素)` 排」——顺序因此与到达顺序无关。
 *
 * `base` 是本地此刻的数组：合并是增量的，没被这批格碰到的元素必须留着，
 * 否则「另一台只改了标签」会把你本地的别名清空（一类最隐蔽的丢数据）。
 *
 * `baseOrds` 由调用方给（它是本地已存的顺序键）；缺省时按 `base` 的数组位置现算。
 */
export function applyElemCells(
  base: readonly string[],
  cells: readonly CellValue[],
  baseOrds?: ReadonlyMap<string, string>,
): string[] {
  const live = new Map<string, ElemValue>()
  const seed = baseOrds ?? new Map(ordsBetween(null, null, base.length).map((k, i) => [base[i]!, k]))
  for (const elem of base) live.set(elem, { present: true, ord: seed.get(elem) ?? elem })
  for (const c of cells) {
    const parsed = parseElemKey(c.key)
    if (!parsed) continue
    live.set(parsed.elem, c.value as ElemValue)
  }
  return [...live.entries()]
    .filter(([, v]) => v.present)
    .sort(([ae, av], [be, bv]) => (av.ord !== bv.ord ? (av.ord < bv.ord ? -1 : 1) : ae < be ? -1 : ae > be ? 1 : 0))
    .map(([elem]) => elem)
}

/**
 * **一格当前值的稳定哈希**：push 用它跳过跨重启也没变的格。
 *
 * 为什么不用 `JSON.stringify` 原文直接比：值里对象键顺序在两轮可能不同（属性来自
 * `Object.entries`，集合来自排序数组），原文相等会把同义值当成变化、白重发。
 * 这里对键排序后再序列化，取 FNV-1a 32 位：足够低碰撞、无需加密、零依赖。
 */
export function cellValueHash(value: unknown): string {
  const canonical = JSON.stringify(sortKeys(value)) ?? 'null'
  let h = 0x811c9dc5
  for (let i = 0; i < canonical.length; i++) {
    h ^= canonical.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys)
  if (v !== null && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      out[k] = sortKeys((v as Record<string, unknown>)[k])
    }
    return out
  }
  return v
}
