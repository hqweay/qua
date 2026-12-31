/**
 * **自动镜像贴合内容的细蓝圆角框（`.mirror-hug-ring`）**：
 * 页根自动镜像与普通自动镜像共用同一份几何计算与宿主单块选中态监听。
 * 单一真相仍在外层 `mirrorSel`（`data-mirror-selected="1"`，非整行块选区），
 * 这里只通过 `MutationObserver` 微任务同步视觉，不设定时器、不存第二份选区；
 * 只反映真实单元素框选，hover/focus/首尾落点不重画框，也不与光标并存。
 */
// 左内距比右内距略小：折叠箭头占位紧贴父级导轨，再大就会让边框压到导轨线上
const HUG_PAD_LEFT = 3
const HUG_PAD_X = 4
const HUG_PAD_Y = 3
// 选框留在行盒内（不越到相邻行的字/虚线环上），只允许 1px 的盒缘余量
const HUG_ROW_GAP_Y = 1

interface Box {
  left: number
  right: number
  top: number
  bottom: number
}

function cssPx(el: Element, name: string, fallback: number): number {
  const raw = typeof getComputedStyle === 'function' ? getComputedStyle(el).getPropertyValue(name) : ''
  const n = Number.parseFloat(raw)
  return Number.isFinite(n) ? n : fallback
}

/** 窄槽字盒和旁注会越过行盒；保留分数像素，避免舍入后右侧再溢出。 */
export function mirrorHugBounds(row: Pick<Box, 'left' | 'right'>, minL: number, maxR: number): { left: number; width: number } {
  const left = Math.min(row.right, Math.max(row.left, minL - HUG_PAD_LEFT))
  const right = Math.max(left, Math.min(row.right, maxR + HUG_PAD_X))
  return { left: left - row.left, width: right - left }
}

/** 文本的可见字面框：Range 量出各行的字盒（页镜像标题是 block 盒，直接量会拿到整行行高） */
function textRects(el: HTMLElement): Box[] {
  const out: Box[] = []
  const push = (r: DOMRect) => {
    if (r.width > 0 || r.height > 0) out.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })
  }
  if (typeof document.createRange === 'function') {
    const range = document.createRange()
    range.selectNodeContents(el)
    for (const r of Array.from(range.getClientRects())) push(r)
  }
  if (out.length === 0) {
    for (const r of Array.from(el.getClientRects())) push(r)
    if (out.length === 0) push(el.getBoundingClientRect())
  }
  return out
}

export function createMirrorHugRingEl(): HTMLElement {
  const el = document.createElement('span')
  el.className = 'mirror-hug-ring'
  el.setAttribute('aria-hidden', 'true')
  el.contentEditable = 'false'
  return el
}

export function positionMirrorHugRing(hugRing: HTMLElement, row: HTMLElement, contentEl: HTMLElement | null): void {
  const rowRect = row.getBoundingClientRect()
  if (rowRect.width <= 0 || rowRect.height <= 0) return
  const leftCol = row.querySelector<HTMLElement>(':scope > .left')
  const leftColRect = leftCol?.getBoundingClientRect()
  const tags = row.querySelector<HTMLElement>(':scope > .blk-flow > .blk-tags')
  const visual: Box[] = []
  let minL = Infinity
  let maxR = -Infinity

  const addVisual = (r: Box): void => {
    visual.push(r)
    if (r.left < minL) minL = r.left
    if (r.right > maxR) maxR = r.right
  }

  // 虚线圈的可见外盒：与 CSS `.left::after` 同一个 token 口径，不是 marker 的整行行盒
  if (leftCol && leftColRect && leftColRect.width > 0 && leftColRect.height > 0) {
    const slot = cssPx(leftCol, '--ui-marker-slot', 20)
    const halo = cssPx(leftCol, '--ui-marker-halo-size', 18)
    const size = halo + cssPx(leftCol, '--ui-gap-1', 2)
    const cx = leftColRect.left + slot / 2
    const cy = leftColRect.top + leftColRect.height / 2
    addVisual({ left: cx - size / 2, right: cx + size / 2, top: cy - size / 2, bottom: cy + size / 2 })
  }

  // 折叠箭头只在有子块时生成；它最左，选框要把它包进去并与它留缝
  const fold = row.querySelector<HTMLElement>(':scope > .left > .fold')
  const foldRect = fold?.getBoundingClientRect()
  if (foldRect && (foldRect.width > 0 || foldRect.height > 0)) {
    minL = Math.min(minL, foldRect.left)
    maxR = Math.max(maxR, foldRect.right)
  }

  if (contentEl) for (const r of textRects(contentEl)) addVisual(r)
  if (tags) {
    for (const chip of Array.from(tags.querySelectorAll<HTMLElement>(':scope > .tag-chip'))) {
      const r = chip.getBoundingClientRect()
      if (r.width > 0 || r.height > 0) addVisual({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })
    }
  }

  // 页镜像两侧的光标格（head/tail）：空时零推进但仍是可落点，横向必须包住它并留缝
  for (const cell of Array.from(
    row.querySelectorAll<HTMLElement>(':scope > .blk-flow > .mirror-head-slot > .mirror-head, :scope > .blk-flow > .mirror-head, :scope > .blk-flow > .mirror-tail-slot > .mirror-tail, :scope > .blk-flow > .mirror-tail'),
  )) {
    const r = cell.getBoundingClientRect()
    if (r.width > 0 || r.height > 0) {
      minL = Math.min(minL, r.left)
      maxR = Math.max(maxR, r.right)
      if ((cell.textContent ?? '') !== '') for (const t of textRects(cell)) addVisual(t)
    }
  }

  if (visual.length === 0 || !Number.isFinite(minL) || !Number.isFinite(maxR)) return
  let minT = Infinity
  let maxB = -Infinity
  for (const r of visual) {
    if (r.top < minT) minT = r.top
    if (r.bottom > maxB) maxB = r.bottom
  }

  // 垂直：按可见内容居中，并夹在行盒内（上下各留 2px），不碰相邻行
  const maxHeight = Math.max(0, rowRect.height - HUG_ROW_GAP_Y * 2)
  const height = Math.min(maxB - minT + HUG_PAD_Y * 2, maxHeight)
  const centerY = (minT + maxB) / 2
  const minTop = rowRect.top + HUG_ROW_GAP_Y
  const maxTop = rowRect.bottom - HUG_ROW_GAP_Y - height
  const top = maxTop >= minTop ? Math.min(Math.max(centerY - height / 2, minTop), maxTop) : minTop

  const { left, width } = mirrorHugBounds(rowRect, minL, maxR)
  const topPx = Math.round(top - rowRect.top)
  const heightPx = Math.max(0, Math.round(height))
  hugRing.style.left = CSS.px(left).toString()
  hugRing.style.top = CSS.px(topPx).toString()
  hugRing.style.width = CSS.px(width).toString()
  hugRing.style.height = CSS.px(heightPx).toString()
}

