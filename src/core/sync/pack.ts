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
import { DELETED_AT_PROP, CONFLICTS_PROP, type Block } from '../model/model.ts'
import { canCarryContent } from '../model/types.ts'
import type { Run } from '../model/runs.ts'
import { walkForest } from '../model/walk.ts'
import {
  RECORD_SET_PROPS,
  SET_PROPS,
  expandRecordSetProp,
  expandScalarArrayProp,
  expandSetProp,
  isScalarValueList,
  scalarKey,
  type CellValue,
  type CellVersion,
} from './cells.ts'
import { conflictCellsOfBlock } from './conflicts.ts'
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
  /**
   * **这一批带上的 purge 墓碑**（排序去重）。
   *
   * `purge` 不是格：它是只增集合，任何后续写入都不能让 id 复活（`merge.ts` 的
   * `mergePurged`）。所以它住在包字段里而不是 `cells` 里——做成格就落进 LWW，
   * 后来的 `present` 会把墓碑盖掉。没有 purge 的包不带这个字段。
   */
  purged?: string[]
  /** 库模型版本（跨版本长存；不兼容时开新 epoch，见协议档） */
  schema: number
  /**
   * 生产它的墙钟毫秒。
   *
   * 为什么它必须进包而不是靠存储的 `Last-Modified`：宽限期是**协议的一部分**
   * （「这个包能不能删」），而 `Last-Modified` 是存储实现的附带信息，
   * 跨 provider 不一致（有的返回写入时间、有的返回复制时间）。
   * 把一个正确性判据挂在实现细节上，换一个 S3 兼容实现就会变。
   */
  at: number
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
function sameJsonValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (a === null || b === null || typeof a !== 'object') return false
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * 一块的**落点格的值**：`parent` ＋ `ord`。
 *
 * 为什么合成一个格而不是两个：移动是**一次意图**——「换个父并给它一个位置」。
 * 拆成两个独立 LWW 格会造出「父是 A、序是 B 的层」这种从未存在过的中间态，
 * 而那正是并发移动最容易丢块的地方。
 */
export interface PlaceValue {
  parent: string | null
  ord: string
}

/**
 * 一块的**正文格的值**：run 序列 ＋ `modified`。
 *
 * 为什么 `modified` 并进正文格而不是单独一格：一次编辑是**一条账**（与 `kb/diff.ts`
 * 的 `block.upsert{content, modified}` 同一条判据）。拆成两格会让「改字」产生两条同步流量，
 * 而且两格的 HLC 可能被不同设备判出不同的赢家，造出「新正文配旧时刻」这种从没发生过的组合。
 *
 * ⚠️ `modified` 是**模型里的值**，不是 `hlc.wall`：前者由编辑边界决定（`commitEdit`），
 *    后者是同步层的时钟。用后者顶替会让「这块什么时候改的」变成「什么时候同步的」。
 */
export interface ContentValue {
  runs: Run[]
  modified: number
}

