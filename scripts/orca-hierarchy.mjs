import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { gunzipSync } from 'node:zlib'
import {
  BACKUPS_DIR, DB_FILE, DB_SCHEMA_VERSION, MANIFEST_FILE, META_KEYS, isLibraryId, parseManifest,
} from '../src/core/identity/library.ts'
import { extractHierarchy, planOrcaHierarchy } from '../src/core/migrations/orca-hierarchy.ts'
import { walkForest } from '../src/core/model/walk.ts'
import { BELONGS_TO_PROP } from '../src/core/relations/hierarchy.ts'
import { rowsToWorkspace } from '../src/core/storage/db-rows.ts'
import { readMeta } from '../src/kernel/library/meta.ts'
import { readAllRows } from '../src/kernel/library/reads.ts'
import { applyRowWrites, readUserVersion, snapshotLibrary } from '../src/kernel/library/sqlite.ts'

function check(ok, message) {
  if (!ok) throw new Error(message)
}

const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const indexKeys = [META_KEYS.derivedState, META_KEYS.ftsState]

function readPackage(dir) {
  const notes = readFileSync(join(dir, 'Orca-notes.jsonl.gz'))
  const map = readFileSync(join(dir, 'block-id-map.json'))
  const utf8 = new TextDecoder('utf-8', { fatal: true })
  const idMap = JSON.parse(utf8.decode(map))
  check(idMap && typeof idMap === 'object' && !Array.isArray(idMap), 'Invalid block ID map')
  function* rows() {
    for (const [line] of utf8.decode(gunzipSync(notes)).matchAll(/[^\r\n]+/g)) {
      if (line.trim()) yield JSON.parse(line)
    }
  }
  const source = extractHierarchy({ sourceRows: rows(), idMap })
  check(source.stats.sourceRows > 0, 'Empty source archive')
  return { source, hashes: [digest(notes), digest(map)] }
}

// VACUUM can reorder rowids. Compare the four content tables by their native keys.
const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0
const edgeRow = r => [r.block, r.pos, r.multi, r.value]
function stateOf(db, ctx) {
  check(readUserVersion(db) === DB_SCHEMA_VERSION, 'Unsupported schema, open the library in Qua first')
  check(readMeta(db, META_KEYS.libraryId) === ctx.id, 'Library ID mismatch')
  check(!db.prepare("select 1 from sqlite_schema where type='trigger'").get()
    && db.prepare('select 1 from sync_state where id=1').get(), 'Unexpected triggers or missing sync state')
  const raw = readAllRows(db)
  const hash = createHash('sha256').update(ctx.binding)
  const edges = []
  for (const batch of [
    raw.blocks.sort((a, b) => cmp(a.id, b.id)),
    raw.aliases.sort((a, b) => cmp(a.name, b.name)),
    raw.lists.sort((a, b) => cmp(a.block, b.block) || cmp(a.list, b.list)),
    raw.props.sort((a, b) => cmp(a.block, b.block) || cmp(a.name, b.name) || a.pos - b.pos),
  ]) {
    for (const row of batch) {
      if (batch === raw.props && row.name === BELONGS_TO_PROP) edges.push(edgeRow(row))
      else hash.update(JSON.stringify(row))
    }
  }
  const owners = new Set(raw.blocks.map(row => row.id))
  const parents = new Map()
  for (const [block, pos, multi, value] of edges) {
    const refs = parents.get(block) ?? new Set()
    const ref = JSON.parse(value)
    check(owners.has(block) && multi === 1 && pos === refs.size
      && typeof ref === 'string' && ref && !refs.has(ref), 'Invalid existing hierarchy')
    refs.add(ref)
    parents.set(block, refs)
  }
  const base = hash.digest('hex')
  const signature = rows => digest(JSON.stringify([base, rows]))
  function after(added) {
    const more = added.map(({ write }) => edgeRow({ ...write.key, ...write.values }))
    return signature(edges.concat(more).sort((a, b) => cmp(a[0], b[0]) || a[1] - b[1]))
  }
  return { raw, fingerprint: signature(edges), after }
}

function integrity(db) {
  check(db.prepare('pragma quick_check').get()?.quick_check === 'ok'
    && !db.prepare('pragma foreign_key_check').get(), 'Database integrity check failed')
}

function snapshotState(file, ctx) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    integrity(db)
    return stateOf(db, ctx)
  } finally {
    db.close()
  }
}

function planFor(state, ctx) {
  const { blocks } = rowsToWorkspace(state.raw)
  const plan = planOrcaHierarchy(blocks, ctx.source)
  const ids = new Set(plan.added.map(e => e.child))
  const roots = new Set()
  walkForest(blocks, (block, { path }) => {
    if (ids.has(block.id)) roots.add(path[0].id)
  })
  return { ...plan, ids, roots, before: state.fingerprint, after: state.after(plan.added) }
}

