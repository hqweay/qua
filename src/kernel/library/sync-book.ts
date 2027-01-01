/**
 * 同步簿记的库侧实现：只碰 `qua.db` 的同步簿记表，不碰钥匙、网络与 S3。
 *
 * 宿主进程是这些表的唯一写者；主进程只通过调用面转发。
 */
import type { Db } from './sqlite.ts'
import { DB_TABLES } from '../../core/identity/library.ts'
import {
  cellVersionStore,
  markPurgePacks,
  markPurged,
  markPurgedPushed,
  packCtxOf,
  pendingPurged,
  prunePackCtx,
  purgedIds,
  purgedPacks,
  readCursors,
  readClock,
  readOwnSeq,
  writeClock,
  writeOwnSeq,
  writePackCtx,
  writeStartCursors,
} from './sync-store.ts'
import {
  ackDirty,
  advanceFull,
  beginFull,
  clearBaseline,
  clearSnapshotDirty,
  finishFull,
  hashesOfBlocks,
  orphanHashes,
  readDirtyState,
  readSnapshotAll,
  stateHashes,
  takeDirty,
  takeSnapshotRoots,
  versionsOf,
  writeLogBytes,
} from './dirty.ts'
import type { BaselineRow, BookkeepingDelta } from '../../core/sync/engine.ts'
import { parseInitialSnapshotCheckpoint } from '../../core/sync/snapshot-v2.ts'
import type { PackCtx } from '../../core/sync/merge.ts'

export function bookLoad(db: Db): unknown {
  return {
    ok: true,
    cursors: readCursors(db),
    ownSeq: readOwnSeq(db),
    hlc: readClock(db),
    logBytes: readDirtyState(db).logBytes,
    purged: purgedIds(db),
    pendingPurged: pendingPurged(db),
    purgePacks: purgedPacks(db),
  }
}

export function bookCtxs(db: Db, pairsRaw: unknown): unknown {
  if (!Array.isArray(pairsRaw) || pairsRaw.length > 20_000) return { ok: false, error: 'bad-args' }
  const pairs: { dev: string; seq: number }[] = []
  for (const p of pairsRaw) {
    if (p === null || typeof p !== 'object') return { ok: false, error: 'bad-args' }
    const o = p as Record<string, unknown>
    if (typeof o.dev !== 'string' || typeof o.seq !== 'number') return { ok: false, error: 'bad-args' }
    pairs.push({ dev: o.dev, seq: o.seq })
  }
  return { ok: true, rows: packCtxOf(db, pairs) }
}

export function snapshotState(db: Db): unknown {
  return { ok: true, roots: takeSnapshotRoots(db), all: readSnapshotAll(db) }
}

function hasCellVersions(db: Db): boolean {
  return db.prepare(`select 1 from ${DB_TABLES.syncCellVersion} limit 1`).get() !== undefined
}

export function changesTake(db: Db): unknown {
  const changes = takeDirty(db)
  const pending = parseInitialSnapshotCheckpoint(changes.fullAfter)
  if (pending && pending.after === undefined && hasCellVersions(db)) changes.fullAfter = null
  return { ok: true, ...changes }
}

export function beginFullBook(db: Db): unknown {
  return { ok: true, start: beginFull(db) }
}

export function hashes(db: Db, input: unknown): unknown {
  if (Array.isArray(input) && input.every((x) => typeof x === 'string')) return { ok: true, rows: hashesOfBlocks(db, input) }
  if (!input || typeof input !== 'object') return { ok: false, error: 'bad-args' }
  const { ids, token } = input as { ids?: unknown; token?: unknown }
  const pending = parseInitialSnapshotCheckpoint(readDirtyState(db).fullAfter)
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string') || !pending || token !== pending.token) {
    return { ok: false, error: 'stale-baseline' }
  }
  checkBatch(db, pending.token, pending.offset)
  const stmt = db.prepare(`select cell_key, value_hash, wall, counter, dev, seq from ${DB_TABLES.syncBaselineCell}
    where cell_key >= ? and cell_key < ?`)
  const rows: BaselineRow[] = []
  const append = (start: string, end: string) => {
    for (const r of stmt.iterate(start, end)) {
      const hlc = { wall: Number(r.wall), counter: Number(r.counter), dev: String(r.dev) }
      rows.push({ key: String(r.cell_key), hash: String(r.value_hash), v: { hlc, seq: Number(r.seq) } })
    }
  }
  for (const id of new Set(ids)) append(`b:${id}#`, `b:${id}$`)
  // 空库只有收尾批。首批确认后，续页即使换了连接也只读本页的块。
  if (pending.after === undefined) append('l:', 'l;')
  return { ok: true, rows }
}