/** 一块的落点（从树上取：`parent` 由调用方给，`ord` 在块上） */
export interface BlockPlace {
  parent: string | null
  ord?: string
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
  place?: BlockPlace,
  basePlace?: BlockPlace,
): CellValue[] {
  const out: CellValue[] = []
  const id = b.id

  /**
   * **未变的不发**（完备性）：`base` 在就逐格比，缺省才全发。
   * 不这样做的后果是每个包都带全库的正文格——增量退化成全量，而且会让
   * 「两台都没改正文」的两个包在正文格上互判并发（假冲突）。
   *
   * ⚠️ **判据只看内容，不看 `modified`**：任何属性写入都会 `touch` 块（刷新 `modified`），
   *    但那不是一次正文编辑。若拿 `modified` 变化当「正文变脏」，改一个图标就会发出
   *    一条正文格；两台各改一个不同属性时，这两条「正文相同、`modified` 不同」的格
   *    会被判成真并发 ⇒ 每块长出一条「A 版 = B 版」的假冲突卡片（实测）。
   *    `modified` 仍随正文一起走（一次编辑一条账），但它不是「正文变没变」的判据。
   */
  /**
   * **正文格只发「这一格能出现在同步流里」的块**（判据只有一份：`canCarryContent`）。
   * 日记的正文是日期投影、只读类型的正文不是内容——发出去会让收端 patch 一块受保护的
   * 正文，`applyOps` 整批拒收（`content is protected`）。字段定义的正文就是名字，
   * 走整行改名，放行。
   */
  const writableText = canCarryContent(b, { allowPropDefRename: true })
  if (writableText && (!base || !sameJsonValue(base.content, b.content))) {
    out.push({
      key: scalarKey(id, 'content'),
      value: { runs: b.content, modified: b.modified } satisfies ContentValue,
      v,
    })
  }
  if (!base || base.created !== b.created) {
    out.push({ key: scalarKey(id, 'created'), value: b.created, v })
  }

  /**
   * **落点格**（`parent` ＋ `ord`）：`parent` 不在块上（在树上），所以由调用方给。
   * `ord` 缺省时这一格不发——旧夹具没有它，硬造一个会把「没位置」写成「位置是空串」。
   */
  if (place && place.ord !== undefined) {
    const moved = !basePlace || basePlace.parent !== place.parent || basePlace.ord !== place.ord
    if (!base || moved) {
      out.push({
        key: scalarKey(id, 'place'),
        value: { parent: place.parent, ord: place.ord } satisfies PlaceValue,
        v,
      })
    }
  }

  /**
   * **存在格**：`present` ／ `deleted`（软删）。
   * `purged` 不在这里——它是**只增集合**，不是格（见 `merge.ts` 的 `mergePurged`）。
   */
  const deletedAt = typeof b.props?.[DELETED_AT_PROP] === 'number' ? (b.props[DELETED_AT_PROP] as number) : undefined
  const baseDeletedAt =
    typeof base?.props?.[DELETED_AT_PROP] === 'number' ? (base!.props[DELETED_AT_PROP] as number) : undefined
  if (!base || deletedAt !== baseDeletedAt) {
    out.push({
      key: scalarKey(id, 'exist'),
      value: deletedAt === undefined ? { state: 'present' } : { state: 'deleted', at: deletedAt },
      v,
    })
  }

  const props = b.props ?? {}
  const baseProps = base?.props ?? {}
  for (const [name, value] of Object.entries(props)) {
    if (NOT_SYNCED.has(name)) continue
    // 冲突记录不在这里展开：它们按「每条一个格」发（见下段），整袋发会变成一格一个数组
    if (name === CONFLICTS_PROP) continue
    if (SET_PROPS[name] !== undefined) {
      const before = base ? stringListOf(baseProps[name]) : undefined
      const after = stringListOf(value)
      const ords = baseOrds?.get(name)
      out.push(...expandSetProp(id, name, before, after, v, ords))
      continue
    }
    if (RECORD_SET_PROPS[name] !== undefined) {
      const before = base && Array.isArray(baseProps[name]) ? (baseProps[name] as unknown[]) : undefined
      const after = Array.isArray(value) ? (value as unknown[]) : undefined
      out.push(...expandRecordSetProp(id, name, before, after, v, baseOrds?.get(name)))
      continue
    }
    // 自定义多值字段：值是标量数组 ⇒ 元素格（形状判定不查定义表；单值属性仍是标量格）
    if (!name.startsWith('_') && isScalarValueList(value)) {
      const before = base && isScalarValueList(baseProps[name]) ? baseProps[name] : undefined
      out.push(...expandScalarArrayProp(id, name, before, value, v, baseOrds?.get(name)))
      continue
    }
    if (base && sameJsonValue(baseProps[name], value)) continue
    out.push({ key: scalarKey(id, `p:${name}`), value, v })
  }
  // base 里有、现在没有的属性：整格删掉（集合/数组发元素 absent；其余发标量删除格）
  if (base) {
    for (const name of Object.keys(baseProps)) {
      if (NOT_SYNCED.has(name) || name === CONFLICTS_PROP || name in props) continue
      if (SET_PROPS[name] !== undefined) {
        out.push(...expandSetProp(id, name, stringListOf(baseProps[name]), [], v, baseOrds?.get(name)))
        continue
      }
      if (RECORD_SET_PROPS[name] !== undefined) {
        const before = Array.isArray(baseProps[name]) ? (baseProps[name] as unknown[]) : undefined
        out.push(...expandRecordSetProp(id, name, before, [], v, baseOrds?.get(name)))
        continue
      }
      if (!name.startsWith('_') && isScalarValueList(baseProps[name])) {
        out.push(...expandScalarArrayProp(id, name, baseProps[name], [], v, baseOrds?.get(name)))
        continue
      }
      out.push({ key: scalarKey(id, `p:${name}`), value: undefined, v })
    }
  }
  /**
   * **冲突记录拆成元素格**（`b:<id>#conflict:<tag>`）：每条可独立解决，所以每条一个格。
   * 版本派生自输家、不吃这里的 `v` —— 两台设备对同一条冲突写出的必须是同一个格
   * （否则一交换又判成并发，见 `conflicts.ts` 的文件头）。
   */
  out.push(...conflictCellsOfBlock(b, v, base))
  return out
}

/** 字符串数组读法：坏项过滤掉（不把非字符串送进元素格） */
function stringListOf(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []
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
  if (typeof p.at !== 'number') return false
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
