/**
 * `meta` 表的两格读写。
 *
 * 为什么单独一个文件：开库路径（`sqlite.ts`）与旧库兼容（`migrations.ts`）都要写状态，
 * 而迁移由 `sqlite.ts` 调用——把这两格放进零依赖叶子，调用方向就只剩一条向下边。
 */
import type { DatabaseSync } from 'node:sqlite'

type Db = DatabaseSync

export function readMeta(db: Db, key: string): string | undefined {
  const rows = db.prepare('select value from meta where key = ?').all(key) as { value: string }[]
  return rows[0]?.value
}

export function writeMeta(db: Db, key: string, value: string): void {
  db.prepare('insert into meta (key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(
    key,
    value,
  )
}