export function stateHashesRead(db: Db): unknown {
  return { ok: true, rows: stateHashes(db) }
}

export function versions(db: Db, keysRaw: unknown): unknown {
  if (!Array.isArray(keysRaw) || !keysRaw.every((x) => typeof x === 'string')) return { ok: false, error: 'bad-args' }
  return { ok: true, rows: versionsOf(db, keysRaw as string[]) }
}

export function orphanHashesRead(db: Db): unknown {
  const r = orphanHashes(db)
  return { ok: true, ids: r.ids, rows: r.rows }
}

function checkBatch(db: Db, token: string, offset: number): void {
  const row = db.prepare(`select cells from ${DB_TABLES.syncBaselineBatch} where token = ?`).get(token)
  if (row?.cells !== offset) throw new Error('sync: incomplete baseline')
}

function applyBaseline(db: Db, batch: NonNullable<BookkeepingDelta['baseline']>): void {
  const { token, offset } = batch
  if (!token || typeof token !== 'string' || !Number.isSafeInteger(offset) || offset < 0) throw new Error('sync: invalid baseline')
  if (batch.kind === 'stage') {
    if (!Array.isArray(batch.rows)) throw new Error('sync: invalid baseline rows')
    if (offset === 0) {
      if (parseInitialSnapshotCheckpoint(readDirtyState(db).fullAfter)) advanceFull(db, null)
      clearBaseline(db)
      db.prepare(`insert into ${DB_TABLES.syncBaselineBatch} values (?, 0)`).run(token)
    }
    const next = db.prepare(`update ${DB_TABLES.syncBaselineBatch} set cells = cells + ? where token = ? and cells = ?`)
    if (next.run(batch.rows.length, token, offset).changes !== 1) throw new Error('sync: baseline out of order')
    const insert = db.prepare(`insert into ${DB_TABLES.syncBaselineCell} values (?, ?, ?, ?, ?, ?)`)
    for (const { key, v, hash } of batch.rows) insert.run(key, v.hlc.wall, v.hlc.counter, v.hlc.dev, v.seq, hash)
    return
  }
  if (batch.kind !== 'adopt' && batch.kind !== 'recover') throw new Error('sync: invalid baseline action')
  checkBatch(db, token, offset)
  const applied = db.prepare(`
    insert or replace into ${DB_TABLES.syncCellVersion} (cell_key, wall, counter, dev, seq, value_hash)
      select cell_key, wall, counter, dev, seq, value_hash from ${DB_TABLES.syncBaselineCell}
  `).run()
  if (Number(applied.changes) !== offset) throw new Error('sync: incomplete baseline')
}

