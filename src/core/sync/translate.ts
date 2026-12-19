/**
 * **格 → op 的翻译**：远端包要落到现有写路径上，而不是另开一条写路。
 *
 * ## 一句话
 *
 * 合并算出「每个格现在是什么」（`merge.ts`），本文件把它翻成 `Op[]`，
 * 交给现有的 `applyOps`——于是收端校验、行写入、派生索引失效**一行都不用重写**。
 *
 * ## 为什么必须翻译而不是直接改模型
 *
 * 直改模型要重新实现：`validate` 的六条判据、`db-rows` 的行编码、派生索引的修补、
 * 撤销栈的捕获。那是一条**第二写路径**，两边迟早分叉，而分叉的表现是静默丢数据。
 * 翻译成 op 之后，远端写入走的是和本地打字完全相同的下游。
 *
 * ## 顺序：genesis 必须先于它的格
 *
 * `applyOps` 的 ③ 段按 id 找块，找不到就**静默跳过**（`if (!block) return`）。
 * 所以新块必须先有一条带 `parent` 的 `block.upsert`（genesis），否则它的正文与属性
 * 会被无声丢掉——这是本文件唯一必须显式排序的地方。
 *
 * 零 DOM、零持久化、零 store：能直接单测。
 */
import type { Block } from '../model/model.ts'
import type { Op, BlockPatch } from '../kb/types.ts'
import { CONFLICTS_PROP } from '../model/model.ts'
import { canCarryContent } from '../model/types.ts'
import {
  PROP_ELEM_SET,
  RECORD_SET_PROPS,
  applyElemCells,
  applyRecordElemCells,
  parseElemKey,
  propOfSetName,
  scalarElemId,
  scalarKey,
  type CellValue,
  type ElemValue,
} from './cells.ts'
import { ordsBetween } from '../model/order.ts'
import { entriesOf, foldConflictCells, parseConflictKey } from './conflicts.ts'
import type { ContentValue, PlaceValue } from './pack.ts'
import { blockIdOf } from './pack.ts'

/** 一块在本地此刻的状态（翻译要它来算「集合属性的新数组」与「新块还是旧块」） */
export interface LocalBlock {
  block: Block | undefined
  parent: string | null
}

/** 翻译的产出：一批可直接交给 `applyOps` 的 op */
export interface Translated {
  ops: Op[]
  /**
   * 集合/多值属性折回后的新值（调用方据此更新本地模型／落库）。
   * 键是 `块 id`，值是 `属性名 → 新值`。
   */
  setProps: Map<string, Map<string, unknown>>
}

/**
 * **把一个包的格翻成 op**。
 *
 * `at` 用**格里的时刻**（`hlc.wall`），不是 `Date.now()`：远端格说的是一件
 * 在过去发生的事，用当下时刻会让「这块什么时候改的」变成「我什么时候收到的」。
 *
 * ⚠️ **`lookup` 必须看得见被软删的块**（`ForestLookup` 的同一条判据）：
 *    软删块仍在树上原位，恢复是它的一条格。用只查可见集的 `store.find` 会把它
 *    判成「本地没有」⇒ 于是给一个已存在的块发 genesis，或者干脆跳过它的格。
 *    调用方要用 `store.undoLookup()` 那种口径（`index.all`）。
 */
