/** 闪卡的库级偏好：跟着库走，换台机器打开同一个库还在。 */
import { CARD_GROUPS, type CardGroupBy } from './groups.ts'
import type { QuizRest } from './masks.ts'
import type { CardMode, CardScope } from './queue.ts'

export interface CardPrefs {
  /** 每天最多学几张新卡 */
  newPerDay: number
  /** 到期那天还记得的概率；越高复习越勤 */
  retention: number
  mode: CardMode
  groupBy: CardGroupBy
  /** 点「复习」开在哪：悬浮窗或页签 */
  place: 'float' | 'tab'
  /** 备注什么时候出来：跟着答案，还是按了才看 */
  notes: 'answer' | 'ask'
  /** 考一处遮挡／挖空时另外几处怎么办；图和行上自己定过的不看这里 */
  maskRest: QuizRest
  clozeRest: QuizRest
  /** 写卡时顺手加的标签：双向卡一个、它下面的单向卡一个；空串 ＝ 这一种不加 */
  autoTag: boolean
  tagBoth: string
  tagUnder: string
}

/** 「存为常用」的一份范围 */
export interface CardPick {
  id: string
  name: string
  scopes: CardScope[]
}

export const DEFAULT_CARD_PREFS: CardPrefs = { newPerDay: 20, retention: 0.9, mode: 'due', groupBy: 'doc', place: 'float', notes: 'answer', maskRest: 'hide', clozeRest: 'show', autoTag: false, tagBoth: '', tagUnder: '' }
export const CARD_RETENTIONS = [0.8, 0.85, 0.9, 0.95] as const

export function normalizeCardPrefs(raw: unknown): CardPrefs {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const d = DEFAULT_CARD_PREFS
  return {
    newPerDay: typeof o.newPerDay === 'number' && Number.isInteger(o.newPerDay) && o.newPerDay >= 0 && o.newPerDay <= 9999 ? o.newPerDay : d.newPerDay,
    retention: typeof o.retention === 'number' && o.retention >= 0.7 && o.retention <= 0.97 ? o.retention : d.retention,
    mode: o.mode === 'order' ? 'order' : 'due',
    groupBy: (CARD_GROUPS as readonly unknown[]).includes(o.groupBy) ? (o.groupBy as CardGroupBy) : d.groupBy,
    place: o.place === 'tab' ? 'tab' : 'float',
    notes: o.notes === 'ask' ? 'ask' : 'answer',
    maskRest: o.maskRest === 'show' ? 'show' : 'hide',
    clozeRest: o.clozeRest === 'hide' ? 'hide' : 'show',
    autoTag: o.autoTag === true,
    tagBoth: typeof o.tagBoth === 'string' ? o.tagBoth.trim() : '',
    tagUnder: typeof o.tagUnder === 'string' ? o.tagUnder.trim() : '',
  }
}

const str = (v: unknown): v is string => typeof v === 'string' && v !== ''

export function isCardScope(v: unknown): v is CardScope {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  if (o.k === 'all') return true
  if (o.k === 'doc' || o.k === 'tag') return str(o.id)
  if (o.k === 'days') return str(o.from) && str(o.to)
  return o.k === 'cards' && Array.isArray(o.ids) && o.ids.every(str)
}

export function normalizeCardPicks(raw: unknown): CardPick[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((x): x is CardPick => {
    const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>
    return str(o.id) && str(o.name) && Array.isArray(o.scopes) && o.scopes.length > 0 && o.scopes.every(isCardScope)
  })
}
