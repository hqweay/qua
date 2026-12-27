import { isDeleted, isPropDefBlock, type Block } from '../model/model.ts'
import { REFERENCE_KINDS, type RelationKind } from '../relations/relations.ts'

/** Each opt-in preset is a bounded sequence from a named block to result blocks. */
export const RELATION_PATHS = {
  children: ['child'],
  descendants: ['tree'],
  secondBacklinks: ['refs', 'refs'],
  memberBacklinks: ['members', 'refs'],
  relatedBacklinks: ['related', 'refs'],
  backlinkContents: ['refs', 'tree'],
  descendantBacklinks: ['tree', 'refs'],
} as const
export type RelationPath = keyof typeof RELATION_PATHS
export type RelationStep = (typeof RELATION_PATHS)[RelationPath][number]
export function isRelationPath(value: unknown): value is RelationPath {
  return typeof value === 'string' && Object.hasOwn(RELATION_PATHS, value)
}
const MEMBERS: readonly RelationKind[] = ['tag', 'belongsTo']
export function stepKinds(step: Exclude<RelationStep, 'child' | 'tree'>): readonly RelationKind[] {
  return step === 'refs' ? REFERENCE_KINDS : step === 'members' ? MEMBERS : [...REFERENCE_KINDS, ...MEMBERS]
}

/** Never emit the starting block via a cycle. Distinct endpoints, not distinct paths. */
export function relationPathIds(
  from: string,
  path: RelationPath,
  find: (id: string) => Block | undefined,
  sources: (id: string) => ReadonlyMap<RelationKind, ReadonlySet<string>> | undefined,
): Set<string> {
  const start = find(from)
  if (!start || start.id !== from || isDeleted(start)) return new Set()
  let current = new Set([from])
  for (const step of RELATION_PATHS[path]) {
    const next = new Set<string>()
    if (step === 'child' || step === 'tree') {
      const queue = [...current]
      const expanded = new Set<string>()
      for (let i = 0; i < queue.length; i++) {
        const id = queue[i]!
        if (expanded.has(id)) continue
        expanded.add(id)
        const block = find(id)
        if (!block || isPropDefBlock(block)) continue
        for (const child of block.children) {
          if (child.id === from || child.id === id || isDeleted(child)) continue
          next.add(child.id)
          if (step === 'tree' && !expanded.has(child.id)) queue.push(child.id)
        }
      }
    } else {
      const kinds = stepKinds(step)
      for (const id of current) {
        const byKind = sources(id)
        if (!byKind) continue
        for (const kind of kinds) {
          for (const candidate of byKind.get(kind) ?? []) {
            if (candidate !== from && candidate !== id && find(candidate)) next.add(candidate)
          }
        }
      }
    }
    current = next
    if (current.size === 0) break
  }
  return current
}