export function cellsToOps(
  cells: readonly CellValue[],
  lookup: (id: string) => LocalBlock,
): Translated {
  const setProps = new Map<string, Map<string, unknown>>()
  /** 按块分组，且记住每块先要什么 */
  const byBlock = new Map<string, CellValue[]>()
  for (const c of cells) {
    const id = blockIdOf(c.key)
    if (id === null) continue
    const list = byBlock.get(id)
    if (list) list.push(c)
    else byBlock.set(id, [c])
  }

  const ops: Op[] = []
  for (const [id, list] of byBlock) {
    const local = lookup(id)
    const block = local.block

    /**
     * **① genesis**：本地没有这块（或它已被清除）⇒ 先造它。
     * 只有带 `place` 格才能造——没有父就没有位置，`applyOps` 造不出来。
     */
    const placeCell = list.find((c) => c.key === scalarKey(id, 'place'))
    const contentCell = list.find((c) => c.key === scalarKey(id, 'content'))
    const createdCell = list.find((c) => c.key === scalarKey(id, 'created'))
    if (!block) {
      if (!placeCell) continue // 造不出来：没有位置的新块是无意义的（由发包侧保证不会发生）
      const place = placeCell.value as PlaceValue
      const patch: BlockPatch = {
        parent: place.parent,
        prev: null,
        ord: place.ord,
        created: (createdCell?.value as number | undefined) ?? atOf(createdCell, placeCell),
        modified: contentCell ? (contentCell.value as ContentValue).modified : atOf(placeCell),
        ...(contentCell ? { content: (contentCell.value as ContentValue).runs } : {}),
      }
      ops.push({ e: 'block', id, op: 'upsert', value: patch, at: atOf(placeCell) })
    } else {
      /** ② 已存在的块：位置变了就发一条位置 op（`parent` ＋ `ord` 是同一格） */
      if (placeCell) {
        const place = placeCell.value as PlaceValue
        if (local.parent !== place.parent || block.ord !== place.ord) {
          ops.push({
            e: 'block',
            id,
            op: 'upsert',
            value: { parent: place.parent, prev: null, ord: place.ord },
            at: atOf(placeCell),
          })
        }
      }
      /**
       * 正文：整组替换（与本地打字同一条 op 形状）。
       *
       * **受保护的正文不发 op**（判据只有一份：`canCarryContent`）：日记／只读类型的
       * 正文是投影，旧包里可能带着这一格；照发会让 `applyOps` 整批拒收
       * （`content is protected`），一次 pull 什么都落不下来。新块 genesis 与字段定义
       * 整行改名放行——两条差异都在签名里，不在实现里。
       */
      const writableText = canCarryContent(block, { allowPropDefRename: true })
      if (contentCell && writableText) {
        ops.push({
          e: 'block',
          id,
          op: 'upsert',
          value: { content: (contentCell.value as ContentValue).runs, modified: (contentCell.value as ContentValue).modified },
          at: atOf(contentCell),
        })
      }
    }

    /** ③ 存在格：软删／恢复 */
    const existCell = list.find((c) => c.key === scalarKey(id, 'exist'))
    if (existCell) {
      const v = existCell.value as { state: 'present' | 'deleted'; at?: number }
      ops.push({
        e: 'block',
        id,
        op: 'exist',
        state: v.state,
        at: v.state === 'deleted' ? (v.at ?? atOf(existCell)) : atOf(existCell),
      })
    }

    /** ④ 属性与集合元素 */
    const sets = new Map<string, CellValue[]>()
    const dynamic = new Map<string, CellValue[]>()
    const scalarCells = new Map<string, CellValue>()
    const conflictCells: CellValue[] = []
    for (const c of list) {
      // 冲突格先摘出来：它们不是普通属性格，要按「每条一个元素」折回 `_conflicts` 数组
      if (parseConflictKey(c.key)) {
        conflictCells.push(c)
        continue
      }
      const elem = parseElemKey(c.key)
      if (elem) {
        if (elem.setName === PROP_ELEM_SET && elem.prop !== undefined) {
          const bucket = dynamic.get(elem.prop)
          if (bucket) bucket.push(c)
          else dynamic.set(elem.prop, [c])
        } else {
          const bucket = sets.get(elem.setName)
          if (bucket) bucket.push(c)
          else sets.set(elem.setName, [c])
        }
        continue
      }
      const name = propNameOf(c.key)
      if (name === null) continue
      scalarCells.set(name, c)
    }

    /** 系统标量格（没有拆成元素格的那些属性）：直接写整值 */
    for (const [name, c] of scalarCells) {
      if (!name.startsWith('_')) continue
      ops.push(propOp(id, name, c.value, atOf(c)))
    }

    /**
     * **自定义多值属性折回**：元素格是主形状，标量格是单值/旧形状/并发翻转时的候选。
     * 两种一起折，规则与到达顺序无关（见 `foldCustomProp`）。
     */
    const handledCustom = new Set<string>()
    for (const [name, c] of scalarCells) {
      if (name.startsWith('_')) continue
      handledCustom.add(name)
      const next = foldCustomProp(block?.props?.[name], dynamic.get(name) ?? [], c)
      ops.push(propOp(id, name, next, atOf(c)))
      const perBlock = setProps.get(id)
      if (perBlock) perBlock.set(name, next)
      else setProps.set(id, new Map([[name, next]]))
    }
    for (const [name, elemCells] of dynamic) {
      if (handledCustom.has(name)) continue
      const next = foldCustomProp(block?.props?.[name], elemCells, undefined)
      ops.push(propOp(id, name, next, latestAt(elemCells)))
      const perBlock = setProps.get(id)
      if (perBlock) perBlock.set(name, next)
      else setProps.set(id, new Map([[name, next]]))
    }

    /**
     * **冲突记录折回数组**：一条冲突一个格，但模型里 `_conflicts` 只有一个槽。
     * 折回是这条边界的唯一出口（与集合元素折回数组同一条判据）。
     *
     * 走到这里时块要么已存在、要么本组刚发过 genesis（`applyOps` 先落 genesis 再落格），
     * 所以这一格一定找得到宿主。
     */
    if (conflictCells.length > 0) {
      const next = foldConflictCells(entriesOf(block), conflictCells)
      ops.push(foldBackOp(id, CONFLICTS_PROP, next, atOf(conflictCells[0]!)))
    }

    /**
     * **集合／记录元素折回数组**：一格元素在不在，要整组一起折——单独发「加 t2」写不出数组。
     * 这里发的是**整组替换**的 `prop.set`：数组属性在模型里只有一个格，
     * 但同步的粒度是元素格（见 `cells.ts` 的判据）；折回是这条边界的唯一出口。
     */
    for (const [setName, elemCells] of sets) {
      const name = propOfSetName(setName)
      if (name === null) continue
      const legacy = legacyArrayOf(scalarCells.get(name))
      const at = latestAt(legacy ? [...elemCells, scalarCells.get(name)!] : elemCells)
      if (RECORD_SET_PROPS[name] !== undefined) {
        const current = Array.isArray(block?.props?.[name]) ? (block.props![name] as unknown[]) : []
        const next = applyRecordElemCells(name, legacy ? [...current, ...legacy] : current, elemCells)
        ops.push(foldBackOp(id, name, next, at))
        recordSetProp(setProps, id, name, next)
      } else {
        const current = readSet(block, name)
        const base = legacy ? [...current, ...legacy.filter((x): x is string => typeof x === 'string')] : current
        const next = applyElemCells(base, elemCells)
        ops.push(foldBackOp(id, name, next, at))
        recordSetProp(setProps, id, name, next)
      }
    }
  }
  return { ops, setProps }
}

