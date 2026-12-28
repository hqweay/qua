import { isDocTreeTarget as isAlias } from '../../src/core/doctree/doc-tree.ts'
import { displayNameOf } from '../../src/core/identity/alias.ts'
import { childrenOfIndex, relationsFrom, relationsTo, type Index } from '../../src/core/infra/index-port.ts'
import { hasList, type Block } from '../../src/core/model/model.ts'
import { REFERENCE_KINDS, type RelationEdge, type RelationKind } from '../../src/core/relations/relations.ts'
import { relationLabel } from '../../src/ui/query/relation-menu.ts'

export type Hit = { id: string; path: { id: string; via: string }[] }
export type RuleScope = 'tag' | 'pages' | 'aliases'
type Step = (index: Index, starts: readonly Hit[]) => Hit[]
type Rule = { id: number; name: string; description: string; scope: RuleScope; run: Step }

const edgeNames: Record<RelationKind, [string, string]> = {
  inline: ['正文引用者', '正文引用'],
  tagMention: ['正文里提到这个标签', '正文里写了 #标签'],
  property: ['属性引用者', '属性引用'],
  cites: ['摘录引用者', '摘录来源'],
  tag: ['标签成员', '分类标签'],
  belongsTo: ['下级标签', '上级标签'],
  annotates: ['批注来源', '批注指向'],
}

export function edgeLabel(index: Index, edge: RelationEdge, direction: 'in' | 'out'): string {
  const field = edge.kind === 'property' && edge.propId ? index.blocks.get(edge.propId) : undefined
  const via = edgeNames[edge.kind][direction === 'in' ? 0 : 1]
  return field ? `${via} · ${displayNameOf(field)}` : via
}

function append(out: Map<string, Hit>, from: Hit, id: string, via: string) {
  if (out.has(id) || from.path.some(step => step.id === id)) return
  out.set(id, { id, path: [...from.path, { id, via }] })
}

function follow(
  index: Index, starts: readonly Hit[], kinds: readonly RelationKind[],
  direction: 'in' | 'out' = 'in', accept?: (block: Block) => boolean,
): Hit[] {
  const incoming = direction === 'in'
  const edges = incoming ? relationsTo : relationsFrom
  const out = new Map<string, Hit>()
  for (const start of starts) {
    for (const edge of edges(index, start.id)) {
      if (!kinds.includes(edge.kind)) continue
      const block = index.blocks.get(incoming ? edge.from : edge.to)
      if (!block || (accept && !accept(block))) continue
      append(out, start, block.id, edgeLabel(index, edge, direction))
    }
  }
  return [...out.values()]
}

function descendants(index: Index, starts: readonly Hit[], step: Step): Hit[] {
  // 起点也可能是其他起点的引用者。防止重复展开不能顺带排除合法结果。
  const expanded = new Set<string>()
  const hits = new Map<string, Hit>()
  const queue = [...starts]
  for (const start of queue) {
    if (expanded.has(start.id)) continue
    expanded.add(start.id)
    for (const hit of step(index, [start])) {
      if (hits.has(hit.id)) continue
      hits.set(hit.id, hit)
      queue.push(hit)
    }
  }
  return [...hits.values()]
}

const children: Step = (index, starts) => {
  const getChildren = childrenOfIndex(index)
  const out = new Map<string, Hit>()
  for (const start of starts) {
    for (const child of getChildren(start.id)) append(out, start, child.id, '直接下一层')
  }
  return [...out.values()]
}

const backlinks: Step = (index, starts) => follow(index, starts, REFERENCE_KINDS)
const properties: Step = (index, starts) => follow(index, starts, ['property'])
const tree: Step = (index, starts) => descendants(index, starts, children)
const ordinaryTree: Step = (index, starts) => tree(index, starts).filter(h => !isAlias(index.blocks.get(h.id)))
const recursive: Step = (index, starts) => descendants(index, starts, backlinks)
const twice: Step = (index, starts) => backlinks(index, backlinks(index, starts))
const inline = ['inline', 'tagMention'] as const

const tagReferrers: Step = (index, starts) => {
  const subTags = descendants(index, starts, (i, s) => follow(i, s, ['belongsTo'], 'in', b => hasList(b, 'tag')))
  return backlinks(index, [...starts, ...subTags])
}

const parents: Step = (index, starts) => {
  const out = new Map<string, Hit>()
  for (const source of tagReferrers(index, starts)) {
    const parent = index.parentOf.get(source.id)
    if (parent) append(out, source, parent, '上一层')
  }
  return [...out.values()]
}

