/**
 * Token 用量统计的设备级持久化台账（Electron 主进程）。
 *
 * 严格按库 `libraryId` 隔离查询与清理；原子写临时文件再 rename。
 * 仅持久化统计元数据（由 `normalizeTokenUsageRecord` 净化），不含正文、提示词或凭据。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  normalizeTokenUsageStoreSnapshot,
  serializeTokenUsageStoreSnapshot,
  upsertTokenUsageRecord,
  type TokenUsageRecord,
} from '../../src/core/ai/token-usage.ts'

export interface TokenUsageStoreDeps {
  storePath: string
  onPersistError?: (error: unknown) => void
}

export interface TokenUsageStore {
  record: (entry: TokenUsageRecord) => boolean
  list: (libraryId: string) => TokenUsageRecord[]
  clear: (libraryId: string) => number
}

export function createTokenUsageStore(deps: TokenUsageStoreDeps): TokenUsageStore {
  let records: TokenUsageRecord[] = load()

  function load(): TokenUsageRecord[] {
    try {
      if (!existsSync(deps.storePath)) return []
      const raw: unknown = JSON.parse(readFileSync(deps.storePath, 'utf8'))
      return normalizeTokenUsageStoreSnapshot(raw)
    } catch {
      return []
    }
  }

  function save(): void {
    try {
      mkdirSync(dirname(deps.storePath), { recursive: true })
      const temp = `${deps.storePath}.${process.pid}.tmp`
      writeFileSync(temp, JSON.stringify(serializeTokenUsageStoreSnapshot(records)), 'utf8')
      renameSync(temp, deps.storePath)
    } catch (error) {
      deps.onPersistError?.(error)
    }
  }

  return {
    record(entry) {
      const result = upsertTokenUsageRecord(records, entry)
      if (!result.changed) return false
      records = result.records
      save()
      return true
    },
    list(libraryId) {
      const id = libraryId.trim()
      if (id === '') return []
      return records.filter(r => r.libraryId === id).map(r => ({ ...r, tokens: { ...r.tokens }, ...(r.context ? { context: { ...r.context } } : {}) }))
    },
    clear(libraryId) {
      const id = libraryId.trim()
      if (id === '') return 0
      const before = records.length
      records = records.filter(r => r.libraryId !== id)
      const removed = before - records.length
      if (removed > 0) save()
      return removed
    },
  }
}
