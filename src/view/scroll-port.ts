/**
 * 一台编辑器**真正露在屏幕上的那块区域**。
 *
 * 正文自己就是滚动盒子；查询结果、挂载区、镜像、侧槽窗口的高度贴着内容，滚的是外面某一层。
 * 拿它们自己的高度当视口，窗口化就会以为「全都看得见」，几百行一次挂满。
 */
export interface PortBox {
  top: number
  bottom: number
}

export class ScrollPort {
  private chain: HTMLElement[] | null = null

  constructor(
    private readonly container: HTMLElement,
    private readonly area: () => HTMLElement,
  ) {}

  /** 滚的是外面的盒子，不是自己的 `blankArea` */
  get nested(): boolean {
    return this.area() === this.container
  }

  /** 在屏上占着位置吗：没挂进文档、藏着的时候几何全是 0，不能拿来定位 */
  get shown(): boolean {
    return this.nested ? this.container.getBoundingClientRect().width > 0 : this.area().clientHeight > 0
  }

  /** 视口高；还没挂上的嵌入面按一整屏算，挂上那一刻不露占位框 */
  get height(): number {
    if (!this.nested) return this.area().clientHeight
    const { top, bottom } = this.box()
    return Math.max(0, bottom - top)
  }

  box(): PortBox {
    if (!this.nested) return this.area().getBoundingClientRect()
    let top = 0
    let bottom = window.innerHeight
    for (const el of this.scrolling()) {
      const r = el.getBoundingClientRect()
      top = Math.max(top, r.top)
      bottom = Math.min(bottom, r.bottom)
    }
    // 里层滚动盒子整个滚出了外层：没有交集，仍给一块零高的区域
    return { top, bottom: Math.max(top, bottom) }
  }

  /** 内容挪了 `dy`，把滚动位补回来 */
  scrollBy(dy: number): void {
    const el = this.nested ? this.scrolling()[0] : this.area()
    if (el) el.scrollTop += dy
  }

  /** 任何一层外壳滚动都算；`scroll` 不冒泡，嵌入面在捕获阶段统一听 */
  onScroll(fn: () => void): () => void {
    if (!this.nested) {
      const area = this.area()
      area.addEventListener('scroll', fn, { passive: true })
      return () => area.removeEventListener('scroll', fn)
    }
    const heard = (e: Event): void => {
      if (e.target instanceof Node && e.target.contains(this.container)) fn()
    }
    document.addEventListener('scroll', heard, { passive: true, capture: true })
    window.addEventListener('resize', fn, { passive: true })
    return () => {
      document.removeEventListener('scroll', heard, { capture: true })
      window.removeEventListener('resize', fn)
    }
  }

  /** 由内到外、此刻真的装不下内容的滚动盒子。只为横向滚动写的 `overflow-x` 也会算出 auto，但它不裁高 */
  private scrolling(): HTMLElement[] {
    const { chain, container } = this
    const stale = chain === null || chain.some((el, i) => !el.isConnected || !el.contains(chain[i - 1] ?? container))
    if (stale) this.chain = container.isConnected ? scrollersOf(container) : null
    return (this.chain ?? []).filter((el) => el.scrollHeight > el.clientHeight + 1)
  }
}

function scrollersOf(container: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = []
  for (let p: HTMLElement | null = container; p && p !== document.body; p = p.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) out.push(p)
  }
  return out
}
