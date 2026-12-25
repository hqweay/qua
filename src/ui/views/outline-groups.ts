/**
 * **大纲的分组**：按所在页，或按任意一个属性、标签分段。反链面板与查询块共用。
 *
 * 一块在大纲里只能出现一次（它是能直接写的那一块，不是一张投影卡），所以一条有好几个标签时
 * 归到排在前面的那一组；没填的都进最后一组，不会凭空消失。
 */
import {
  PAGE_COLUMN,
  pageGroupsOf,
  type Block,
  type ContextPlan,
  type GroupHead,
  type ViewRecord,
} from '../../core/index.ts'
import { bucketize, bucketLabel, orderBuckets, type BucketizeOptions } from './grouping.ts'

interface OutlineBase {
  roots: Block[]
  contexts: ReadonlyMap<string, readonly Block[]>
}

export interface OutlineGroup {
  key: string
  label: string
  icon: string
  openId?: string
  roots: Block[]
  contexts: Map<string, readonly Block[]>
}

export function outlineGroupsOf(
  base: OutlineBase,
  by: string,
  o: BucketizeOptions & {
    records: readonly ViewRecord[]
    icon: string
    /** 这个值的组排到「未填」前面，也最后才往里归 */
    last?: string
    pageLabel: (page: Block | undefined) => string
  },
): OutlineGroup[] {
  if (by === PAGE_COLUMN) {
    return pageGroupsOf({ roots: base.roots, contexts: new Map(base.contexts) }).map((g) => ({
      key: g.page?.id ?? '',
      label: o.pageLabel(g.page),
      icon: o.icon,
      ...(g.page ? { openId: g.page.id } : {}),
      roots: g.roots,
      contexts: g.contexts,
    }))
  }
  const roots = new Map(base.roots.map((b) => [b.id, b]))
  const { buckets, order } = bucketize(o.records.filter((r) => roots.has(r.block.id)), by, o)
  const seen = new Set<string>()
  const out: OutlineGroup[] = []
  const rank = (b: { raw: unknown; unset: boolean }): number => (b.unset ? 2 : o.last !== undefined && b.raw === o.last ? 1 : 0)
  for (const b of orderBuckets(buckets, order).sort((x, y) => rank(x) - rank(y))) {
    const mine: string[] = []
    for (const { block } of b.records) {
      if (seen.has(block.id)) continue
      seen.add(block.id)
      mine.push(block.id)
    }
    if (mine.length === 0) continue
    const contexts = new Map<string, readonly Block[]>()
    for (const id of mine) {
      const path = base.contexts.get(id)
      if (path) contexts.set(id, path)
    }
    out.push({
      key: b.unset ? 'unset' : b.id,
      label: bucketLabel(b, by, o),
      icon: o.icon,
      ...(by === '_tags' && typeof b.raw === 'string' ? { openId: b.raw } : {}),
      roots: mine.map((id) => roots.get(id)!),
      contexts,
    })
  }
  return out
}

/**
 * 各组接成一份装载计划；折叠的组不装行，组头锚到下一组的头一行（排在最后的落文档末尾）。
 *
 * 上下文**整份展开一次**再分回各组：几组的条目有同一个上级时，各展各的会把那个上级装两遍，
 * 同一块在一份大纲里出现两次。共同的上级归最先用到它的那一组。
 */
export function groupedPlan(
  groups: readonly OutlineGroup[],
  collapsed: ReadonlySet<string>,
  expand: (base: { roots: Block[]; contexts: Map<string, readonly Block[]> }) => ContextPlan,
): { plan: ContextPlan; heads: GroupHead[] } {
  const open = groups.filter((g) => !collapsed.has(g.key))
  const plan = expand({ roots: open.flatMap((g) => g.roots), contexts: new Map(open.flatMap((g) => [...g.contexts])) })
  const owner = new Map(open.flatMap((g) => g.roots.map((r) => [r.id, g.key] as const)))
  const first = new Map<string, string>()
  for (const r of plan.roots) {
    const key = owner.get(plan.covers.get(r.id)?.[0] ?? r.id)
    if (key !== undefined && !first.has(key)) first.set(key, r.id)
  }
  let next = ''
  const heads: GroupHead[] = []
  for (const g of [...groups].reverse()) {
    next = first.get(g.key) ?? next
    heads.unshift({
      key: g.key,
      label: g.label,
      icon: g.icon,
      count: g.roots.length,
      ...(g.openId ? { openId: g.openId } : {}),
      ...(collapsed.has(g.key) ? { collapsed: true } : {}),
      beforeRootId: next,
    })
  }
  if (heads[0]) heads[0].foldAll = open.length > 0 ? 'fold' : 'unfold'
  return { plan, heads }
}

/**
 * 分了组的大纲从上到下是哪些条（嵌在别的结果里的，跟在它的上级后面）。
 * 给了 `collapsed` 就只算看得见的：`Shift` 连选不能把收起来的那些也带进去。
 */
export function groupedOrder(groups: readonly OutlineGroup[], records: readonly ViewRecord[], collapsed?: ReadonlySet<string>): string[] {
  const roots = new Set(groups.flatMap((g) => g.roots.map((r) => r.id)))
  const inside = new Map<string, string[]>()
  for (const r of records) {
    if (roots.has(r.block.id)) continue
    const top = r.path.find((b) => roots.has(b.id))
    if (top) inside.set(top.id, [...(inside.get(top.id) ?? []), r.block.id])
  }
  return groups.filter((g) => !collapsed?.has(g.key)).flatMap((g) => g.roots.flatMap((r) => [r.id, ...(inside.get(r.id) ?? [])]))
}

/** 点组头：翻这一组；`all` 时还有开着的就全收，否则全开 */
export function toggleGroups(collapsed: Set<string>, keys: readonly string[], key: string, all: boolean): void {
  if (!all) {
    if (!collapsed.delete(key)) collapsed.add(key)
    return
  }
  const shut = keys.some((k) => !collapsed.has(k))
  collapsed.clear()
  if (shut) for (const k of keys) collapsed.add(k)
}
