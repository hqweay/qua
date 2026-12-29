/**
 * **单主体屏根行的封面层**：把 `_cover` 配置画成横幅、接上拖拽／键盘，并把写回交给
 * 装配层的回调（本层不写库、不认识命令）。
 *
 * 三条判据：
 *   · 只画「此刻真的有图／正在来图／来源断了」三态；来源断了不摆破图，画一条可
 *     设置／移除的轻提示（`coverDisplayOf` 的 fallback 态）；
 *   · 高度与垂直位置是**一次手势一次提交**：拖动中只改本元素的几何（实时生效），
 *     松手／键盘每步才调回调写 `_cover`；取消手势还原到起点、不落盘；
 *   · 只有垂直轴：图片拖拽只读 `clientY`，`object-position` 恒为 `50% <y>%`。
 */
import {
  COVER_DEFAULT_HEIGHT,
  COVER_MAX_HEIGHT,
  COVER_MIN_HEIGHT,
  assetRefKindOf,
  coverHeightAfterDrag,
  coverHeightAfterKey,
  coverYAfterDrag,
  coverYAfterKey,
  type Block,
  type CoverDisplay,
  type CoverFallbackReason,
} from '../../core/index.ts'
import type { AssetView } from '../../core/infra/assets.ts'
import { t } from '../../core/infra/msg.ts'
import { coverDisplayForView } from './cover-preview.ts'
import { EDIT_ISLAND_ATTR } from './edit-island.ts'

/**
 * 封面占用的纵向高度（估高与 `--cover-h` 同源）。
 *
 * 12px ＝ `.blk-cover` 的 `margin-bottom: var(--ui-gap-4)` 的 10px ＋
 * `.blk[data-cover='1']` 的 `row-gap: var(--ui-gap-1)` 的 2px。改 CSS 那两项要一起改。
 */
export const COVER_GAP_H = 12
/** fallback 轻提示的固定高度（与 CSS 的 `--ui-row-h` 同源；估高用） */
export const COVER_FALLBACK_H = 28
/** 拖动死区：小于它按点击处理，不写库 */
export const COVER_DRAG_THRESHOLD = 3

export interface CoverDomHooks {
  find: (id: string) => Block | undefined
  refView: (ref: string) => AssetView
  automaticProp?: string
  onAssetError?: (hash: string) => void
  /** 行上的 `--cover-h`（导轨/绝对定位几何跟着封面实时走）；由 block-dom 接到行元素 */
  onOuterHeight?: (height: number) => void
  commitHeight?: (height: number) => void
  commitY?: (y: number) => void
  configure?: (anchor: HTMLElement) => void
  clear?: () => void
}

/**
 * **拖拽预览的局部更新**：只把已有封面里的图源换成预览首图（不改 DOM 结构、不换节点）。
 * 行内管理档在拖动时，替换行或替换封面节点都会让浏览器中断原生拖拽；改属性不会。
 * 解析仍走 `coverDisplayForView`，非 `ready` 态不做预览（保持原样，松手后由整行重画收口）。
 */
export function previewCoverImageIn(root: HTMLElement, block: Block, hooks: CoverDomHooks): void {
  const display = coverDisplayForView(block, hooks.find, hooks.refView, hooks.automaticProp)
  if (display.state !== 'ready') return
  const img = root.querySelector<HTMLImageElement>('.blk-cover-img')
  if (!img) return
  if (img.getAttribute('src') !== display.url) img.src = display.url
  img.style.objectPosition = `50% ${display.y}%`
}

export function coverRowHeightOf(display: CoverDisplay | null): number {
  if (!display || display.state === 'none') return 0
  if (display.state === 'fallback') return COVER_FALLBACK_H + COVER_GAP_H
  return display.height + COVER_GAP_H
}

function fallbackTextOf(reason: CoverFallbackReason): string {
  switch (reason) {
    case 'dangling':
      return t('ui.cover.fallback.dangling')
    case 'not-asset':
      return t('ui.cover.fallback.notAsset')
    case 'empty':
      return t('ui.cover.fallback.empty')
    case 'not-image':
      return t('ui.cover.fallback.notImage')
    case 'missing':
      return t('ui.cover.fallback.missing')
    case 'unavailable':
      return t('ui.cover.fallback.unavailable')
  }
}

