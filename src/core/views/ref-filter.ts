import { journalDateLabel, journalDateRefsOfBlock, journalId } from '../identity/journal.ts'
import { t } from '../infra/msg.ts'
import type { KbClient } from '../kb/types.ts'
import { aliasesOf } from '../model/model.ts'
import type { QueryNode } from '../query/query.ts'
import { blockLabel } from '../relations/ref.ts'
import { isRefKind } from '../relations/relations.ts'

export type RefFilterMode = 'include' | 'exclude'
export type RefFilter = ReadonlyMap<string, RefFilterMode>

export interface RefCandidate {
  id: string
  label: string
  names: readonly string[]
  count: number
}

export function toggleRefFilter(filter: RefFilter, id: string, mode: RefFilterMode): RefFilter {
  const next = new Map(filter)
  if (next.get(id) === mode) next.delete(id)
  else next.set(id, mode)
  return next
}

export function withRefFilter(base: QueryNode | null | undefined, filter: RefFilter): QueryNode | null {
  if (!filter.size) return base ?? null
  const all: QueryNode[] = base ? [base] : []
  for (const [id, mode] of filter) {
    const target = { any: [{ ref: id }, { tag: id }] }
    all.push(mode === 'include' ? target : { not: target })
  }
  return all.length === 1 ? all[0]! : { all }
}

type TargetLookup = Pick<KbClient, 'pathOf' | 'relationsTo'>

// isLoaded 包含软删子树，get 在不可见时会遍历全库。路径索引只收可见块。
export function refFilterTarget(id: string, kb: Pick<KbClient, 'pathOf'>) {
  return kb.pathOf(id).at(-1)
}

function refTarget(id: string, kb: TargetLookup) {
  const target = refFilterTarget(id, kb)
  if (target) return { id, label: blockLabel(target, (x) => refFilterTarget(x, kb)), names: aliasesOf(target) }
  // 日期引用可以早于日记块存在，只认已核对过目标 ID 的日期。
  for (const edge of kb.relationsTo(id)) {
    if (edge.kind !== 'inline') continue
    const source = refFilterTarget(edge.from, kb)
    const day = source && journalDateRefsOfBlock(source).find(({ date }) => journalId(date) === id)
    if (day) return { id, label: journalDateLabel(day.date), names: [day.date] }
  }
}

export function refFilterLabel(id: string, kb: TargetLookup): string {
  return refTarget(id, kb)?.label ?? t('ui.page.untitled')
}

/** 与 withRefFilter 的并集同口径。同一记录的正文、属性和归属可能都指向同一目标。 */
export function refCandidates(
  ids: Iterable<string>,
  kb: TargetLookup & Pick<KbClient, 'relationsFrom'>,
  omitId?: string,
): RefCandidate[] {
  const counts = new Map<string, number>()
  for (const id of new Set(ids)) {
    const seen = new Set<string>()
    for (const { kind, to } of kb.relationsFrom(id)) {
      if (to === omitId || seen.has(to) || (!isRefKind(kind) && kind !== 'tag')) continue
      seen.add(to)
      counts.set(to, (counts.get(to) ?? 0) + 1)
    }
  }
  const candidates: RefCandidate[] = []
  for (const [id, count] of counts) {
    const target = refTarget(id, kb)
    if (target) candidates.push({ ...target, count })
  }
  return candidates.sort((a, b) => b.count - a.count)
}
