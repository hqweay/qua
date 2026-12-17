import { createHash } from 'node:crypto'
import type { ReviewedWrite, ReviewedResult } from '../../src/core/storage/library-reads.ts'
import { readBlockRows } from './reads.ts'
import { saveContent, type RepoSession } from './session.ts'
import { readSetting, writeSetting, type RowWrite } from './sqlite.ts'

function receiptKey(request: ReviewedWrite): string {
  return 'reviewed/' + request.key
}

function digest(request: ReviewedWrite): string {
  return createHash('sha256').update(JSON.stringify(request)).digest('hex')
}

export function reviewedReceipt(s: RepoSession, request: ReviewedWrite): ReviewedResult {
  if (request.libraryId !== s.id) return { status: 'failed' }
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

class Conflict extends Error {
  ids: string[]
  constructor(ids: string[]) {
    super('row precondition failed')
    this.ids = ids
  }
}

export function commitReviewed(s: RepoSession, request: ReviewedWrite): ReviewedResult {
  if (request.libraryId !== s.id || !/^[a-f0-9-]{32,36}$/i.test(request.key)
    || !Array.isArray(request.writes) || !request.writes.length || !Array.isArray(request.oplog)
    || !request.oplog.length || !request.before.blocks.length || request.before.blocks.length > 512) {
    return { status: 'failed' }
  }
  const expected = groupedRows(request.before)
  const hash = digest(request)
  const key = receiptKey(request)
  try {
    saveContent(s, request.writes as RowWrite[], {
      oplog: request.oplog,
      snapshotRoots: request.snapshotRoots,
      beforeWrite: () => {
        if (readSetting(s.db, key) !== undefined) throw new Error('duplicate submission')
        const current = groupedRows(readBlockRows(s.db, [...expected.keys()]))
        const changed = [...expected.keys()].filter(id => JSON.stringify(expected.get(id)) !== JSON.stringify(current.get(id)))
        if (changed.length) throw new Conflict(changed)
        // 回执和 op_log 共用 BEGIN IMMEDIATE，任何一行失败都不能留下成功标记。
        writeSetting(s.db, key, hash)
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
