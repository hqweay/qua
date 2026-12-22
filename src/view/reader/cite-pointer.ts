/**
 * 阅读面共用的摘录信号与指针交互。
 *
 * 命中判据 `citeAt` 归各自引擎（EPUB 按 Range、PDF 按页内归一化矩形）；
 * 这里只负责「什么时候问」：hover 用 rAF 合并（每次移动都命中判定很贵），
 * 滚动/离开/按下清掉；纯点击命中（无修饰、位移 < 5px、选区已塌）才激活——
 * 拖动选字与修饰键点击各有归属，不偷。
 */
export class CiteSignals {
  private hoverId: string | null = null
  private readonly hoverFns = new Set<(blockId: string | null) => void>()
  private readonly activateFns = new Set<(blockId: string) => void>()

  onHover(fn: (blockId: string | null) => void): () => void {
    this.hoverFns.add(fn)
    return () => this.hoverFns.delete(fn)
  }

  onActivate(fn: (blockId: string) => void): () => void {
    this.activateFns.add(fn)
    return () => this.activateFns.delete(fn)
  }

  hover(id: string | null): void {
    if (id === this.hoverId) return
    this.hoverId = id
    for (const fn of [...this.hoverFns]) fn(id)
  }

  activate(id: string): void {
    for (const fn of [...this.activateFns]) fn(id)
  }

  reset(): void {
    this.hoverId = null
    this.hoverFns.clear()
    this.activateFns.clear()
  }
}

export interface CitePointerOptions {
  /** 引擎已销毁 ⇒ 不再查询命中，也不触发激活 */
  live: () => boolean
  citeAt: (x: number, y: number) => string | null
  hover: (id: string | null) => void
  activate: (id: string) => void
  /** pointerdown 时本击另有归属（按在链接上、正在区域框选）⇒ 不记录点击 */
  skipDown?: (e: PointerEvent) => boolean
}

export interface CitePointer {
  move(e: PointerEvent): void
  down(e: PointerEvent): void
  up(e: PointerEvent): void
  leave(): void
  scroll(): void
  /** 取消未跑的 hover 帧与进行中的点击（destroy 用） */
  reset(): void
}

export function createCitePointer(o: CitePointerOptions): CitePointer {
  let moveAt: { x: number; y: number } | null = null
  let moveRaf = 0
  let down: { x: number; y: number; id: string } | null = null

  return {
    move(e) {
      if (!o.live() || e.buttons !== 0) {
        o.hover(null)
        return
      }
      moveAt = { x: e.clientX, y: e.clientY }
      if (moveRaf !== 0) return
      moveRaf = requestAnimationFrame(() => {
        moveRaf = 0
        const at = moveAt
        moveAt = null
        if (at && o.live()) o.hover(o.citeAt(at.x, at.y))
      })
    },
    down(e) {
      if (e.button !== 0 || !o.live()) return
      if (o.skipDown?.(e)) {
        down = null
        return
      }
      down = { x: e.clientX, y: e.clientY, id: o.citeAt(e.clientX, e.clientY) ?? '' }
    },
    up(e) {
      const d = down
      down = null
      if (!d || d.id === '' || e.button !== 0 || !o.live()) return
      // 修饰键点击各有归属（⌥ 起框选／⇧ 扩展选区），不偷
      if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
      // 位移成了拖动（多半在选字）⇒ 让路；选区已成形同样不触发
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return
      const sel = window.getSelection()
      if (sel && !sel.isCollapsed) return
      if (o.citeAt(e.clientX, e.clientY) !== d.id) return
      o.activate(d.id)
    },
    leave() {
      o.hover(null)
    },
    // 滚动即失效：内容在指针下移位，旧命中已不指它下面那条
    scroll() {
      o.hover(null)
    },
    reset() {
      if (moveRaf !== 0) cancelAnimationFrame(moveRaf)
      moveRaf = 0
      moveAt = null
      down = null
    },
  }
}
