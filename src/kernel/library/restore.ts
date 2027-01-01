/**
 * 恢复只在启动、打开会话之前执行。活连接与内存模型会继续写旧文件，
 * 旧 WAL 也不能让新库接管。库身份由 library.json 决定，缺失的 meta 由 openSession 补全。
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  BACKUPS_DIR,
  DB_FILE,
  DB_TABLES,
  MANIFEST_FILE,
  META_KEYS,
  judgeDbVersion,
  parseManifest,
} from '../../core/identity/library.ts'
import { readMeta } from './meta.ts'
import { contentTableBeforeMigration } from './migrations.ts'
import { libraryIdentityConflict } from './session.ts'
import { openLibraryDb, readUserVersion, snapshotLibrary } from './sqlite.ts'

export interface BackupEntry {
  /** 绝对路径 */
  file: string
  /** 文件名里的 epoch 毫秒（排序与显示用） */
  at: number
  /** 文件名里的用途标签（`manual`／`before-migrate-v8`／`before-restore`…） */
  label: string
  /** 字节数（给用户判断「这份像不像我的库」） */
  size: number
}

export type RestoreResult =
  | { status: 'ok'; restored: string; beforeRestore: string }
  /** 快照文件不存在 */
  | { status: 'failed'; reason: 'no-such-backup'; file: string }
  /** 快照的 schema 版本比这版应用新：拒绝（不猜着读） */
  | { status: 'failed'; reason: 'too-new'; version: number }
  /** 快照的 `user_version` 不是合法版本号 */
  | { status: 'failed'; reason: 'corrupt'; version: number }
  /** 其它 IO / SQLite 错误 */
  | { status: 'failed'; reason: 'io'; detail: string }

/**
 * 列出一份库的**可恢复快照**，按时间倒序（最近的在最前）。
 *
 * 只认 `.db`：目录里可能有 `.db-wal`／`.db-shm` 这类伴生文件，
 * 也可能有人顺手放了笔记。混进来会让「选哪一份」变成猜。
 */
export function listBackups(libraryDir: string): BackupEntry[] {
  const dir = join(libraryDir, BACKUPS_DIR)
  if (!existsSync(dir)) return []
  const out: BackupEntry[] = []
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.db')) continue
    const file = join(dir, name)
    const m = /^(\d+)-(.+)\.db$/.exec(name)
    let size = 0
    try {
      size = statSync(file).size
    } catch {
      continue // 列目录与 stat 之间被删掉：跳过，不炸整个列表
    }
    out.push({ file, at: m ? Number(m[1]) : 0, label: m ? m[2]! : name, size })
  }
  return out.sort((a, b) => b.at - a.at)
}

function checkpoint(db: DatabaseSync): void {
  if (db.prepare('pragma wal_checkpoint(truncate)').get()?.busy !== 0) throw new Error('database is busy')
}

function requireStandalone(file: string): void {
  // 即使 checkpoint 成功，另一个连接也可能仍持有 WAL。不能替它删伴生文件。
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (existsSync(file + suffix)) throw new Error(`database still has ${suffix}: ${file}`)
  }
}

type RestoreTarget = { dir: string; id: string }

function checkBackup(db: DatabaseSync, target: RestoreTarget, tables = Object.values(DB_TABLES)): void {
  if (db.prepare('pragma quick_check(1)').get()?.quick_check !== 'ok') throw new Error('backup integrity check failed')
  // quick_check 不验证应用依赖的主键。按建库 DDL 检查，允许迁移保留额外列或不同列序。
  const fresh = openLibraryDb(':memory:')
  if (!('db' in fresh)) throw new Error(`cannot read current schema: ${fresh.status}`)
  try {
    const columns = "select c.name, c.pk from sqlite_schema t, pragma_table_info(t.name) c where t.type = 'table' and t.name = ?"
    const expected = fresh.db.prepare(columns)
    const actual = db.prepare(columns)
    for (const table of tables) {
      const found = new Map(actual.all(table).map((row) => [row.name, row.pk]))
      for (const { name, pk } of expected.all(table)) {
        if (found.get(name) !== pk) throw new Error(`backup schema mismatch: ${table}.${name}`)
        found.delete(name)
      }
      if ([...found.values()].some(Boolean)) throw new Error(`backup primary key mismatch: ${table}`)
    }
  } finally {
    fresh.db.close()
  }
  if (libraryIdentityConflict(target.dir, target.id, readMeta(db, META_KEYS.libraryId))) {
    throw new Error('backup library identity mismatch')
  }
}

