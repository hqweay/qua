/**
 * **lightbox**：全屏看一张行内图片。
 *
 * 为什么需要它：行内层的契约是「一个点、占 1 格」（行高缩略图），
 * 所以「看清楚这张图」必须另有一处 —— 不是把行内图拉大（那会让行高随图变，
 * 虚拟化的 `visibleRowHeight` 就得跟着喂图片尺寸，是另一档工作）。
 *
 * 三条实测口径：
 *   1. **点遮罩关、点图不关**：图本身是「我要看的东西」，点它不该消失；
 *   2. `Esc` 关：与所有浮层同一套退出键，用户不用学第二种；
 *   3. 关闭时把 `src` 清掉再摘节点 —— 大图常驻在 DOM 里会让合成层一直占着内存，
 *      而这张图可能已经不在视口里了。
 *
 * 缩放/平移/旋转的纯计算在 `lightbox-transform.ts`；这里只把指针、键盘、按钮
 * 接到同一份 `ViewState` 上，并且只改 `transform`（不每帧改布局尺寸）。
 *
 * ⚠️ 一个实例一个遮罩（不是复用）：同一时刻只该有一个 lightbox 打开，
 *    重复打开时先把旧的摘掉（否则 Esc 会关掉最上面那层、下面那层留在屏幕上）。
 */
export interface LightboxOptions {
  url: string
  /** 标题：文件名快照（缺失时它就是唯一能认出这张图的东西） */
  label: string
  /** 副标题：尺寸／大小／hash 短码，一行说明 */
  subtitle?: string
  /** 看着这张图最想接着做的那件事（做成遮挡卡）；点了先收起大图再去做 */
  next?: { label: string; icon: string; run: () => void }
}

import { t } from '../../core/infra/msg.ts'
import { createIcon, renderIcon, type IconName } from '../../view/icons.ts'
import { registerOverlayRoot } from '../../view/overlay-roots.ts'
import { dismissFloating } from './overlay-dismiss.ts'
import {
  DRAG_THRESHOLD,
  WHEEL_ZOOM_STEP,
  ZOOM_STEP,
  displayZoomPercent,
  fitLayout,
  isOneToOne,
  normalizeView,
  resetView,
  rotateBy,
  toggleOneToOne,
  transformCss,
  zoomBy,
  type Size,
  type ViewState,
} from './lightbox-transform.ts'

let current: HTMLElement | null = null
let disposeCurrent: (() => void) | null = null

function closeLightbox(): void {
  if (!current) return
  const el = current
  current = null
  const dispose = disposeCurrent
  disposeCurrent = null
  dispose?.()
  // 状态立即归零（lightboxOpen/Esc 判据不再看它）；遮罩淡出走完再摘节点，
  // 大图的 src 也在那时才清——淡出途中先把 src 摘掉，屏幕上会闪一帧空图。
  dismissFloating(el, () => {
    const img = el.querySelector('img')
    if (img) img.removeAttribute('src')
  })
}

function makeButton(action: string, label: string, tip: string = label): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'lightbox-btn'
  btn.dataset.action = action
  btn.title = tip
  btn.setAttribute('aria-label', label)
  return btn
}

function iconButton(action: string, icon: IconName, label: string, tip?: string): HTMLButtonElement {
  const btn = makeButton(action, label, tip)
  btn.appendChild(createIcon(icon, 'sm'))
  return btn
}

function makeSeparator(): HTMLSpanElement {
  const sep = document.createElement('span')
  sep.className = 'lightbox-sep'
  sep.setAttribute('aria-hidden', 'true')
  return sep
}

/**
 * 打开一张图。
 *
 * 调用方负责**只在 `state === 'ready'` 且是图片时**调它：缺失/不可用不打开空 lightbox
 * （那会得到一个黑屏，用户以为图坏了）。
 */
