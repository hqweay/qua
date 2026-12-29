import { REFERENCE_KINDS, type RelationKind } from '../relations/relations.ts'

/** Steps run left to right, starting at the selected tag. Both query engines use this order. */
export const TAG_PATHS = {
  tagParents: ['tags', 'refs', 'parent'],
  tagBacklinks: ['tags', 'refs'],
  tagInline: ['inline'],
  tagProperty: ['property'],
  tagBlockProperty: ['blocks', 'property'],
  pageChildren: ['pages', 'child'],
  pageDescendants: ['pages', 'tree'],
  pageInlineAliases: ['pages', 'toAlias'],
  pageTags: ['pages', 'toTags'],
  pageInlineBlocks: ['pages', 'toBlock'],
  aliasBacklinkProperties: ['aliases', 'aliasRefs', 'property'],
  aliasProperties: ['aliases', 'property'],
  blockBacklinks: ['pages', 'blocks', 'refs'],
  recursiveBlockBacklinks: ['pages', 'blocks', 'refs+'],
  recursiveAliasBacklinks: ['aliases', 'refs+'],
  secondAliasBacklinks: ['aliases', 'refs', 'refs'],
  secondBlockBacklinks: ['pages', 'blocks', 'refs', 'refs'],
} as const

export type TagPath = keyof typeof TAG_PATHS
export type TagStep = (typeof TAG_PATHS)[TagPath][number]

const INLINE: readonly RelationKind[] = ['inline', 'tagMention']
export function tagEdgeKinds(step: Exclude<TagStep, 'child' | 'tree' | 'blocks' | 'parent'>): readonly RelationKind[] {
  switch (step) {
    case 'tags': return ['belongsTo']
    case 'pages':
    case 'aliases':
    case 'toTags': return ['tag']
    case 'inline':
    case 'toAlias':
    case 'toBlock': return INLINE
    case 'property': return ['property']
    case 'aliasRefs':
    case 'refs':
    case 'refs+': return REFERENCE_KINDS
  }
}

export function isTagPath(value: unknown): value is TagPath {
  return typeof value === 'string' && Object.hasOwn(TAG_PATHS, value)
}
