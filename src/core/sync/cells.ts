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
 * **有序字符串集合属性** → 格地址里用的短名（`_tags`／`_lists`／`_aliases` 与系统 id 清单）。
 *
 * 判据是「两台设备能不能各自都对」：能（各加一个不同的值）⇒ 一个元素一个格。
 * 单值属性仍是标量格（整值一个格）；自定义多值字段走 `PROP_ELEM_SET` 的动态地址。
 *
 * ⚠️ `_aliases` 的元素是**名字**（不是块 id），其余是**块 id**。拆格逻辑不看这个区别；
 *    只有地址唯一性的处理不同（见 `merge.ts`）。
 */
export const SET_PROPS: Readonly<Record<string, string>> = {
  _tags: 'tag',
  _lists: 'list',
  _aliases: 'alias',
  _fieldDefs: 'fieldDef',
  _ownProps: 'ownProp',
  _childProps: 'childProp',
  _fieldHidden: 'fieldHidden',
  _refTags: 'refTag',
  _belongsTo: 'belongsTo',
}

/**
 * **记录数组**（元素是带身份与负载的对象）：地址按元素 id 拆格，负载随格走。
 *
 * `_defaultDisplayProps` 不在这里：它的空数组（只显示标题）与缺席（缺省显示）
 * 是两件事，元素格无法表达「在场但为空」，所以仍是整值标量格。
 */
export const RECORD_SET_PROPS: Readonly<Record<string, string>> = {
  _choices: 'choice',
  _calloutTypes: 'calloutType',
  _mounts: 'mount',
  _views: 'view',
  _annotates: 'annotate',
}

const SHORT_TO_PROP: Readonly<Record<string, string>> = Object.fromEntries(
  [
    ...Object.entries(SET_PROPS),
    ...Object.entries(RECORD_SET_PROPS),
  ].map(([prop, short]) => [short, prop]),
)

/** 一格元素格的值：在不在 ＋ 它在这一层里的顺序键；记录／标量元素带负载 `item` */
export interface ElemValue {
  present: boolean
  ord: string
  item?: unknown
}

/** 动态多值属性的集合短名（`b:<id>#m:<propId>:<elem>`） */
export const PROP_ELEM_SET = 'm'

/** 块级标量格的地址（`b:<id>#<field>`） */
export function scalarKey(id: string, field: string): string {
  return `b:${id}#${field}`
}

/** 集合元素格的地址（`b:<id>#<set>:<elem>`） */
export function elemKey(id: string, setName: string, elem: string): string {
  return `b:${id}#${setName}:${elem}`
}

/**
 * **自定义多值属性**的元素格地址（`b:<id>#m:<propId>:<elem>`）。
 *
 * propId 与 elem 都按 URI 编码：elem 是值的**类型化 JSON 键**（字符串带引号、数字裸写），
 * 于是 `1` 与 `'1'` 是两个格；编码保证地址能按第一个冒号拆回。
 */
export function propElemKey(id: string, prop: string, elem: string): string {
  return `b:${id}#${PROP_ELEM_SET}:${encodeURIComponent(prop)}:${encodeURIComponent(elem)}`
}

/** 标量值的元素身份：类型化 JSON（`'a'` → `"a"`，`1` → `1`），保证字符串与数字不撞车 */
export function scalarElemId(value: unknown): string {
  return JSON.stringify(value) ?? String(value)
}

/** 一个数组是不是「标量多值」（自定义多值属性的值形状） */
export function isScalarValueList(v: unknown): v is (string | number)[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string' || typeof x === 'number')
}

/** 记录数组里一条记录的元素身份（`_annotates` 是二元组，其余是稳定 `id`） */
export function recordElemId(prop: string, item: unknown): string {
  if (prop === '_annotates' && item !== null && typeof item === 'object') {
    const p = item as { block?: unknown; anno?: unknown }
    if (typeof p.block === 'string' && p.block !== '' && typeof p.anno === 'string' && p.anno !== '') {
      return `${p.block}\u0001${p.anno}`
    }
  }
  if (item !== null && typeof item === 'object') {
    const id = (item as { id?: unknown }).id
    if (typeof id === 'string' && id !== '') return id
  }
  return JSON.stringify(item) ?? String(item)
}