export const rules: readonly Rule[] = [
  { id: 1, scope: 'tag', name: relationLabel('tagParents'), description: '先找提到这个标签或下级标签的笔记，再看它们上一层的内容。', run: parents },
  { id: 2, scope: 'tag', name: relationLabel('tagBacklinks'), description: '找提到这个标签或下级标签的笔记。', run: tagReferrers },
  { id: 3, scope: 'tag', name: relationLabel('tagInline'), description: '找正文里写到这个标签的内容。',
    run: (i, s) => follow(i, s, inline) },
  { id: 4, scope: 'tag', name: relationLabel('tagProperty'), description: '找属性里选了这个标签的内容。', run: properties },
  { id: 5, scope: 'tag', name: relationLabel('tagBlockProperty'), description: '找属性里选了直接写在这个标签下面的笔记的内容。',
    run: (i, s) => properties(i, ordinaryTree(i, s)) },
  { id: 6, scope: 'pages', name: relationLabel('pageChildren'), description: '只看带这个标签的页面里的第一层笔记。', run: children },
  { id: 7, scope: 'pages', name: relationLabel('pageDescendants'), description: '看带这个标签的页面里的全部层级笔记，包括缩进记录。', run: tree },
  { id: 8, scope: 'pages', name: relationLabel('pageInlineAliases'), description: '查看这些页面正文里提到的页面或标签。',
    run: (i, s) => follow(i, s, inline, 'out', isAlias) },
  { id: 9, scope: 'pages', name: relationLabel('pageTags'), description: '查看这些页面还带了哪些标签。',
    run: (i, s) => follow(i, s, ['tag'], 'out', b => hasList(b, 'tag')) },
  { id: 10, scope: 'pages', name: relationLabel('pageInlineBlocks'), description: '查看这些页面正文里提到的笔记。',
    run: (i, s) => follow(i, s, inline, 'out', b => !isAlias(b)) },
  { id: 11, scope: 'aliases', name: relationLabel('aliasBacklinkProperties'), description: '周报提到《月球便利店》。摘记的属性里选了周报，这里找摘记。',
    run: (i, s) => properties(i, follow(i, s, REFERENCE_KINDS, 'in', isAlias)) },
  { id: 12, scope: 'aliases', name: relationLabel('aliasProperties'), description: '周报的属性里选了《月球便利店》。这里找周报。', run: properties },
  { id: 13, scope: 'pages', name: relationLabel('blockBacklinks'), description: '找直接提到这些页面里的笔记的内容。',
    run: (i, s) => backlinks(i, ordinaryTree(i, s)) },
  { id: 14, scope: 'pages', name: relationLabel('recursiveBlockBacklinks'), description: '找直接或隔多层提到这些页面里笔记的内容。',
    run: (i, s) => recursive(i, ordinaryTree(i, s)) },
  { id: 15, scope: 'aliases', name: relationLabel('recursiveAliasBacklinks'), description: '找直接或隔多层提到这些页面或标签的内容。', run: recursive },
  { id: 16, scope: 'aliases', name: relationLabel('secondAliasBacklinks'), description: '只找隔一层提到页面或标签的内容。周报提到一页。摘记又提到周报，这里找摘记。', run: twice },
  { id: 17, scope: 'pages', name: relationLabel('secondBlockBacklinks'), description: '只找隔一层提到页面里笔记的内容。周报提到一条笔记，另一条记录又提到周报。这里找隔一层的结果。',
    run: (i, s) => twice(i, ordinaryTree(i, s)) },
]

export function candidates(index: Index, tagId: string, scope: RuleScope): Hit[] {
  if (!hasList(index.blocks.get(tagId), 'tag')) return []
  const start = [{ id: tagId, path: [{ id: tagId, via: '' }] }]
  if (scope === 'tag') return start
  return follow(index, start, ['tag'], 'in', scope === 'aliases' ? isAlias : b => hasList(b, 'page'))
}

export function evaluate(index: Index, tagId: string, ruleId: number, memberId?: string): Hit[] {
  const rule = rules.find(item => item.id === ruleId)
  if (!rule) return []
  const starts = candidates(index, tagId, rule.scope)
  const scoped = memberId && rule.scope !== 'tag' ? starts.filter(b => b.id === memberId) : starts
  return rule.run(index, scoped)
}

export function evaluateUnion(index: Index, tagId: string, ruleIds: readonly number[], memberId?: string): Hit[] {
  const hits = new Map<string, Hit>()
  for (const ruleId of ruleIds) {
    for (const hit of evaluate(index, tagId, ruleId, memberId)) {
      if (!hits.has(hit.id)) hits.set(hit.id, hit)
    }
  }
  return [...hits.values()]
}
