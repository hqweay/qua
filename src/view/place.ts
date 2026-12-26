/**
 * **锚定落位**：一块浮层该出现在视口的哪个坐标。
 *
 * 为什么它单独成文件、而且是个**纯函数**：菜单、信息浮层、划选气泡三处此前各自
 * 手写了一遍 `Math.min(Math.max(pad, …))`。三份实现的差别不在「想不一样」，
 * 而在「各自忘了另外两种对齐」——于是「加一种对齐」只能加到一份上，
 * 另外两处仍然只有左对齐（而且没人会发现）。
 *
 * 纯函数还带来一个别的结构给不了的东西：**它能在单测里跑**。
 * 落位是最容易「看着对、实际差 8px」的一类代码，而这类偏差在真浏览器里
 * 只能靠量，量一次就得起一整套冒烟。纯函数把「算」与「量」分开。
 *
 * ⚠️ 它只算**坐标**，不写 DOM、不读 DOM。读写留给调用方——
 *    因为「读 box 尺寸」必须发生在 box 已经进文档之后，那是调用方的时序问题。
 */

/** 视口坐标系里的一个矩形（避让区等场景复用）。 */
export interface PlaceRect {
  left: number
  top: number
  right: number
  bottom: number
}

/** 一块浮层相对锚点的落位输入。尺寸由调用方量好传进来，这里不碰 DOM。 */
export interface Placement {
  /** 浮层尺寸（已量好） */
  boxW: number
  boxH: number
  /** 视口尺寸 */
  vw: number
  vh: number
  /** 锚点矩形；`null` ＝ 没有锚点（居中落位） */
  anchor: { left: number; top: number; right: number; bottom: number } | null
  /**
   * 期望落在锚点哪一侧；那一侧放不下就**翻到另一侧**。
   * `over`＝**原位替换**：浮层顶对齐锚点顶（A→B 换面时 B 落在 A 原来的位置），
   * 只按视口夹竖向、横向仍按 `align`。
   */
  side: 'below' | 'above' | 'over'
  /** 水平对齐：贴锚点左边 / 居中 / 贴右边 */
  align: 'left' | 'center' | 'right'
  /** 浮层与锚点的间隙 */
  gap: number
  /** 与视口边缘的最小留白 */
  pad: number
  /**
   * 任何候选位置都不许压到的矩形（原生窗口控件这类系统层）。
   * 落进去会被系统盖住：先换面，再沿竖向让出避让区；都不行才退回普通夹取。
   */
  avoid?: readonly PlaceRect[]
}

export interface PlacementResult {
  left: number
  top: number
  /** 是否真的翻了面（调用方可据此换箭头方向／贴边样式） */
  flipped: boolean
  /** 竖直方向是否被视口夹住（两侧都放不下 ⇒ 只能夹） */
  clamped: boolean
}

/** 把 `v` 夹进 `[lo, hi]`；`hi < lo`（视口比浮层还小）时取 `lo`，不返回负数宽 */
function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), Math.max(lo, hi))
}

/** 浮层矩形是否压进任一避让区（严格相交；贴边不算压） */
function hitsAvoid(left: number, top: number, boxW: number, boxH: number, avoid: readonly PlaceRect[]): boolean {
  const right = left + boxW
  const bottom = top + boxH
  return avoid.some((r) => left < r.right && right > r.left && top < r.bottom && bottom > r.top)
}

/**
 * 同一竖直落点下，绕开与它纵向相交的避让区所需的水平候选（原位置优先，再贴避让区左右两侧）。
 * 顶栏右端工具紧挨原生窗控区时，提示不能只靠换面/下移，还要能向左让出安全区。
 */
