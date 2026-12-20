/**
 * **系统日历的记录投影**：把「日记」与「带日期属性的块」收成一份给日历视图读的记录。
 *
 * 单一来源：日记走 `{role:'journal'}` 与 `journalWrittenDates()`，日期块走属性定义块
 * （`_kind === 'date'`）上的非空值；不造新的日历实体，也不缓存第二份索引。
 * 所有记录把日期值放进同一个合成键 `SYSTEM_CALENDAR_DATE_KEY`，让同一台日历视图
 * 可以混合渲染两种来源（普通日期字段仍保留在 `values` 里供后续属性显示）。
 */
import { prop, type Block, type BlockProps } from '../model/model.ts'
import { plainText } from '../model/runs.ts'
import { isJournal, isJournalDate, journalDate } from '../identity/journal.ts'
import type { KbClient } from '../kb/types.ts'
import type { QueryNode } from '../query/query.ts'
import type { ViewRecord } from './records.ts'
import { timeValueOf } from './time-value.ts'

/** 合成日期键：不是用户属性，只活在这一次投影的记录里 */
export const SYSTEM_CALENDAR_DATE_KEY = 'core/calendar-system-date'

function makeRecord(block: Block, kb: KbClient, raw: string): ViewRecord {
  const values: BlockProps = { ...(block.props ?? {}), [SYSTEM_CALENDAR_DATE_KEY]: raw }
  return {
    block,
    path: kb.pathOf(block.id).slice(0, -1),
    title: plainText(block.content),
    tags: kb.tagsOf(block.id),
    values,
    ...(kb.readFieldOf
      ? { read: (key: string) => (key === SYSTEM_CALENDAR_DATE_KEY ? raw : kb.readFieldOf!(block, key)) }
      : {}),
  }
}

/**
 * 这一张系统日历的全部记录：写过的日记天在前，带日期属性的内容块在后。
 *
 * 只读（`query`/`propDefs`/`journalWrittenDates`/`pathOf`），不写库、不落盘。
 */
export function systemCalendarRecords(kb: KbClient): ViewRecord[] {
  const out: ViewRecord[] = []
  const seen = new Set<string>()

  const written = new Set(kb.journalWrittenDates())
  for (const hit of kb.query({ where: { role: 'journal' } })) {
    const b = kb.get(hit.blockId)
    if (!b || !isJournal(b) || !written.has(journalDate(b))) continue
    const date = journalDate(b)
    if (!isJournalDate(date) || seen.has(b.id)) continue
    seen.add(b.id)
    out.push(makeRecord(b, kb, date))
  }

  const dateDefs = kb.propDefs().filter((def) => prop<string>(def, '_kind') === 'date')
  if (dateDefs.length > 0) {
    const nodes: QueryNode[] = dateDefs.map((def) => ({ prop: { id: def.id, empty: false } }))
    const hits = kb.query({ where: nodes.length === 1 ? nodes[0]! : { any: nodes } })
    for (const hit of hits) {
      const b = kb.get(hit.blockId)
      if (!b || isJournal(b) || seen.has(b.id)) continue
      let raw: string | null = null
      for (const def of dateDefs) {
        const own = b.props?.[def.id]
        const value = own !== undefined ? own : kb.readFieldOf?.(b, def.id)
        raw = typeof value === 'string' && timeValueOf(value) ? value : null
        if (raw) break
      }
      if (!raw) continue
      seen.add(b.id)
      out.push(makeRecord(b, kb, raw))
    }
  }

  return out
}
