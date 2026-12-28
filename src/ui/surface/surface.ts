/**
 * **Surface 运行时**：把五维装配成一个能活的浮面。
 *
 * 它刻意**不拥有内容**：`spec.content` 只是借来 append 一下，退场时原样摘下还给调用方。
 * 于是撤销栈、选区、IME 这些住在内容里的状态与浮面生命周期完全无关；同一块内容
 * 从 hover 浮层搬到底部栏，只是一次 re-parent。
 *
 * 三条口径：
 *   · 位置每次 `reflow` 重新求解，永远是派生值。拖动只往约束集加一条 `at`，
 *     所以滚动 / resize 不会把它拽回锚点；锚点消失也不是特判 —— `solve` 返回
 *     `null` ⇒ 约束集空了 ⇒ 退场。
 *   · 存活只看持有者集合；`pointer / focus / gesture / pin / anchor` 任一在就活。
 *     拖动自动拿 `gesture`（拖过边界不会把自己关掉），`focusout` 自动还回去。
 *   · 焦点归一个全局交互面栈，键盘去栈顶；外壳挂 `document.body`，
 *     因此不进 `#editor` 的 `focusin` 冒泡链，不会把活动编辑器抢回正文。
 *
 * ⚠️ 每帧只写元素自己的 `transform`，不碰 `left/top`（那是**一次**落位），
 *    更不写公共祖先的 CSS 变量 —— 继承会给整棵子树招来重算。
 */
import { t } from '../../core/infra/msg.ts'
import { registerOverlayRoot } from '../../view/overlay-roots.ts'
import { HolderSet } from './holders.ts'
import { solve } from './solve.ts'
import type { Constraint, Rect, Surface, SurfaceSpec } from './types.ts'

/** 全局交互面栈：同族多面的先后按它排（后到者在上，焦点进入也把它提到栈顶） */
const stack: Surface[] = []
const parentOf = new Map<Surface, Surface>()
const overHost = new Set<Surface>()
const ownedBy = (child: Surface, parent: Surface): boolean => {
  for (let at = parentOf.get(child); at; at = parentOf.get(at)) if (at === parent) return true
  return false
}

/** 有活着的浮面（hover 预览）：菜单打开时据此决定要不要抬到宿主档 */
export function anySurfaceOpen(): boolean {
  return stack.length > 0
}

/** 浮面层级的起点（`--ui-z-surface`，层叠语义的唯一一处定义）；只读一次 */
let baseZ = -1

/**
 * 浮面是**借内容的工作面**，层级落在普通菜单与抽屉之间：先开的菜单不该盖住后指到的
 * 悬停预览；但抽屉／信息浮层／确认／说明／提示仍在它上面。从浮面里（或它活着时）
 * 开出的菜单由 `Layers` 抬到 `--ui-z-over-host` 盖回来——浮面自己住着一台真编辑器，
 * 它的菜单／`#` 补全／确认框不能被浮面盖住（被盖住＝点了没反应，确认被盖住＝那道闸没了）。
 *
 * token 缺失时取 0 —— 浮面会落到内容之下，坏得看得见，而不是静默盖住别的面。
 */
function stackZ(n: number, item: Surface): string {
  if (overHost.has(item)) {
    const host = Number.parseFloat(getComputedStyle(document.body).getPropertyValue('--ui-z-over-host'))
    if (Number.isFinite(host)) return String(host + n)
  }
  if (baseZ < 0) {
    const raw = getComputedStyle(document.body).getPropertyValue('--ui-z-surface')
    const parsed = Number.parseFloat(raw)
    baseZ = Number.isFinite(parsed) ? parsed : 0
  }
  return String(baseZ + n)
}

function bringToTop(s: Surface): void {
  const i = stack.indexOf(s)
  if (i >= 0) stack.splice(i, 1)
  stack.push(s)
  for (const [n, item] of stack.entries()) item.el.style.zIndex = stackZ(n, item)
}

function viewportRect(): Rect {
  return { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight }
}

