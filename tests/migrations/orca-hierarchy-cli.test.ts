import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { BACKUPS_DIR, DB_FILE, MANIFEST_FILE, META_KEYS, libraryId, serializeManifest } from '../../src/core/identity/library.ts'
import { mkTagBlock } from '../../src/core/identity/tags.ts'
import { mkBlock } from '../../src/core/model/model.ts'
import { appendEdge, BELONGS_TO_PROP } from '../../src/core/relations/hierarchy.ts'
import { workspaceToRowWrites } from '../../src/core/storage/db-rows.ts'
import { readMeta, writeMeta } from '../../src/kernel/library/meta.ts'
import { readAllRows } from '../../src/kernel/library/reads.ts'
import { applyRowWrites, openLibraryDb } from '../../src/kernel/library/sqlite.ts'

const tool = fileURLToPath(new URL('../../scripts/orca-hierarchy.mjs', import.meta.url))

function inspect<T>(file: string, read: (db: DatabaseSync) => T, readOnly = true) {
  const db = new DatabaseSync(file, { readOnly })
  try { return read(db) } finally { db.close() }
}

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'qua-orca-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
  const id = libraryId()
  const file = join(dir, DB_FILE)
  const pack = join(dir, 'source')
  const map = join(pack, 'block-id-map.json')
  mkdirSync(pack)
  writeFileSync(join(dir, MANIFEST_FILE), serializeManifest(id))
  const root = mkBlock('正文')
  const child = mkBlock('保留在原位')
  const old = mkTagBlock('旧归属')
  const parent = mkTagBlock('本地已改名')
  root.children.push(child)
  appendEdge(child, old)
  const rows = [
    { id: 1, aliases: [{ name: '源别名' }] },
    { id: 2, props: ['源别名', '源别名', '已经存在', '未知'].map((value, pos) => ({ name: '_is', value, pos })) },
    { id: 3, aliases: [{ name: '已经存在' }] },
    { snippets: [] },
  ]
  writeFileSync(join(pack, 'Orca-notes.jsonl.gz'), gzipSync(rows.map(r => JSON.stringify(r)).join('\r\n')))
  writeFileSync(map, JSON.stringify({ 1: parent.id, 2: child.id, 3: old.id }))
  const opened = openLibraryDb(file)
  assert.equal(opened.status, 'created')
  const { db } = opened
  try {
    applyRowWrites(db, workspaceToRowWrites({ blocks: [root, old, parent], activeId: root.id, savedAt: 1 }))
    writeMeta(db, META_KEYS.libraryId, id)
    writeMeta(db, META_KEYS.derivedState, 'ready')
    writeMeta(db, META_KEYS.ftsState, 'ready')
    db.exec('delete from sync_dirty')
  } finally { db.close() }

  function cli(args: string[] = [], error?: RegExp) {
    const p = spawnSync(process.execPath, [tool, '--db', file, '--package', pack, '--library-id', id, ...args],
      { encoding: 'utf8', windowsHide: true, timeout: 30000 })
    if (error) {
      assert.equal(p.status, 1, p.stderr + p.stdout)
      assert.match(p.stderr, error)
      return
    }
    assert.equal(p.status, 0, p.stderr)
    return JSON.parse(p.stdout)
  }
  return { dir, file, map, cli, root, child, old, parent }
}

test('离线补迁只追加原生归属，快照与预览一致，重跑幂等，回退保留原顺序和结构', t => {
  const { dir, file, cli, root, child, old, parent } = fixture(t)
  const before = inspect(file, readAllRows)
  const preview = cli()
  assert.equal(preview.mode, 'preview')
  assert.deepEqual([preview.total, preview.eligible, preview.existing, preview.skipped, preview.changed], [4, 1, 1, 2, 0])
  assert.equal(preview.reasons['duplicate-source'], 1)
  assert.equal(existsSync(join(dir, BACKUPS_DIR)), false)
  assert.deepEqual(inspect(file, readAllRows), before)
  const applied = cli(['apply', '--confirm', preview.fingerprint])
  assert.equal(applied.changed, 1)
  assert.deepEqual(inspect(applied.backup, readAllRows), before)
  inspect(file, db => {
    assert.deepEqual(readAllRows(db).blocks, before.blocks)
    const rows = db.prepare('select value from BlockProperty where block=? and name=? order by pos').all(child.id, BELONGS_TO_PROP)
    assert.deepEqual(rows.map(row => JSON.parse(String(row.value))), [old.id, parent.id])
    for (const key of [META_KEYS.derivedState, META_KEYS.ftsState]) assert.equal(readMeta(db, key), 'pending')
    assert.deepEqual(db.prepare('select block_id from sync_dirty').all().map(row => row.block_id), [child.id])
    assert.deepEqual(db.prepare('select root_id from sync_snapshot_dirty').all().map(row => row.root_id), [root.id])
  })
  const again = cli(['apply', '--confirm', applied.fingerprint])
  assert.deepEqual([again.changed, again.existing, again.backup], [0, 2, null])
  const undo = cli(['rollback', '--receipt', applied.receipt, '--confirm', applied.fingerprint])
  assert.equal(undo.changed, 1)
  assert.equal(undo.fingerprint, preview.fingerprint)
  assert.ok(existsSync(undo.backup))
  assert.deepEqual(inspect(file, readAllRows).props, before.props)
})

