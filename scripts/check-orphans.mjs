/**
 * `check-orphans` —— 库里「够不着的块」的检测（只读），与回收（`--fix`）。
 *
 * ## 什么算孤儿
 *
 * 块行还在库里，但它的父块行已经不存在了（例如父块在级联清除修复之前被清掉时，
 * 子块没有跟着清）。这种块不在任何顶层根下面，界面再也够不着：打开哪一页都看不到它，
 * 搜索/日记/查询也漏掉它，而内容本身完好地躺在 `Block` 表里。
 *
 * 检测口径（与装载无关，纯按表对账）：
 *   · 孤儿顶：`parent` 非空且指向不存在的块行；
 *   · 缺索引：没有 `BlockIndex` 行的块（装载走窗口/候选流时会看不见它）；
 *   · 悬空索引：有 `BlockIndex` 行却没有块行的（派生重建会清，一般无害）。
 *
 * ## `--fix` 做什么
 *
 *   1. 先用 `VACUUM INTO` 把整库备份到 `<库目录>/backups/orphan-repair-<时间>.db`；
 *   2. 新建一页「孤儿回收 <日期>」当回收根，把每个孤儿顶的整棵子树重新挂上去
 *      （只改顶块的 `parent`/`ord`，子树内容与顺序原样不动）；
 *   3. 把 `derived_state`/`fts_state` 标成 `pending`——下次打开应用时派生表与全文索引
 *      会从内容行重建，回收的块立刻可搜、可被查询命中。
 *
 * 已软删的孤儿顶不在回收范围（它们属于回收站语义，父行消失后也够不着，但不在本脚本
 * 动手的范围内；报告里会单独点名）。
 *
 * ⚠️ 修复只动本机这份库：它按行改父指针，不走变更流（op_log），也不同步标记。
 *    多设备同步的库修完后，请触发一次全量同步再看其他设备；单机库无此问题。
 * ⚠️ 在应用打开着同一个库时跑 `--fix`（写事务会等锁/失败）：先关应用再修。
 *
 * ## 用法
 *
 *   node scripts/check-orphans.mjs <库目录或 qua.db 路径>          只读报告
 *   node scripts/check-orphans.mjs <库目录> --fix                  回收并备份
 *
 * 退出码：0 = 干净；2 = 发现孤儿/缺索引（CI 或定时检查可据此报警）；1 = 用法/IO 错误。
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing'

const args = process.argv.slice(2)
const fix = args.includes('--fix')
const target = args.find((a) => !a.startsWith('--'))
if (!target) {
  console.error('用法：node scripts/check-orphans.mjs <库目录或 qua.db 路径> [--fix]')
  process.exit(1)
}
const dbPath = target.endsWith('.db') ? resolve(target) : join(resolve(target), 'qua.db')
if (!existsSync(dbPath)) {
  console.error(`找不到库文件：${dbPath}`)
  process.exit(1)
}
const libDir = dbPath.slice(0, dbPath.length - 'qua.db'.length).replace(/[/\\]$/, '')

const db = new DatabaseSync(dbPath, { readOnly: !fix })
if (fix) db.exec('PRAGMA busy_timeout = 1500')

function load() {
  const blocks = db
    .prepare('SELECT id, parent, deleted, ord, created FROM Block')
    .all()
  const indexRows = db.prepare('SELECT block FROM BlockIndex').all()
  const meta = new Map(db.prepare('SELECT key, value FROM meta').all().map((r) => [r.key, r.value]))
  return { blocks, indexRows, meta }
}

function analyze(blocks, indexRows) {
  const ids = new Set(blocks.map((b) => b.id))
  const children = new Map()
  for (const b of blocks) {
    if (b.parent !== null && ids.has(b.parent)) {
      const list = children.get(b.parent)
      if (list) list.push(b.id)
      else children.set(b.parent, [b.id])
    }
  }
  const subtreeSize = (top) => {
    let n = 0
    const stack = [top]
    const seen = new Set()
    while (stack.length > 0) {
      const id = stack.pop()
      if (seen.has(id)) continue
      seen.add(id)
      n++
      for (const c of children.get(id) ?? []) stack.push(c)
    }
    return n
  }
  const tops = blocks
    .filter((b) => b.parent !== null && !ids.has(b.parent))
    .map((b) => ({ id: b.id, parent: b.parent, deleted: b.deleted !== null, size: subtreeSize(b.id), created: b.created }))
    .sort((a, b) => a.created - b.created)
  const inOrphan = new Set()
  for (const t of tops) {
    const stack = [t.id]
    while (stack.length > 0) {
      const id = stack.pop()
      if (inOrphan.has(id)) continue
      inOrphan.add(id)
      for (const c of children.get(id) ?? []) stack.push(c)
    }
  }
  const indexed = new Set(indexRows.map((r) => r.block))
  const missingIndex = blocks.filter((b) => !indexed.has(b.id))
  const danglingIndex = indexRows.filter((r) => !ids.has(r.block))
  return {
    tops,
    orphanBlocks: inOrphan.size,
    missingIndexStandalone: missingIndex.filter((b) => !inOrphan.has(b.id)),
    missingIndexUnderOrphan: missingIndex.filter((b) => inOrphan.has(b.id)).length,
    danglingIndex: danglingIndex.length,
  }
}

function report(a, meta) {
  const live = a.tops.filter((t) => !t.deleted)
  console.log(`库：${dbPath}`)
  console.log(`派生状态：derived_state=${meta.get('derived_state') ?? '?'} fts_state=${meta.get('fts_state') ?? '?'}`)
  if (a.tops.length === 0 && a.missingIndexStandalone.length === 0 && a.danglingIndex === 0) {
    console.log('干净：没有孤儿，没有缺索引的块。')
    return 0
  }
  if (a.tops.length > 0) {
    console.log(`孤儿顶 ${a.tops.length} 棵（共 ${a.orphanBlocks} 个块够不着）：`)
    for (const t of a.tops) {
      console.log(`  ${t.id.slice(0, 12)}… 父=${String(t.parent).slice(0, 12)}… 子树 ${t.size} 块${t.deleted ? '（已软删，不在回收范围）' : ''}`)
    }
  }
  if (a.missingIndexStandalone.length > 0) {
    console.log(`不在孤儿子树内、缺索引行的块 ${a.missingIndexStandalone.length} 个（把 derived_state 标 pending 重建即可）。`)
  }
  if (a.missingIndexUnderOrphan > 0) {
    console.log(`孤儿子树内缺索引行 ${a.missingIndexUnderOrphan} 个（回收后随重建补齐）。`)
  }
  if (a.danglingIndex > 0) console.log(`悬空索引行 ${a.danglingIndex} 条（重建会清）。`)
  console.log(fix ? '' : '只读报告。加 --fix 可把活着的孤儿顶回收到新建的「孤儿回收」页下（先整库备份）。')
  return 2
}

/** Crockford ULID（26 字符，与库内 id 同形） */
function ulid() {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
  let time = Date.now()
  const timePart = []
  for (let i = 0; i < 10; i++) {
    timePart.unshift(alphabet[time % 32])
    time = Math.floor(time / 32)
  }
  const rand = []
  for (let i = 0; i < 16; i++) rand.push(alphabet[Math.floor(Math.random() * 32)])
  return timePart.join('') + rand.join('').slice(0, 16)
}