/** 统一把折回结果写进 `setProps`（调用方据它更新本地模型） */
function recordSetProp(out: Map<string, Map<string, unknown>>, id: string, name: string, value: unknown): void {
  const perBlock = out.get(id)
  if (perBlock) perBlock.set(name, value)
  else out.set(id, new Map([[name, value]]))
}

/** 同一批格可能同时含元素与旧形状标量：取最晚的时刻 */
function latestAt(cells: readonly CellValue[]): number {
  let at = 0
  for (const c of cells) {
    const wall = c.v.hlc.wall
    if (wall > at) at = wall
  }
  return at
}

/** 旧版本发来的整值数组标量格（只用于迁移期混合批次，不改新形状） */
function legacyArrayOf(cell: CellValue | undefined): unknown[] | null {
  return cell !== undefined && Array.isArray(cell.value) ? (cell.value as unknown[]) : null
}

/**
 * **自定义多值属性的折回**（唯一出口）：元素格是主形状，标量格是单值／旧形状／
 * 基数翻转并发时的候选。顺序与到达顺序无关：元素按 `(ord, 身份)` 排，混入的标量值
 * 固定在最小序位 `'0'`，两边以任意顺序收到同一组格都得到同一份数组。
 */
function foldCustomProp(
  cur: unknown,
  elemCells: readonly CellValue[],
  scalarCell: CellValue | undefined,
): unknown {
  const curIsArray = Array.isArray(cur)
  const curArr = curIsArray ? cur : []
  let legacyArr: unknown[] | null = null
  let scalarCandidate: unknown
  let scalarTouched = false
  if (scalarCell !== undefined) {
    scalarTouched = true
    if (Array.isArray(scalarCell.value)) {
      legacyArr = scalarCell.value as unknown[]
      if (elemCells.length === 0) return legacyArr.length === 0 ? undefined : legacyArr
    } else if (scalarCell.value === undefined) {
      // 旧标量格的删除：没有同批元素格时它就是「整格清掉」；带元素格时是旧形状退场，元素说了算
      if (elemCells.length === 0) return undefined
    } else if (scalarCell.value !== null) {
      scalarCandidate = scalarCell.value
    }
  } else if (!curIsArray && cur !== undefined && cur !== null) {
    scalarCandidate = cur
  }
  const live = new Map<string, { item: unknown; ord: string }>()
  const seed = legacyArr ? [...curArr, ...legacyArr] : curArr
  const seedOrds = ordsBetween(null, null, seed.length)
  seed.forEach((item, i) => {
    const eid = scalarElemId(item)
    if (!live.has(eid)) live.set(eid, { item, ord: seedOrds[i]! })
  })
  for (const c of elemCells) {
    const parsed = parseElemKey(c.key)
    if (!parsed) continue
    const eid = parsed.elem
    const raw = c.value
    if (raw === undefined || raw === null) {
      live.delete(eid)
      continue
    }
    if (typeof raw !== 'object') continue
    const ev = raw as ElemValue
    if (ev.present) {
      let item = ev.item
      if (item === undefined) {
        try {
          item = JSON.parse(eid) as unknown
        } catch {
          item = undefined
        }
      }
      if (typeof item !== 'string' && typeof item !== 'number') continue
      live.set(eid, { item, ord: typeof ev.ord === 'string' && ev.ord !== '' ? ev.ord : eid })
    } else {
      live.delete(eid)
    }
  }
  if (scalarCandidate !== undefined) {
    const eid = scalarElemId(scalarCandidate)
    if (!live.has(eid)) live.set(eid, { item: scalarCandidate, ord: '0' })
  }
  const present = [...live.entries()].sort(([ae, av], [be, bv]) =>
    av.ord !== bv.ord ? (av.ord < bv.ord ? -1 : 1) : ae < be ? -1 : ae > be ? 1 : 0,
  )
  if (present.length === 0) return undefined
  if (scalarTouched && scalarCandidate !== undefined && present.length === 1) return present[0]![1].item
  if (!curIsArray && elemCells.length === 0 && present.length === 1) return present[0]![1].item
  return present.map(([, v]) => v.item)
}

