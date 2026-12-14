/**
 * **正文染色**：颜色从显式色源沿关系传到正文格。
 *
 * 两条通道分家：
 *   · 身份面（块标／引用替身／chip）永远跟 `colorOf`，不在这里；
 *   · 正文面只在源块明确给出 `_dye` 范围时染，且只认**显式 `_color`**（借色不传播）。
 *
 * 判定次序（越具体越先，本地压过继承）：
 *   1. 本块自己的 `_color` + `_dye.self`；
 *   2. 本块标签（`_tags` 序）里第一个显式有色且开了 `_dye.member` 的；
 *   3. 有效上下文里最近的祖先来源：每层先看自身 `_dye.self === 'tree'`，
 *      再看其标签（`_tags` 序）里第一个 `_dye.member === 'tree'`；只有真的覆盖到
 *      后代的 tree 来源才参选（祖先只开了 line 不阻断更远的 tree 来源）。
 *
 * **有效上下文**沿模型父链走；传递型引用是一个窗：当它的显示透明策略
 * （`_childPropsFollow` / `_childPropsForRefs`，与 childProps 同一份意图）放行时，
 * 子块接目标及其上下文，而不是接引用块的结构祖先。策略关掉时按普通结构父链走。
 *
 * 所有解析结果按 resolver 生命周期缓存；渲染层按 `deriveStamp` 建一份复用，
 * 每行只问一次，不逐行重走祖先链。
 */
import {
  COLOR_PROP,
  dyeConfigOf,
  isColorValue,
  prop,
  type Block,
} from '../model/model.ts'
import { tagIdsOf } from './tags.ts'
import { nextTransparentRef, type RefLookup } from '../relations/transparent-ref.ts'
import { childPropsFollowsRef } from '../props/props.ts'

export interface DyeLookup extends RefLookup {
  /** 模型父指针；`null`/`undefined` ＝ 顶层或不在索引 */
  parentOf(id: string): string | null | undefined
  /** 显示透明策略（缺省＝childProps 的两级策略链） */
  follow?: (ref: Block, target: Block) => boolean
}

function explicitColorOf(b: Block | undefined): string | undefined {
  if (!b) return undefined
  const c = prop<string>(b, COLOR_PROP)
  return c !== undefined && isColorValue(c) ? c : undefined
}

/** 本块正文的本地来源（自有色 > 标签序；只看是否开对应关系，line/tree 都算） */
function localProvider(b: Block, find: (id: string) => Block | undefined): string | null {
  const own = explicitColorOf(b)
  if (own !== undefined && dyeConfigOf(b).self !== undefined) return own
  for (const id of tagIdsOf(b)) {
    const t = find(id)
    if (!t) continue
    const c = explicitColorOf(t)
    if (c !== undefined && dyeConfigOf(t).member !== undefined) return c
  }
  return null
}

/** 给后代供色的来源（范围必须是 tree；自有色 > 标签序） */
function treeProvider(b: Block, find: (id: string) => Block | undefined): string | null {
  const own = explicitColorOf(b)
  if (own !== undefined && dyeConfigOf(b).self === 'tree') return own
  for (const id of tagIdsOf(b)) {
    const t = find(id)
    if (!t) continue
    const c = explicitColorOf(t)
    if (c !== undefined && dyeConfigOf(t).member === 'tree') return c
  }
  return null
}

/**
 * 造一份正文染色解析器（按渲染批复用）。
 *
 * 三张缓存：本地来源、tree 来源、从某块往下继承到的色。祖先链沿有效上下文
 * 递归，每个节点只解析一次；环在 `nextTransparentRef` 的 seen 守卫处停下。
 */
export function makeDyeResolver(lookup: DyeLookup): (block: Block) => string | undefined {
  const find = (id: string): Block | undefined => lookup.get(id)
  const follow = lookup.follow ?? childPropsFollowsRef
  const localCache = new Map<string, string | null>()
  const treeCache = new Map<string, string | null>()
  const carryCache = new Map<string, string | null>()
  const resultCache = new Map<string, string | null>()

  const localOf = (b: Block): string | null => {
    const hit = localCache.get(b.id)
    if (hit !== undefined) return hit
    const v = localProvider(b, find)
    localCache.set(b.id, v)
    return v
  }
  const treeOf = (b: Block): string | null => {
    const hit = treeCache.get(b.id)
    if (hit !== undefined) return hit
    const v = treeProvider(b, find)
    treeCache.set(b.id, v)
    return v
  }
  const carry = (start: Block, seen: Set<string>, state: { cycle: boolean }): string | null => {
    const cached = carryCache.get(start.id)
    if (cached !== undefined) return cached
    const tree = treeOf(start)
    if (tree !== null) {
      carryCache.set(start.id, tree)
      return tree
    }
    if (seen.has(start.id)) {
      state.cycle = true
      return null
    }
    seen.add(start.id)
    let next: Block | null = null
    const target = nextTransparentRef(start, lookup, { seen, follow })
    if (target) {
      next = target
    } else {
      const pid = lookup.parentOf(start.id)
      if (pid) next = find(pid) ?? null
    }
    const v = next ? carry(next, seen, state) : null
    if (!state.cycle) carryCache.set(start.id, v)
    return v
  }

  return (block: Block): string | undefined => {
    const hit = resultCache.get(block.id)
    if (hit !== undefined) return hit ?? undefined
    let v = localOf(block)
    if (v === null) {
      const pid = lookup.parentOf(block.id)
      const parent = pid ? find(pid) : undefined
      v = parent ? carry(parent, new Set([block.id]), { cycle: false }) : null
    }
    resultCache.set(block.id, v)
    return v ?? undefined
  }
}

/** 单块便捷入口（纯函数/单测/诊断）；批量渲染请用 `makeDyeResolver` 复用缓存。 */
export function bodyDyeOf(block: Block, lookup: DyeLookup): string | undefined {
  return makeDyeResolver(lookup)(block)
}