function prepareBackup(
  target: RestoreTarget,
  backupFile: string,
  temp: string,
): string | Extract<RestoreResult, { status: 'failed' }> {
  const source = new DatabaseSync(backupFile, { readOnly: true })
  let candidate: string
  try {
    const version = readUserVersion(source)
    const verdict = judgeDbVersion(version)
    if (verdict.status === 'too-new') return { status: 'failed', reason: 'too-new', version }
    // 新库可以从零建表；恢复时把空文件当成新库会清掉用户的内容。
    if (verdict.status === 'fresh' || verdict.status === 'corrupt') return { status: 'failed', reason: 'corrupt', version }
    // 早期迁移会重建内容表。旧表列随版本变化，不能按当前列校验，也不能要求已有内容。
    if (verdict.status === 'migrate') {
      const table = contentTableBeforeMigration(version)
      if (!source.prepare("select 1 from sqlite_schema where type = 'table' and name = ?").get(table)) {
        throw new Error(`backup missing content table: ${table}`)
      }
      checkBackup(source, target, [DB_TABLES.settings, DB_TABLES.meta])
    }
    candidate = snapshotLibrary(source, temp, 'restore')
  } finally {
    source.close()
  }

  const opened = openLibraryDb(candidate)
  if (opened.status === 'migrate-failed') throw opened.error
  if (opened.status === 'too-new' || opened.status === 'corrupt') {
    return { status: 'failed', reason: opened.status, version: opened.version }
  }
  const db = opened.db
  try {
    if (opened.status === 'created') throw new Error('empty backup')
    checkBackup(db, target)
    checkpoint(db)
  } finally {
    db.close()
  }
  requireStandalone(candidate)
  return candidate
}

function snapshotCurrent(target: RestoreTarget, live: string, temp: string): string {
  const current = statSync(live, { throwIfNoEntry: false })
  if (!current || (current.isFile() && current.size === 0)) return ''
  // openLibraryDb 会升级旧库。回退快照应保留恢复开始时的版本与内容。
  const db = new DatabaseSync(live)
  try {
    const verdict = judgeDbVersion(readUserVersion(db))
    if (verdict.status === 'ok') {
      checkBackup(db, target)
    } else if (verdict.status === 'migrate') {
      const trial = prepareBackup(target, live, join(temp, 'rollback'))
      if (typeof trial !== 'string') throw new Error(`cannot restore current database: ${trial.reason}`)
    } else {
      throw new Error(`live db unreadable: ${verdict.status}`)
    }
    const beforeRestore = snapshotLibrary(db, target.dir, 'before-restore')
    checkpoint(db)
    return beforeRestore
  } finally {
    db.close()
  }
}

export function restoreFromBackup(libraryDir: string, backupFile: string, opts: { expectId?: string } = {}): RestoreResult {
  if (!existsSync(backupFile)) return { status: 'failed', reason: 'no-such-backup', file: backupFile }

  let temp: string | undefined
  try {
    const manifest = parseManifest(readFileSync(join(libraryDir, MANIFEST_FILE), 'utf8'))
    if (manifest.status !== 'ok' || libraryIdentityConflict(libraryDir, manifest.manifest.id, opts.expectId || undefined)) {
      throw new Error('library identity mismatch')
    }
    const target = { dir: libraryDir, id: manifest.manifest.id }
    // 临时目录与主库同卷，迁移产生的快照也在其中。只有 rename 会替换主库。
    temp = mkdtempSync(join(libraryDir, '.restore-'))
    const candidate = prepareBackup(target, backupFile, temp)
    if (typeof candidate !== 'string') return candidate
    const live = join(libraryDir, DB_FILE)
    const beforeRestore = snapshotCurrent(target, live, temp)
    requireStandalone(live)
    renameSync(candidate, live)
    return { status: 'ok', restored: backupFile, beforeRestore }
  } catch (e) {
    return { status: 'failed', reason: 'io', detail: String(e) }
  } finally {
    if (temp) {
      try {
        rmSync(temp, { recursive: true, force: true })
      } catch (e) {
        console.warn('[library] restore cleanup failed', e)
      }
    }
  }
}
