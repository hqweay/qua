/**
 * `op_log` 已退场（DB schema v30）：零生产读者的只写历史，每次落盘多一次写放大。
 *
 * 这条闸守两件事：
 *   ① 建表脚本与生产写路径不许再把表长回来（否则「零读者」的历史会静默复活）；
 *   ② 行写入本身的单事务纪律不许退化（op_log 删了，事务还在）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')

function readAll(dir: string, ext: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name)
      if (statSync(p).isDirectory()) walk(p)
      else if (name.endsWith(ext)) out.set(p.slice(ROOT.length + 1), readFileSync(p, 'utf8'))
    }
  }
  walk(dir)
  return out
}

/** 生产代码：`src/**` ＋ `electron/**`（测试与检查脚本不算） */
function productionSources(): Map<string, string> {
  const out = new Map(readAll(join(ROOT, 'src'), '.ts'))
  for (const [k, v] of readAll(join(ROOT, 'electron'), '.ts')) out.set(k, v)
  return out
}

test('op_log：建表脚本与生产写路径不许再把它长回来', () => {
  const schema = readFileSync(join(ROOT, 'src/kernel/library/schema.ts'), 'utf8')
  assert.equal(/create table if not exists \$\{DB_TABLES\.opLog\}/.test(schema), false, 'schema 不许再建 op_log 表')
  assert.equal(/DB_TABLES\.opLog/.test(schema), false, 'schema 不许再引用 opLog')
  const hits: string[] = []
  for (const [file, body] of productionSources()) {
    if (file === 'src/kernel/library/migrations.ts') continue
    if (/insert\s+(or\s+ignore\s+)?into\s+op_log/i.test(body)) hits.push(`${file} 写了 op_log`)
    if (/\bDB_TABLES\.opLog\b/.test(body)) hits.push(`${file} 引用了 DB_TABLES.opLog`)
  }
  assert.deepEqual(hits, [], `生产路径不许再写 op_log：${hits.join('；')}`)
})

test('op_log 退场后：行写入本身仍是单事务', () => {
  const sql = readFileSync(join(ROOT, 'src/kernel/library/sqlite.ts'), 'utf8')
  const fn = sql.slice(sql.indexOf('export function applyRowWrites'))
  const body = fn.slice(0, fn.indexOf('\n}\n') + 3)
  assert.match(body, /inTransaction\(db, \(\) => \{/, '行写入要在一个事务里')
  assert.ok(body.indexOf('inTransaction') < body.indexOf('runWrite'), '行写入必须在事务内')
})
