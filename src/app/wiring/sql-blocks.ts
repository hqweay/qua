/**
 * SQL 查询块的装配：查之前先等落盘，库变了通知屏幕上的块重算。
 *
 * 查询读的是盘上的库，刚打的字还在防抖窗口里；不等就会查到上一版，而且看不出来。
 */
import { todayISO } from '../../core/identity/journal.ts'
import { parseSqlReply, SQL_MAX_SOURCE } from '../../core/query/sql.ts'
import type { BlockStore } from '../../core/model/store.ts'
import type { SqlPort } from '../../view/editor/code-projections/sql.ts'

/** 停手这么久才重算：连续打字期间一次都不跑 */
const SETTLE_MS = 600

export interface SqlBlocksDeps {
  /** 只有桌面有；没有就明说不可用 */
  bridge: { sql?(sql: string, self: string | null, today: string): Promise<unknown> } | null
  store: Pick<BlockStore, 'subscribe'>
  flush: () => Promise<boolean>
  open: (blockId: string) => void
}

export function createSqlPort(deps: SqlBlocksDeps): SqlPort {
  const listeners = new Set<() => void>()
  let timer: number | null = null
  deps.store.subscribe(() => {
    if (listeners.size === 0) return
    if (timer !== null) window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      timer = null
      for (const notify of listeners) notify()
    }, SETTLE_MS)
  })
  return {
    async run(sql, blockId) {
      const query = deps.bridge?.sql
      if (!query) return { status: 'error', code: 'unavailable', detail: '' }
      if (sql.length > SQL_MAX_SOURCE) return { status: 'error', code: 'too-big', detail: '' }
      try {
        await deps.flush()
        return parseSqlReply(await query(sql, blockId, todayISO()))
      } catch (e) {
        return { status: 'error', code: 'unavailable', detail: e instanceof Error ? e.message : String(e) }
      }
    },
    open: deps.open,
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
