import { FOLD_CURVE } from '../view/editor/fold-motion.ts'

/**
 * **FLIP 原语**：量旧位 → 同步换 → 量新位 → `transform` 补位移。
 *
 * 只服务「同一个东西换位置」（空间连续性）这一类动效——其它动作保持瞬时，
 * 高频键盘工具加动画＝延迟。不用 View Transitions：重名作废整次过渡、作用域
 * 不可交互；不引动画库：一条原语用不上引擎。时长与曲线只**读 token**
 * （`--ui-dur-2`／`--ui-ease-out`），不发明第二套词汇。
 *
 * ⚠️ 挂**手势落点**，不挂 `render()`／`sync()`：命令面／面板改值走的是同一份
 *    重算路径，但那只该是「瞬移」（眼睛不在拖拽上，动画读作延迟）。
 * ⚠️ `mutate` 里的 DOM 换是**同步**的（写事务 → 通知 → 重画同一条调用栈）；
 *    重画会**重建元素**，所以新旧两套矩形都按 key 对上——旧节点不留在文档里。
 */
const FLIP_ID = 'qua-flip'
/** 让位预算：卡多到全板都动会读作闪，只动被拖那张 */
const MAX_MOVERS = 40

/** 读 token 里的时长：token 写 `200ms`，引擎可能序列化成 `.2s`——两种都得认 */
function parseTime(v: string): number {
  const m = /^\s*([\d.]+)(ms|s)\s*$/.exec(v)
  if (!m) return NaN
  return m[2] === 's' ? Number(m[1]) * 1000 : Number(m[1])
}

/**
 * **一次入场淡入，播完即摘**（`arrived-in`：待定→真值边沿的那一闪）。
 *
 * 类若留着，元素每次被摘下重挂时动画就重播一遍——整页重画（组合期欠账补做、
 * 撤销）会换掉段尾空槽，挂载区随之搬一次家，整块面板（含抬头说明）从
 * `opacity:0` 再淡入一次，读作刷新闪烁。边沿只播一次 ⇒ 收尾必须摘类，
 * 与「下一次待定来了再摘」不是一码事（中间隔着任意次重挂）。
 *
 * 同 dismissFloating 的两道收尾：本元素自己的 `animationend`（子孙的冒泡事件
 * 不算数——它们有自己的动画），以及超时兜底（reduced-motion 时动画根本不跑，
 * `animationend` 永不来，类会留在那等下一次重挂）。
 */
export function armArrivedIn(el: HTMLElement, cls: string): void {
  el.classList.remove(cls)
  el.classList.add(cls)
  let done = false
  const finish = (e?: AnimationEvent): void => {
    if (e && (e.target !== el || e.animationName !== 'arrived-in')) return
    if (done) return
    done = true
    el.removeEventListener('animationend', onEnd)
    el.classList.remove(cls)
  }
  const onEnd = (e: AnimationEvent): void => finish(e)
  el.addEventListener('animationend', onEnd)
  setTimeout(finish, 400)
}

const ARRIVE_ID = 'qua-arrive'

/** 已经展开的侧栏中切换面板。 */
export function arrive(el: HTMLElement): void {
  if (typeof el.animate !== 'function') return
  for (const a of el.getAnimations()) if (a.id === ARRIVE_ID) a.cancel()
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const duration = parseTime(getComputedStyle(document.documentElement).getPropertyValue('--ui-dur-2'))
  if (!Number.isFinite(duration) || duration <= 0) return
  el.animate(
    [{ opacity: 0.35 }, { opacity: 1 }],
    { duration, easing: `cubic-bezier(${FOLD_CURVE.join(', ')})`, id: ARRIVE_ID },
  )
}

export type NavigationMotion = { kind: 'arrive'; direction: -1 | 1 } | { kind: 'focus' | 'return'; targetId: string }

export function tabMotion(order: readonly string[], from: string | undefined, to: string): NavigationMotion {
  const index = order.indexOf(to)
  return { kind: 'arrive', direction: from && index >= 0 && order.indexOf(from) > index ? -1 : 1 }
}

const pageAnimations = new WeakMap<HTMLElement, Animation[]>()

