/**
 * **tooltip 原语**：元素带 `data-tip` 属性 ⇒ 悬停/键盘聚焦后浮出一条说明。
 *
 * 为什么做成**委托**而不是每元素监听：冒烟之前的 127 处说明全是原生 `title`——
 * 那是浏览器渲染的，样式与延迟都不受控，主题切换也管不到它。逐元素挂
 * mouseenter/mouseleave 的话，动态建出来的行（表格、查询结果、挂载区）每一处
 * 都要记得挂、卸载时记得摘——漏一处就是「说明冒出来不消失」。
 * 委托只需要两个 `document` 级监听：元素只需要写一行 `el.dataset.tip = t('…')`，
 * 生死随元素走，没有要清理的句柄。
 *
 * ⚠️ 内容是**纯文本**（现在所有 title 都是一句话）；`data-tip` 为空 ⇒ 不浮出。
 * ⚠️ 不与浮层系统（layers）混用：说明是被动出现的最低交互层，Esc 归菜单管。
 */
import { onOverlayRootOpen, topOverlayRoot } from '../../view/overlay-roots.ts'
import { placeNear } from '../../view/place.ts'
import { systemControlZones } from '../../view/system-controls.ts'
import { peekModifierHeld } from '../block-refs/peek-intent.ts'
import { peekTargetOf } from '../block-refs/peek-target.ts'

/** 悬停意图延迟：太快会把「路过」读成「要看」，太慢像没反应 */
const SHOW_DELAY = 400

/** 排队中的提示也是「有主」的：移出目标必须连同定时器一起收掉，不然指针离开后还会浮出 */
type TipState =
  | { kind: 'idle' }
  | { kind: 'pending'; target: Element; timer: number }
  | { kind: 'shown'; target: Element }

let layer: HTMLElement | null = null
let state: TipState = { kind: 'idle' }

const tipOf = (el: Element): string => el.getAttribute('data-tip') ?? ''

/** 浮层开着时只允许浮层内部的说明：旧说明盖在新浮层上就是这一条没守住 */
function inTopLayer(target: Element): boolean {
  const top = topOverlayRoot()
  return top === null || top.contains(target)
}

function layerEl(): HTMLElement {
  if (layer) return layer
  layer = document.createElement('div')
  layer.className = 'ui-tip'
  layer.setAttribute('role', 'tooltip')
  // 说明层不接收指针：接了的话，浮层恰好盖住目标会引发 mouseout 抖动
  layer.addEventListener('pointerdown', (e) => e.preventDefault())
  document.body.appendChild(layer)
  return layer
}

function show(target: Element): void {
  if (state.kind === 'pending') clearTimeout(state.timer)
  state = { kind: 'idle' }
  const tip = tipOf(target)
  if (!tip || !inTopLayer(target)) {
    hide()
    return
  }
  const el = layerEl()
  el.textContent = tip
  el.style.opacity = '0'
  // 页面 zoom 改变后，元素若停在旧视口外，首次 offsetWidth 可能仍读到旧布局宽（实测 64→28）；
  // 先挪到原点并强制一次布局，再量盒宽高；opacity 已是 0，这一步不可见。
  el.style.left = CSS.px(0).toString()
  el.style.top = CSS.px(0).toString()
  void el.offsetWidth
  // 先进文档再量（量必须在已挂载之后；落位只算坐标）
  const r = target.getBoundingClientRect()
  const boxW = el.offsetWidth
  const boxH = el.offsetHeight
  const p = placeNear({
    boxW,
    boxH,
    vw: window.innerWidth,
    vh: window.innerHeight,
    anchor: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
    side: 'above',
    align: 'center',
    gap: 6,
    pad: 8,
    avoid: systemControlZones(),
  })
  el.style.left = `${p.left}px`
  el.style.top = `${p.top}px`
  el.style.opacity = '1'
  state = { kind: 'shown', target }
}

function hide(): void {
  if (state.kind === 'pending') clearTimeout(state.timer)
  if (layer) layer.style.opacity = '0'
  state = { kind: 'idle' }
}

