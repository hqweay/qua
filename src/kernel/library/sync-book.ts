/**
 * 同步簿记的库侧实现：只碰 `qua.db` 的同步簿记表，不碰钥匙、网络与 S3。
 *
 * 宿主进程是这些表的唯一写者；主进程只通过调用面转发。
 */
import type { Db } from './sqlite.ts'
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
import type { BookkeepingDelta } from '../../core/sync/engine.ts'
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

export function changesTake(db: Db): unknown {
  return { ok: true, ...takeDirty(db) }
}

export function beginFullBook(db: Db): unknown {
  return { ok: true, start: beginFull(db) }
}

export function hashes(db: Db, idsRaw: unknown): unknown {
  if (!Array.isArray(idsRaw) || !idsRaw.every((x) => typeof x === 'string')) return { ok: false, error: 'bad-args' }
  return { ok: true, rows: hashesOfBlocks(db, idsRaw as string[]) }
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
    for (const p of packs) {
      if (typeof p?.dev !== 'string' || typeof p?.seq !== 'number') continue
      if (p.cur === null || typeof p.cur !== 'object') continue
      writePackCtx(db, p.dev, p.seq, p.cur)
    }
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
      clearSnapshotDirty(db)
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