export interface MirrorHostSelectionObserver {
  isSelected: () => boolean
  sync: () => void
  dispose: () => void
}

export function observeMirrorHostSelection(
  islandRoot: HTMLElement,
  onChange: () => void,
): MirrorHostSelectionObserver {
  const findHost = (): HTMLElement | null =>
    islandRoot.closest<HTMLElement>('.blk[data-mirror="auto"]')
  const observer =
    typeof MutationObserver !== 'undefined' && typeof document !== 'undefined'
      ? new MutationObserver((records) => {
          const host = findHost()
          if (!host) return
          if (records.some((r) => r.target === host)) onChange()
        })
      : null
  observer?.observe(document.body, {
    attributes: true,
    attributeFilter: ['data-mirror-selected'],
    subtree: true,
  })
  return {
    isSelected: () => Boolean(findHost()?.dataset.mirrorSelected === '1'),
    sync: () => {
      if (findHost()) onChange()
    },
    dispose: () => {
      observer?.disconnect()
    },
  }
}

export interface MirrorHugRingHandle {
  setTailFocused: (focused: boolean) => void
  refreshVisual: () => void
  dispose: () => void
}

/** 非页根自动镜像的贴合蓝框：响应宿主单块选中与尾格聚焦，不改动源正文交互 */
export function mountMirrorHugRing(deps: { targetId: string; islandRoot: HTMLElement }): MirrorHugRingHandle {
  const hugRing = createMirrorHugRingEl()
  let boundRow: HTMLElement | null = null
  let resizeObserver: ResizeObserver | null = null
  let disposed = false

  const targetRow = (): HTMLElement | null => {
    const row = deps.islandRoot.querySelector<HTMLElement>('.blk[data-depth="0"]')
    return row?.dataset.blockId === deps.targetId ? row : null
  }
  const rowTx = (row: HTMLElement): HTMLElement | null =>
    row.querySelector<HTMLElement>(':scope > .blk-flow > .tx')

  const syncVisualState = (): void => {
    if (disposed) return
    const row = targetRow()
    if (!row) return
    const atomic = row.dataset.hasChildren !== '1' || row.dataset.collapsed === '1'
    const innerFocused = deps.islandRoot.contains(document.activeElement)
    const selected = atomic && !innerFocused && hostSelection.isSelected()
    row.dataset.mirrorState = selected ? 'selected' : 'idle'
    if (selected) positionMirrorHugRing(hugRing, row, rowTx(row))
  }

  const hostSelection = observeMirrorHostSelection(deps.islandRoot, syncVisualState)
  const onFocusChange = (): void => syncVisualState()
  deps.islandRoot.addEventListener('focusin', onFocusChange)
  deps.islandRoot.addEventListener('focusout', onFocusChange)

  const bindRow = (row: HTMLElement | null): void => {
    if (boundRow === row) return
    boundRow = row
    resizeObserver?.disconnect()
    if (!row || typeof ResizeObserver === 'undefined') return
    if (!resizeObserver) resizeObserver = new ResizeObserver(() => syncVisualState())
    resizeObserver.observe(row)
  }

  const ensureAttached = (): void => {
    if (disposed) return
    const row = targetRow()
    if (!row) {
      bindRow(null)
      hugRing.remove()
      return
    }
    bindRow(row)
    if (hugRing.parentElement !== row) row.appendChild(hugRing)
    hostSelection.sync()
    syncVisualState()
  }

  const mo =
    typeof MutationObserver !== 'undefined'
      ? new MutationObserver((records) => {
          if (records.every((r) => hugRing.contains(r.target))) return
          ensureAttached()
        })
      : null
  mo?.observe(deps.islandRoot, { childList: true, subtree: true })
  ensureAttached()

  return {
    setTailFocused: (_focused) => {
      syncVisualState()
    },
    refreshVisual: () => syncVisualState(),
    dispose: () => {
      disposed = true
      deps.islandRoot.removeEventListener('focusin', onFocusChange)
      deps.islandRoot.removeEventListener('focusout', onFocusChange)
      hostSelection.dispose()
      mo?.disconnect()
      resizeObserver?.disconnect()
      boundRow = null
      hugRing.remove()
    },
  }
}
