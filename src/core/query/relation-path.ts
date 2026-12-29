import { isDocTreeTarget } from '../doctree/doc-tree.ts'
import { hasList, isDeleted, isPropDefBlock, type Block } from '../model/model.ts'
import { walkForest } from '../model/walk.ts'
import { REFERENCE_KINDS, type RelationEdge, type RelationKind } from '../relations/relations.ts'
import { isTagPath, tagEdgeKinds, TAG_PATHS, type TagStep } from './tag-paths.ts'

/** Each opt-in preset is a bounded sequence from a named block to result blocks. */
const BASIC_PATHS = {
  children: ['child'],
  descendants: ['tree'],
  secondBacklinks: ['refs', 'refs'],
  memberBacklinks: ['members', 'refs'],
  relatedBacklinks: ['related', 'refs'],
  backlinkContents: ['refs', 'tree'],
  descendantBacklinks: ['tree', 'refs'],
} as const
export const RELATION_PATHS = { ...BASIC_PATHS, ...TAG_PATHS }
export type RelationPath = keyof typeof RELATION_PATHS
export type RelationStep = (typeof BASIC_PATHS)[keyof typeof BASIC_PATHS][number]
export function isRelationPath(value: unknown): value is RelationPath {
  return typeof value === 'string' && Object.hasOwn(RELATION_PATHS, value)
}
const MEMBERS: readonly RelationKind[] = ['tag', 'belongsTo']
export function stepKinds(step: Exclude<RelationStep, 'child' | 'tree'>): readonly RelationKind[] {
  return step === 'refs' ? REFERENCE_KINDS : step === 'members' ? MEMBERS : [...REFERENCE_KINDS, ...MEMBERS]
}

export interface PathIndex {
  outgoing?: ReadonlyMap<string, readonly RelationEdge[]>
  parentOf?: ReadonlyMap<string, string | null>
}
type Find = (id: string) => Block | undefined
type Sources = (id: string) => ReadonlyMap<RelationKind, ReadonlySet<string>> | undefined

/** Never emit the starting block via a cycle. Distinct endpoints, not distinct paths. */
export function relationPathIds(
  from: string,
  path: RelationPath,
  find: Find,
  sources: Sources,
  index: PathIndex = {},
): Set<string> {
  const start = find(from)
  if (!start || start.id !== from || isDeleted(start)) return new Set()
  if (isTagPath(path)) {
    return hasList(start, 'tag') ? tagPathIds(start, TAG_PATHS[path], find, sources, index) : new Set()
  }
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

function tagPathIds(start: Block, steps: readonly TagStep[], find: Find, sources: Sources, index: PathIndex): Set<string> {
  const hits = new Set<string>()
  // The path is bounded by the preset. Transitive steps have their own worklist, never a recursive call per edge.
  function visit(block: Block, at: number, trail: readonly string[]): void {
    const step = steps[at]
    if (!step) return
    const next = (id: string | undefined | null): void => {
      if (!id || trail.includes(id)) return
      const b = find(id)
      if (!b || isDeleted(b)) return
      if (step === 'pages' && !hasList(b, 'page')) return
      if ((step === 'aliases' || step === 'aliasRefs' || step === 'toAlias') && !isDocTreeTarget(b)) return
      if ((step === 'blocks' || step === 'toBlock') && isDocTreeTarget(b)) return
      if (step === 'toTags' && !hasList(b, 'tag')) return
      if (at + 1 === steps.length) hits.add(id)
      else visit(b, at + 1, [...trail, id])
    }
    switch (step) {
      case 'parent':
        return next(index.parentOf?.get(block.id))
      case 'child':
      case 'tree':
      case 'blocks':
        if (!isPropDefBlock(block)) {
          walkForest(block.children, (b) => next(b.id), { childless: step === 'child' ? () => true : isPropDefBlock })
        }
        return
      case 'toAlias':
      case 'toBlock':
      case 'toTags': {
        const kinds = tagEdgeKinds(step)
        for (const e of index.outgoing?.get(block.id) ?? []) {
          if (kinds.includes(e.kind)) next(e.to)
        }
        return
      }
      case 'tags':
      case 'refs+': {
        // A member may itself cite another member. Only exclude the seed of this traversal.
        const kinds = tagEdgeKinds(step)
        const queue = new Set([block.id])
        if (step === 'tags') visit(block, at + 1, trail)
        for (const id of queue) {
          const byKind = sources(id)
          if (!byKind) continue
          for (const kind of kinds) {
            for (const source of byKind.get(kind) ?? []) {
              if (queue.has(source) || trail.includes(source)) continue
              const b = find(source)
              if (!b || isDeleted(b) || (step === 'tags' && !hasList(b, 'tag'))) continue
              queue.add(source)
              if (step === 'tags') visit(b, at + 1, [...trail, source])
              else hits.add(source)
            }
          }
        }
        return
      }
      default: {
        const byKind = sources(block.id)
        if (byKind) for (const kind of tagEdgeKinds(step)) for (const id of byKind.get(kind) ?? []) next(id)
      }
    }
  }
  visit(start, 0, [start.id])
  return hits
}
