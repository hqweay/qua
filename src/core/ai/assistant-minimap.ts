/**
 * 助手对话快速跳转（minimap）的纯逻辑：turn 条目派生、预览纯文本、刻度合并、
 * 指针解析、滚动当前项与跳转定位辅助。零 DOM，右槽与中心标签页两个视图共用。
 */
import { assistantMarkdownPlainText } from './markdown.ts'

export const ASSISTANT_MINIMAP_MIN_ITEMS = 2
export const ASSISTANT_MINIMAP_MARK_SPACING = 5
export const ASSISTANT_MINIMAP_ITEM_SPACING = 8
export const ASSISTANT_MINIMAP_PREVIEW_INSET = 8
export const ASSISTANT_MINIMAP_PREVIEW_MAX_WIDTH = 320
/** 预览卡与轨道左缘的水平间隔 */
export const ASSISTANT_MINIMAP_PREVIEW_GAP = 32
export const ASSISTANT_MINIMAP_DEFAULT_MARK_WIDTH = 8
export const ASSISTANT_MINIMAP_EXPANDED_MARK_WIDTH = 24
export const ASSISTANT_MINIMAP_NAV_SIZE = 20
export const ASSISTANT_MINIMAP_NAV_GAP = 6
export const ASSISTANT_MINIMAP_NAV_REACH = ASSISTANT_MINIMAP_NAV_SIZE + ASSISTANT_MINIMAP_NAV_GAP
export const ASSISTANT_MINIMAP_HIT_TOLERANCE = 4
const ASSISTANT_MINIMAP_HIT_STRIP_LEFT = 32
const ASSISTANT_MINIMAP_HIT_STRIP_MAX_WIDTH = 40
const ASSISTANT_MINIMAP_HIT_STRIP_MIN_WIDTH = 8
const ASSISTANT_MINIMAP_NAVIGATION_REACH = 14

export interface AssistantMinimapTurnInput {
  readonly question: string
  readonly text?: string
}

export interface AssistantMinimapItem {
  /** 稳定 turn key（同会话重建时不变） */
  readonly id: string
  /** 对应消息 DOM 的 data-turn-index（原 history 索引；pending 为 history.length） */
  readonly turnIndex: number
  /** 用户问题纯文本，已去 Markdown/压空白/限长，可空 */
  readonly userText: string
  /** 仅最终助手回答的纯文本；等待/流式中为 null，不伪造 */
  readonly assistantText: string | null
  readonly pending: boolean
}

export interface AssistantMinimapMarkGroup {
  readonly markIndex: number
  readonly topPercent: number
  readonly itemIndices: readonly number[]
}

/** 由会话历史与当前待答问题派生刻度条目；空转与空白待答跳过。 */
export function deriveAssistantMinimapItems(
  history: readonly AssistantMinimapTurnInput[],
  pendingQuestion?: string | null,
): AssistantMinimapItem[] {
  const items: AssistantMinimapItem[] = []
  for (let index = 0; index < history.length; index += 1) {
    const turn = history[index]
    if (!turn) continue
    const userText = assistantMarkdownPlainText(turn.question ?? '')
    const assistantText = assistantMarkdownPlainText(turn.text ?? '')
    if (userText === '' && assistantText === '') continue
    items.push({
      id: `turn-${index}`,
      turnIndex: index,
      userText,
      assistantText: assistantText === '' ? null : assistantText,
      pending: false,
    })
  }
  const pendingText = assistantMarkdownPlainText(pendingQuestion ?? '')
  if (pendingText !== '') {
    items.push({
      id: `turn-${history.length}`,
      turnIndex: history.length,
      userText: pendingText,
      assistantText: null,
      pending: true,
    })
  }
  return items
}

/** 轨道自然高度（首尾条目中心间距）：5 条首尾相距 32px；外层再按可用高度封顶。 */
export function resolveAssistantMinimapNaturalHeight(itemCount: number): number {
  return Math.max(1, (Math.max(0, Math.floor(itemCount)) - 1) * ASSISTANT_MINIMAP_ITEM_SPACING)
}

export interface AssistantMinimapHitStrip {
  readonly left: number
  readonly width: number
}

export interface AssistantMinimapGeometry {
  readonly strip: AssistantMinimapHitStrip
  /** 轨道左缘；窄沟时整体右移，让居中的导航钮不越左边界。 */
  readonly railLeft: number
  readonly stripWidth: number
  /** 热区左缘与宽度（全局坐标，按可用左侧沟夹取，不压正文）。 */
  readonly hotLeft: number
  readonly hotWidth: number
  readonly hotOffsetLeft: number
  /** 导航钮相对轨道左缘的中心偏移（窄/零沟时右移，保证 20px 按钮左缘不越 0）。 */
  readonly navOffsetLeft: number
  readonly previewLeft: number
}

