/** 复习与管理共用的时间说法。 */
import { t } from '../../core/infra/msg.ts'
import type { CardRow } from '../../core/cards/rows.ts'
import { dueFrom } from '../../core/cards/schedule.ts'
import { dateOfMs, dayStartMs } from '../../core/identity/journal.ts'

const MIN = 60_000
const DAY = 86_400_000

/** 隔多久（评分按钮上的那行小字） */
export function gapText(ms: number, days: number): string {
  if (days < 1) return ms < 60 * MIN ? t('ui.card.inMin', { n: Math.max(1, Math.round(ms / MIN)) }) : t('ui.card.inHour', { n: Math.round(ms / (60 * MIN)) })
  if (days < 60) return t('ui.card.inDay', { n: days })
  if (days < 365) return t('ui.card.inMonth', { n: Math.round(days / 30) })
  return t('ui.card.inYear', { n: Math.round((days / 365) * 10) / 10 })
}

/** 管理页「下次」那一格 */
export function dueText(row: CardRow, now: number): string {
  if (row.paused) return t('ui.card.paused')
  if (!row.memory) return t('ui.card.fresh')
  const from = dueFrom(row.memory)
  if (from <= now) return t('ui.card.dueNow')
  const days = Math.round((dayStartMs(dateOfMs(from)) - dayStartMs(dateOfMs(now))) / DAY)
  if (days === 0) return gapText(from - now, 0)
  return days === 1 ? t('ui.card.tomorrow') : gapText(from - now, days)
}