/** `p:<name>` 的整值写入／删除 */
function propOp(id: string, name: string, value: unknown, at: number): Op {
  if (value === undefined) return { e: 'prop', block: id, name, op: 'delete', at }
  return { e: 'prop', block: id, name, op: 'set', value, at }
}

/** `b:<id>#p:<name>` → 属性名；不是属性格 ⇒ `null` */
function propNameOf(key: string): string | null {
  const hash = key.indexOf('#')
  if (hash < 0) return null
  const rest = key.slice(hash + 1)
  if (!rest.startsWith('p:')) return null
  return rest.slice(2)
}

/**
 * **折回空集 ⇒ 删键，不写 `[]`**（属性袋不留空壳：键直接摘掉）。
 *
 * 本地清空走的是 `clearProp`／`setTags([])`／移除最后一项写 `undefined` 那一族；
 * 落盘 `propRows` 也把空数组写成零行（重载后键不在）。折回若写 `[]`，两台设备就
 * 一个「键在、值是空数组」、一个「键不在」——功能等价、指纹不等价。
 * 实测（2026-12-03）：两台建好基线后，一端 `setTags(id, [])`，另一端拉到的是
 * `{_tags: []}`，`forestFingerprint` 两边不等。
 *
 * 自定义多值字段的折回也收进这条规范形（`cellsOfBlock` 的数组值同样不产格）；
 * 直接 `tx.setProp(id, propId, [])` 只在内存里短暂可存在，落盘即无。
 */
function foldBackOp(id: string, name: string, next: readonly unknown[], at: number): Op {
  if (next.length === 0) return { e: 'prop', block: id, name, op: 'delete', at }
  return { e: 'prop', block: id, name, op: 'set', value: next, at }
}

/** 读本地的一个集合属性（模型里是数组） */
function readSet(block: Block | undefined, name: string): string[] {
  const raw = block?.props?.[name]
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []
}

/** 格的时间：`hlc.wall`（远端格说的是过去的事） */
function atOf(c: CellValue | undefined, fallback?: CellValue): number {
  return c?.v.hlc.wall ?? fallback?.v.hlc.wall ?? 0
}