function rollbackPlan(receiptPath, ctx, current) {
  const receipt = realpathSync(receiptPath)
  check(dirname(receipt) === join(dirname(ctx.file), BACKUPS_DIR)
    && /^\d+-before-orca-is\.db\.receipt\.json$/.test(basename(receipt)), 'Unexpected receipt location')
  const backup = receipt.slice(0, -'.receipt.json'.length)
  const record = JSON.parse(readFileSync(receipt, 'utf8'))
  check(record.after === current && realpathSync(backup) === backup, 'Stale rollback receipt')
  // Recompute the delta from the verified snapshot. Never execute writes supplied by a receipt.
  const plan = planFor(snapshotState(backup, ctx), ctx)
  check(plan.added.length && plan.before === record.before && plan.after === current, 'Rollback snapshot mismatch')
  return plan
}

function run(db, mode, args, ctx) {
  const undo = mode === 'rollback'
  const state = stateOf(db, ctx)
  check(mode === 'preview' || args.confirm === state.fingerprint, 'Stale fingerprint, preview again')
  const plan = undo ? rollbackPlan(args.receipt, ctx, state.fingerprint) : planFor(state, ctx)
  const result = { mode, ...plan.count, fingerprint: state.fingerprint, changed: 0, backup: null, receipt: null }
  if (mode === 'preview' || !plan.added.length) return result

  integrity(db)
  const backups = join(dirname(ctx.file), BACKUPS_DIR)
  check(!existsSync(backups) || realpathSync(backups) === backups, 'Unexpected backup location')
  const backup = snapshotLibrary(db, dirname(ctx.file), undo ? 'before-orca-rollback' : 'before-orca-is')
  check(snapshotState(backup, ctx).fingerprint === state.fingerprint, 'Snapshot verification failed')
  const receipt = undo ? null : backup + '.receipt.json'
  const expected = undo ? plan.before : plan.after
  const writes = plan.added.map(({ write }) => undo
    ? { table: write.table, op: 'delete', key: write.key }
    : { ...write, op: 'insert' })
  for (const key of indexKeys) writes.push({ table: 'meta', op: 'upsert', key: { key }, values: { value: 'pending' } })
  applyRowWrites(db, writes, {
    snapshotRoots: [...plan.roots],
    review: {
      beforeWrite() {},
      afterWrite() {
        check(stateOf(db, ctx).fingerprint === expected, 'Content verification failed')
        check(indexKeys.every(key => readMeta(db, key) === 'pending'), 'Index invalidation failed')
        const dirty = db.prepare('select 1 from sync_dirty where block_id=? and seq=(select dirty_seq from sync_state where id=1)')
        const root = db.prepare('select 1 from sync_snapshot_dirty where root_id=?')
        for (const id of plan.ids) check(dirty.get(id), 'Missing dirty block')
        for (const id of plan.roots) check(root.get(id), 'Missing dirty root')
        integrity(db)
        if (receipt) writeFileSync(receipt, JSON.stringify({ before: plan.before, after: expected }), { flag: 'wx', flush: true })
      },
    },
  })
  return { ...result, changed: plan.added.length, fingerprint: expected, backup, receipt }
}

function main() {
  const string = { type: 'string' }
  const { values: args, positionals, tokens } = parseArgs({
    allowPositionals: true, tokens: true,
    options: { db: string, package: string, 'library-id': string, confirm: string, receipt: string },
  })
  const [mode = 'preview'] = positionals
  check(positionals.length <= 1 && ['preview', 'apply', 'rollback'].includes(mode)
    && tokens.filter(t => t.kind === 'option').length === Object.keys(args).length, 'Invalid or duplicate arguments')
  const writing = mode !== 'preview'
  check(writing ? /^[0-9a-f]{64}$/.test(args.confirm) : args.confirm === undefined, 'Write requires --confirm <fingerprint>')
  check(mode === 'rollback' ? args.receipt && isAbsolute(args.receipt) : args.receipt === undefined, 'Rollback requires --receipt')
  check(args.db && isAbsolute(args.db) && args.package && isAbsolute(args.package), 'Use absolute --db and --package paths')
  const file = realpathSync(args.db)
  const dir = dirname(file)
  const id = args['library-id']
  const manifest = parseManifest(readFileSync(join(dir, MANIFEST_FILE), 'utf8'))
  check(basename(file) === DB_FILE && statSync(file).nlink === 1 && isLibraryId(id)
    && manifest.status === 'ok' && manifest.manifest.id === id
    && (!isLibraryId(basename(dir)) || basename(dir) === id), 'Unexpected library path or identity')
  const { source, hashes } = readPackage(args.package)
  const binding = JSON.stringify(['orca-is/1', file, id, ...hashes])
  const db = new DatabaseSync(file, { readOnly: !writing })
  try {
    db.exec('pragma busy_timeout=0; pragma foreign_keys=on')
    // Keep the exclusive lock across the snapshot and the separate applyRowWrites transaction.
    db.exec(writing ? 'pragma locking_mode=exclusive; begin exclusive; commit' : 'pragma query_only=on; begin')
    return run(db, mode, args, { file, id, source, binding })
  } finally {
    db.close()
  }
}

try {
  console.log(JSON.stringify(main()))
} catch (error) {
  console.error(error instanceof SyntaxError ? 'Malformed source or database JSON' : error.message)
  process.exitCode = 1
}
