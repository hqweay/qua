/**
 * **自动镜像贴合内容的细蓝圆角框（`.mirror-hug-ring`）**：
 * 页根自动镜像与普通自动镜像共用同一份几何计算与宿主单块选中态监听。
 * 单一真相仍在外层 `mirrorSel`（`data-mirror-selected="1"`，非整行块选区），
 * 这里只通过 `MutationObserver` 微任务同步视觉，不设定时器、不存第二份选区；
 * 只反映真实单元素框选，hover/focus/首尾落点不重画框，也不与光标并存。
 */
const HUG_PAD_X = 5
const HUG_PAD_Y = 2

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
  const marker =
    row.querySelector<HTMLElement>(':scope > .left > .marker') ?? leftCol
  const tags = row.querySelector<HTMLElement>(':scope > .blk-flow > .blk-tags')
  const items: DOMRect[] = []
  if (marker) {
    const r = marker.getBoundingClientRect()
    if (r.width > 0 || r.height > 0) items.push(r)
  }
  if (contentEl) {
    for (const r of Array.from(contentEl.getClientRects())) {
      if (r.width > 0 || r.height > 0) items.push(r)
    }
    if (items.length === 0 || (marker && items.length === 1)) {
      const r = contentEl.getBoundingClientRect()
      if (r.width > 0 || r.height > 0) items.push(r)
    }
  }
  if (tags) {
    for (const chip of Array.from(tags.querySelectorAll<HTMLElement>(':scope > .tag-chip'))) {
      const r = chip.getBoundingClientRect()
      if (r.width > 0 || r.height > 0) items.push(r)
    }
  }
  if (items.length === 0) return
  let minL = Infinity
  let minT = Infinity
  let maxR = -Infinity
  let maxB = -Infinity
  for (const r of items) {
    if (r.left < minL) minL = r.left
    if (r.top < minT) minT = r.top
    if (r.right > maxR) maxR = r.right
    if (r.bottom > maxB) maxB = r.bottom
  }
  // 左缘不越过块标槽左缘：折叠箭头占槽左侧 9px，左内距 5px 会让选框左边线穿进显形的箭头
  const leftColRect = leftCol?.getBoundingClientRect()
  const leftFloor = leftColRect && leftColRect.width > 0 ? leftColRect.left : -Infinity
  const leftEdge = Math.max(minL - HUG_PAD_X, leftFloor)
  const left = leftEdge - rowRect.left
  const top = minT - rowRect.top - HUG_PAD_Y
  const width = Math.max(0, maxR + HUG_PAD_X - leftEdge)
  const height = Math.max(0, maxB - minT + HUG_PAD_Y * 2)
  hugRing.style.left = CSS.px(Math.round(left)).toString()
  hugRing.style.top = CSS.px(Math.round(top)).toString()
  hugRing.style.width = CSS.px(Math.round(width)).toString()
  hugRing.style.height = CSS.px(Math.round(height)).toString()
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