export function openImageLightbox(o: LightboxOptions): void {
  closeLightbox()

  const ac = new AbortController()
  const signal = ac.signal

  const overlay = document.createElement('div')
  overlay.className = 'lightbox'
  overlay.dataset.lightbox = '1'
  overlay.dataset.rotation = '0'
  overlay.dataset.scale = '1'
  overlay.tabIndex = -1

  const figure = document.createElement('figure')
  figure.className = 'lightbox-figure'

  const stage = document.createElement('div')
  stage.className = 'lightbox-stage'

  const img = document.createElement('img')
  img.className = 'lightbox-img'
  img.alt = o.label
  img.draggable = false
  img.addEventListener('dragstart', (e) => e.preventDefault(), { signal })
  // 点图不关：这一支只是拦掉冒泡，真正的关闭在遮罩上
  img.addEventListener('click', (e) => e.stopPropagation(), { signal })
  stage.appendChild(img)

  const caption = document.createElement('figcaption')
  caption.className = 'lightbox-caption'
  const title = document.createElement('span')
  title.className = 'lightbox-title ui-ellipsis'
  title.textContent = o.label
  caption.appendChild(title)
  if (o.subtitle) {
    const sub = document.createElement('span')
    sub.className = 'lightbox-sub'
    sub.textContent = o.subtitle
    caption.appendChild(sub)
  }

  const toolbar = document.createElement('div')
  toolbar.className = 'lightbox-toolbar'
  toolbar.setAttribute('role', 'toolbar')
  toolbar.setAttribute('aria-label', t('ui.lightbox.toolbar'))
  toolbar.addEventListener('click', (e) => e.stopPropagation(), { signal })

  const status = document.createElement('span')
  status.className = 'lightbox-status'
  status.setAttribute('role', 'status')
  status.textContent = t('ui.lightbox.status', { zoom: 100, angle: 0 })
  status.setAttribute('aria-label', t('ui.lightbox.statusLabel', { zoom: 100, angle: 0 }))

  const zoomOutBtn = iconButton('zoom-out', 'zoom-out', t('ui.lightbox.zoomOut'))
  const zoomInBtn = iconButton('zoom-in', 'zoom-in', t('ui.lightbox.zoomIn'))
  const actualBtn = makeButton('actual', t('ui.lightbox.toggleActual'))
  actualBtn.classList.add('lightbox-btn-text')
  actualBtn.textContent = t('ui.lightbox.actualSize')
  actualBtn.setAttribute('aria-pressed', 'false')
  const rotateLeftBtn = iconButton('rotate-left', 'rotate-ccw', t('ui.lightbox.rotateLeft'))
  const rotateRightBtn = iconButton('rotate-right', 'rotate-cw', t('ui.lightbox.rotateRight'))
  const resetBtn = iconButton('reset', 'refresh-ccw', t('ui.lightbox.reset'), t('ui.lightbox.resetTip'))
  const buttons = [zoomOutBtn, zoomInBtn, actualBtn, rotateLeftBtn, rotateRightBtn, resetBtn]
  toolbar.append(
    zoomOutBtn,
    status,
    zoomInBtn,
    makeSeparator(),
    actualBtn,
    makeSeparator(),
    rotateLeftBtn,
    rotateRightBtn,
    makeSeparator(),
    resetBtn,
  )
  if (o.next) {
    const { label, icon, run } = o.next
    const btn = makeButton('next', label)
    btn.classList.add('lightbox-btn-text', 'lightbox-next')
    const face = document.createElement('span')
    renderIcon(face, icon, 'image', 'sm')
    btn.append(face, label)
    btn.addEventListener(
      'click',
      () => {
        closeLightbox()
        run()
      },
      { signal },
    )
    toolbar.append(makeSeparator(), btn)
  }

  figure.append(stage, caption, toolbar)
  overlay.appendChild(figure)

  let view: ViewState = resetView()
  let natural: Size | null = null
  let layoutKey = ''
  let pointerId: number | null = null
  let dragStart: { x: number; y: number; tx: number; ty: number } | null = null
  let dragging = false

  const viewportSize = (): Size => {
    const rect = stage.getBoundingClientRect()
    return { width: rect.width, height: rect.height }
  }

  const render = (next: ViewState): void => {
    view = normalizeView(next)
    if (!natural) return
    const vp = viewportSize()
    const key = `${natural.width}|${natural.height}|${vp.width}|${vp.height}|${view.rotation}`
    if (key !== layoutKey) {
      const layout = fitLayout(natural, vp, view.rotation)
      img.style.width = CSS.px(layout.width).toString()
      img.style.height = CSS.px(layout.height).toString()
      layoutKey = key
    }
    img.style.transform = transformCss(view)
    overlay.dataset.rotation = String(view.rotation)
    overlay.dataset.scale = String(view.scale)
    const percent = displayZoomPercent(view, natural, vp)
    status.textContent = t('ui.lightbox.status', { zoom: percent, angle: view.rotation })
    status.setAttribute('aria-label', t('ui.lightbox.statusLabel', { zoom: percent, angle: view.rotation }))
    const actual = isOneToOne(view, natural, vp)
    actualBtn.setAttribute('aria-pressed', actual ? 'true' : 'false')
  }

  const zoomStep = (factor: number): void => {
    if (!natural) return
    render(zoomBy(view, factor, { x: 0, y: 0 }))
  }

  const rotate = (delta: number): void => {
    if (!natural) return
    render(rotateBy(view, delta))
  }

  const toggleActual = (): void => {
    if (!natural) return
    render(toggleOneToOne(view, natural, viewportSize()))
  }

  const reset = (): void => {
    render(resetView())
  }

  const onAction = (action: string): void => {
    if (action === 'zoom-out') zoomStep(1 / ZOOM_STEP)
    else if (action === 'zoom-in') zoomStep(ZOOM_STEP)
    else if (action === 'actual') toggleActual()
    else if (action === 'rotate-left') rotate(-90)
    else if (action === 'rotate-right') rotate(90)
    else if (action === 'reset') reset()
  }

  for (const btn of buttons) {
    btn.addEventListener('click', () => onAction(btn.dataset.action ?? ''), { signal })
  }

  const syncNatural = (): void => {
    const width = img.naturalWidth
    const height = img.naturalHeight
    if (!(width > 0 && height > 0)) return
    natural = { width, height }
    img.dataset.ready = '1'
    render(view)
  }

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      // 捕获阶段拦下：lightbox 是最上层，Esc 不该先去关别的浮层
      e.preventDefault()
      e.stopPropagation()
      closeLightbox()
      return
    }
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return
    const key = e.key
    const recognized =
      key === 'r' ||
      key === 'R' ||
      key === 'ArrowRight' ||
      key === 'ArrowLeft' ||
      key === '+' ||
      key === '=' ||
      key === '-' ||
      key === '_' ||
      key === '0'
    if (!recognized) return
    e.preventDefault()
    e.stopPropagation()
    if (e.repeat) return
    if (key === 'r' || key === 'R' || key === 'ArrowRight') rotate(90)
    else if (key === 'ArrowLeft') rotate(-90)
    else if (key === '+' || key === '=') zoomStep(ZOOM_STEP)
    else if (key === '-' || key === '_') zoomStep(1 / ZOOM_STEP)
    else reset()
  }

  const onWheel = (e: WheelEvent): void => {
    if (e.target instanceof Node && toolbar.contains(e.target)) return
    e.preventDefault()
    if (!natural || e.deltaY === 0) return
    const rect = stage.getBoundingClientRect()
    const anchor = {
      x: e.clientX - rect.left - rect.width / 2,
      y: e.clientY - rect.top - rect.height / 2,
    }
    const factor = e.deltaY < 0 ? WHEEL_ZOOM_STEP : 1 / WHEEL_ZOOM_STEP
    render(zoomBy(view, factor, anchor))
  }

  const onResize = (): void => {
    render(view)
  }

  const endDrag = (): void => {
    if (pointerId === null) return
    const id = pointerId
    pointerId = null
    dragStart = null
    dragging = false
    delete img.dataset.dragging
    if (img.hasPointerCapture(id)) {
      try {
        img.releasePointerCapture(id)
      } catch {
        // 指针已失效时忽略
      }
    }
  }

  img.addEventListener(
    'pointerdown',
    (e) => {
      if (!e.isPrimary) return
      if (e.pointerType === 'mouse' && e.button !== 0) return
      if (!natural || pointerId !== null) return
      pointerId = e.pointerId
      dragStart = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty }
      dragging = false
      try {
        img.setPointerCapture(e.pointerId)
      } catch {
        // 合成事件可能没有活动指针；此时仍可拖动，只是移出图片就收不到 move
      }
    },
    { signal },
  )

  img.addEventListener(
    'pointermove',
    (e) => {
      if (pointerId !== e.pointerId || !dragStart || !natural) return
      const dx = e.clientX - dragStart.x
      const dy = e.clientY - dragStart.y
      if (!dragging) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return
        dragging = true
        img.dataset.dragging = '1'
      }
      render({ ...view, tx: dragStart.tx + dx, ty: dragStart.ty + dy })
    },
    { signal },
  )

  img.addEventListener(
    'pointerup',
    (e) => {
      if (pointerId === e.pointerId) endDrag()
    },
    { signal },
  )
  img.addEventListener(
    'pointercancel',
    (e) => {
      if (pointerId === e.pointerId) endDrag()
    },
    { signal },
  )
  img.addEventListener(
    'lostpointercapture',
    (e) => {
      if (pointerId === e.pointerId) endDrag()
    },
    { signal },
  )

  img.addEventListener(
    'dblclick',
    (e) => {
      e.preventDefault()
      e.stopPropagation()
      toggleActual()
    },
    { signal },
  )

  overlay.addEventListener('click', () => closeLightbox(), { signal })
  overlay.addEventListener('wheel', onWheel, { passive: false, signal })
  document.addEventListener('keydown', onKey, { capture: true, signal })
  window.addEventListener('resize', onResize, { signal })
  img.addEventListener('load', syncNatural, { signal })
  img.src = o.url

  document.body.appendChild(overlay)
  registerOverlayRoot(overlay)
  current = overlay
  disposeCurrent = (): void => {
    ac.abort()
    if (pointerId !== null && img.hasPointerCapture(pointerId)) {
      try {
        img.releasePointerCapture(pointerId)
      } catch {
        // 节点/指针已失效时忽略
      }
    }
    pointerId = null
    dragStart = null
    dragging = false
    delete img.dataset.dragging
    view = resetView()
    natural = null
    layoutKey = ''
  }
  // 焦点交给遮罩：Esc 才能被它这一层先收到（也给读屏一个落点）
  overlay.focus()
  if (img.complete && img.naturalWidth > 0) syncNatural()
}

/** 当前有没有 lightbox 开着（探针/断言用；也是「不要开第二个」的判据） */
export function lightboxOpen(): boolean {
  return current !== null
}
