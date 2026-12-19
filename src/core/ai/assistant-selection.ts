/**
 * 助手消息选区浮动工具条的纯几何（零 DOM，入参全是矩形/尺寸，便于单测夹取）。
 *
 * 工具条固定在视口坐标里：优先贴选区下方（不遮选区），下方放不下翻到上方，
 * 左右居中于选区并连同垂直方向一起夹在消息区 bounds 与视口的交集内。
 */

export interface AssistantSelectionRect {
  left: number
  top: number
  right: number
  bottom: number
}

export interface AssistantSelectionViewport {
  width: number
  height: number
}

export const ASSISTANT_SELECTION_TOOLBAR_GAP = 6
export const ASSISTANT_SELECTION_TOOLBAR_MARGIN = 8

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.max(min, Math.min(max, value))
}

/** 工具条在消息区与视口交集内允许的最大宽度（已扣两侧留白）。 */
export function resolveAssistantSelectionToolbarMaxWidth(input: {
  bounds: AssistantSelectionRect
  viewport: AssistantSelectionViewport
  margin?: number
}): number {
  const margin = input.margin ?? ASSISTANT_SELECTION_TOOLBAR_MARGIN
  const left = Math.max(input.bounds.left, 0)
  const right = Math.min(input.bounds.right, input.viewport.width)
  return Math.max(0, right - left - margin * 2)
}

export function resolveAssistantSelectionToolbarPosition(input: {
  bounds: AssistantSelectionRect
  selection: AssistantSelectionRect
  viewport: AssistantSelectionViewport
  size: { width: number; height: number }
  gap?: number
  margin?: number
}): { left: number; top: number } {
  const gap = input.gap ?? ASSISTANT_SELECTION_TOOLBAR_GAP
  const margin = input.margin ?? ASSISTANT_SELECTION_TOOLBAR_MARGIN
  const viewLeft = Math.max(input.bounds.left, 0)
  const viewTop = Math.max(input.bounds.top, 0)
  const viewRight = Math.min(input.bounds.right, input.viewport.width)
  const viewBottom = Math.min(input.bounds.bottom, input.viewport.height)
  const minLeft = viewLeft + margin
  const maxLeft = viewRight - margin - input.size.width
  const minTop = viewTop + margin
  const maxTop = viewBottom - margin - input.size.height

  const centered = input.selection.left
    + (input.selection.right - input.selection.left - input.size.width) / 2
  let left: number
  if (maxLeft < minLeft) {
    left = clamp(viewLeft, 0, Math.max(0, input.viewport.width - input.size.width))
  } else {
    left = clamp(centered, minLeft, maxLeft)
  }

  const below = input.selection.bottom + gap
  const above = input.selection.top - gap - input.size.height
  let top: number
  if (maxTop < minTop) {
    // 极矮视口：工具条比可用高度还高时钉在可见区域上沿，仍不越出上边界。
    top = minTop
  } else if (below <= maxTop) {
    top = Math.max(minTop, below)
  } else if (above >= minTop) {
    top = Math.min(maxTop, above)
  } else {
    // 选区几乎铺满可见区：上下都放不下时钉在可见区上沿，不遮住下方输入区。
    top = minTop
  }
  return { left, top }
}