test('离线补迁拒绝未确认、占用、旧预览、改过的映射和库身份不符，拒绝时无备份或写入', t => {
  const { dir, file, map, cli } = fixture(t)
  const { fingerprint } = cli(['preview'])
  const apply = ['apply', '--confirm', fingerprint]
  cli(['apply'], /confirm/)
  const bytes = readFileSync(map)
  writeFileSync(map, Buffer.concat([bytes, Buffer.from('\n')]))
  cli(apply, /Stale fingerprint/)
  writeFileSync(map, bytes)
  inspect(file, db => {
    db.prepare('select * from Block').get()
    cli(apply, /locked|busy/i)
  })
  inspect(file, db => db.exec('update Block set modified=modified+1'), false)
  cli(apply, /Stale fingerprint/)
  inspect(file, db => writeMeta(db, META_KEYS.libraryId, libraryId()), false)
  cli(apply, /Library ID mismatch/)
  writeFileSync(join(dir, MANIFEST_FILE), serializeManifest(libraryId()))
  cli(apply, /identity/)
  assert.equal(existsSync(join(dir, BACKUPS_DIR)), false)
  assert.equal(inspect(file, readAllRows).props.length, 1)
})

test('回退拒绝伪造的回执和补迁后的编辑，即使给了新的预览指纹', t => {
  const { file, cli } = fixture(t)
  const applied = cli(['apply', '--confirm', cli().fingerprint])
  const receipt = readFileSync(applied.receipt)
  const rollback = ['rollback', '--receipt', applied.receipt, '--confirm']
  writeFileSync(applied.receipt, JSON.stringify({ before: '', after: applied.fingerprint }))
  cli([...rollback, applied.fingerprint], /snapshot mismatch/)
  writeFileSync(applied.receipt, receipt)
  inspect(file, db => db.exec('update Block set modified=modified+1'), false)
  const edited = inspect(file, readAllRows)
  cli([...rollback, cli().fingerprint], /Stale rollback receipt/)
  assert.deepEqual(inspect(file, readAllRows), edited)
})

test('已有归属的多值序号不连续时，推算新位置前必须中止', t => {
  const { file, cli } = fixture(t)
  inspect(file, db => db.exec('update BlockProperty set pos=1'), false)
  cli([], /Invalid existing hierarchy/)
  inspect(file, db => db.exec("update BlockProperty set pos=0, block='missing'"), false)
  cli([], /Invalid existing hierarchy/)
})

test('快照无法创建时不改归属、索引或同步记录', t => {
  const { file, dir, cli } = fixture(t)
  const before = inspect(file, readAllRows)
  writeFileSync(join(dir, BACKUPS_DIR), '')
  cli(['apply', '--confirm', cli().fingerprint], /EEXIST|ENOTDIR|not a directory/i)
  assert.deepEqual(inspect(file, readAllRows), before)
  assert.equal(inspect(file, db => db.prepare('select 1 from sync_dirty').get()), undefined)
})

test('写入中同步失败整笔回滚，包含归属、派生状态与同步序号', t => {
  const { file, cli } = fixture(t)
  const { fingerprint } = cli()
  inspect(file, db => db.exec('drop table sync_snapshot_dirty'), false)
  const before = inspect(file, readAllRows)
  const seq = () => inspect(file, db => db.prepare('select dirty_seq from sync_state').get())
  const original = seq()
  cli(['apply', '--confirm', fingerprint], /sync_snapshot_dirty/)
  assert.deepEqual(inspect(file, readAllRows), before)
  assert.deepEqual(seq(), original)
})
