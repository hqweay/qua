/** 分组和排序有哪些可选：反链面板与查询块共用一份，免得同一个词在两处有两种排法 */
import { t } from '../../core/infra/msg.ts'
import { groupChoicesOf, PAGE_COLUMN, type SortKey, type ViewRecord } from '../../core/index.ts'
import type { PropKind } from '../../core/props/props.ts'
import { PROP_KIND_ICONS } from '../block-ui/props-chrome.ts'
import type { ArrangeAxis, ArrangeOption } from './arrange-panel.ts'

export interface ArrangeField {
  id: string
  label: string
  kind?: string
  names?: readonly string[]
  count?: number
}

const isKind = (k: string | undefined): k is PropKind => k !== undefined && k in PROP_KIND_ICONS

/** 组与分组选项的图标：看字段是什么，不看值 */
export function groupIcon(key: string, kind: string | undefined): string {
  if (key === PAGE_COLUMN) return 'lucide:file'
  if (key === '_tags') return 'lucide:hash'
  return isKind(kind) ? PROP_KIND_ICONS[kind] : 'lucide:list'
}

export function groupAxisOf(o: {
  current: string
  records: readonly ViewRecord[]
  fields: readonly ArrangeField[]
  cardinalityOf: (id: string) => 'one' | 'many'
  /** 多值属性在这张看法里怎么办：大纲归到第一个；看板没法拖，只列不选；表格每组各出现一次 */
  multi: 'first' | 'off' | 'each'
  extra?: readonly ArrangeOption[]
  pick: (key: string) => void
}): ArrangeAxis {
  const options = groupChoicesOf(o.records, { fields: o.fields, cardinalityOf: o.cardinalityOf }).map(
    (c): ArrangeOption => ({
      id: c.key,
      label: c.label,
      icon: groupIcon(c.key, o.fields.find((f) => f.id === c.key)?.kind),
      count: c.count,
      ...(c.names !== undefined ? { names: c.names } : {}),
      ...(c.multi && o.multi === 'off' ? { disabled: true, tip: t('ui.query.group.multiCards').replace(/^ · /, '') } : {}),
      ...(c.multi && o.multi === 'first' ? { tip: t('ui.view.arrange.multi') } : {}),
    }),
  )
  // 块类型这类系统槽人人都有、分了也没用：排到自己建的属性后面
  const system = (x: ArrangeOption): number => (x.id.startsWith('_') && x.id !== '_tags' && x.id !== '_date' ? 1 : 0)
  options.sort((a, b) => system(a) - system(b))
  const all = [...(o.extra ?? []), ...options]
  // 正按它分着组、这批结果里却一条都没填：照样列出来，否则看不出现在按什么分的
  if (o.current !== '' && !all.some((x) => x.id === o.current)) {
    all.unshift({ id: o.current, label: o.fields.find((f) => f.id === o.current)?.label ?? t('ui.query.fieldMissing'), count: 0 })
  }
  return { current: o.current, none: t('ui.view.arrange.none'), options: all, pick: o.pick }
}

const BUILT_IN_SORTS: readonly { id: string; label: () => string }[] = [
  { id: 'created', label: () => t('ui.query.sortKey.created') },
  { id: 'modified', label: () => t('ui.query.sortKey.modified') },
  { id: '_date', label: () => t('ui.query.sortKey.date') },
  { id: 'refCount', label: () => t('ui.query.sortKey.refCount') },
  { id: 'random', label: () => t('ui.query.sortKey.random') },
]

/** 这几种「多的、新的在前」才是想看的；属性按名字、大小从小到大 */
const NEWEST_FIRST = new Set(['created', 'modified', '_date', 'refCount'])

export function sortAxisOf(o: {
  keys: readonly SortKey[]
  fields: readonly ArrangeField[]
  write: (next: SortKey[]) => void
  multi?: () => void
}): ArrangeAxis {
  const builtIn: ArrangeOption[] = BUILT_IN_SORTS.map((x) => ({ id: x.id, label: x.label() }))
  const known = new Set(builtIn.map((x) => x.id))
  const props = o.fields
    .filter((f) => !known.has(f.id))
    .sort((a, b) => (b.count ?? 0) - (a.count ?? 0))
    .map((f): ArrangeOption => ({
      id: f.id,
      label: f.label,
      ...(f.names !== undefined ? { names: f.names } : {}),
      ...(isKind(f.kind) ? { icon: PROP_KIND_ICONS[f.kind] } : {}),
      ...(f.count !== undefined ? { count: f.count } : {}),
    }))
  const only = o.keys.length === 1 ? o.keys[0]! : undefined
  return {
    current: only?.by ?? '',
    none: t('ui.view.arrange.natural'),
    options: [...builtIn, ...props],
    ...(o.keys.length > 1 ? { custom: t('ui.view.sort.custom') } : {}),
    ...(only && only.by !== 'random' ? { dir: only.dir } : {}),
    ...(o.multi ? { multi: o.multi } : {}),
    pick: (id) => {
      if (id === '') o.write([])
      else if (only?.by === id && id !== 'random') o.write([{ by: id, dir: only.dir === 'desc' ? 'asc' : 'desc' }])
      else o.write([{ by: id, dir: NEWEST_FIRST.has(id) ? 'desc' : 'asc' }])
    },
  }
}

/**
 * 按钮上的提示：此刻按什么分、按什么排；都没设是空串。
 *
 * 抬头每条库通知（含打字）都会来问：只解析用到的那一两个名字，不许在这里数结果、扫字段。
 */
export function arrangeText(group: string, keys: readonly SortKey[], labelOf: (id: string) => string): string {
  const name = (id: string): string => BUILT_IN_SORTS.find((x) => x.id === id)?.label() ?? labelOf(id)
  const by = group === '' ? '' : group === PAGE_COLUMN ? t('ui.query.group.pageKey') : group === '_tags' ? t('ui.query.group.tagsKey') : labelOf(group)
  const only = keys.length === 1 ? keys[0]! : undefined
  const sort =
    keys.length > 1 ? t('ui.view.sort.custom') : only ? `${name(only.by)}${only.by === 'random' ? '' : only.dir === 'desc' ? ' ↓' : ' ↑'}` : ''
  return [by === '' ? '' : t('ui.view.arrange.byGroup', { name: by }), sort].filter((x) => x !== '').join(' · ')
}
