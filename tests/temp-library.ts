import { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openLibraryDb, type Db } from '../src/kernel/library/sqlite.ts'

export function tempLibrary(prefix: string): { db: Db; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  const opened = openLibraryDb(join(dir, 'qua.db'))
  after(() => {
    if (opened.db?.isOpen) opened.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  assert.equal(opened.status, 'created')
  return { db: opened.db!, dir }
}
