import { createHash } from 'node:crypto'
import { DB_TABLES, META_KEYS } from '../../core/identity/library.ts'
import type { ReviewedWrite, ReviewedResult } from '../../core/storage/library-reads.ts'
import { readBlockRows } from './reads.ts'
import { saveContent, type RepoSession } from './session.ts'
import { readSetting, writeSetting, type RowWrite } from './sqlite.ts'

function receiptKey(request: ReviewedWrite): string {
  return 'reviewed/' + request.key
}

/**
 * 只保留最近这么多条复核回执（按写入顺序）。
 * 同一 key 的重试/重启核对只发生在提交当下与短窗口内；旧回执永远不再被读，
 * 不设上限会让 `settings` 随 AI 批量提交永远长大。
 */
export const REVIEWED_RECEIPT_KEEP = 200

function pruneReceipts(db: RepoSession['db']): void {
  db
    .prepare(
      `delete from ${DB_TABLES.settings}
        where key like 'reviewed/%'
          and rowid not in (
            select rowid from ${DB_TABLES.settings}
            where key like 'reviewed/%'
            order by rowid desc
            limit ?
          )`,
    )
    .run(REVIEWED_RECEIPT_KEEP)
}

function digest(request: ReviewedWrite): string {
  return createHash('sha256').update(JSON.stringify(request)).digest('hex')
}

export function reviewedReceipt(s: RepoSession, request: ReviewedWrite): ReviewedResult {
  if (request?.libraryId !== s.id || typeof request.key !== 'string') return { status: 'failed' }
  const saved = readSetting(s.db, receiptKey(request))
  return saved === digest(request) ? { status: 'committed', key: request.key } : { status: 'unknown' }
}

// SQLite 不保证附属行顺序，列顺序也可能和渲染端对象不同。
function groupedRows(rows: ReviewedWrite['before']): Map<string, string[]> {
  const byId = new Map<string, string[]>()
  for (const table of ['blocks', 'props', 'aliases', 'lists'] as const) {
    for (const row of rows[table]) {
      const id = String(table === 'blocks' ? row.id : row.block)
      const values = byId.get(id) ?? []
      values.push(table + JSON.stringify(row, Object.keys(row).sort()))
      byId.set(id, values)
    }
  }
  for (const values of byId.values()) values.sort()
  return byId
}

function mismatches(s: RepoSession, expected: Map<string, string[]>): string[] {
  const ids = [...expected.keys()]
  const current = groupedRows(readBlockRows(s.db, ids))
  return ids.filter(id => JSON.stringify(expected.get(id)) !== JSON.stringify(current.get(id)))
}

function validRows(rows: ReviewedWrite['before']): boolean {
  if (!rows || !Array.isArray(rows.blocks) || !rows.blocks.length || rows.blocks.length > 512) return false
  const ids = new Set(rows.blocks.map(row => row?.id))
  return ids.size === rows.blocks.length && [...ids].every(id => typeof id === 'string' && id.length > 0)
    && [rows.props, rows.aliases, rows.lists].every(table =>
      Array.isArray(table) && table.every(row => ids.has(row?.block)))
}

const reviewedMeta = new Set<string>([
  META_KEYS.activeId, META_KEYS.savedAt, META_KEYS.ftsState, META_KEYS.ftsRowidSeq, META_KEYS.derivedState,
])

function withinScope(s: RepoSession, writes: RowWrite[], approved: ReadonlyMap<string, string[]>): boolean {
  const nextFts = new Set(writes.filter(w => w.table === DB_TABLES.blockFtsMap && w.op === 'upsert')
    .map(w => w.values?.fts_rowid))
  return writes.every(({ table, op, key, values }) => {
    if (op === 'clear' || !key) return false
    switch (table) {
      case DB_TABLES.block:
        return op === 'update' && approved.has(String(key.id)) && !!values && Object.keys(values).every(k => k === 'modified')
      case DB_TABLES.property:
        return approved.has(String(key.block)) && typeof key.name === 'string' && (op === 'upsert' || op === 'delete')
      case DB_TABLES.blockIndex:
        return approved.has(String(key.block)) && (op === 'upsert' || op === 'delete')
      case DB_TABLES.blockRelation:
      case DB_TABLES.blockDateRef:
        return approved.has(String(key.from_id)) && (op === 'upsert' || op === 'delete')
      case DB_TABLES.meta:
        return op === 'upsert' && reviewedMeta.has(String(key.key))
      case DB_TABLES.blockFtsMap:
        return approved.has(String(key.block_id)) && (op === 'upsert' || op === 'delete')
      case DB_TABLES.blockFts:
      case DB_TABLES.blockGram:
      case DB_TABLES.blockCand: {
        if (typeof key.rowid !== 'number') return false
        if (op === 'insert') return nextFts.has(key.rowid)
        const old = s.db.prepare('select block_id from BlockFTSMap where fts_rowid = ?').get(key.rowid)
        return op === 'delete' && !!old && approved.has(String(old.block_id))
      }
      default: return false
    }
  })
}

class Conflict extends Error {
  ids: string[]
  constructor(ids: string[]) {
    super('row precondition failed')
    this.ids = ids
  }
}

export function commitReviewed(s: RepoSession, request: ReviewedWrite): ReviewedResult {
  if (request?.libraryId !== s.id || typeof request.key !== 'string' || !/^[a-f0-9-]{32,36}$/i.test(request.key)
    || !Array.isArray(request.writes) || !request.writes.length
    || !Array.isArray(request.snapshotRoots) || !request.snapshotRoots.every(id => typeof id === 'string')
    || !validRows(request.before) || !validRows(request.after)) {
    return { status: 'failed' }
  }
  let hash: string
  try {
    hash = digest(request)
  } catch {
    return { status: 'failed' }
  }
  const key = receiptKey(request)
  try {
    const expected = groupedRows(request.before)
    const approved = groupedRows(request.after)
    if ([...approved.keys()].some(id => !expected.has(id))) return { status: 'failed' }
    const final = new Map([...expected, ...approved])
    saveContent(s, request.writes, {
      snapshotRoots: request.snapshotRoots,
      review: {
        beforeWrite: () => {
          if (readSetting(s.db, key) !== undefined) throw new Error('duplicate submission')
          const changed = mismatches(s, expected)
          if (changed.length) throw new Conflict(changed)
          if (!withinScope(s, request.writes, approved)) throw new Error('write outside reviewed scope')
        },
        afterWrite: () => {
          // 未批准修改的锁行（标签、定义、镜像）也必须保持原值。
          writeSetting(s.db, key, hash)
          if (readSetting(s.db, key) !== hash || mismatches(s, final).length) throw new Error('incomplete reviewed write')
          pruneReceipts(s.db)
        },
      },
    })
    return { status: 'committed', key: request.key }
  } catch (e) {
    if (e instanceof Conflict) return { status: 'conflict', ids: e.ids }
    const saved = readSetting(s.db, key)
    if (saved === undefined) return { status: 'failed' }
    return saved === hash ? { status: 'committed', key: request.key } : { status: 'failed' }
  }
}
