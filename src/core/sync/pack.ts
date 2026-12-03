/**
 * **同步的传输单位：包**（纯函数，零 I/O）。
 *
 * ## 一句话
 *
 * 包 = `{ dev, seq, cur, cells }`：某个设备在「已看到 `cur` 这些水位」的前提下写出的一批格。
 * 它既是增量（只装脏格），也是快照（`cells` 装全格集合、`cur` 是切面）——**一种格式**。
 *
 * ## 为什么包必须带 `cur`（游标向量）
 *
 * 因果判定要回答「写这一格的人，当时看到过那一格吗」（见 `merge.ts`）。
 * 答案只能来自包的元数据，因为格自己只有 `(dev, seq)` 坐标。
 *
 * 代价是每包一个向量，而不是每格一个：包里所有格共享同一个「我开始写时看到哪」。
 * 它精确的前提是一条纪律——**收到远端包 ⇒ 先 flush 本地包**（否则本地包里会混进
 * 「一半在收之前、一半在收之后」的格，同一个 `cur` 就不再是它们共同的因果上下文）。
 *
 * ## 为什么快照和增量是同一种格式
 *
 * 「快照」只是「`cells` 是全量、`cur` 是切面」的包。这样：
 *   · 一套编解码、一套加密、一套合并、一套测试；
 *   · 「基线」不是类型，而是「被用作截断根」这个**属性**；
 *   · 新设备冷启动 ＝ 读一个包（而不是一条特殊路径）。
 *
 * ## schema 前向兼容
 *
 * 未知字段／未知格一律**保留不丢**：旧客户端读到新格只跳过、不删。
 * 否则一次版本交错就是一次静默数据删除。
 *
 * 零 DOM、零持久化、零 store：能直接单测。
 */
import { prop, type Block } from '../model/model.ts'
import { walkForest } from '../model/walk.ts'
import {
  SET_PROPS,
  expandSetProp,
  scalarKey,
  type CellValue,
  type CellVersion,
} from './cells.ts'
import type { PackCtx } from './merge.ts'

/** 对象格式版本（改 `cells` 的编码方式时加一；与库的 schema 版本是两件事） */
export const PACK_FORMAT = 1

/**
 * 一格**不进**同步的键：删除标记是 `exist` 格在内存里的表示，不单独同步。
 * （与 `kb/diff.ts` 的 `isPropCell` 同一条判据；两处必须一致，否则「同步的格」与
 * 「本地日志的格」会分叉成两套地址。）
 */
const NOT_SYNCED = new Set(['_deletedAt'])

/** 一个包 */
export interface Pack {
  /** 对象格式版本 */
  f: number
  /** 生产它的设备 */
  dev: string
  /** 该设备上的包序号（单调；也是「名字里的序号」） */
  seq: number
  /** 生产它时已应用到的各设备水位 —— 因果证据 */
  cur: PackCtx
  /** 这一批格 */
  cells: CellValue[]
  /** 库模型版本（跨版本长存；不兼容时开新 epoch，见协议档） */
  schema: number
}

/** 一个块的**标量格**：正文／位置／存在／出生时刻，加所有非集合属性 */
export interface ScalarSnapshot {
  content?: CellValue
  created?: CellValue
  place?: CellValue
  exist?: CellValue
  /** 非集合属性：属性名 → 格 */
  props: Map<string, CellValue>
}

/** 值的结构化相等（正文是 run 序列，属性可能是对象／数组） */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (a === null || b === null || typeof a !== 'object') return false
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * **从一块的当前状态展开它的全部格**。
 *
 * `base` 是「上一次同步时这一块长什么样」：集合属性要靠前后态才能分清
 * 「删了某元素」与「从没写过它」（见 `cells.ts` 的 `expandSetProp`）。
 * 首次同步（`base` 缺省）按「全是新增」处理。
 *
 * 顺序键由 `expandSetProp` 从数组位置派生；`base` 里已存的顺序键优先（保持稳定）。
 */
export function cellsOfBlock(
  b: Block,
  v: CellVersion,
  base?: Block,
  baseOrds?: ReadonlyMap<string, ReadonlyMap<string, string>>,
): CellValue[] {
  const out: CellValue[] = []
  const id = b.id

  /**
   * **未变的不发**（完备性）：`base` 在就逐格比，缺省才全发。
   * 不这样做的后果是每个包都带全库的正文格——增量退化成全量，而且会让
   * 「两台都没改正文」的两个包在正文格上互判并发（假冲突）。
   */
  if (!base || !sameJson(base.content, b.content)) {
    out.push({ key: scalarKey(id, 'content'), value: b.content, v })
  }
  if (!base || base.created !== b.created) {
    out.push({ key: scalarKey(id, 'created'), value: b.created, v })
  }

  const props = b.props ?? {}
  const baseProps = base?.props ?? {}
  for (const [name, value] of Object.entries(props)) {
    if (NOT_SYNCED.has(name)) continue
    const setName = SET_PROPS[name]
    if (setName !== undefined) {
      const before = base ? prop<string[]>(base, name) : undefined
      const after = Array.isArray(value) ? (value as string[]) : []
      const ords = baseOrds?.get(name)
      out.push(...expandSetProp(id, name, before, after, v, ords))
      continue
    }
    if (base && sameJson(baseProps[name], value)) continue
    out.push({ key: scalarKey(id, `p:${name}`), value, v })
  }
  // base 里有、现在没有的属性：整格删掉
  if (base) {
    for (const name of Object.keys(baseProps)) {
      if (NOT_SYNCED.has(name) || name in props) continue
      if (SET_PROPS[name] !== undefined) continue // 集合属性走下面那段
      out.push({ key: scalarKey(id, `p:${name}`), value: undefined, v })
    }
  }
  // base 里有、现在没有的集合属性：元素要发 absent（否则远端永远留着）
  if (base) {
    for (const name of Object.keys(SET_PROPS)) {
      if (name in props) continue
      const before = prop<string[]>(base, name)
      if (!before || before.length === 0) continue
      out.push(...expandSetProp(id, name, before, [], v, baseOrds?.get(name)))
    }
  }
  return out
}