function avoidLefts(
  left: number,
  top: number,
  boxW: number,
  boxH: number,
  avoid: readonly PlaceRect[],
  vw: number,
  pad: number,
): number[] {
  const maxLeft = Math.max(pad, vw - boxW - pad)
  const clampLeft = (x: number): number => Math.min(Math.max(x, pad), maxLeft)
  const xs = [clampLeft(left)]
  for (const r of avoid) {
    if (!(top < r.bottom && top + boxH > r.top)) continue
    xs.push(clampLeft(r.left - boxW), clampLeft(r.right))
  }
  return [...new Set(xs.map((x) => Math.round(x * 1000) / 1000))].sort(
    (a, b) => Math.abs(a - left) - Math.abs(b - left),
  )
}

/**
 * 算出浮层的左上角坐标。
 *
 * 三条口径（三处消费者共享，不许各自再写一份）：
 *   1. **水平**按 `align` 对齐锚点，然后夹进视口（贴边的浮层永远不越界）；
 *   2. **竖直**优先放 `side`，放不下就翻面；翻面也放不下就夹进视口；
 *   3. **没有锚点**时水平居中、竖直落在视口上部（`0.16 * vh`）——
 *      命令面板这类「不属于任何一处」的浮层都走这一档。
 *   传了 `avoid` 时，落位还要绕开系统窗口控件区（先换面，再沿竖向让出，必要时水平让开）。
 */
export function placeNear(p: Placement): PlacementResult {
  const { boxW, boxH, vw, vh, anchor, side, align, gap, pad, avoid } = p

  if (!anchor) {
    return {
      left: clamp((vw - boxW) / 2, pad, vw - boxW - pad),
      top: clamp(vh * 0.16, pad, vh - boxH - pad),
      flipped: false,
      clamped: false,
    }
  }

  // ---- 水平 ----
  const rawLeft =
    align === 'left'
      ? anchor.left
      : align === 'right'
        ? anchor.right - boxW
        : anchor.left + (anchor.right - anchor.left) / 2 - boxW / 2
  const left = clamp(rawLeft, pad, vw - boxW - pad)

  // ---- 竖直：优先放 side，放不下翻面，两面都放不下就夹 ----
  // `over`＝原位替换：顶对齐锚点顶，只夹进视口（不翻面——换面就是"在这块地方"）
  if (side === 'over') {
    const top = clamp(anchor.top, pad, vh - boxH - pad)
    return { left, top, flipped: false, clamped: top !== anchor.top }
  }
  const below = anchor.bottom + gap
  const above = anchor.top - boxH - gap
  const preferBelow = side === 'below'
  const primary = preferBelow ? below : above
  const secondary = preferBelow ? above : below
  const primaryFits = primary >= pad && primary + boxH <= vh - pad
  const secondaryFits = secondary >= pad && secondary + boxH <= vh - pad

  if (!avoid || avoid.length === 0) {
    if (primaryFits) return { left, top: primary, flipped: false, clamped: false }
    if (secondaryFits) return { left, top: secondary, flipped: true, clamped: false }
    return { left, top: clamp(primary, pad, vh - boxH - pad), flipped: false, clamped: true }
  }

  // 有避让区：先按主侧/副侧找不压避让区且竖向放得下的位置
  const sides: Array<{ side: 'below' | 'above'; top: number; fits: boolean }> = preferBelow
    ? [
        { side: 'below', top: below, fits: primaryFits },
        { side: 'above', top: above, fits: secondaryFits },
      ]
    : [
        { side: 'above', top: above, fits: primaryFits },
        { side: 'below', top: below, fits: secondaryFits },
      ]
  for (const s of sides) {
    if (!s.fits) continue
    for (const x of avoidLefts(left, s.top, boxW, boxH, avoid, vw, pad)) {
      if (!hitsAvoid(x, s.top, boxW, boxH, avoid)) {
        return { left: x, top: s.top, flipped: s.side !== side, clamped: false }
      }
    }
  }
  // 两侧都被避让区压住：沿当前侧向外推，直到让开水平相交的避让区；必要时再水平让开
  for (const s of sides) {
    if (!s.fits) continue
    let top = s.top
    for (const r of avoid) {
      if (!(left < r.right && left + boxW > r.left)) continue
      if (s.side === 'below' && top < r.bottom) top = r.bottom
      else if (s.side === 'above' && top + boxH > r.top) top = r.top - boxH
    }
    if (top < pad || top + boxH > vh - pad) continue
    for (const x of avoidLefts(left, top, boxW, boxH, avoid, vw, pad)) {
      if (!hitsAvoid(x, top, boxW, boxH, avoid)) {
        return { left: x, top, flipped: s.side !== side, clamped: false }
      }
    }
  }

  if (primaryFits) return { left, top: primary, flipped: false, clamped: false }
  if (secondaryFits) return { left, top: secondary, flipped: true, clamped: false }
  return { left, top: clamp(primary, pad, vh - boxH - pad), flipped: false, clamped: true }
}

