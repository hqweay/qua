/**
 * **一份资产该不该算、算没算过** —— 单 hash 检查与整库游标是**同一谓词的两个粒度**。
 *
 * ```
 * needsOcr(row) := 行存在 ∧ (ocr_text 为空 ∨ ocr_rev 不是当前 rev)
 * eligible(row) := mime 是图片 ∧ 字节 ≤ 上限 ∧ 像素 ≤ 上限
 * ```
 *
 * 两条判据分开：`eligible` 回答「这份字节该不该进 OCR」（准入）；
 * `needsOcr` 回答「结果还算不算数」（缺口）。SQL 侧的缺口游标（`ocrGapPage`）
 * 把两者写进同一个 `where`，这里给单 hash 的交互道与测试用同一份语义。
 *
 * ⚠️ 失败**不落盘**：没有 `status` 列、没有 `failed` 行。失败是内存态的负缓存，
 * 重启即忘 —— 这是「失败原因不需要跨会话记住」的取舍（重开一次的成本远小于
 * 第二套状态的维护成本）。
 */
import { IMAGE_MIME_ALLOWLIST, MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS, isImageMime } from '../infra/assets.ts'

/** 缺口行的**头部**（不读图片字节、不读块、不解码） */
export interface OcrAssetHead {
  hash: string
  mime: string
  size: number
  w?: number
  h?: number
  addedAt: number
}

/** 一行的 OCR 持久态：`text === null` ⇒ 没算过；`rev !== 当前` ⇒ 结果过期 */
export interface OcrRowState {
  text: string | null
  rev: number | null
}

/** 这份结果还算不算数（done 的唯一定义） */
export function needsOcr(state: OcrRowState | undefined, rev: number): boolean {
  if (!state) return true
  if (state.text === null) return true
  return state.rev !== rev
}

/** 这份字节能不能进 OCR（准入；像素上限用行里已有的 w/h 先筛） */
export function eligibleOcr(head: Pick<OcrAssetHead, 'mime' | 'size' | 'w' | 'h'>): boolean {
  if (!isImageMime(head.mime)) return false
  if (head.size > MAX_IMAGE_BYTES) return false
  if (head.w !== undefined && head.h !== undefined && head.w * head.h > MAX_IMAGE_PIXELS) return false
  return true
}

/** SQL 侧缺口游标的准入参数（与 `eligibleOcr` 同源，避免两处各写一份 allowlist） */
export interface OcrGapQuery {
  rev: number
  /** 上一页最后一条的 `(added_at, hash)`；首页不带 */
  afterAt?: number
  afterHash?: string
  limit: number
}

/** 缺口游标一页：只读行头，算完的行自然从谓词消失 */
export interface OcrGapPage {
  rows: OcrAssetHead[]
  /** 下一页游标；`null` ＝ 已到底 */
  next: { afterAt: number; afterHash: string } | null
}

/** SQL 绑定的准入常量（主进程只按参数拼 SQL，不自己再维护一份 allowlist） */
export const OCR_ELIGIBLE = {
  mimeAllowlist: IMAGE_MIME_ALLOWLIST as readonly string[],
  maxBytes: MAX_IMAGE_BYTES,
  maxPixels: MAX_IMAGE_PIXELS,
} as const

/**
 * 一次提交里的一行 OCR 结果（完成标记）。
 *
 * 它与同一批 FTS 行**同事务**写（`save` 的 `ocr` 选项）：分开两次写会留下
 * 「标记 done、索引缺行」的静默永久缺口——游标再也不选它，用户永远搜不到。
 */
export interface OcrCommitRow {
  hash: string
  /** `''` ＝ 算过、确实没有字（空白图；这是 done 的一种，不是失败） */
  text: string
  rev: number
}
