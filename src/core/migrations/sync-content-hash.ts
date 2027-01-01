import { cellValueHash } from '../sync/cells.ts'

/** 旧账不符时可能有离线编辑，不能用当前正文替它确认。 */
export function migrateContentHash(content: string, modified: number, oldHash: string): string | null {
  let runs: unknown
  try {
    runs = JSON.parse(content)
  } catch {
    return null
  }
  if (!Array.isArray(runs) || cellValueHash({ runs, modified }) !== oldHash) return null
  return cellValueHash(runs)
}