function visibleRows(container: HTMLElement, viewport: DOMRect) {
  const rows = []
  for (const el of container.querySelectorAll<HTMLElement>(':scope > .sec > :is(.blk[data-block-id], .sec-mount)')) {
    const rect = el.getBoundingClientRect()
    if (!rect.height || rect.bottom <= viewport.top || rect.top >= viewport.bottom || rect.right <= viewport.left || rect.left >= viewport.right) continue
    rows.push({ el, id: el.dataset.blockId, rect })
  }
  return rows
}

function textAnchor(el: HTMLElement, rect: DOMRect): DOMRect {
  // 缩进在行内，量整行左缘会让点中的字在第一帧先跳到顶层。
  const flow = el.querySelector<HTMLElement>(':scope > .blk-flow')
  const tx = flow?.querySelector<HTMLElement>(':scope > .tx')
  return tx?.getClientRects().length ? tx.getBoundingClientRect() : flow?.getBoundingClientRect() ?? rect
}

/** 只借走可见的行头，不复制挂载区、编辑岛、媒体或交互控件。 */
function departingRow(el: HTMLElement): HTMLElement {
  const copy = el.cloneNode(false) as HTMLElement
  copy.removeAttribute('id')
  copy.classList.remove('page-travel')
  delete copy.dataset.blockId
  for (const part of el.querySelectorAll(':scope > :is(.rails,.rail-self,.left,.blk-alias,.blk-flow)')) {
    if (part.querySelector('.blk,iframe,video,audio,img,canvas,input,textarea,select,object,embed')) continue
    copy.append(part.cloneNode(true))
  }
  for (const node of copy.querySelectorAll('[id],[data-block-id],[contenteditable]')) {
    node.removeAttribute('id')
    node.removeAttribute('data-block-id')
    node.removeAttribute('contenteditable')
  }
  return copy
}

function captureZoom(container: HTMLElement, pane: HTMLElement) {
  const viewport = container.closest('#scroll, .split-scroll')?.getBoundingClientRect()
  if (!viewport?.height) return null
  const before = visibleRows(container, viewport)
  const origin = pane.getBoundingClientRect()
  const zoom = pane.currentCSSZoom || 1
  const px = (n: number) => CSS.px(n / zoom).toString()
  const old = new Map<string, { anchor: DOMRect; copy: HTMLElement | null }>()
  const layer = document.createElement('div')
  layer.className = 'page-departure'
  layer.inert = true
  layer.setAttribute('aria-hidden', 'true')
  layer.style.top = px(viewport.top - origin.top)
  const style = getComputedStyle(container)
  for (const key of ['--doc-font', '--doc-code-font', '--doc-fs', '--doc-lh', '--doc-gap']) layer.style.setProperty(key, style.getPropertyValue(key))
  for (const { el, id, rect } of before) {
    if (!id) continue
    const copy = old.size < MAX_MOVERS ? departingRow(el) : null
    old.set(id, { anchor: textAnchor(el, rect), copy })
    if (!copy) continue
    copy.style.left = px(rect.left - origin.left)
    copy.style.top = px(rect.top - viewport.top)
    copy.style.width = px(rect.width)
    layer.append(copy)
  }
  return { old, layer, px }
}