/** 刻度带在左侧沟里的基准位置：宽沟靠右 32px，窄沟贴左留最小 8px。 */
export function resolveAssistantMinimapHitStrip(measuredSideGutter: number): AssistantMinimapHitStrip {
  const sideGutter = Number.isFinite(measuredSideGutter)
    ? Math.max(0, Math.floor(measuredSideGutter))
    : 0
  if (sideGutter < ASSISTANT_MINIMAP_HIT_STRIP_LEFT + ASSISTANT_MINIMAP_NAVIGATION_REACH) {
    return { left: 0, width: Math.min(ASSISTANT_MINIMAP_HIT_STRIP_MIN_WIDTH, sideGutter) }
  }
  return {
    left: ASSISTANT_MINIMAP_HIT_STRIP_LEFT,
    width: Math.min(ASSISTANT_MINIMAP_HIT_STRIP_MAX_WIDTH, sideGutter - ASSISTANT_MINIMAP_HIT_STRIP_LEFT),
  }
}

/**
 * 视觉轨道与稳定热区分离：热区横向覆盖展开条并留左右容错，纵向另按首尾 +4px 与导航区裁；
 * 横向只占可用左侧沟，正文选择优先。
 */
export function resolveAssistantMinimapGeometry(measuredSideGutter: number): AssistantMinimapGeometry {
  const sideGutter = Number.isFinite(measuredSideGutter)
    ? Math.max(0, Math.floor(measuredSideGutter))
    : 0
  const strip = resolveAssistantMinimapHitStrip(sideGutter)
  const navCenterFromRailLeft = ASSISTANT_MINIMAP_NAV_SIZE / 2
    - ASSISTANT_MINIMAP_DEFAULT_MARK_WIDTH / 2
  const railLeft = Math.min(Math.max(strip.left, navCenterFromRailLeft), sideGutter)
  const hotLeft = Math.max(0, railLeft - ASSISTANT_MINIMAP_HIT_TOLERANCE)
  const hotRight = Math.min(
    sideGutter,
    railLeft + ASSISTANT_MINIMAP_EXPANDED_MARK_WIDTH + ASSISTANT_MINIMAP_HIT_TOLERANCE,
  )
  return {
    strip,
    railLeft,
    stripWidth: strip.width,
    hotLeft,
    hotWidth: Math.max(0, hotRight - hotLeft),
    hotOffsetLeft: hotLeft - railLeft,
    navOffsetLeft: Math.max(
      ASSISTANT_MINIMAP_DEFAULT_MARK_WIDTH / 2,
      ASSISTANT_MINIMAP_NAV_SIZE / 2 - railLeft,
    ),
    previewLeft: resolveAssistantMinimapPreviewLeft(railLeft),
  }
}

/** 预览卡在轨道右侧起点与可用宽度上限（宽上限 320，避开容器右缘）。 */
export function resolveAssistantMinimapPreviewLeft(railLeft: number): number {
  return Math.max(0, Math.floor(railLeft)) + ASSISTANT_MINIMAP_PREVIEW_GAP
}

export function resolveAssistantMinimapPreviewMaxWidth(containerWidth: number, left: number): number {
  const available = containerWidth - left - ASSISTANT_MINIMAP_PREVIEW_INSET
  return Math.max(0, Math.min(ASSISTANT_MINIMAP_PREVIEW_MAX_WIDTH, Math.floor(available)))
}

/** 条目在轨道上的百分比位置（首 0%，末 100%）。 */
export function resolveAssistantMinimapTopPercent(index: number, itemCount: number): number {
  if (itemCount <= 1) return 0
  const clamped = Math.max(0, Math.min(index, itemCount - 1))
  return (clamped / (itemCount - 1)) * 100
}

/** 轨道高度内按最小间距可容纳的刻度数；条目更多时相邻条目合并到同一刻度。 */
export function resolveAssistantMinimapMarkCount(itemCount: number, railHeight: number): number {
  const count = Math.max(0, Math.floor(itemCount))
  if (count === 0) return 0
  if (railHeight <= 0) return count
  const capacity = Math.floor(railHeight / ASSISTANT_MINIMAP_MARK_SPACING) + 1
  return Math.min(count, Math.max(2, capacity))
}

