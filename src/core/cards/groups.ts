/**
 * **把卡片分成一组一组**（纯函数）：选范围、管理页、侧栏卡片都用这一份。
 *
 * 每组带着自己的范围，点哪组就能复习哪组。空组不出现。
 */
import { t } from '../infra/msg.ts'
import { dateOfMs, shiftISO } from '../identity/journal.ts'
import type { CardScope } from './queue.ts'
import type { CardRow } from './rows.ts'
import { dueFrom } from './schedule.ts'

/** 资料库的一篇：名字与下级（由装配层从目录投影过来） */
export interface DocNode {
  id: string
  title: string
  kids: readonly DocNode[]
}

export type CardGroupBy = 'doc' | 'tag' | 'due' | 'at' | 'created' | 'none'
export const CARD_GROUPS: readonly CardGroupBy[] = ['doc', 'tag', 'due', 'at', 'created', 'none']

export interface CardGroup {
  key: string
  icon: 'folder' | 'doc' | 'day' | 'tag' | 'date'
  label: string
  /** 直接在这一组里的 */
  rows: CardRow[]
  kids: CardGroup[]
  /** 可以拿去复习的范围；按日期分的组没有固定范围，用卡片清单代替 */
  scope: CardScope
}

/** 一组连同下级的全部卡 */
export function rowsOfGroup(g: CardGroup): CardRow[] {
  return g.kids.length === 0 ? g.rows : [...g.rows, ...g.kids.flatMap(rowsOfGroup)]
}

function by<K>(rows: readonly CardRow[], keyOf: (r: CardRow) => K): Map<K, CardRow[]> {
  const out = new Map<K, CardRow[]>()
  for (const r of rows) {
    const k = keyOf(r)
    const list = out.get(k)
    if (list) list.push(r)
    else out.set(k, [r])
  }
  return out
}

const monthLabel = (month: string): string => t('ui.card.month', { y: month.slice(0, 4), m: Number(month.slice(5)) })
const monthScope = (month: string): CardScope => ({ k: 'days', from: `${month}-01`, to: `${month}-31` })

function docGroups(rows: readonly CardRow[], docs: readonly DocNode[]): CardGroup[] {
  const rest = by(rows.filter((r) => r.day === undefined), (r) => r.home)
  const take = (n: DocNode): CardGroup | null => {
    const kids = n.kids.map(take).filter((g) => g !== null)
    const own = rest.get(n.id) ?? []
    rest.delete(n.id)
    if (own.length + kids.length === 0) return null
    return { key: n.id, icon: n.kids.length > 0 ? 'folder' : 'doc', label: n.title, rows: own, kids, scope: { k: 'doc', id: n.id } }
  }
  const out = docs.map(take).filter((g) => g !== null)
  const days = rows.filter((r) => r.day !== undefined)
  if (days.length > 0) {
    const months = [...by(days, (r) => r.day!.slice(0, 7))].sort(([a], [b]) => (a < b ? 1 : -1))
    out.push({
      key: 'days',
      icon: 'day',
      label: t('ui.card.journal'),
      rows: [],
      kids: months.map(([m, list]) => ({
        key: `m:${m}`,
        icon: 'day' as const,
        label: monthLabel(m),
        rows: list.sort((a, b) => (a.day! < b.day! ? 1 : a.day! > b.day! ? -1 : a.seq - b.seq)),
        kids: [],
        scope: monthScope(m),
      })),
      scope: { k: 'days', from: '0000-01-01', to: '9999-12-31' },
    })
  }
  if (rest.size > 0) {
    const pages = [...rest].map(([id, list]): CardGroup => ({ key: id, icon: 'doc', label: list[0]!.homeTitle || t('ui.card.untitled'), rows: list, kids: [], scope: { k: 'doc', id } }))
    out.push({ key: 'pages', icon: 'folder', label: t('ui.card.pages'), rows: [], kids: pages, scope: { k: 'cards', ids: pages.flatMap((p) => p.rows.map((r) => r.id)) } })
  }
  return out
}

