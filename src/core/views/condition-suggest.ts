/**
 * **「添加条件」里现成的那些条件**：眼前这批结果里真有的标签、属性值、引用，各带条数。
 *
 * 挑中一条就是一条填好的条件，不用先选「标签」再选是哪个。只列这批结果里有的——
 * 点了一定有结果；要找没出现的，从属性名或问法进。
 */
import { readField, type FieldTable } from '../props/props.ts'
import type { TreeRow } from '../query/query-tree.ts'
import { quickFilterAtomId, type QuickFilterCandidate, type QuickFilterCandidates, type QuickFilterRow } from './quick-filter.ts'

export interface ConditionSuggestion {
  id: string
  label: string
  names?: readonly string[]
  group: 'dir/0-tags' | 'dir/0-values' | 'dir/0-refs'
  icon: string
  count: number
  row: TreeRow
  dir?: 'up'
}

/** 每一族最多列几条：再多就该打字找了 */
const PER_GROUP = 40

export function conditionSuggestions(
  records: readonly QuickFilterRow[],
  candidates: QuickFilterCandidates,
  o: {
    table: FieldTable
    /** 选项固定的属性（`select`）；`choices` 给它的选项名 */
    fields: readonly { id: string; label: string; kind?: string }[]
    choices: (propId: string) => readonly { id: string; label: string }[]
  },
): ConditionSuggestion[] {
  const from = (
    c: QuickFilterCandidate,
    group: ConditionSuggestion['group'],
    icon: string,
    row: (id: string) => TreeRow,
  ): ConditionSuggestion => {
    const id = quickFilterAtomId(c.atom)
    const names = [...(c.names ?? []), ...(c.also ?? [])]
    return { id: `${group}:${id}`, label: c.label, ...(names.length > 0 ? { names } : {}), group, icon, count: c.count, row: row(id) }
  }
  const values: ConditionSuggestion[] = []
  for (const f of o.fields) {
    // 块类型这类系统槽人人都有，列出来只占位置
    if (f.kind !== 'select' || f.id.startsWith('_')) continue
    const counts = new Map<string, number>()
    for (const r of records) {
      const { value } = readField(r.block, f.id, o.table)
      for (const v of Array.isArray(value) ? value : [value]) if (typeof v === 'string' && v !== '') counts.set(v, (counts.get(v) ?? 0) + 1)
    }
    if (counts.size === 0) continue
    // 按选项自己的顺序列（未开始 → 进行中 → 已完成），不按条数打乱
    for (const c of o.choices(f.id)) {
      const n = counts.get(c.id)
      if (n === undefined) continue
      values.push({
        id: `dir/0-values:${f.id}:${c.id}`,
        label: `${f.label} ${c.label}`,
        group: 'dir/0-values',
        icon: 'lucide:circle-dot',
        count: n,
        row: { kind: 'prop', field: f.id, op: 'eq', value: c.id },
      })
    }
  }
  return [
    ...candidates.tags.slice(0, PER_GROUP).map((c) => from(c, 'dir/0-tags', 'lucide:hash', (id) => ({ kind: 'tag', value: id }))),
    ...values.slice(0, PER_GROUP),
    ...candidates.refs.slice(0, PER_GROUP).map((c) => from(c, 'dir/0-refs', 'lucide:link', (id) => ({ kind: 'ref', target: id }))),
    ...candidates.pages
      .slice(0, PER_GROUP)
      .map((c): ConditionSuggestion => ({ ...from(c, 'dir/0-refs', 'lucide:file', (id) => ({ kind: 'is', target: id })), id: `page:${quickFilterAtomId(c.atom)}`, dir: 'up' })),
  ]
}