export function makeBlockCoverEl(block: Block, hooks: CoverDomHooks): { el: HTMLElement; outerHeight: number } | null {
  const display = coverDisplayForView(block, hooks.find, hooks.refView, hooks.automaticProp)
  if (display.state === 'none') return null

  const root = document.createElement('div')
  root.className = 'blk-cover'
  root.contentEditable = 'false'
  root.setAttribute(EDIT_ISLAND_ATTR, '1')
  root.addEventListener('pointerdown', (e) => e.stopPropagation())
  let outerHeight = coverRowHeightOf(display)
  const setOuter = (height: number): void => {
    outerHeight = height
    hooks.onOuterHeight?.(height)
  }

  const fillFallback = (reason: CoverFallbackReason): void => {
    root.className = 'blk-cover blk-cover-fallback'
    root.dataset.coverState = 'fallback'
    root.dataset.coverReason = reason
    root.style.removeProperty('height')
    delete root.dataset.coverProp
    delete root.dataset.coverY
    delete root.dataset.coverDragging
    root.replaceChildren()
    const text = document.createElement('span')
    text.className = 'blk-cover-fallback-text ui-ellipsis'
    text.textContent = fallbackTextOf(reason)
    root.appendChild(text)
    const action = (kind: 'configure' | 'clear', label: string, onClick: (btn: HTMLButtonElement) => void): void => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'blk-cover-action'
      btn.dataset.coverAction = kind
      btn.textContent = label
      btn.addEventListener('pointerdown', (e) => e.stopPropagation())
      btn.addEventListener('mousedown', (e) => e.stopPropagation())
      btn.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        onClick(btn)
      })
      root.appendChild(btn)
    }
    if (hooks.configure) action('configure', t('ui.cover.configure'), (btn) => hooks.configure?.(btn))
    if (hooks.clear) action('clear', t('ui.cover.clear'), () => hooks.clear?.())
    setOuter(COVER_FALLBACK_H + COVER_GAP_H)
  }

  if (display.state === 'fallback') {
    fillFallback(display.reason)
    return { el: root, outerHeight }
  }

  root.dataset.coverState = display.state
  root.dataset.coverProp = display.prop
  root.dataset.coverY = String(display.y)
  root.style.height = CSS.px(display.height).toString()

  const frame = document.createElement('div')
  frame.className = 'blk-cover-frame'
  frame.tabIndex = 0
  frame.dataset.rowFocus = 'cover-frame'
  frame.setAttribute('role', 'img')
  frame.setAttribute('aria-label', t('ui.cover.imageLabel'))
  let img: HTMLImageElement | null = null
  if (display.state === 'pending') {
    frame.dataset.state = 'pending'
    frame.setAttribute('aria-busy', 'true')
    const note = document.createElement('span')
    note.className = 'blk-cover-note'
    note.textContent = t('ui.cover.loading')
    frame.appendChild(note)
  } else {
    img = document.createElement('img')
    img.className = 'blk-cover-img'
    img.alt = ''
    img.draggable = false
    img.decoding = 'async'
    img.style.objectPosition = `50% ${display.y}%`
    img.src = display.url
    img.addEventListener(
      'error',
      () => {
        if (assetRefKindOf(display.ref) === 'internal') hooks.onAssetError?.(display.ref)
        fillFallback('missing')
      },
      { once: true },
    )
    frame.appendChild(img)
  }

  const handle = document.createElement('div')
  handle.className = 'blk-cover-resize'
  handle.tabIndex = 0
  handle.dataset.rowFocus = 'cover-resize'
  handle.setAttribute('role', 'separator')
  handle.setAttribute('aria-orientation', 'horizontal')
  handle.setAttribute('aria-label', t('ui.cover.resizeLabel'))
  handle.setAttribute('aria-valuemin', String(COVER_MIN_HEIGHT))
  handle.setAttribute('aria-valuemax', String(COVER_MAX_HEIGHT))
  handle.setAttribute('aria-valuenow', String(display.height))
  handle.dataset.tip = t('ui.cover.resizeLabel')
  const bar = document.createElement('span')
  bar.className = 'blk-cover-resize-bar'
  bar.setAttribute('aria-hidden', 'true')
  handle.appendChild(bar)

  let curH = display.height
  let curY = display.y
  const applyHeightDom = (h: number): void => {
    curH = h
    root.style.height = CSS.px(h).toString()
    handle.setAttribute('aria-valuenow', String(h))
    setOuter(h + COVER_GAP_H)
  }
  const applyYDom = (y: number): void => {
    curY = y
    root.dataset.coverY = String(y)
    if (img) img.style.objectPosition = `50% ${y}%`
  }

  /* ---------------------------------------------------------- 高度手柄 */
  let hDrag: { id: number; startClientY: number; startH: number; moved: boolean } | null = null
  handle.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    handle.focus({ preventScroll: true })
    hDrag = { id: e.pointerId, startClientY: e.clientY, startH: curH, moved: false }
    handle.setPointerCapture?.(e.pointerId)
    root.dataset.coverDragging = 'height'
  })
  handle.addEventListener('pointermove', (e) => {
    if (!hDrag || e.pointerId !== hDrag.id) return
    const dy = e.clientY - hDrag.startClientY
    if (!hDrag.moved && Math.abs(dy) < COVER_DRAG_THRESHOLD) return
    hDrag.moved = true
    applyHeightDom(coverHeightAfterDrag(hDrag.startH, dy))
  })
  const endHeightDrag = (e: PointerEvent, cancelled: boolean): void => {
    if (!hDrag || e.pointerId !== hDrag.id) return
    const d = hDrag
    hDrag = null
    delete root.dataset.coverDragging
    try {
      handle.releasePointerCapture?.(e.pointerId)
    } catch {
      /* 指针捕获可能已随 DOM 换掉释放 */
    }
    if (cancelled) {
      applyHeightDom(d.startH)
      return
    }
    if (d.moved && curH !== d.startH) hooks.commitHeight?.(curH)
  }
  handle.addEventListener('pointerup', (e) => endHeightDrag(e, false))
  handle.addEventListener('pointercancel', (e) => endHeightDrag(e, true))
  handle.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()
    e.stopPropagation()
    const next = coverHeightAfterKey(curH, e.key, e.shiftKey)
    if (next === null || next === curH) return
    applyHeightDom(next)
    hooks.commitHeight?.(next)
  })

  /* ---------------------------------------------------------- 垂直位置 */
  let yDrag: { id: number; startClientY: number; startY: number; moved: boolean } | null = null
  frame.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    frame.focus({ preventScroll: true })
    yDrag = { id: e.pointerId, startClientY: e.clientY, startY: curY, moved: false }
    frame.setPointerCapture?.(e.pointerId)
    root.dataset.coverDragging = 'y'
  })
  frame.addEventListener('pointermove', (e) => {
    if (!yDrag || e.pointerId !== yDrag.id) return
    const dy = e.clientY - yDrag.startClientY
    if (!yDrag.moved && Math.abs(dy) < COVER_DRAG_THRESHOLD) return
    yDrag.moved = true
    const boxH = root.getBoundingClientRect().height || curH || COVER_DEFAULT_HEIGHT
    applyYDom(coverYAfterDrag(yDrag.startY, dy, boxH))
  })
  const endYDrag = (e: PointerEvent, cancelled: boolean): void => {
    if (!yDrag || e.pointerId !== yDrag.id) return
    const d = yDrag
    yDrag = null
    delete root.dataset.coverDragging
    try {
      frame.releasePointerCapture?.(e.pointerId)
    } catch {
      /* 同上 */
    }
    if (cancelled) {
      applyYDom(d.startY)
      return
    }
    if (d.moved && curY !== d.startY) hooks.commitY?.(curY)
  }
  frame.addEventListener('pointerup', (e) => endYDrag(e, false))
  frame.addEventListener('pointercancel', (e) => endYDrag(e, true))
  frame.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()
    e.stopPropagation()
    const next = coverYAfterKey(curY, e.key, e.shiftKey)
    if (next === null || next === curY) return
    applyYDom(next)
    hooks.commitY?.(next)
  })

  root.append(frame, handle)
  return { el: root, outerHeight }
}