function tagGroups(rows: readonly CardRow[], nameOf: (id: string) => string | undefined): CardGroup[] {
  const map = new Map<string, CardRow[]>()
  const bare: CardRow[] = []
  for (const r of rows) {
    const ids = new Set([...r.tags, ...r.inlineTags].filter((id) => nameOf(id) !== undefined))
    if (ids.size === 0) bare.push(r)
    for (const id of ids) map.set(id, [...(map.get(id) ?? []), r])
  }
  const out = [...map]
    .map(([id, list]): CardGroup => ({ key: id, icon: 'tag', label: nameOf(id)!, rows: list, kids: [], scope: { k: 'tag', id } }))
    .sort((a, b) => b.rows.length - a.rows.length || a.label.localeCompare(b.label))
  if (bare.length > 0) out.push({ key: 'bare', icon: 'tag', label: t('ui.card.noTag'), rows: bare, kids: [], scope: { k: 'cards', ids: bare.map((r) => r.id) } })
  return out
}

/** 某一刻落在哪一档：今天、昨天、明天、本月、上个月，再远按月份 */
function dayBucket(ms: number, today: string): { key: string; label: string; ord: string } {
  const day = dateOfMs(ms)
  if (day === today) return { key: 'today', label: t('ui.card.today'), ord: today }
  if (day === shiftISO(today, -1)) return { key: 'yesterday', label: t('ui.card.yesterday'), ord: day }
  if (day === shiftISO(today, 1)) return { key: 'tomorrow', label: t('ui.card.tomorrow'), ord: day }
  const month = day.slice(0, 7)
  if (month === today.slice(0, 7)) {
    return day < today
      ? { key: 'month-past', label: t('ui.card.monthPast'), ord: `${month}-00` }
      : { key: 'month-next', label: t('ui.card.monthNext'), ord: `${month}-99` }
  }
  const prev = shiftISO(`${today.slice(0, 7)}-01`, -1).slice(0, 7)
  return { key: month, label: month === prev ? t('ui.card.lastMonth') : monthLabel(month), ord: `${month}-50` }
}

function dateGroups(rows: readonly CardRow[], groupBy: 'due' | 'at' | 'created', now: number): CardGroup[] {
  const today = dateOfMs(now)
  const map = new Map<string, { label: string; ord: string; rows: CardRow[] }>()
  const put = (key: string, label: string, ord: string, r: CardRow): void => {
    const g = map.get(key)
    if (g) g.rows.push(r)
    else map.set(key, { label, ord, rows: [r] })
  }
  for (const r of rows) {
    const ms = groupBy === 'due' ? (r.memory ? dueFrom(r.memory) : undefined) : groupBy === 'at' ? r.at : r.created
    if (ms === undefined) put('never', t('ui.card.fresh'), groupBy === 'due' ? '9999-99-99' : '0000', r)
    // 拖了几天的也归到今天：它们就是今天要做的
    else if (groupBy === 'due' && dateOfMs(ms) <= today) put('today', t('ui.card.today'), today, r)
    else {
      const b = dayBucket(ms, today)
      put(b.key, b.label, b.ord, r)
    }
  }
  const dir = groupBy === 'due' ? 1 : -1
  return [...map]
    .sort(([, a], [, b]) => (a.ord < b.ord ? -dir : a.ord > b.ord ? dir : 0))
    .map(([key, g]) => ({ key, icon: 'date', label: g.label, rows: g.rows, kids: [], scope: { k: 'cards', ids: g.rows.map((r) => r.id) } }))
}

export interface GroupEnv {
  docs: readonly DocNode[]
  tagName: (id: string) => string | undefined
  now: number
}

export function groupCards(rows: readonly CardRow[], groupBy: CardGroupBy, env: GroupEnv): CardGroup[] {
  switch (groupBy) {
    case 'doc':
      return docGroups(rows, env.docs)
    case 'tag':
      return tagGroups(rows, env.tagName)
    case 'due':
    case 'at':
    case 'created':
      return dateGroups(rows, groupBy, env.now)
    case 'none':
      return rows.length === 0 ? [] : [{ key: 'all', icon: 'folder', label: t('ui.card.all'), rows: [...rows], kids: [], scope: { k: 'all' } }]
  }
}
