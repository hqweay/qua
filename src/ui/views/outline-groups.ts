/**
 * **大纲的分组**：按所在页，或按任意一个属性、标签分段。反链面板与查询块共用。
 *
 * 一块在大纲里只能出现一次（它是能直接写的那一块，不是一张投影卡），所以一条有好几个标签时
 * 归到排在前面的那一组；没填的都进最后一组，不会凭空消失。
 */
import {
  mergeContextPlans,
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
    const mine = b.records.map((r) => r.block.id).filter((id) => !seen.has(id))
    if (mine.length === 0) continue
    for (const id of mine) seen.add(id)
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

/** 各组接成一份装载计划；折叠的组不装行，组头锚到下一组的头一行（排在最后的落文档末尾） */
export function groupedPlan(
  groups: readonly OutlineGroup[],
  collapsed: ReadonlySet<string>,
  expand: (base: { roots: Block[]; contexts: Map<string, readonly Block[]> }) => ContextPlan,
): { plan: ContextPlan; heads: GroupHead[] } {
  const heads: GroupHead[] = []
  const plans: ContextPlan[] = []
  let waiting: Omit<GroupHead, 'beforeRootId'>[] = []
  const flush = (beforeRootId: string): void => {
    for (const h of waiting) heads.push({ ...h, beforeRootId })
    waiting = []
  }
  for (const g of groups) {
    const head = { key: g.key, label: g.label, icon: g.icon, count: g.roots.length, ...(g.openId ? { openId: g.openId } : {}) }
    if (collapsed.has(g.key)) {
      waiting.push({ ...head, collapsed: true })
      continue
    }
    const plan = expand({ roots: g.roots, contexts: g.contexts })
    waiting.push(head)
    flush(plan.roots[0]?.id ?? '')
    plans.push(plan)
  }
  flush('')
  if (heads[0]) heads[0].foldAll = groups.some((g) => !collapsed.has(g.key)) ? 'fold' : 'unfold'
  return { plan: mergeContextPlans(plans), heads }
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
