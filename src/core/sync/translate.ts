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
import type { Block, BlockList } from '../model/model.ts'
import type { Op, BlockPatch } from '../kb/types.ts'
import { ALIASES_PROP, CONFLICTS_PROP, DELETED_AT_PROP, LISTS_PROP, isPropDefBlock } from '../model/model.ts'
import { canWriteText } from '../model/types.ts'
import { TAGS_PROP } from '../identity/tags.ts'
import {
  applyElemCells,
  parseElemKey,
  propOfSetName,
  scalarKey,
  type CellValue,
} from './cells.ts'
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
   * 集合属性折回后的新数组（调用方据此更新本地模型／落库）。
   * 键是 `块 id`，值是 `属性名 → 新数组`。
   */
  setProps: Map<string, Map<string, string[]>>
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
  const setProps = new Map<string, Map<string, string[]>>()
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
       * **受保护的正文不发 op**：日记／只读类型的正文是投影，不是用户内容。
       * 旧包（或别处生成的包）里可能带着这一格；照发会让 `applyOps` 整批拒收
       * （`content is protected`），一次 pull 什么都落不下来。字段定义例外：
       * 它的正文就是名字，收端允许整行改名。
       */
      const writableText = block === undefined || canWriteText(block) || isPropDefBlock(block)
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
    const conflictCells: CellValue[] = []
    for (const c of list) {
      // 冲突格先摘出来：它们不是普通属性格，要按「每条一个元素」折回 `_conflicts` 数组
      if (parseConflictKey(c.key)) {
        conflictCells.push(c)
        continue
      }
      const elem = parseElemKey(c.key)
      if (elem) {
        const list = sets.get(elem.setName)
        if (list) list.push(c)
        else sets.set(elem.setName, [c])
        continue
      }
      const name = propNameOf(c.key)
      if (name === null) continue
      // `p:<name>` 是标量属性；值 `undefined` ＝ 这一格被删
      if (c.value === undefined) ops.push({ e: 'prop', block: id, name, op: 'delete', at: atOf(c) })
      else ops.push({ e: 'prop', block: id, name, op: 'set', value: c.value, at: atOf(c) })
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
     * **集合元素折回数组**：一格元素在不在，要整组一起折——单独发「加 t2」写不出数组。
     * 这里发的是**整组替换**的 `prop.set`：数组属性在模型里只有一个格，
     * 但同步的粒度是元素格（见 `cells.ts` 的判据）；折回是这条边界的唯一出口。
     */
    for (const [setName, elemCells] of sets) {
      const name = propOfSetName(setName)
      if (name === null) continue
      const current = readSet(block, name)
      const next = applyElemCells(current, elemCells)
      ops.push(foldBackOp(id, name, next, atOf(elemCells[0]!)))
      const perBlock = setProps.get(id)
      if (perBlock) perBlock.set(name, next)
      else setProps.set(id, new Map([[name, next]]))
    }
  }
  return { ops, setProps }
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
 * **折回空集 ⇒ 删键，不写 `[]`**（「整组即事实」那一族属性折回的同一出口）。
 *
 * 本地清空走的是 `clearProp` / `setTags([])` 那一族（属性袋不留空壳：键直接摘掉），
 * 而折回若写 `_tags: []`，两台设备的块就一个「键在、值是空数组」、一个「键不在」——
 * **功能等价、指纹不等价**，而指纹是收敛判据。
 *
 * ⚠️ **只对「整组即事实」的属性成立**：`_tags`／`_lists`／`_aliases`／`_conflicts`。
 *    它们的本地写路径把「空」当「没有」，所以空数组与键缺席必须同形。
 *    实测（2026-12-03）：两台建好基线后，一端 `setTags(id, [])`，另一端拉到的是
 *    `{_tags: []}`，`forestFingerprint` 两边不等。
 * ⚠️ **别把这条推广到自定义多值字段**：`tx.setProp(id, propId, [])` 是合法写入，
 *    模型里**允许**存在 `{自定义属性: []}`（实测），那是「有值，值是空列表」。
 *    把它们也删键，等于替用户抹掉一次显式清空。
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

/** 供断言用：集合属性的合法取值（`_lists` 只有两个成员） */
export function isBlockList(v: unknown): v is BlockList {
  return v === 'page' || v === 'tag'
}

/** 供断言用：这些属性名在模型里是「有序集合」，同步时按元素格寻址 */
export const SET_PROP_NAMES = [TAGS_PROP, LISTS_PROP, ALIASES_PROP] as const

/** 供断言用：删除标记不是格 */
export const NOT_CELL_PROP = DELETED_AT_PROP