/** 条目索引映射到所属刻度索引（刻度不足时按比例合并，首尾对齐）。 */
export function resolveAssistantMinimapMarkIndex(
  itemIndex: number,
  itemCount: number,
  markCount: number,
): number {
  if (itemCount <= 0 || markCount <= 0) return 0
  const clampedItem = Math.max(0, Math.min(itemIndex, itemCount - 1))
  const clampedMarks = Math.min(itemCount, Math.max(1, Math.floor(markCount)))
  if (clampedMarks >= itemCount) return clampedItem
  if (itemCount === 1) return 0
  return Math.max(
    0,
    Math.min(clampedMarks - 1, Math.round((clampedItem / (itemCount - 1)) * (clampedMarks - 1))),
  )
}

/** 按刻度分组条目，供渲染刻度与按比例解析具体条目。 */
export function groupAssistantMinimapMarks(itemCount: number, markCount: number): AssistantMinimapMarkGroup[] {
  const count = Math.max(0, Math.floor(itemCount))
  if (count === 0) return []
  const marks = Math.min(count, Math.max(1, Math.floor(markCount)))
  const groups: number[][] = Array.from({ length: marks }, () => [])
  for (let index = 0; index < count; index += 1) {
    const markIndex = resolveAssistantMinimapMarkIndex(index, count, marks)
    groups[markIndex]?.push(index)
  }
  return groups.map((itemIndices, markIndex) => ({
    markIndex,
    topPercent: resolveAssistantMinimapTopPercent(markIndex, marks),
    itemIndices,
  })).filter(group => group.itemIndices.length > 0)
}

/** 指针纵坐标按轨道比例解析到具体条目（合并刻度内也可区分相邻条目）。 */
export function resolveAssistantMinimapIndexFromPointer(input: {
  readonly itemCount: number
  readonly railTop: number
  readonly railHeight: number
  readonly pointerY: number
}): number | null {
  const { itemCount, railTop, railHeight, pointerY } = input
  if (itemCount <= 0 || railHeight <= 0) return null
  if (itemCount === 1) return 0
  const progress = Math.max(0, Math.min(1, (pointerY - railTop) / railHeight))
  return Math.max(0, Math.min(itemCount - 1, Math.round(progress * (itemCount - 1))))
}

/** 键盘上下/Home/End 步进当前预览项；首尾 clamp。 */
export function stepAssistantMinimapIndex(current: number | null, delta: number, itemCount: number): number | null {
  if (itemCount <= 0) return null
  if (current === null) return delta < 0 ? itemCount - 1 : 0
  const base = Math.max(0, Math.min(current, itemCount - 1))
  return Math.max(0, Math.min(itemCount - 1, base + Math.round(delta)))
}

/** 滚动同步：按视口中线取最后一条已越过的用户消息，滚到底部固定最后一条。 */
export function resolveAssistantMinimapCurrentIndex(input: {
  readonly itemTops: readonly number[]
  readonly viewportCenter: number
  readonly atEnd: boolean
}): number | null {
  const { itemTops, viewportCenter, atEnd } = input
  if (itemTops.length === 0) return null
  if (atEnd) return itemTops.length - 1
  let active: number | null = null
  for (let index = 0; index < itemTops.length; index += 1) {
    if ((itemTops[index] ?? Number.POSITIVE_INFINITY) <= viewportCenter) active = index
    else break
  }
  return active ?? 0
}

/** 跳转到某轮用户消息的滚动目标：尽量居中并 clamp 在可滚动范围内。 */
export function resolveAssistantMinimapScrollTop(input: {
  readonly elementTop: number
  readonly elementHeight: number
  readonly viewportHeight: number
  readonly scrollHeight: number
}): number {
  const max = Math.max(0, input.scrollHeight - input.viewportHeight)
  const centered = input.elementTop - Math.max(0, (input.viewportHeight - input.elementHeight) / 2)
  return Math.max(0, Math.min(max, Math.round(centered)))
}

/** 预览卡片跟随当前刻度，夹取在可见聊天区域与视口交集内。 */
export function resolveAssistantMinimapPreviewTop(input: {
  readonly anchorY: number
  readonly previewHeight: number
  readonly boundsTop: number
  readonly boundsBottom: number
  readonly inset?: number
}): number {
  const inset = Math.max(0, input.inset ?? ASSISTANT_MINIMAP_PREVIEW_INSET)
  const height = Math.max(0, input.previewHeight)
  const minTop = input.boundsTop + inset
  const maxTop = Math.max(minTop, input.boundsBottom - inset - height)
  return Math.max(minTop, Math.min(maxTop, input.anchorY - height / 2))
}
