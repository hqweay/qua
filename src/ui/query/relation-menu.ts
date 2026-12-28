import { t, type MsgId } from '../../core/infra/msg.ts'
import { isRefKind, REFERENCE_KINDS, type RefKind } from '../../core/relations/relations.ts'
import { isRelationPath, RELATION_PATHS, type RelationPath } from '../../core/query/relation-path.ts'
import { isTagPath, type TagPath } from '../../core/query/tag-paths.ts'
import type { TreeRow } from '../../core/query/query-tree.ts'
import type { DirOption } from '../chrome/dir-pick.ts'

type LabelId = RelationPath | RefKind | 'all' | 'tagged'

const examples: Partial<Record<RelationPath, MsgId>> = {
  secondBacklinks: 'ui.query.path.example.secondBacklinks',
  aliasBacklinkProperties: 'ui.query.path.example.aliasBacklinkProperties',
  recursiveBlockBacklinks: 'ui.query.path.example.recursiveBlockBacklinks',
  recursiveAliasBacklinks: 'ui.query.path.example.recursiveAliasBacklinks',
  secondAliasBacklinks: 'ui.query.path.example.secondAliasBacklinks',
  secondBlockBacklinks: 'ui.query.path.example.secondBlockBacklinks',
}
const hints: Partial<Record<RelationPath, MsgId>> = {
  pageDescendants: 'ui.query.path.descendantsHint',
  pageChildren: 'ui.query.path.childrenHint',
  tagParents: 'ui.query.path.tagParentsHint',
}

export function relationLabel(id: LabelId): string {
  return t(id === 'all' || id === 'tagged' || isRefKind(id)
    ? `ui.query.refkind.${id}`
    : `ui.query.path.${id}`)
}

export function relationExample(path: RelationPath): string | undefined {
  const key = examples[path]
  return key && t(key)
}

function option(id: LabelId, icon: string): DirOption {
  const row = { id, label: relationLabel(id), icon }
  if (!isRelationPath(id)) return row
  const hint = hints[id]
  const tip = relationExample(id)
  return { ...row, ...(hint && { hint: t(hint) }), ...(tip && { tip }) }
}

type GroupLabel = Extract<MsgId, `ui.query.path.group.${string}`>

function more(key: GroupLabel, icon: string, items: readonly LabelId[]): DirOption {
  return {
    id: key, label: t(key), icon, group: 'dir/related',
    children: items.map((id) => option(id, icon)),
  }
}

const direct = ['all', ...REFERENCE_KINDS] as const
const other = Object.keys(RELATION_PATHS).filter(isRelationPath).filter((id) => !isTagPath(id))

const common = ['pageDescendants', 'pageChildren', 'tagInline'] as const
const additional: readonly { title: GroupLabel; icon: string; paths: readonly TagPath[] }[] = [
  { title: 'ui.query.path.group.tagReferrers', icon: 'lucide:tags',
    paths: ['tagBacklinks', 'tagParents', 'tagProperty', 'tagBlockProperty'] },
  { title: 'ui.query.path.group.pageOutgoing', icon: 'lucide:arrow-up-right',
    paths: ['pageInlineAliases', 'pageInlineBlocks', 'pageTags'] },
  { title: 'ui.query.path.group.aliasIncoming', icon: 'lucide:file',
    paths: ['aliasProperties', 'aliasBacklinkProperties', 'secondAliasBacklinks', 'recursiveAliasBacklinks'] },
  { title: 'ui.query.path.group.blockIncoming', icon: 'lucide:file-text',
    paths: ['blockBacklinks', 'secondBlockBacklinks', 'recursiveBlockBacklinks'] },
]
export const tagPathGroups = [{ title: 'ui.query.path.common', paths: common } as const, ...additional]
export const tagPathOrder: readonly TagPath[] = tagPathGroups.flatMap<TagPath>((group) => group.paths)

export function tagPathSummary(paths: readonly TagPath[]): string {
  return t(paths.length === tagPathOrder.length ? 'ui.query.path.everyLabel' : 'ui.query.path.selected', { count: paths.length })
}

export function relationChoice(row: Extract<TreeRow, { kind: 'tag' | 'ref' }>): { current: string; label: string } {
  if (row.kind === 'tag') return { current: row.desc ? '' : 'tagged', label: t('ui.query.path.browse') }
  if (row.paths) return {
    current: row.paths.length === tagPathOrder.length ? 'allPaths' : 'multiPaths',
    label: tagPathSummary(row.paths),
  }
  if (row.kinds && row.kinds.length !== 1) return { current: 'multi', label: row.kinds.map(relationLabel).join('／') }
  const current = row.path ?? row.kinds?.[0] ?? 'all'
  return { current, label: relationLabel(current) }
}

export function relationOptions(scope: 'tag' | 'block' | 'any', actions: readonly DirOption[] = []): DirOption[] {
  if (scope !== 'tag') {
    const refs = direct.map((id) => option(id, 'lucide:link'))
    if (scope === 'any') return refs
    return [...refs, ...other.map((id) => ({ ...option(id, 'lucide:corner-down-right'), group: 'dir/related' }))]
  }
  return [
    option(common[0], 'lucide:list-tree'),
    option(common[1], 'lucide:list'),
    option(common[2], 'lucide:at-sign'),
    option('tagged', 'lucide:hash'),
    ...actions,
    ...additional.map(({ title, icon, paths }) => more(title, icon, paths)),
    more('ui.query.path.group.otherRefs', 'lucide:link', direct),
    more('ui.query.path.group.otherPlaces', 'lucide:corner-down-right', other),
  ]
}
