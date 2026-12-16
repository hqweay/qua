/**
 * **lightbox 视图变换的纯计算**：缩放、平移、旋转都在这里，不碰 DOM。
 *
 * 坐标口径：
 *   · `scale` 是相对「适应窗口」的倍率，1 表示适应，不直接等于图片像素倍率；
 *   · `tx/ty` 是图片中心相对舞台中心的屏幕像素位移；
 *   · 图片布局尺寸由 `fitLayout()` 按当前旋转方向算出（旋转 90° 时布局框不变，
 *     视觉宽高互换），CSS 只负责 `translate() rotate() scale()`；
 *   · 平移夹取按旋转后的视觉矩形算：小于舞台时居中（位移 0），大于舞台时
 *     最多把图片边缘拉到舞台边缘，不会把图拖丢。
 */

export type Rotation = 0 | 90 | 180 | 270

export interface Size {
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

export interface ViewState {
  /** 相对适应窗口的缩放倍率；1 = 适应 */
  scale: number
  /** 顺时针角度，只取 0 / 90 / 180 / 270 */
  rotation: Rotation
  /** 平移位移（舞台中心坐标系，屏幕 px） */
  tx: number
  ty: number
}

export const MIN_ZOOM = 0.25
export const MAX_ZOOM = 8
export const ZOOM_STEP = 1.25
export const WHEEL_ZOOM_STEP = 1.1
export const ROTATION_STEP = 90
/** 指针位移超过它才算拖动，避免普通点击被当成平移 */
export const DRAG_THRESHOLD = 4

export function resetView(): ViewState {
  return { scale: 1, rotation: 0, tx: 0, ty: 0 }
}

export function normalizeRotation(deg: number): Rotation {
  if (!Number.isFinite(deg)) return 0
  const q = ((Math.round(deg / ROTATION_STEP) % 4) + 4) % 4
  return (q * ROTATION_STEP) as Rotation
}

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale))
}

function isQuarterTurn(rotation: Rotation): boolean {
  return rotation === 90 || rotation === 270
}

/**
 * 当前旋转方向下、缩放倍率为 1 时的图片**布局尺寸**（CSS 宽高，未做旋转）。
 * 小图不放大（最多按原始像素显示）；旋转 90°/270° 时按旋转后的视觉矩形适配舞台。
 */
export function fitLayout(natural: Size, viewport: Size, rotation: Rotation): Size {
  if (
    !(natural.width > 0) ||
    !(natural.height > 0) ||
    !(viewport.width > 0) ||
    !(viewport.height > 0)
  ) {
    return { width: 0, height: 0 }
  }
  const rot = normalizeRotation(rotation)
  const visualNaturalW = isQuarterTurn(rot) ? natural.height : natural.width
  const visualNaturalH = isQuarterTurn(rot) ? natural.width : natural.height
  const factor = Math.min(1, viewport.width / visualNaturalW, viewport.height / visualNaturalH)
  return { width: natural.width * factor, height: natural.height * factor }
}

/** 缩放后图片在屏幕上的视觉宽高（已含旋转导致的宽高互换） */
export function visualSize(view: ViewState, natural: Size, viewport: Size): Size {
  const base = fitLayout(natural, viewport, view.rotation)
  const scale = clampScale(view.scale)
  const w = base.width * scale
  const h = base.height * scale
  return isQuarterTurn(normalizeRotation(view.rotation)) ? { width: h, height: w } : { width: w, height: h }
}

/** 当前状态下允许的最大平移量（各方向对称，0 表示该轴只能居中） */
export function panLimits(view: ViewState, natural: Size, viewport: Size): Point {
  const visual = visualSize(view, natural, viewport)
  return {
    x: Math.max(0, (visual.width - viewport.width) / 2),
    y: Math.max(0, (visual.height - viewport.height) / 2),
  }
}

export function canPan(view: ViewState, natural: Size, viewport: Size): boolean {
  const limits = panLimits(view, natural, viewport)
  return limits.x > 0 || limits.y > 0
}

function clampAxis(value: number, limit: number): number {
  if (!Number.isFinite(value)) return 0
  const v = Math.max(-limit, Math.min(limit, value))
  return v === 0 ? 0 : v
}

