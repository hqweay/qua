/**
 * 行在动、层级线不动：线是一行画一小段拼出来的，行带着位移走，线就在缝里断开。
 *
 * 每一帧按行此刻画在哪，把它的线往上接到上一行的底；浮在半空的行（被拎起、正滑回去）
 * 不参与拼接，也不带着外层的线跑。只写 `transform`／`opacity`，不碰布局。
 */
import type { Offsets } from '../offsets.ts'

export interface StitchRow {
  el: HTMLElement
  sec: HTMLElement | null
  /** 属于哪一列（镜像的宿主行；正文是 null）：线只接同一列的上一行 */
  chain?: HTMLElement | null
  /** 布局位（去掉位移），同一次测量里彼此可比即可 */
  top: number
  bottom: number
  /** 浮着的行：所在这一组最外层的层级；线在它以内的跟着走，以外的留给别的行接 */
  float: number | null
}

export class RailStitch {
  private rows: readonly StitchRow[] = []
  private hold = false

  private readonly field: Offsets

  constructor(field: Offsets) {
    this.field = field
  }

  /** `hold`：拖着的时候停稳了也不收工，下一次让位还要接着缝 */
  set(rows: readonly StitchRow[], hold: boolean): void {
    const next = new Set(rows.map((r) => r.el))
    for (const r of this.rows) if (!next.has(r.el)) reset(r.el)
    this.rows = rows
    this.hold = hold
    this.paint()
  }

  readonly paint = (): void => {
    let above: number | null = null
    // 行与行之间本来就有的间隔（段与段之间）不算缝
    let bottom: number | null = null
    let rest = 0
    let still = true
    let chain: HTMLElement | null = null
    for (const r of this.rows) {
      if ((r.chain ?? null) !== chain) {
        chain = r.chain ?? null
        above = null
        bottom = null
        rest = 0
      }
      if (bottom !== null) rest += r.top - bottom
      bottom = r.bottom
      const own = this.field.current(r.el)
      const y = own.y + (r.sec ? this.field.current(r.sec).y : 0)
      if (own.x !== 0 || y !== 0) still = false
      const floating = r.float !== null && (own.x !== 0 || own.y !== 0)
      if (r.float !== null) for (const rail of outer(r.el, r.float)) hide(rail, floating)
      if (floating) continue
      const rails = r.el.querySelector<HTMLElement>(':scope > .rails')
      const height = r.bottom - r.top
      const gap = above === null ? 0 : r.top + y - above - rest
      rest = 0
      above = r.bottom + y
      // 引述的竖线也是一行画一段：只接同一组里的上一行
      const quoted = r.el.dataset.quoteLine !== undefined || (r.el.dataset.quote !== undefined && r.el.dataset.quoteHead === undefined)
      if (quoted && Math.abs(gap) >= 0.05) r.el.style.setProperty('--quote-stretch', CSS.px(gap).toString())
      else r.el.style.removeProperty('--quote-stretch')
      if (!rails || height <= 0) continue
      rails.style.transform = Math.abs(gap) < 0.05 ? '' : `scaleY(${Math.max(0, (height + gap) / height)})`
    }
    // 全部停稳：线已经自己接上了，样式都清干净
    if (still && !this.hold) this.clear()
  }

  clear(): void {
    for (const r of this.rows) reset(r.el)
    this.rows = []
  }
}

/** 这一行身上属于外层的那几段线 */
export function outer(row: HTMLElement, depth: number): HTMLElement[] {
  return [...row.querySelectorAll<HTMLElement>(':scope > .rails > .rail')].slice(0, depth)
}

/** 藏要当场藏，露出来才淡入：反过来就会看见一截线跟着行飞一段 */
function hide(rail: HTMLElement, on: boolean): void {
  rail.style.transition = on ? 'none' : ''
  rail.style.opacity = on ? '0' : ''
}

function reset(row: HTMLElement): void {
  row.style.removeProperty('--quote-stretch')
  const rails = row.querySelector<HTMLElement>(':scope > .rails')
  if (!rails) return
  rails.style.transform = ''
  for (const rail of rails.children) hide(rail as HTMLElement, false)
}