/** 同一个目标上反复 mouseover 不重排定时器；换目标则先收旧的再排新的 */
function schedule(target: Element, delay: number): void {
  if (state.kind !== 'idle' && state.target === target) return
  hide()
  if (!tipOf(target) || !inTopLayer(target)) return
  const timer = window.setTimeout(() => {
    // 定时器到点时指针可能早已离开窗口且没有 mouseout 可收（快速划出 Electron 窗口时的事件缝隙）
    if (state.kind !== 'pending' || state.target !== target) return
    state = { kind: 'idle' }
    if (!target.isConnected || !target.matches(':hover')) return
    if (tipOf(target) && inTopLayer(target)) show(target)
  }, delay)
  state = { kind: 'pending', target, timer }
}

/** 离开后指针还落在当前目标里吗（穿过子元素不算离开） */
function leaving(to: Element | null): boolean {
  if (state.kind === 'idle') return false
  return !(to instanceof Node && state.target.contains(to))
}

export function installTooltips(): () => void {
  const over = (e: MouseEvent) => {
    // 按着键移动＝拖拽或划选：说明会盖在拖拽预览与落点上，且拖拽期间没有事件来收掉它
    if (e.buttons !== 0) return hide()
    const t = e.target instanceof Element ? e.target.closest('[data-tip]') : null
    // 块链接的鼠标 hover 是预览，不是说明：预览在场时不再叠一层 tip（focusin 分支照旧，键盘用户仍能读到说明）。
    // 行尾标签 chip 的普通 hover 不弹大窗 ⇒ 它的说明照常出现；按住 ⌘/Ctrl 走显式预览时再让位。
    const explicit = peekModifierHeld(e)
    if (t && peekTargetOf(t, { allowOwnership: explicit })) hide()
    else if (t) schedule(t, SHOW_DELAY)
    else hide()
  }
  const out = (e: MouseEvent) => {
    if (leaving(e.relatedTarget instanceof Element ? e.relatedTarget : null)) hide()
  }
  const focus = (e: FocusEvent) => {
    const raw = e.target instanceof Element ? e.target : null
    const t = raw ? raw.closest('[data-tip]') : null
    // 键盘聚焦（:focus-visible）才给：指针点击/右键也会让按钮拿到焦点，
    // 那不是「要看说明」，且往往紧跟着打开菜单/浮层——立即浮出会盖在新开的浮层上。
    if (t && raw && raw.matches(':focus-visible')) show(t)
    else hide()
  }
  const blur = (e: FocusEvent) => {
    if (leaving(e.relatedTarget instanceof Element ? e.relatedTarget : null)) hide()
  }
  // 任何滚动（含内层滚动容器）都收掉：锚点已经移位，说明会指错地方
  const onScroll = () => hide()
  const onDown = () => hide()
  // 右键先收：系统原生菜单或随后开的自定义菜单都不该顶着一条旧说明
  const onContext = () => hide()
  // 指针快速划出窗口／窗口失焦时可能收不到目标上的 mouseout：根离开与失焦各兜一次
  const onLeaveWindow = () => hide()
  // 按住 ⌘/Ctrl 把当前悬停的引用升级成显式预览：说明层先退，避免两层叠在一起
  const onKey = (e: KeyboardEvent) => {
    if (!peekModifierHeld(e)) return
    if (state.kind === 'shown' && peekTargetOf(state.target, { allowOwnership: true })) hide()
  }
  const root = document.documentElement

  document.addEventListener('mouseover', over)
  document.addEventListener('mouseout', out)
  document.addEventListener('focusin', focus)
  document.addEventListener('focusout', blur)
  document.addEventListener('scroll', onScroll, { capture: true, passive: true })
  document.addEventListener('pointerdown', onDown, { capture: true })
  document.addEventListener('contextmenu', onContext, { capture: true })
  document.addEventListener('keydown', onKey, { capture: true })
  root.addEventListener('mouseleave', onLeaveWindow)
  window.addEventListener('blur', onLeaveWindow)
  const offOverlay = onOverlayRootOpen(() => hide())
  return () => {
    document.removeEventListener('mouseover', over)
    document.removeEventListener('mouseout', out)
    document.removeEventListener('focusin', focus)
    document.removeEventListener('focusout', blur)
    document.removeEventListener('scroll', onScroll, { capture: true })
    document.removeEventListener('pointerdown', onDown, { capture: true })
    document.removeEventListener('contextmenu', onContext, { capture: true })
    document.removeEventListener('keydown', onKey, { capture: true })
    root.removeEventListener('mouseleave', onLeaveWindow)
    window.removeEventListener('blur', onLeaveWindow)
    offOverlay()
    hide()
  }
}