export function createSurface(spec: SurfaceSpec): Surface {
  const holders = new HolderSet()
  const el = document.createElement('div')
  el.className = 'surface'
  el.setAttribute('role', 'dialog')
  // 外观只有一个数轴：0 一瞬 / 1 一次交互 / 2 常驻（归入纸）
  el.dataset.elevation = String(Math.max(0, Math.min(2, Math.round(spec.elevation ?? 1))))

  const head = document.createElement('div')
  head.className = 'surface-head'
  if (spec.draggable) head.classList.add('is-draggable')

  const grip = document.createElement('span')
  grip.className = 'surface-grip'
  grip.setAttribute('aria-label', t('ui.surface.grip'))
  const title = document.createElement('span')
  title.className = 'surface-title'
  title.textContent = spec.title ?? ''
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'surface-close no-drag'
  close.setAttribute('aria-label', t('ui.surface.close'))
  close.textContent = '\u00d7'
  head.append(grip, title, close)

  const body = document.createElement('div')
  body.className = 'surface-body'
  body.appendChild(spec.content)
  el.append(head, body)
  if (spec.foot) {
    const foot = document.createElement('div')
    foot.className = 'surface-foot'
    foot.textContent = spec.foot
    el.appendChild(foot)
  }
  document.body.appendChild(el)
  registerOverlayRoot(el)

  let placed: Rect | null = null
  let userAt: { x: number; y: number } | null = null
  let dragging = false
  let dismissed = false
  let sourceOwner: HTMLElement | null = null
  let releaseParent: (() => void) | null = null
  const syncOwner = (): void => {
    const owner = spec.anchorOwner?.()
    if (!owner || owner === sourceOwner) return
    sourceOwner = owner
    const parent = stack.find((s) => s !== surface && s.el.contains(owner))
    if (parentOf.get(surface) !== parent) {
      parentOf.delete(surface)
      releaseParent?.()
      releaseParent = parent?.holders.acquire('anchored-preview', 'pointer') ?? null
      if (parent) parentOf.set(surface, parent)
    }
    if (owner.closest('.popover, .drawer') || (parent && overHost.has(parent))) overHost.add(surface)
    else overHost.delete(surface)
    bringToTop(surface)
  }

  const constraints = (): readonly Constraint[] => {
    const base = spec.constraints()
    if (!userAt) return base
    // 本次拖动覆盖装配层记住的旧落点：同一个优先级只该有一条，否则 find 会取到旧的
    return [...base.filter((c) => c.kind !== 'at'), { kind: 'at', x: userAt.x, y: userAt.y }]
  }

  const reflow = (): void => {
    if (dismissed || dragging) return
    syncOwner()
    const { width: w, height: h } = el.getBoundingClientRect()
    const r = solve({
      size: { w, h },
      bounds: spec.bounds?.() ?? viewportRect(),
      constraints: constraints(),
    })
    if (!r) {
      dismiss()
      return
    }
    placed = r
    const scale = el.currentCSSZoom || 1
    el.style.left = CSS.px(r.x / scale).toString()
    el.style.top = CSS.px(r.y / scale).toString()
  }

  function dismiss(): void {
    if (dismissed) return
    dismissed = true
    spec.content.remove()
    el.remove()
    document.removeEventListener('keydown', onKey, true)
    document.removeEventListener('pointerdown', onDocDown, true)
    window.removeEventListener('resize', reflow)
    window.removeEventListener('scroll', reflow, true)
    const i = stack.indexOf(surface)
    if (i >= 0) stack.splice(i, 1)
    for (const child of [...stack]) if (parentOf.get(child) === surface) child.dismiss()
    parentOf.delete(surface)
    overHost.delete(surface)
    releaseParent?.()
    releaseParent = null
    spec.onDismiss?.()
    holders.clear()
  }

  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return
    // 上面那一层（菜单／确认）已经吃掉的 Esc 不归浮面：一次 Esc 只收最上面那一层
    if (e.defaultPrevented || stack.at(-1) !== surface) return
    e.preventDefault()
    e.stopPropagation()
    dismiss()
  }
  const onDocDown = (e: PointerEvent): void => {
    if (el.contains(e.target as Node) || stack.some((s) => ownedBy(s, surface) && s.el.contains(e.target as Node))) return
    dismiss()
  }

  holders.onChange(() => {
    if (!holders.alive) dismiss()
  })

  if (spec.focus !== 'none') {
    el.addEventListener('focusin', () => {
      holders.set('focus', 'focus')
      bringToTop(surface)
    })
    el.addEventListener('focusout', (e) => {
      if (e.relatedTarget instanceof Node && el.contains(e.relatedTarget)) return
      holders.release('focus')
    })
  }
  close.addEventListener('click', () => holders.clear())

  /** 拖动：抬头把手限定，pointer capture 保证移出抬头也收得到 move */
  if (spec.draggable) {
    head.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || (e.target instanceof HTMLElement && e.target.classList.contains('no-drag'))) return
      dragging = true
      const scale = el.currentCSSZoom || 1
      const startX = e.clientX
      const startY = e.clientY
      let dx = 0
      let dy = 0
      const releaseGesture = holders.acquire('drag', 'gesture')
      head.setPointerCapture(e.pointerId)
      const onMove = (ev: PointerEvent): void => {
        dx = ev.clientX - startX
        dy = ev.clientY - startY
        el.style.transform = `translate(${CSS.px(dx / scale)}, ${CSS.px(dy / scale)})`
      }
      const onUp = (): void => {
        head.removeEventListener('pointermove', onMove)
        head.removeEventListener('pointerup', onUp)
        head.removeEventListener('pointercancel', onUp)
        dragging = false
        const base = placed ?? { x: 0, y: 0, w: 0, h: 0 }
        userAt = { x: base.x + dx, y: base.y + dy }
        el.style.transform = ''
        reflow()
        spec.onMoved?.(userAt.x, userAt.y)
        // 用户显式摆过位置 ⇒ 产生一个持续的意图：别随指针移开就收。
        // 这就是「pin」的最小形态 —— 不是新功能，只是集合里多一枚 token。
        holders.set('dragged', 'pin')
        releaseGesture()
      }
      head.addEventListener('pointermove', onMove)
      head.addEventListener('pointerup', onUp)
      head.addEventListener('pointercancel', onUp)
      e.preventDefault()
    })
  }

  const surface: Surface = {
    el,
    holders,
    moveTo(x: number, y: number): void {
      userAt = { x, y }
      reflow()
      spec.onMoved?.(x, y)
    },
    reflow,
    dismiss,
  }

  document.addEventListener('keydown', onKey, true)
  document.addEventListener('pointerdown', onDocDown, true)
  window.addEventListener('resize', reflow)
  window.addEventListener('scroll', reflow, true)
  bringToTop(surface)
  reflow()
  return surface
}