/** 普通导航不取旧屏快照。聚焦和返回先量当前帧，再取消尚在播放的位移。 */
export function preparePageMotion(container: HTMLElement, motion: NavigationMotion): (next: HTMLElement) => void {
  const pane = container.closest<HTMLElement>('.split-pane')
  if (!pane || typeof container.animate !== 'function') return () => {}
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  const zoom = !reduced && motion.kind !== 'arrive' ? captureZoom(container, pane) : null
  for (const a of pageAnimations.get(pane) ?? []) a.cancel()
  pane.querySelector(':scope > .page-departure')?.remove()
  if (reduced) return () => {}

  return (next) => {
    const host = next.closest<HTMLElement>('.split-pane')
    const view = next.closest('#scroll, .split-scroll')?.getBoundingClientRect()
    if (!host || !view?.height) return
    const after = visibleRows(next, view)
    const animations: Animation[] = []
    if (motion.kind === 'arrive') {
      const duration = parseTime(getComputedStyle(document.documentElement).getPropertyValue('--ui-dur-1'))
      if (!(duration > 0)) return
      const start = `translateX(${CSS.px(14 * motion.direction)})`
      const timing = { id: 'qua-page-in', duration, easing: `cubic-bezier(${FOLD_CURVE.join(',')})` }
      for (const { el } of after) animations.push(el.animate([{ transform: start }, { transform: 'none' }], timing))
    } else {
      if (!zoom?.old.has(motion.targetId) || !after.some((r) => r.id === motion.targetId)) return
      const direction = motion.kind === 'return' ? -1 : 1
      const { old, layer, px } = zoom
      for (const { id, el, rect } of after) {
        const prev = id && old.get(id)
        if (!prev) {
          animations.push(el.animate([
            { opacity: 0, transform: `translateY(${CSS.px(4 * direction)})` },
            { opacity: 0.04, offset: 0.46 },
            { opacity: 0.88, offset: 0.8 },
            { opacity: 1, transform: 'none' },
          ], { id: 'qua-page-in', duration: 215, easing: 'ease-out' }))
          continue
        }
        prev.copy?.remove()
        const anchor = textAnchor(el, rect)
        const dx = prev.anchor.left - anchor.left
        const dy = prev.anchor.top - anchor.top
        const start = `translate(${px(dx)}, ${px(dy)})`
        el.classList.add('page-travel')
        const move = el.animate([{ transform: start }, { transform: 'none' }], {
          id: motion.kind === 'focus' ? 'qua-focus' : 'qua-return', duration: 260, easing: 'ease',
        })
        const clear = () => el.classList.remove('page-travel')
        void move.finished.then(clear, clear)
        animations.push(move)
      }
      if (layer.childElementCount) {
        host.append(layer)
        const leave = layer.animate([
          { opacity: 1, transform: 'none' },
          { opacity: 0, transform: `translateY(${CSS.px(-2 * direction)})` },
        ], { id: 'qua-page-out', duration: 115, easing: 'ease-out', fill: 'forwards' })
        animations.push(leave)
        const remove = () => layer.remove()
        void leave.finished.then(remove, remove)
      }
    }
    pageAnimations.set(host, animations)
    void Promise.allSettled(animations.map((a) => a.finished)).then(() => {
      if (pageAnimations.get(host) === animations) pageAnimations.delete(host)
    })
  }
}

export interface FlipOptions {
  /** 卡多过预算时**必动**的那个 key（被拖的卡自己） */
  priority?: string
}

export function flip(
  container: HTMLElement,
  selector: string,
  keyOf: (el: HTMLElement) => string,
  mutate: () => void,
  opts: FlipOptions = {},
): void {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    mutate()
    return
  }
  // 旧位必须在 mutate **前**量：重画会把旧元素摘出文档，摘走之后再量全是 0
  const before = new Map<string, { x: number; y: number; w: number }>()
  for (const el of container.querySelectorAll<HTMLElement>(selector)) {
    const key = keyOf(el)
    if (key === '') continue
    const r = el.getBoundingClientRect()
    before.set(key, { x: r.left, y: r.top, w: r.width })
  }
  mutate()
  const rootStyle = getComputedStyle(document.documentElement)
  const dur = parseTime(rootStyle.getPropertyValue('--ui-dur-2'))
  const ease = rootStyle.getPropertyValue('--ui-ease-out').trim() || 'ease-out'
  if (!Number.isFinite(dur) || dur <= 0) return

  const movers: { el: HTMLElement; dx: number; dy: number }[] = []
  for (const el of container.querySelectorAll<HTMLElement>(selector)) {
    const prev = before.get(keyOf(el))
    if (!prev) continue
    const b = el.getBoundingClientRect()
    // 隐藏元素的矩形是 0：让位给它没有意义
    if (prev.w === 0 || b.width === 0) continue
    const dx = prev.x - b.left
    const dy = prev.y - b.top
    if (dx === 0 && dy === 0) continue
    movers.push({ el, dx, dy })
  }
  // 超预算只动被拖那张：全板让位在大板上是「闪了一下」
  const trimmed =
    movers.length > MAX_MOVERS && opts.priority !== undefined
      ? movers.filter((m) => keyOf(m.el) === opts.priority)
      : movers
  for (const { el, dx, dy } of trimmed) {
    const anim = el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }], {
      duration: dur,
      easing: ease,
    })
    anim.id = FLIP_ID
  }
}
