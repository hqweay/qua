/**
 * **真并发的输家落成格**（纯函数，零 I/O）。
 *
 * ## 一句话
 *
 * 合并算出「这一格有两版」（`merge.ts` 的 `conflicts`），本文件把**输的那一版**变成
 * 一个普通格：`b:<id>#conflict:<tag>`，值 `{cellKey, value, hlc, carrier}`。
 *
 * ## 为什么输家必须成为「格」，而不是本机队列
 *
 * 输家只留在赢的那台之外的设备上（或只留在内存里），意味着**赢的那台永远不知道**，
 * 而它一坏，那份被覆盖的正文就真丢了。落成格之后它随普通格同步 ⇒ 所有设备都看得见
 * 「这一格有两版」，快照也带着它 ⇒ 即使输家所在的日志包被截断，输家的**值**还在。
 *
 * ## 为什么每条冲突单独一个格地址（而不是整块一个数组格）
 *
 * 冲突是**可独立解决**的（保留这一版／保留那一版）。若整块只有一个 `_conflicts` 格，
 * 解决其中一条会把整组一起写掉。拆成元素格之后，每条有自己的地址、自己的版本，
 * 与 `_tags` 拆元素格同一条判据（`cells.ts` 顶部）。
 *
 * ## 版本为什么来自「输家」，而不是「写下这条冲突的设备」
 *
 * 两台设备都会各自算出同一条冲突（同一组候选 ⇒ 同一个赢家、同一个输家）。若冲突格的
 * 版本取自各自的本地时钟，两台写出的就是**两个不同的版本** ⇒ 一交换又判成并发 ⇒
 * 造出「冲突的冲突」，无限增长。
 *
 * 所以冲突格的版本**派生自输家的 carrier**（`{hlc, seq}`）：两台算出的是**同一个格**
 * （同键、同值、同版本），合并时按「同一个元素」去重，永远不会互报。
 * 代价：它违反了「格的 `seq` 等于所在包的 `seq`」这条因果证据——对冲突格是**有意**的：
 * 它说的是「这条冲突源自哪个包」，不是「我在哪个包写下它」。
 *
 * ## 解决 ＝ 显式删格
 *
 * 用户解决冲突时删掉对应的格（值发 `undefined`，与标量属性删除同一条路）。删除是
 * 一次**真正的本地写入**，用本地版本——它不是派生事实，是一次决定。
 *
 * 零 DOM、零持久化、零 store：能直接单测。
 */
import { CONFLICTS_PROP } from '../model/model.ts'
import { derivedId } from '../model/ids.ts'
import { compareHlc, type CellValue, type CellVersion, type Hlc } from './cells.ts'

/** 输家所在的包：`dev` ＋ 包序号（与 `merge.ts` 的 `carrierOf` 同一坐标） */
export interface ConflictCarrier {
  dev: string
  seq: number
}

/**
 * 一条冲突：**输家那一份**的值与出处。
 *
 * 赢家不在这里——它已经作为块的真实值生效了。用户看到「这一格有两版」，
 * 比较的就是块现值（赢家）与本条（输家）。
 */
export interface ConflictEntry {
  /** 冲突的格地址（`b:<id>#content` 这类）——「哪一格有两版」 */
  cellKey: string
  /** 输家那一份的值（原样保存，可恢复） */
  value: unknown
  /** 输家那一份的版本 */
  hlc: Hlc
  /** 输家所在的包 */
  carrier: ConflictCarrier
}

/** 格地址里 `#` 之后的前缀 */
const CELL_MARKER = '#conflict:'

/**
 * 一条冲突在格地址里的**短标签**。
 *
 * 必须同时含 `cellKey` 与 carrier：同一个包（同一个 carrier）可能同时输掉这一块的两格
 * （正文与某个属性），只用 carrier 做标签会让两条冲突撞同一个地址。
 *
 * 复用 `derivedId`（块 id 的确定性哈希）而不是另写一份哈希：这里是「同一输入永远同一输出」
 * 的同一条契约，两份实现迟早漂移。
 */
export function conflictTag(e: Pick<ConflictEntry, 'cellKey' | 'carrier'>): string {
  return derivedId('conflict', `${e.cellKey}\u0000${e.carrier.dev}\u0000${e.carrier.seq}`)
}