export function bookFlush(db: Db, deltaRaw: unknown): unknown {
  if (deltaRaw === null || typeof deltaRaw !== 'object') return { ok: false, error: 'bad-args' }
  const delta = deltaRaw as Partial<BookkeepingDelta>
  const packs = Array.isArray(delta.packs) ? delta.packs : []
  const vers = Array.isArray(delta.versions) ? delta.versions : []
  const valueHashes = Array.isArray(delta.valueHashes) ? delta.valueHashes : []
  const ownSeq = typeof delta.ownSeq === 'number' && Number.isInteger(delta.ownSeq) && delta.ownSeq >= 0 ? delta.ownSeq : null
  const hlcRaw = delta.hlc
  const hlc = hlcRaw !== null && typeof hlcRaw === 'object' && typeof hlcRaw.wall === 'number' && typeof hlcRaw.counter === 'number'
    ? { wall: hlcRaw.wall, counter: hlcRaw.counter }
    : null
  const dirtyAck =
    typeof delta.dirtyAck === 'number' && Number.isInteger(delta.dirtyAck) && delta.dirtyAck >= 0 ? delta.dirtyAck : undefined
  const fullAfter = delta.fullAfter === null ? null : typeof delta.fullAfter === 'string' ? delta.fullAfter : undefined
  const finish = delta.finishFull === true
  const logBytes =
    typeof delta.logBytes === 'number' && Number.isFinite(delta.logBytes) && delta.logBytes >= 0 ? delta.logBytes : undefined
  const snapshotDone = delta.snapshotDone === true
  const purgedRaw = delta.purged
  const purged = Array.isArray(purgedRaw)
    ? purgedRaw.filter((x): x is string => typeof x === 'string' && x !== '')
    : []
  const purgeAckRaw = delta.purgeAck
  const purgeAck = Array.isArray(purgeAckRaw)
    ? purgeAckRaw.filter((x): x is string => typeof x === 'string' && x !== '')
    : []
  const purgePacksRaw = delta.purgePacks
  const purgePacks: { dev: string; seq: number }[] = []
  if (Array.isArray(purgePacksRaw)) {
    for (const x of purgePacksRaw) {
      if (x === null || typeof x !== 'object') continue
      const o = x as Record<string, unknown>
      if (typeof o.dev === 'string' && o.dev !== '' && typeof o.seq === 'number' && Number.isInteger(o.seq) && o.seq >= 1) {
        purgePacks.push({ dev: o.dev, seq: o.seq })
      }
    }
  }
  let cursors: PackCtx | null = null
  if (delta.cursors !== null && typeof delta.cursors === 'object' && !Array.isArray(delta.cursors)) {
    const bag: Record<string, number> = {}
    for (const [dev, seq] of Object.entries(delta.cursors as Record<string, unknown>)) {
      if (typeof seq === 'number' && Number.isInteger(seq) && seq >= 0) bag[dev] = seq
    }
    cursors = bag
  }
  try {
    db.exec('begin')
    const batch = delta.baseline
    if (batch?.kind === 'page') {
      const pending = parseInitialSnapshotCheckpoint(readDirtyState(db).fullAfter)
      if (!pending || pending.token !== batch.token || pending.offset !== batch.offset) throw new Error('sync: stale rebuild page')
      checkBatch(db, batch.token, batch.offset)
    } else if (batch) {
      if (batch.kind === 'adopt' && (!snapshotDone || !finish || ownSeq === null)) throw new Error('sync: invalid baseline commit')
      if (batch.kind !== 'stage' && batch.checkpoint !== undefined && readDirtyState(db).fullAfter !== batch.checkpoint) {
        throw new Error('sync: stale snapshot checkpoint')
      }
      if (batch.kind === 'recover') {
        const mark = parseInitialSnapshotCheckpoint(batch.checkpoint)
        if (!mark || mark.token !== batch.token || mark.offset !== batch.offset || mark.after !== undefined
          || ownSeq === null || ownSeq !== readOwnSeq(db) + 1 || hasCellVersions(db)
          || dirtyAck !== undefined || finish || snapshotDone || fullAfter !== undefined) throw new Error('sync: invalid baseline recovery')
      }
      applyBaseline(db, batch)
      if (batch.kind === 'stage') {
        if (fullAfter !== undefined) {
          const mark = parseInitialSnapshotCheckpoint(fullAfter)
          if (!mark || mark.token !== batch.token || mark.offset !== batch.offset + batch.rows.length) {
            throw new Error('sync: invalid snapshot checkpoint')
          }
          advanceFull(db, fullAfter)
        }
        db.exec('commit')
        return { ok: true }
      }
      if (batch.kind === 'recover') {
        clearBaseline(db)
        advanceFull(db, '')
      }
    }
    for (const p of packs) {
      if (typeof p?.dev !== 'string' || typeof p?.seq !== 'number') continue
      if (p.cur === null || typeof p.cur !== 'object') continue
      writePackCtx(db, p.dev, p.seq, p.cur)
    }
    if (vers.length || valueHashes.length) {
      const vs = cellVersionStore(db)
      for (const v of vers) {
        if (typeof v?.key !== 'string' || v.v === null || typeof v.v !== 'object') continue
        vs.set(v.key, v.v)
      }
      for (const h of valueHashes) {
        if (typeof h?.key !== 'string' || typeof h?.hash !== 'string') continue
        const known = vs.get(h.key)
        vs.set(h.key, known ?? { hlc: { wall: 0, counter: 0, dev: '' }, seq: 0 }, h.hash)
      }
      vs.flush()
    }
    if (ownSeq !== null) writeOwnSeq(db, ownSeq)
    if (hlc !== null) writeClock(db, hlc)
    if (fullAfter !== undefined) advanceFull(db, fullAfter)
    if (finish) finishFull(db)
    if (dirtyAck !== undefined) ackDirty(db, dirtyAck)
    if (logBytes !== undefined) writeLogBytes(db, logBytes)
    if (cursors !== null) writeStartCursors(db, cursors)
    if (purged.length > 0) markPurged(db, purged, Date.now(), 1)
    if (purgeAck.length > 0) markPurgedPushed(db, purgeAck)
    if (purgePacks.length > 0) markPurgePacks(db, purgePacks)
    let pruned = 0
    if (snapshotDone) {
      // 首拍上传期间又编辑的根也要留到下一份快照，否则会一直复用改动前的分片。
      if (!delta.baseline || (dirtyAck !== undefined && readDirtyState(db).dirtySeq <= dirtyAck)) clearSnapshotDirty(db)
      pruned = prunePackCtx(db)
    }
    db.exec('commit')
    return { ok: true, pruned }
  } catch (err) {
    try {
      db.exec('rollback')
    } catch {
      // 事务可能已断
    }
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