function applyFix(a) {
  const live = a.tops.filter((t) => !t.deleted)
  if (live.length === 0 && a.missingIndexStandalone.length === 0) {
    console.log('没有可回收的活孤儿，也没有独立缺索引块需要处理。')
    return 0
  }
  // 备份在任何写入之前：备份失败就停（没有回退面不许动手修库）
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupDir = join(libDir, 'backups')
  mkdirSync(backupDir, { recursive: true })
  const backupPath = join(backupDir, `orphan-repair-${stamp}.db`)
  db.exec(`VACUUM INTO '${backupPath.replaceAll("'", "''")}'`)
  console.log(`已备份：${backupPath}`)

  const upsertMeta = db.prepare(
    'INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  )
  db.exec('BEGIN IMMEDIATE')
  try {
    if (live.length > 0) {
      const today = new Date().toISOString().slice(0, 10)
      let name = `孤儿回收 ${today}`
      let n = 2
      const aliasExists = db.prepare('SELECT 1 FROM BlockAlias WHERE name = ?')
      while (aliasExists.get(name)) name = `孤儿回收 ${today} (${n++})`
      const rootId = ulid()
      const now = Date.now()
      const topOrds = db.prepare('SELECT ord FROM Block WHERE parent IS NULL AND ord IS NOT NULL ORDER BY ord DESC LIMIT 1').get()
      const rootOrd = generateKeyBetween(topOrds?.ord ?? null, null)
      db.prepare(
        'INSERT INTO Block(id, content, annos, parent, ord, created, modified, deleted, display, kind, date, query, type) VALUES (?, ?, NULL, NULL, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL)',
      ).run(rootId, JSON.stringify([{ t: 'text', v: name }]), rootOrd, now, now)
      db.prepare('INSERT INTO BlockAlias(name, block, pos, norm) VALUES (?, ?, 0, ?)').run(name, rootId, name.toLowerCase())
      db.prepare("INSERT INTO BlockList(block, list) VALUES (?, 'page')").run(rootId)
      const keys = generateNKeysBetween(null, null, live.length)
      const upd = db.prepare('UPDATE Block SET parent = ?, ord = ? WHERE id = ?')
      for (let i = 0; i < live.length; i++) upd.run(rootId, keys[i], live[i].id)
      console.log(`已回收 ${live.length} 棵孤儿子树（共 ${live.reduce((s, t) => s + t.size, 0)} 块）到新页「${name}」。`)
    }
    // 缺索引/刚回收的块靠重建补行：标 pending，下次打开应用时派生表与 FTS 从内容行重建
    upsertMeta.run('derived_state', 'pending')
    upsertMeta.run('fts_state', 'pending')
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  console.log('已把 derived_state/fts_state 标为 pending：下次打开应用会自动重建索引。')
  return 0
}

try {
  const { blocks, indexRows, meta } = load()
  const a = analyze(blocks, indexRows)
  const code = report(a, meta)
  if (fix && code !== 0) applyFix(a)
  else if (fix) console.log('--fix：库已干净，无事可做。')
  db.close()
  process.exit(fix ? 0 : code)
} catch (e) {
  console.error(`check-orphans 失败：${e instanceof Error ? e.message : String(e)}`)
  if (fix) console.error('若提示 locked，先关掉正在打开这个库的应用再跑 --fix。')
  process.exit(1)
}