/** 一条冲突的格地址 */
export function conflictCellKey(blockId: string, e: Pick<ConflictEntry, 'cellKey' | 'carrier'>): string {
  return `b:${blockId}${CELL_MARKER}${conflictTag(e)}`
}

/** 格地址 → `{id, tag}`；不是冲突格 ⇒ `null`（调用方按标量／元素格处理） */
export function parseConflictKey(key: string): { id: string; tag: string } | null {
  if (!key.startsWith('b:')) return null
  const at = key.indexOf(CELL_MARKER)
  if (at < 0) return null
  const id = key.slice(2, at)
  if (id === '') return null
  const tag = key.slice(at + CELL_MARKER.length)
  if (tag === '') return null
  return { id, tag }
}

/** 这一格地址是不是冲突格 */
export function isConflictKey(key: string): boolean {
  return parseConflictKey(key) !== null
}

/** 冲突格的版本：派生自输家（见文件头「版本为什么来自输家」） */
export function conflictVersionOf(e: ConflictEntry): CellVersion {
  return { hlc: e.hlc, seq: e.carrier.seq }
}

/** 一个输家格 → 一条冲突记录 */
export function entryFrom(cellKey: string, loser: CellValue): ConflictEntry {
  return {
    cellKey,
    value: loser.value,
    hlc: loser.v.hlc,
    carrier: { dev: loser.v.hlc.dev, seq: loser.v.seq },
  }
}

/** 一条冲突记录 → 一个格 */
export function conflictCellOf(blockId: string, e: ConflictEntry): CellValue {
  return { key: conflictCellKey(blockId, e), value: e, v: conflictVersionOf(e) }
}

/**
 * 从一格读出冲突记录；形状不对 ⇒ `null`（跳过而不是炸整轮）。
 *
 * 还要核对**标签是否与内容一致**：地址里的 tag 必须等于由 `cellKey` ＋ carrier 重算出的
 * tag。不一致的格（伪造／串号）一律不认——否则两台设备会对同一条冲突各说各话。
 */
export function entryOfCell(c: CellValue): ConflictEntry | null {
  const parsed = parseConflictKey(c.key)
  if (!parsed) return null
  const raw = c.value
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (typeof o.cellKey !== 'string' || o.cellKey === '') return null
  if (!('value' in o)) return null
  const hlc = o.hlc as Record<string, unknown> | undefined
  if (!hlc || typeof hlc.wall !== 'number' || typeof hlc.counter !== 'number' || typeof hlc.dev !== 'string') return null
  const carrier = o.carrier as Record<string, unknown> | undefined
  if (!carrier || typeof carrier.dev !== 'string' || typeof carrier.seq !== 'number') return null
  const entry: ConflictEntry = {
    cellKey: o.cellKey,
    value: o.value,
    hlc: { wall: hlc.wall, counter: hlc.counter, dev: hlc.dev },
    carrier: { dev: carrier.dev, seq: carrier.seq },
  }
  return conflictTag(entry) === parsed.tag ? entry : null
}

/** 值形状判据（写侧发看点、收端 `validate`、落盘闸三处共用） */
export function isConflictEntries(v: unknown): boolean {
  if (!Array.isArray(v)) return false
  for (const item of v) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return false
    const o = item as Record<string, unknown>
    if (typeof o.cellKey !== 'string' || o.cellKey === '') return false
    if (!('value' in o)) return false
    const hlc = o.hlc as Record<string, unknown> | undefined
    if (!hlc || typeof hlc.wall !== 'number' || typeof hlc.counter !== 'number' || typeof hlc.dev !== 'string') return false
    const carrier = o.carrier as Record<string, unknown> | undefined
    if (!carrier || typeof carrier.dev !== 'string' || typeof carrier.seq !== 'number') return false
  }
  return true
}

/** 两条冲突是不是同一件事（同一格、同一输家值、同一版本） */
export function sameEntry(a: ConflictEntry, b: ConflictEntry): boolean {
  if (a.cellKey !== b.cellKey) return false
  if (a.carrier.dev !== b.carrier.dev || a.carrier.seq !== b.carrier.seq) return false
  if (compareHlc(a.hlc, b.hlc) !== 0) return false
  return sameValue(a.value, b.value)
}