/**
 * **从一片森林展开全部格**（首次同步／快照用）。
 *
 * `prev` 是上一次同步的同一片森林：给了就只发变了的格（增量），
 * 不给就发全量（快照）。
 */
export function cellsOfForest(
  forest: readonly Block[],
  v: CellVersion,
  prev?: ReadonlyMap<string, Block>,
): CellValue[] {
  const out: CellValue[] = []
  const seen = new Set<string>()
  walkForest(
    forest,
    (b) => {
      seen.add(b.id)
      out.push(...cellsOfBlock(b, v, prev?.get(b.id)))
    },
    { includeDeleted: true },
  )
  // 上一版有、现在整块没了的（purge）：由 `purged` 集合表达，不在这里发格
  return out
}

/** 把一批格按块分组（应用侧要逐块折回属性数组） */
export function groupByBlock(cells: readonly CellValue[]): Map<string, CellValue[]> {
  const out = new Map<string, CellValue[]>()
  for (const c of cells) {
    const id = blockIdOf(c.key)
    if (id === null) continue
    const list = out.get(id)
    if (list) list.push(c)
    else out.set(id, [c])
  }
  return out
}

/** 格地址 → 块 id（`b:<id>#…`）；不是块格 ⇒ `null` */
export function blockIdOf(key: string): string | null {
  if (!key.startsWith('b:')) return null
  const hash = key.indexOf('#')
  if (hash < 0) return null
  return key.slice(2, hash)
}

/**
 * 一个包的「去重键」：同一设备同序号就是同一个包。
 * 幂等的基础——重传同名同内容不会产生第二份。
 */
export function packId(p: Pick<Pack, 'dev' | 'seq'>): string {
  return `${p.dev}:${p.seq}`
}

/**
 * **包的合法性**（收端第一道闸）。
 *
 * 只判「形状能不能解释」，不判「值对不对」——值的判据仍归 `core/system-props.ts`，
 * 一条坏值该在**应用那一刻**被现有 `validate` 拦下，而不是在这里重写一份。
 */
export function isPack(v: unknown): v is Pack {
  if (v === null || typeof v !== 'object') return false
  const p = v as Record<string, unknown>
  if (typeof p.f !== 'number' || typeof p.dev !== 'string' || p.dev === '') return false
  if (typeof p.seq !== 'number' || !Number.isInteger(p.seq) || p.seq < 1) return false
  if (typeof p.schema !== 'number') return false
  if (p.cur === null || typeof p.cur !== 'object' || Array.isArray(p.cur)) return false
  for (const [k, n] of Object.entries(p.cur as Record<string, unknown>)) {
    if (typeof k !== 'string' || typeof n !== 'number') return false
  }
  if (!Array.isArray(p.cells)) return false
  for (const c of p.cells) {
    if (c === null || typeof c !== 'object') return false
    const cell = c as Record<string, unknown>
    if (typeof cell.key !== 'string' || cell.key === '') return false
    if (cell.v === null || typeof cell.v !== 'object') return false
    const ver = cell.v as Record<string, unknown>
    const hlc = ver.hlc as Record<string, unknown> | undefined
    if (!hlc || typeof hlc.wall !== 'number' || typeof hlc.counter !== 'number' || typeof hlc.dev !== 'string') return false
    if (typeof ver.seq !== 'number') return false
  }
  return true
}

/**
 * **合并两个游标向量**：取每设备的最大水位。
 *
 * 用在「我收到了别人的包 ⇒ 我的下一个包的 `cur` 至少包含他包的 `cur` 与他自己」。
 * 单调是因果判定成立的前提：水位回退会让「已经看到过」变回「没看到」，
 * 从而把顺序编辑误报成冲突。
 */
export function mergeCtx(a: PackCtx, b: PackCtx): PackCtx {
  const out: Record<string, number> = { ...a }
  for (const [dev, seq] of Object.entries(b)) {
    if ((out[dev] ?? 0) < seq) out[dev] = seq
  }
  return out
}

/** 收到一个包之后的新游标：并入它的 `cur`，并记下「我看到了它」 */
export function advanceCtx(local: PackCtx, pack: Pick<Pack, 'dev' | 'seq' | 'cur'>): PackCtx {
  return mergeCtx(mergeCtx(local, pack.cur), { [pack.dev]: pack.seq })
}
