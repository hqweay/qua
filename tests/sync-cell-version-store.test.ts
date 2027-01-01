import assert from 'node:assert/strict'
import type { SQLInputValue } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { DB_TABLES } from '../src/core/identity/library.ts'
import { openLibraryDb } from '../src/kernel/library/sqlite.ts'
import { bookFlush } from '../src/kernel/library/sync-book.ts'
import { cellVersionStore, readOwnSeq } from '../src/kernel/library/sync-store.ts'

const key = 'b:1#content'
const v1 = { hlc: { wall: 10, counter: 2, dev: 'a' }, seq: 1 }
const v2 = { hlc: { wall: 11, counter: 3, dev: 'b' }, seq: 2 }

function fixture(t: TestContext) {
  const opened = openLibraryDb(':memory:')
  assert.equal(opened.status, 'created')
  t.after(() => opened.db.close())
  return opened.db
}

test('同格重复 set 取最新版本和最后一次显式哈希，写回前仅本批可见，空 flush 不重写', t => {
  const db = fixture(t)
  const vs = cellVersionStore(db)
  assert.equal(vs.get(key), undefined)
  assert.equal(vs.hashOf(key), undefined)
  vs.set(key, v1, 'old')
  vs.set(key, v1, '')
  vs.set(key, v2)
  assert.deepEqual(vs.get(key), v2)
  assert.equal(vs.hashOf(key), '')
  assert.equal(cellVersionStore(db).get(key), undefined)
  vs.flush()
  assert.deepEqual(vs.get(key), v2)
  assert.equal(vs.hashOf(key), '')
  assert.deepEqual(cellVersionStore(db).get(key), v2)
  const changes = () => db.prepare('select total_changes() as n').get()?.n
  const before = changes()
  vs.flush()
  assert.equal(changes(), before)
  vs.set(key, v1)
  assert.deepEqual(vs.get(key), v1)
  assert.equal(vs.hashOf(key), '')
  vs.flush()
  assert.equal(cellVersionStore(db).hashOf(key), '')
})

test('bookFlush 只改版本保留原哈希，只改哈希保留原版本，新键以零版本或空哈希补齐', t => {
  const db = fixture(t)
  const flush = (delta: object) => assert.deepEqual(bookFlush(db, delta), { ok: true, pruned: 0 })
  flush({ versions: [{ key, v: v1 }], valueHashes: [{ key, hash: 'h1' }] })
  flush({ versions: [{ key, v: v2 }, { key: 'b:2#content', v: v1 }] })
  assert.equal(cellVersionStore(db).hashOf(key), 'h1')
  assert.equal(cellVersionStore(db).hashOf('b:2#content'), undefined)
  flush({ valueHashes: [{ key, hash: 'h2' }, { key: 'b:3#content', hash: 'h3' }] })
  const vs = cellVersionStore(db)
  assert.deepEqual(vs.get(key), v2)
  assert.equal(vs.hashOf(key), 'h2')
  assert.deepEqual(vs.get('b:3#content'), { hlc: { wall: 0, counter: 0, dev: '' }, seq: 0 })
  assert.equal(vs.hashOf('b:3#content'), 'h3')
})

test('bookFlush 在格写回后推进水位失败，版本与哈希一起回滚', t => {
  const db = fixture(t)
  const vs = cellVersionStore(db)
  vs.set(key, v1, 'before')
  vs.flush()
  db.exec(`create trigger fail_clock before insert on ${DB_TABLES.syncClock}
           begin select raise(abort, 'clock failed'); end`)
  const result = bookFlush(db, { versions: [{ key, v: v2 }], valueHashes: [{ key, hash: 'after' }], ownSeq: 2 })
  assert.deepEqual(result, { ok: false, error: 'clock failed' })
  const after = cellVersionStore(db)
  assert.deepEqual(after.get(key), v1)
  assert.equal(after.hashOf(key), 'before')
  assert.equal(readOwnSeq(db), 0)
})

function readCost(t: TestContext, count: number) {
  const db = fixture(t)
  db.exec(`with recursive ids(n) as (values(1) union all select n + 1 from ids where n < ${count})
           insert into ${DB_TABLES.block}(id, content, created, modified) select n, '[]', 1, 1 from ids;
           insert into ${DB_TABLES.syncCellVersion}(cell_key, wall, counter, dev, seq, value_hash)
           select 'b:' || id || '#content', 10, 2, 'a', 1, 'h1' from ${DB_TABLES.block}`)

  // 在 SQLite 返回边界计量真实行数和序列化字节，避免机器负载影响耗时断言。
  let rows = 0, bytes = 0
  function record(row: unknown) {
    if (row === undefined) return
    rows++
    bytes += Buffer.byteLength(JSON.stringify(row))
  }
  const prepare = db.prepare.bind(db)
  t.mock.method(db, 'prepare', (sql: string) => {
    const stmt = prepare(sql)
    const get = stmt.get.bind(stmt), all = stmt.all.bind(stmt), iterate = stmt.iterate.bind(stmt)
    t.mock.method(stmt, 'get', (...args: SQLInputValue[]) => {
      const row = get(...args)
      record(row)
      return row
    })
    t.mock.method(stmt, 'all', (...args: SQLInputValue[]) => {
      const result = all(...args)
      result.forEach(record)
      return result
    })
    t.mock.method(stmt, 'iterate', function* (...args: SQLInputValue[]) {
      for (const row of iterate(...args)) {
        record(row)
        yield row
      }
    })
    return stmt
  })
  function measure(delta: object) {
    rows = bytes = 0
    assert.deepEqual(bookFlush(db, delta), { ok: true, pruned: 0 })
    return { rows, bytes }
  }
  const versions = [{ key, v: v2 }], valueHashes = [{ key, hash: 'h2' }]
  const cost = {
    empty: measure({}),
    both: measure({ versions, valueHashes }),
    version: measure({ versions: [{ key, v: v1 }] }),
    hash: measure({ valueHashes: [{ key, hash: 'h3' }] }),
  }
  t.diagnostic(`${count} blocks ${JSON.stringify(cost)}`)
  return cost
}

test('bookFlush 从 100 块到 10000 块单格写回读取量不变，只有单独补哈希需要读取原版本', t => {
  const small = readCost(t, 100)
  const large = readCost(t, 10_000)
  assert.deepEqual(large, small)
  assert.equal(small.empty.rows + small.both.rows + small.version.rows, 0)
  assert.ok(small.hash.rows <= 1)
})
