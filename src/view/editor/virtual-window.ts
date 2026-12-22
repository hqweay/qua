/**
 * **虚拟化窗口的覆盖判据**：窗口按**视口高度**选行，而不是只按固定行数。
 *
 * 口径：`windowAroundRow` 保证锚点行以下覆盖「一屏 ＋ 预读」、以上留同样一档预读，
 * 同时保留 `radius` 作为**最小行数**（高行也不至于只挂一两行）；`needsRecenterWindow`
 * 在视口顶端行快碰到窗口下沿（下方不够一屏）或上沿时要求换窗。
 *
 * 为什么不在换窗时「以视口顶行为中心 ± radius 行」：那会让下方只挂 `radius` 行，
 * 短行文档里视口下半截直接落进占位区——读者看到的就是一条虚线空白框。
 */
import type { RowHeightIndex } from './height-index.ts'

export interface VirtualWindowSpan {
  from: number
  /** 排他上界 */
  to: number
}

export interface VirtualWindowOptions {
  /** 滚动视口高度（px）；<=0 ＝ 量不到（隐藏面），退回纯行数窗口 */
  viewport: number
  /** 锚点上下至少挂多少行（设备偏好的 radius） */
  radius: number
}

/** 视口外多挂的高度：至少 240px，或半屏 */
function overscanOf(viewport: number): number {
  return Math.max(240, Math.round(viewport * 0.5))
}

/**
 * 触发换窗的下方余量：视口下方至少还要剩「一屏 ＋ 这一档」才不急着换。
 * 比窗口初始预读小一档，留出滚动滞回，避免每滚几像素就重建一次窗口。
 */
function belowGuardOf(viewport: number): number {
  return Math.max(120, Math.round(viewport * 0.15))
}

function upSlackRows(radius: number): number {
  return Math.max(1, Math.min(4, Math.max(1, Math.trunc(radius))))
}

/**
 * 围绕 `anchorIndex` 选一窗行：覆盖视口高度 ＋ 上下预读，且上下各不少于 radius 行。
 * `anchorOffset` 是视口顶已经滚进锚点行内部的高度；成窗的覆盖起点是**视口顶**，
 * 不是锚点行顶（高行中间时不扣掉会把半屏预算花在已滚出去的半截上）。
 */
export function windowAroundRow(
  index: RowHeightIndex,
  anchorIndex: number,
  opts: VirtualWindowOptions,
  anchorOffset = 0,
): VirtualWindowSpan {
  const n = index.count
  if (n <= 0) return { from: 0, to: 0 }
  const anchor = Math.max(0, Math.min(n - 1, Math.trunc(anchorIndex)))
  const radius = Math.max(0, Math.trunc(opts.radius))
  if (!(opts.viewport > 0)) {
    return {
      from: Math.max(0, anchor - radius),
      to: Math.min(n, anchor + radius + 1),
    }
  }
  const over = overscanOf(opts.viewport)
  const offset = Number.isFinite(anchorOffset) ? Math.max(0, anchorOffset) : 0
  const base = index.prefix(anchor) + offset
  const belowRow = index.find(base + opts.viewport + over)
  const aboveRow = index.find(Math.max(0, base - over))
  return {
    from: Math.max(0, Math.min(anchor - radius, aboveRow)),
    to: Math.min(n, Math.max(anchor + radius + 1, belowRow + 1)),
  }
}

/**
 * 视口顶行是否已贴到窗口边缘（需要换窗）。`rowIndex` 不在窗口里 ⇒ 直接要换。
 *
 * `anchorOffset` 是视口顶已经滚进锚点行内部的高度（0＝正贴行顶）。锚点行可能远高于
 * 一屏（视图块/长文），不扣掉它会把行内已滚出视口的半截也算成下方余量——窗口
 * 以为还盖得住，实际视口底已经落进尾部占位。
 */
export function needsRecenterWindow(
  index: RowHeightIndex,
  rowIndex: number,
  win: VirtualWindowSpan,
  opts: VirtualWindowOptions,
  anchorOffset = 0,
): boolean {
  const n = index.count
  if (n <= 0) return false
  if (win.to <= win.from || win.from < 0 || win.to > n) return true
  if (rowIndex < win.from || rowIndex >= win.to) return true
  if (!(opts.viewport > 0)) {
    const slack = upSlackRows(opts.radius)
    return (win.from > 0 && rowIndex - win.from <= slack) || rowIndex >= win.to - slack
  }
  const up = upSlackRows(opts.radius)
  if (win.from > 0 && rowIndex - win.from <= up) return true
  if (win.to < n) {
    const offset = Number.isFinite(anchorOffset) ? Math.max(0, anchorOffset) : 0
    const below = index.prefix(win.to) - index.prefix(rowIndex) - offset
    if (below < opts.viewport + belowGuardOf(opts.viewport)) return true
  }
  return false
}
