/** 冷启动和普通同步共用同一份 IPC 判据。未轮到的引用无法判断远端状态。 */
import type { MsgId } from '../infra/msg.ts'

/** 一句提示：字典键 ＋ 参数（调用方只管翻译并弹出去） */
export interface AssetGapNotice {
  key: MsgId
  args: Record<string, string>
}

/** 已检查的两类缺口，按提示的先后排。 */
const GAPS = [
  ['missing', 'ui.sync.assetsMissing'],
  ['unreadable', 'ui.sync.assetsUnreadable'],
] as const

export function assetGapNoticesOf(result: unknown): AssetGapNotice[] {
  if (result === null || typeof result !== 'object') return []
  const r = result as Record<string, unknown>
  const out: AssetGapNotice[] = []
  for (const [field, key] of GAPS) {
    const hashes = r[field]
    if (!Array.isArray(hashes) || hashes.length === 0) continue
    out.push({ key, args: { n: String(hashes.length) } })
  }
  const count = r.deferredCount
  if (typeof count === 'number' && Number.isSafeInteger(count) && count > 0) {
    out.push({ key: 'ui.sync.assetsDeferred', args: { n: String(count) } })
  }
  return out
}

/** IPC 拒绝并不是「零缺口」：保留原始原因，禁止把资产传输失败标成同步成功。 */
export function assertAssetSyncSucceeded(result: unknown): void {
  if (result !== null && typeof result === 'object' && 'ok' in result && result.ok === true) return
  const reason = result !== null && typeof result === 'object' && 'error' in result && typeof result.error === 'string'
    ? result.error : 'invalid asset sync response'
  throw new Error(`sync: assets: ${reason}`)
}