export function clampPan(view: ViewState, natural: Size, viewport: Size): ViewState {
  const scale = clampScale(view.scale)
  const rotation = normalizeRotation(view.rotation)
  const normalized: ViewState = { scale, rotation, tx: view.tx, ty: view.ty }
  const limits = panLimits(normalized, natural, viewport)
  return {
    scale,
    rotation,
    tx: clampAxis(view.tx, limits.x),
    ty: clampAxis(view.ty, limits.y),
  }
}

/** 以舞台中心为原点的指针位置为锚点缩放到 `targetScale`，保持锚点下的图片点不动（夹取后靠边时允许贴边） */
export function zoomAt(
  view: ViewState,
  targetScale: number,
  anchor: Point,
  natural: Size,
  viewport: Size,
): ViewState {
  const from = clampScale(view.scale)
  const next = clampScale(targetScale)
  const factor = next / from
  const tx = anchor.x - (anchor.x - view.tx) * factor
  const ty = anchor.y - (anchor.y - view.ty) * factor
  return clampPan({ ...view, scale: next, tx, ty }, natural, viewport)
}

export function zoomBy(
  view: ViewState,
  factor: number,
  anchor: Point,
  natural: Size,
  viewport: Size,
): ViewState {
  const safeFactor = Number.isFinite(factor) ? factor : 1
  return zoomAt(view, clampScale(view.scale) * safeFactor, anchor, natural, viewport)
}

export function panBy(
  view: ViewState,
  dx: number,
  dy: number,
  natural: Size,
  viewport: Size,
): ViewState {
  return clampPan({ ...view, tx: view.tx + dx, ty: view.ty + dy }, natural, viewport)
}

/**
 * 旋转 `deltaDeg`（顺时针为正）：角度归一化、平移回到居中。
 * 缩放倍率保留（仍相对新方向下的「适应」尺寸）；倍率为 1 时旋转后仍整张看全。
 */
export function rotateBy(
  view: ViewState,
  deltaDeg: number,
  natural: Size,
  viewport: Size,
): ViewState {
  const rotation = normalizeRotation(view.rotation + deltaDeg)
  return clampPan({ ...view, rotation, tx: 0, ty: 0 }, natural, viewport)
}

/** 实际像素 1:1 对应「相对适应」的倍率（受缩放上下限夹取） */
export function oneToOneScale(natural: Size, viewport: Size, rotation: Rotation): number {
  const base = fitLayout(natural, viewport, rotation)
  if (!(natural.width > 0) || !(base.width > 0)) return 1
  return clampScale(natural.width / base.width)
}

export function isOneToOne(view: ViewState, natural: Size, viewport: Size): boolean {
  const target = oneToOneScale(natural, viewport, normalizeRotation(view.rotation))
  return Math.abs(clampScale(view.scale) - target) <= 0.01
}

/** 在适应窗口（倍率 1、居中）与实际大小 1:1（居中）之间切换，保留当前旋转方向 */
export function toggleOneToOne(view: ViewState, natural: Size, viewport: Size): ViewState {
  const rotation = normalizeRotation(view.rotation)
  const nextScale = isOneToOne(view, natural, viewport)
    ? 1
    : oneToOneScale(natural, viewport, rotation)
  return clampPan({ ...view, rotation, scale: nextScale, tx: 0, ty: 0 }, natural, viewport)
}

/** 相对真实图片像素的显示百分比（适应窗口时大图可能是 25%，1:1 时是 100%） */
export function displayZoomPercent(view: ViewState, natural: Size, viewport: Size): number {
  const base = fitLayout(natural, viewport, normalizeRotation(view.rotation))
  if (!(natural.width > 0) || !(base.width > 0)) return Math.round(clampScale(view.scale) * 100)
  const pixelRatio = (base.width / natural.width) * clampScale(view.scale)
  return Math.round(pixelRatio * 100)
}

export function transformCss(view: ViewState): string {
  const tx = Number.isFinite(view.tx) ? view.tx : 0
  const ty = Number.isFinite(view.ty) ? view.ty : 0
  return `translate(${tx}px, ${ty}px) rotate(${normalizeRotation(view.rotation)}deg) scale(${clampScale(view.scale)})`
}
