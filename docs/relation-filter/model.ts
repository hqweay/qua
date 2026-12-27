import { isDocTreeTarget as isAlias } from '../../src/core/doctree/doc-tree.ts'
import { displayNameOf } from '../../src/core/identity/alias.ts'
import { childrenOfIndex, relationsFrom, relationsTo, type Index } from '../../src/core/infra/index-port.ts'
import { hasList, type Block } from '../../src/core/model/model.ts'
import { REFERENCE_KINDS, type RelationEdge, type RelationKind } from '../../src/core/relations/relations.ts'

export type Hit = { id: string; path: { id: string; via: string }[] }
export type RuleScope = 'tag' | 'pages' | 'aliases'
type Step = (index: Index, starts: readonly Hit[]) => Hit[]
type Rule = { id: number; name: string; description: string; scope: RuleScope; run: Step }

const edgeNames: Record<RelationKind, [string, string]> = {
  inline: ['正文引用者', '正文引用'],
  tagMention: ['行内标签提及者', '行内标签提及'],
  property: ['属性引用者', '属性引用'],
  cites: ['摘录引用者', '摘录来源'],
  tag: ['标签成员', '分类标签'],
  belongsTo: ['子标签', '上级标签'],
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
    for (const child of getChildren(start.id)) append(out, start, child.id, '直接子块')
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
    if (parent) append(out, source, parent, '直接父块')
  }
  return [...out.values()]
}

export const rules: readonly Rule[] = [
  { id: 1, scope: 'tag', name: '包含于父块', description: '找出引用这个标签或其子标签的记录，再向上取一级父块。', run: parents },
  { id: 2, scope: 'tag', name: '包含于子标签', description: '找出引用这个标签或任意层级子标签的块。', run: tagReferrers },
  { id: 3, scope: 'tag', name: '内联引用', description: '找出正文里直接引用或用行内标签提及它的块。',
    run: (i, s) => follow(i, s, inline) },
  { id: 4, scope: 'tag', name: '别名属性引用', description: '找出引用属性直接指向这个标签的块。', run: properties },
  { id: 5, scope: 'tag', name: '块属性引用', description: '找出引用属性指向标签下普通内容块的记录。',
    run: (i, s) => properties(i, ordinaryTree(i, s)) },
  { id: 6, scope: 'pages', name: '页面直接子块', description: '只看作品页下的第一层记录。', run: children },
  { id: 7, scope: 'pages', name: '页面递归子块', description: '查看作品页下的全部记录，包括每一集下面的看番笔记和吐槽。', run: tree },
  { id: 8, scope: 'pages', name: '页面内联别名', description: '查看作品页正文里引用的页面和标签。',
    run: (i, s) => follow(i, s, inline, 'out', isAlias) },
  { id: 9, scope: 'pages', name: '页面标签', description: '查看作品页还打了哪些分类标签，排除起点标签。',
    run: (i, s) => follow(i, s, ['tag'], 'out', b => hasList(b, 'tag')) },
  { id: 10, scope: 'pages', name: '页面内联块引用', description: '查看作品页正文里引用的普通块，包括取过名字的普通块。',
    run: (i, s) => follow(i, s, inline, 'out', b => !isAlias(b)) },
  { id: 11, scope: 'aliases', name: '递归直接反链别名属性', description: '先找引用它的页面或标签，再找通过属性引用这些页面或标签的记录。',
    run: (i, s) => properties(i, follow(i, s, REFERENCE_KINDS, 'in', isAlias)) },
  { id: 12, scope: 'aliases', name: '直接反链别名属性', description: '只找通过引用属性直接指向所选页面或标签的记录。', run: properties },
  { id: 13, scope: 'pages', name: '直接反链块', description: '找出直接引用作品页下普通块的记录。',
    run: (i, s) => backlinks(i, ordinaryTree(i, s)) },
  { id: 14, scope: 'pages', name: '递归反链块', description: '从作品页下的普通块逐层反查，保留每一层的引用者。',
    run: (i, s) => recursive(i, ordinaryTree(i, s)) },
  { id: 15, scope: 'aliases', name: '递归反链别名', description: '从所选页面或标签逐层反查，保留每一层的引用者。', run: recursive },
  { id: 16, scope: 'aliases', name: '反链的反链别名', description: '从所选页面或标签连续反查两次，只看第二层结果。', run: twice },
  { id: 17, scope: 'pages', name: '反链的反链块', description: '从作品页下的普通块连续反查两次，只看第二层结果。',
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