/**
 * 滚动跟随时，锚点是否已**完全**离开视口。
 *
 * 锚点滚出屏幕后 `placeNear` 会把浮层夹在视口边缘（顶部/底部），看起来像「菜单钉在
 * 屏幕上不跟着走」——那比没有浮层更糟：用户会对着一个指向屏幕外那块的菜单点。
 * 所以滚动路径上一旦锚点全出视口就收起浮层，只留打开那一刻的夹取兜底。
 */
export function anchorOutOfView(
  anchor: { left: number; top: number; right: number; bottom: number } | null,
  vw: number,
  vh: number,
  slack = 4,
): boolean {
  if (!anchor) return true
  return anchor.bottom < -slack || anchor.top > vh + slack || anchor.right < -slack || anchor.left > vw + slack
}

/**
 * **向侧面开**：窄容器的镜头面板不能盖住它自己那一列（右槽 320px 里放不下
 * 一张四节面板），所以从锚点往主内容一侧开：右槽的面板向左开、右槽的行仍可见。
 *
 * 与 `placeNear` 是同一族的两个方向：`placeNear` 解决「上下放不下就翻面」，
 * 这里解决「左右放不下就翻面」。两者共用 `clamp` 与返回形状，调用方只换一个函数。
 */
export interface BesidePlacement {
  boxW: number
  boxH: number
  vw: number
  vh: number
  anchor: { left: number; top: number; right: number; bottom: number } | null
  /** 期望开在锚点的哪一侧；那一侧放不下就**翻到另一侧** */
  side: 'left' | 'right'
  /** 竖直对齐：`start`＝贴锚点顶部；`center`＝与锚点中线对齐 */
  align?: 'start' | 'center'
  gap: number
  pad: number
}

export function placeBeside(p: BesidePlacement): PlacementResult {
  const { boxW, boxH, vw, vh, anchor, side, gap, pad } = p
  const align = p.align ?? 'start'

  if (!anchor) {
    return {
      left: clamp((vw - boxW) / 2, pad, vw - boxW - pad),
      top: clamp(vh * 0.16, pad, vh - boxH - pad),
      flipped: false,
      clamped: false,
    }
  }

  // ---- 水平：优先放 side，放不下翻面，两面都放不下就夹 ----
  const preferLeft = side === 'left'
  const primary = preferLeft ? anchor.left - boxW - gap : anchor.right + gap
  const secondary = preferLeft ? anchor.right + gap : anchor.left - boxW - gap
  const primaryFits = primary >= pad && primary + boxW <= vw - pad
  const secondaryFits = secondary >= pad && secondary + boxW <= vw - pad

  // ---- 竖直：与锚点对齐后夹进视口 ----
  const rawTop =
    align === 'center' ? anchor.top + (anchor.bottom - anchor.top) / 2 - boxH / 2 : anchor.top
  const top = clamp(rawTop, pad, vh - boxH - pad)

  if (primaryFits) return { left: primary, top, flipped: false, clamped: top !== rawTop }
  if (secondaryFits) return { left: secondary, top, flipped: true, clamped: top !== rawTop }
  return { left: clamp(primary, pad, vw - boxW - pad), top, flipped: false, clamped: true }
}