/**
 * 两个格值是不是**同一个值**（结构化比较；正文是 run 序列、属性可能是对象）。
 *
 * 用途是「这一格到底有没有两个版本」：两台设备各自写下同一个值时，合并会看到两个
 * 互不遮蔽的候选，但那不是冲突——用户没有两个不同的东西要选。把它报成冲突会让
 * 每块都长出一堆「A 版 = B 版」的卡片。
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (a === null || b === null || typeof a !== 'object') return false
  return JSON.stringify(a) === JSON.stringify(b)
}

/** 稳定排序：两台设备折回数组时得到同一个顺序（顺序不是语义，但数组是值） */
export function sortEntries(list: readonly ConflictEntry[]): ConflictEntry[] {
  return [...list].sort((a, b) => {
    if (a.cellKey !== b.cellKey) return a.cellKey < b.cellKey ? -1 : 1
    if (a.carrier.dev !== b.carrier.dev) return a.carrier.dev < b.carrier.dev ? -1 : 1
    return a.carrier.seq - b.carrier.seq
  })
}

/** 一块上现有的冲突记录（按稳定序；坏项跳过） */
export function entriesOf(b: { props?: Record<string, unknown> } | undefined): ConflictEntry[] {
  const raw = b?.props?.[CONFLICTS_PROP]
  if (!Array.isArray(raw)) return []
  const out: ConflictEntry[] = []
  for (const item of raw) {
    const e = asEntry(item)
    if (e) out.push(e)
  }
  return sortEntries(out)
}

/** 值 → 冲突记录（不做标签核对；调用方拿它算 tag） */
function asEntry(raw: unknown): ConflictEntry | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (typeof o.cellKey !== 'string' || o.cellKey === '') return null
  if (!('value' in o)) return null
  const hlc = o.hlc as Record<string, unknown> | undefined
  if (!hlc || typeof hlc.wall !== 'number' || typeof hlc.counter !== 'number' || typeof hlc.dev !== 'string') return null
  const carrier = o.carrier as Record<string, unknown> | undefined
  if (!carrier || typeof carrier.dev !== 'string' || typeof carrier.seq !== 'number') return null
  return {
    cellKey: o.cellKey,
    value: o.value,
    hlc: { wall: hlc.wall, counter: hlc.counter, dev: hlc.dev },
    carrier: { dev: carrier.dev, seq: carrier.seq },
  }
}

/**
 * **一块的冲突记录 → 格**（只发变了的，与 `cellsOfBlock` 的完备性同一条）。
 *
 * 在场的冲突：版本派生自输家（见文件头），**不吃调用方给的 `v`**。
 * 被解决的冲突（`base` 有、现在没有）：发 `undefined`，用调用方给的 `v`——
 * 删除是一次本地决定，版本就是这次决定。
 */
export function conflictCellsOfBlock(
  b: { id: string; props?: Record<string, unknown> },
  v: CellVersion,
  base?: { id: string; props?: Record<string, unknown> },
): CellValue[] {
  const after = entriesOf(b)
  const before = entriesOf(base)
  const beforeTags = new Map(before.map((e) => [conflictTag(e), e]))
  const afterTags = new Set(after.map((e) => conflictTag(e)))
  const out: CellValue[] = []
  for (const e of after) {
    const prev = beforeTags.get(conflictTag(e))
    if (prev && sameEntry(prev, e)) continue
    out.push(conflictCellOf(b.id, e))
  }
  for (const e of before) {
    if (afterTags.has(conflictTag(e))) continue
    out.push({ key: conflictCellKey(b.id, e), value: undefined, v })
  }
  return out
}

/**
 * **一批冲突格折回 `_conflicts` 数组**（翻译进模型的唯一出口）。
 *
 * `base` 是本地此刻的记录：增量合并，没被这批格碰到的条目必须留着
 * （否则「另一台只解决了一条」会把你本地其余冲突清空——一类最隐蔽的丢数据）。
 */
export function foldConflictCells(
  base: readonly ConflictEntry[],
  cells: readonly CellValue[],
): ConflictEntry[] {
  const live = new Map<string, ConflictEntry>()
  for (const e of base) live.set(conflictTag(e), e)
  for (const c of cells) {
    const parsed = parseConflictKey(c.key)
    if (!parsed) continue
    if (c.value === undefined) {
      live.delete(parsed.tag)
      continue
    }
    const e = entryOfCell(c)
    if (!e) continue
    live.set(parsed.tag, e)
  }
  return sortEntries([...live.values()])
}
