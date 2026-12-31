import type { Block } from '../model/model.ts'
import { appendEdge, BELONGS_TO_PROP, buildAdjacency, checkEdge, parentIdsOf } from '../relations/hierarchy.ts'
import { propRows, type RowWrite } from '../storage/db-rows.ts'

interface SourceLink {
  sourceChild: number
  name: string
  position: number | null
}

interface Edge {
  child: string
  parent: string
  sourceChild: number
  sourceParent: number
  position: number | null
}

type IdMap = Record<string, string> | Map<number | string, string>
type Unresolved = Pick<SourceLink, 'sourceChild' | 'name'> & { reason: string }

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Orca record')
  return value as Record<string, unknown>
}

function entries(value: unknown, owner: number): Record<string, unknown>[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error('Invalid Orca entries')
  return value.map(item => {
    const entry = record(item)
    if (entry.block != null && entry.block !== owner) throw new Error('Mismatched Orca entry owner')
    return entry
  })
}

/** _is 的值是源别名（含次别名）。必须先找唯一源块，再走合并后的 ID 映射，不能按目标展示名猜。 */
export function extractHierarchy({ sourceRows, idMap }: { sourceRows: Iterable<unknown>; idMap: IdMap }) {
  const sources = new Set<number>()
  const aliases = new Map<string, number | null>()
  const links: SourceLink[] = []
  for (const raw of sourceRows) {
    const row = record(raw)
    if (row.id == null && ('snippets' in row || 'folders' in row)) continue
    const id = row.id
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || sources.has(id)) throw new Error('Invalid or duplicate Orca block ID')
    sources.add(id)
    for (const { name } of entries(row.aliases, id)) {
      if (typeof name !== 'string' || !name) throw new Error('Invalid Orca alias')
      if (!aliases.has(name)) aliases.set(name, id)
      else if (aliases.get(name) !== id) aliases.set(name, null)
    }
    const parents: SourceLink[] = []
    for (const prop of entries(row.props, id)) {
      if (prop.name !== '_is') continue
      const position = prop.pos ?? null
      if (position !== null && (typeof position !== 'number' || !Number.isSafeInteger(position))) {
        throw new Error('Invalid Orca parent position')
      }
      parents.push({ sourceChild: id, name: typeof prop.value === 'string' ? prop.value : '', position })
    }
    // pos 只排序同一子块的多个父级。旧归档里同位或空位的原序不能丢。
    parents.sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    links.push(...parents)
  }

  const target = (id: number) => {
    const value = idMap instanceof Map ? idMap.get(id) ?? idMap.get(String(id)) : idMap[id]
    return typeof value === 'string' && value.trim() ? value : undefined
  }
  const edges: Edge[] = []
  const unresolved: Unresolved[] = []
  const duplicates: number[] = []
  const seen = new Map<string, Set<string>>()
  for (const { sourceChild, name, position } of links) {
    const sourceParent = aliases.get(name)
    const child = target(sourceChild)
    const parent = sourceParent == null ? undefined : target(sourceParent)
    if (sourceParent == null || !child || !parent || child === parent) {
      const reason = !name ? 'invalid-name'
        : sourceParent === undefined ? 'missing-alias'
        : sourceParent === null ? 'ambiguous-alias'
        : !child ? 'missing-child-id'
        : !parent ? 'missing-parent-id' : 'self'
      unresolved.push({ sourceChild, name, reason })
      continue
    }
    const parents = seen.get(child) ?? new Set<string>()
    if (parents.has(parent)) {
      duplicates.push(sourceChild)
      continue
    }
    parents.add(parent)
    seen.set(child, parents)
    edges.push({ child, parent, sourceChild, sourceParent, position })
  }
  const stats = {
    sourceRows: sources.size, aliases: aliases.size, relations: links.length,
    resolved: edges.length, unresolved: unresolved.length, duplicates: duplicates.length,
  }
  return { edges, unresolved, duplicates, stats }
}

/** 只计划新增的行。已存在的上级顺序、首个命名父和输入块均保持原样。 */
export function planOrcaHierarchy(blocks: readonly Block[], source: ReturnType<typeof extractHierarchy>) {
  const current = buildAdjacency(blocks)
  const byId = new Map(current.byId)
  const adj = { ...current, byId }
  const added: (Edge & { write: RowWrite })[] = []
  const skipped: { sourceChild: number; reason: string }[] = []
  const reasons: Record<string, number> = {}
  let existing = 0
  const skip = (sourceChild: number, reason: string) => {
    skipped.push({ sourceChild, reason })
    reasons[reason] = (reasons[reason] ?? 0) + 1
  }
  for (const { sourceChild, reason } of source.unresolved) skip(sourceChild, reason)
  for (const id of source.duplicates) skip(id, 'duplicate-source')
  for (const edge of source.edges) {
    const child = byId.get(edge.child)
    const parent = byId.get(edge.parent)
    if (!child || !parent) {
      const id = child ? edge.parent : edge.child
      skip(edge.sourceChild, (adj.present.has(id) ? 'deleted-' : 'missing-') + (child ? 'parent' : 'child'))
      continue
    }
    const verdict = checkEdge(child, parent, adj)
    if (!verdict.ok) {
      if (verdict.reason === 'duplicate') existing++
      else skip(edge.sourceChild, verdict.reason)
      continue
    }
    // checkEdge 沿 byId 查祖先，后续边必须看见同批已接受的边，才能挡住跨行形成的环。
    const next = { ...child }
    appendEdge(next, parent)
    byId.set(child.id, next)
    const write = propRows(child.id, BELONGS_TO_PROP, parentIdsOf(next)).at(-1)!
    added.push({ ...edge, write })
  }
  const unresolved = source.unresolved.length
  const count = {
    total: source.stats.relations, eligible: added.length, existing, skipped: skipped.length,
    unresolved, conflicts: skipped.length - unresolved, reasons,
  }
  return { added, skipped, count }
}
