/**
 * **资产没到齐时该提示什么**的纯判据：给一份资产同步的结果，回答要弹哪几句。
 *
 * 两类缺口的前途不同，所以不能合成一句「没拉全」：
 *   · `missing`    远端还没有这个名字——持有原件的那台还没同步，它一同步就补上；
 *   · `unreadable` 远端有这个名字、却交不出内容——上传侧只看名字，不会重传，
 *     不会自己好，是唯一需要人动手的状态。
 *
 * 合成一句，「等一等都好」就会一直掩盖「等不好」。
 *
 * ## 为什么是推导而不是在编排里各写一遍
 *
 * 这份结果经 IPC 回来是 `unknown`，而要把它翻成提示的地方有两处（冷启动的
 * bootstrap、正常一轮）；各写一遍，一处改了另一处就会漏。
 */
import type { MsgId } from '../infra/msg.ts'

/** 一句提示：字典键 ＋ 参数（调用方只管翻译并弹出去） */
export interface AssetGapNotice {
  key: MsgId
  args: Record<string, string>
}

/** 缺口的两种前途，按提示的先后排 */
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
  return out
}

/** IPC 拒绝并不是「零缺口」：保留原始原因，禁止把资产传输失败标成同步成功。 */
export function assertAssetSyncSucceeded(result: unknown): void {
  if (result !== null && typeof result === 'object' && 'ok' in result && result.ok === true) return
  const reason = result !== null && typeof result === 'object' && 'error' in result && typeof result.error === 'string'
    ? result.error : 'invalid asset sync response'
  throw new Error(`sync: assets: ${reason}`)
}