/** 拆回 `{id, setName, elem}`；动态多值带 `prop`。不是元素格 ⇒ `null`（调用方按标量处理） */
export function parseElemKey(key: string): { id: string; setName: string; elem: string; prop?: string } | null {
  if (!key.startsWith('b:')) return null
  const hash = key.indexOf('#')
  if (hash < 0) return null
  const id = key.slice(2, hash)
  const rest = key.slice(hash + 1)
  if (rest.startsWith(`${PROP_ELEM_SET}:`)) {
    const body = rest.slice(PROP_ELEM_SET.length + 1)
    const colon = body.indexOf(':')
    if (colon <= 0 || colon === body.length - 1) return null
    const prop = decodeURIComponent(body.slice(0, colon))
    const elem = decodeURIComponent(body.slice(colon + 1))
    if (prop === '' || elem === '') return null
    return { id, setName: PROP_ELEM_SET, elem, prop }
  }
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
 * **一个有序多值属性的「前后态」→ 元素格**（按元素身份去重，只发真的变了的元素）。
 *
 * 为什么吃前后态而不是只看结果：`prop.set(_tags, [a])` 单独看结果说不清
 * 「是删了 b，还是从没写过 b」——前者必须发一条 `absent`，否则另一台设备的 b 永远留着。
 * `diff` 本来就同时握着 before 与 after（`propOps` 的入参），所以这条信息是免费的。
 *
 * `payloadOf` 缺省 ⇒ 标量元素（id 就是值，格值只存 `present+ord`）；
 * 记录数组与自定义多值传 `payloadOf`，值随格走（`item`）。
 */
export function expandElemList<T>(
  keyFor: (elem: string) => string,
  identityOf: (item: T) => string,
  payloadOf: ((item: T) => unknown) | undefined,
  before: readonly T[] | undefined,
  after: readonly T[] | undefined,
  v: CellVersion,
  stored?: ReadonlyMap<string, string>,
): CellValue[] {
  const pick = (list: readonly T[] | undefined): { ids: string[]; byId: Map<string, T> } => {
    const ids: string[] = []
    const byId = new Map<string, T>()
    for (const item of list ?? []) {
      const eid = identityOf(item)
      if (byId.has(eid)) continue
      ids.push(eid)
      byId.set(eid, item)
    }
    return { ids, byId }
  }
  const A = pick(before)
  const B = pick(after)
  const beforeOrds = reconcileOrds(A.ids, A.ids, stored)
  const afterOrds = reconcileOrds(A.ids, B.ids, stored)
  const out: CellValue[] = []
  for (const eid of B.ids) {
    const item = B.byId.get(eid)!
    const ord = afterOrds.get(eid)!
    const prev = A.byId.get(eid)
    // 在场、顺序没动、负载也没变 ⇒ 这一格没变，不发（与「未变的不发 op」同一条完备性）
    if (prev !== undefined && beforeOrds.get(eid) === ord && (prev === item || JSON.stringify(prev) === JSON.stringify(item))) continue
    const payload = payloadOf ? payloadOf(item) : undefined
    const value: ElemValue = payload === undefined ? { present: true, ord } : { present: true, ord, item: payload }
    out.push({ key: keyFor(eid), value, v })
  }
  for (const eid of A.ids) {
    if (B.byId.has(eid)) continue
    // 被摘掉的元素发一条 `absent`，并留住它原来的顺序键（将来重新加上去能回原位）
    out.push({ key: keyFor(eid), value: { present: false, ord: beforeOrds.get(eid)! } satisfies ElemValue, v })
  }
  return out
}

/**
 * **把一个集合型属性的「前后态」展开成元素格**（字符串元素；`_tags`／`_lists`／`_aliases` 与系统 id 清单）。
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
  const uniq = (list: readonly string[] | undefined): string[] => unique(list ?? [])
  return expandElemList(
    (elem) => elemKey(id, setName, elem),
    (elem) => elem,
    undefined,
    uniq(before),
    uniq(after),
    v,
    stored,
  )
}

/** 记录数组的「前后态」→ 元素格（负载是整条记录） */
export function expandRecordSetProp(
  id: string,
  prop: string,
  before: readonly unknown[] | undefined,
  after: readonly unknown[] | undefined,
  v: CellVersion,
  stored?: ReadonlyMap<string, string>,
): CellValue[] {
  const setName = RECORD_SET_PROPS[prop]
  if (setName === undefined) return []
  return expandElemList(
    (elem) => elemKey(id, setName, elem),
    (item) => recordElemId(prop, item),
    (item) => item,
    before,
    after,
    v,
    stored,
  )
}

/** 自定义标量多值属性的「前后态」→ 元素格（`m:<prop>:<elem>`，负载保留字符串/数字原值） */
export function expandScalarArrayProp(
  id: string,
  prop: string,
  before: readonly (string | number)[] | undefined,
  after: readonly (string | number)[] | undefined,
  v: CellVersion,
  stored?: ReadonlyMap<string, string>,
): CellValue[] {
  return expandElemList(
    (elem) => propElemKey(id, prop, elem),
    (item) => scalarElemId(item),
    (item) => item,
    before,
    after,
    v,
    stored,
  )
}

/**
 * **通用元素格折回列表**（合并后的唯一投影）。
 *
 * 入参的 `cells` 必须是**已经定过胜负的**（每个 key 只剩一个值，见 `merge.ts`）：
 * 这里不做 LWW，只做「在场的按 `(ord, 身份)` 排」——顺序因此与到达顺序无关。
 *
 * `base` 是本地此刻的数组：合并是增量的，没被这批格碰到的元素必须留着，
 * 否则「另一台只改了标签」会把你本地的别名清空（一类最隐蔽的丢数据）。
 */
export interface ElemEntry {
  elem: string
  value: unknown
}

/** 元素格折回列表的**通用入口**：块格与库编排格共用同一份排序/删除代数 */
export function applyElemEntries<T>(
  base: readonly T[],
  entries: readonly ElemEntry[],
  identityOf: (item: T) => string,
  itemOf: (value: ElemValue, elem: string) => T | undefined,
  baseOrds?: ReadonlyMap<string, string>,
): T[] {
  const live = new Map<string, { present: boolean; ord: string; item?: T }>()
  const seed = baseOrds ?? new Map(ordsBetween(null, null, base.length).map((k, i) => [identityOf(base[i]!), k]))
  for (const item of base) {
    const eid = identityOf(item)
    if (live.has(eid)) continue
    live.set(eid, { present: true, ord: seed.get(eid) ?? eid, item })
  }
  for (const { elem, value: raw } of entries) {
    if (raw === undefined || raw === null) {
      live.set(elem, { present: false, ord: live.get(elem)?.ord ?? elem })
      continue
    }
    if (typeof raw !== 'object') continue
    const ev = raw as ElemValue
    const prev = live.get(elem)
    const ord = typeof ev.ord === 'string' && ev.ord !== '' ? ev.ord : (prev?.ord ?? elem)
    if (ev.present) {
      const item = itemOf(ev, elem)
      if (item === undefined) continue
      live.set(elem, { present: true, ord, item })
    } else {
      live.set(elem, { present: false, ord })
    }
  }
  return [...live.entries()]
    .filter(([, v]) => v.present)
    .sort(([ae, av], [be, bv]) => (av.ord !== bv.ord ? (av.ord < bv.ord ? -1 : 1) : ae < be ? -1 : ae > be ? 1 : 0))
    .map(([, v]) => v.item!)
}

export function applyElemList<T>(
  base: readonly T[],
  cells: readonly CellValue[],
  identityOf: (item: T) => string,
  itemOf: (value: ElemValue, elem: string) => T | undefined,
  baseOrds?: ReadonlyMap<string, string>,
): T[] {
  const entries: ElemEntry[] = []
  for (const c of cells) {
    const parsed = parseElemKey(c.key)
    if (parsed) entries.push({ elem: parsed.elem, value: c.value })
  }
  return applyElemEntries(base, entries, identityOf, itemOf, baseOrds)
}

/** **字符串元素折回数组**（`_tags`／`_lists`／`_aliases` 与系统 id 清单） */
export function applyElemCells(
  base: readonly string[],
  cells: readonly CellValue[],
  baseOrds?: ReadonlyMap<string, string>,
): string[] {
  return applyElemList<string>(base, cells, (s) => s, (_v, elem) => elem, baseOrds)
}

/** 自定义标量多值折回（元素负载 `item` 保留原类型） */
export function applyScalarArrayCells(
  base: readonly (string | number)[],
  cells: readonly CellValue[],
  baseOrds?: ReadonlyMap<string, string>,
): (string | number)[] {
  return applyElemList<string | number>(
    base,
    cells,
    (item) => scalarElemId(item),
    (ev, elem) => {
      if (ev.item !== undefined) return ev.item as string | number
      try {
        const decoded = JSON.parse(elem) as unknown
        return typeof decoded === 'string' || typeof decoded === 'number' ? decoded : undefined
      } catch {
        return undefined
      }
    },
    baseOrds,
  )
}

/** 记录数组折回（元素负载 `item` 是整条记录） */
export function applyRecordElemCells(
  prop: string,
  base: readonly unknown[],
  cells: readonly CellValue[],
  baseOrds?: ReadonlyMap<string, string>,
): unknown[] {
  return applyElemList<unknown>(
    base,
    cells,
    (item) => recordElemId(prop, item),
    (ev) => (ev.item !== undefined ? ev.item : undefined),
    baseOrds,
  )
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
