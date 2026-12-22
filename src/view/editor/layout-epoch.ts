/**
 * **布局 epoch 调度**：把宽度落定、视口高度、离屏预量三种几何变化收进一处。
 *
 * 为什么单独成为一格：它们共享「宽度拖动期间一切测量都不可信」这一条前提，
 * 旧写法把 `widthChanging`、120ms timer、rAF、idle 队列分散在 editor/render-ops
 * 里互相 if 让路；现在只允许这个调度器产生重排回调，一次宽度拖动只提交一次。
 *
 * 时钟可注入，单测直接验证合并与抑制，不依赖浏览器计时器。
 */
export const LAYOUT_WIDTH_SETTLE_MS = 120

export interface LayoutEpochCallbacks {
  /** 只有虚拟化单列流才需要这套几何调度 */
  isActive(): boolean
  widthSettled(width: number): void
  heightSettled(): void
  measureOffscreen(): void
}

export interface LayoutEpochClock {
  setTimeout(fn: () => void, ms: number): number
  clearTimeout(id: number): void
  requestAnimationFrame(fn: () => void): number
  cancelAnimationFrame(id: number): void
  requestIdleCallback?: (fn: () => void) => number
  cancelIdleCallback?: (id: number) => void
}

function browserClock(): LayoutEpochClock {
  const idle =
    typeof requestIdleCallback === 'function'
      ? (fn: () => void) => requestIdleCallback(fn)
      : undefined
  const cancelIdle =
    typeof cancelIdleCallback === 'function'
      ? (id: number) => cancelIdleCallback(id)
      : undefined
  return {
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (id) => window.clearTimeout(id),
    requestAnimationFrame: (fn) => window.requestAnimationFrame(fn),
    cancelAnimationFrame: (id) => window.cancelAnimationFrame(id),
    requestIdleCallback: idle,
    cancelIdleCallback: cancelIdle,
  }
}

export class LayoutEpoch {
  private readonly callbacks: LayoutEpochCallbacks
  private readonly clock: LayoutEpochClock
  private widthSettling = false
  private widthTimer: number | null = null
  private heightFrame: number | null = null
  private idleHandle: number | null = null

  constructor(callbacks: LayoutEpochCallbacks, clock: LayoutEpochClock = browserClock()) {
    this.callbacks = callbacks
    this.clock = clock
  }

  get isWidthSettling(): boolean {
    return this.widthSettling
  }

  /** 宽度变了：立刻进入「拖动中」，最后一次变化后只提交一次落定。 */
  noteWidth(width: number): void {
    if (!this.callbacks.isActive()) return
    this.widthSettling = true
    if (this.widthTimer !== null) this.clock.clearTimeout(this.widthTimer)
    this.widthTimer = this.clock.setTimeout(() => {
      this.widthTimer = null
      this.widthSettling = false
      if (this.callbacks.isActive()) this.callbacks.widthSettled(width)
    }, LAYOUT_WIDTH_SETTLE_MS)
  }

  /** 高度变了：一帧内合并成一次确认；宽度拖动中不抢跑。 */
  noteHeight(): void {
    if (!this.callbacks.isActive() || this.widthSettling || this.heightFrame !== null) return
    this.heightFrame = this.clock.requestAnimationFrame(() => {
      this.heightFrame = null
      if (this.callbacks.isActive() && !this.widthSettling) this.callbacks.heightSettled()
    })
  }

  /** 离屏预量：同一时刻只排一批；宽度拖动中暂停，落定后再排。 */
  scheduleOffscreen(): void {
    if (!this.callbacks.isActive() || this.widthSettling || this.idleHandle !== null) return
    if (!this.clock.requestIdleCallback) return
    this.idleHandle = this.clock.requestIdleCallback(() => {
      this.idleHandle = null
      if (this.callbacks.isActive() && !this.widthSettling) this.callbacks.measureOffscreen()
    })
  }

  cancel(): void {
    if (this.widthTimer !== null) this.clock.clearTimeout(this.widthTimer)
    if (this.heightFrame !== null) this.clock.cancelAnimationFrame(this.heightFrame)
    if (this.idleHandle !== null) this.clock.cancelIdleCallback?.(this.idleHandle)
    this.widthTimer = null
    this.heightFrame = null
    this.idleHandle = null
    this.widthSettling = false
  }
}
