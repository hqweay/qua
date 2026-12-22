/**
 * 镜像宿主首尾边界格（`.mirror-head` / `.mirror-tail`）共享原语：
 * 统一断链槽壳、根行/正文列查询、光标归尾、事件冒泡拦截与精准短路的 MutationObserver，
 * 避免两份边界组件各自维护一套 DOM 监听与焦点辅助代码。
 */
const PASSIVE_STOP_EVENTS = [
  'focus',
  'focusin',
  'focusout',
  'mouseup',
  'click',
  'dblclick',
  'keyup',
  'copy',
  'cut',
] as const

export interface MirrorEdgeDom {
  input: HTMLSpanElement
  slot: HTMLSpanElement
}

/** 创建隔断 `contenteditable="false"` 的边界小格，防止 Chromium 把焦点归给外层 `.embed-mirror` */
export function createMirrorEdgeDom(opts: {
  className: string
  slotClassName: string
  dataAttr: 'mirrorHead' | 'mirrorTail'
}): MirrorEdgeDom {
  const input = document.createElement('span')
  input.className = opts.className
  input.dataset[opts.dataAttr] = '1'
  input.contentEditable = 'true'
  input.spellcheck = false

  const slot = document.createElement('span')
  slot.className = opts.slotClassName
  slot.contentEditable = 'false'
  slot.setAttribute('data-edit-island', '1')
  slot.appendChild(input)
  return { input, slot }
}

export function mirrorEdgeTargetRow(islandRoot: HTMLElement, targetId: string): HTMLElement | null {
  const row = islandRoot.querySelector<HTMLElement>('.blk[data-depth="0"]')
  return row?.dataset.blockId === targetId ? row : null
}

export function mirrorEdgeRowFlow(row: HTMLElement): HTMLElement | null {
  return row.querySelector<HTMLElement>(':scope > .blk-flow')
}

export function placeCaretAtEdgeEnd(el: HTMLElement): void {
  if (document.activeElement !== el) return
  const sel = document.getSelection()
  if (!sel) return
  const range = document.createRange()
  range.selectNodeContents(el)
  range.collapse(false)
  sel.removeAllRanges()
  sel.addRange(range)
}

export function stopMirrorEdgePassiveEvents(el: HTMLElement): void {
  const stop = (e: Event): void => {
    e.stopPropagation()
  }
  for (const type of PASSIVE_STOP_EVENTS) el.addEventListener(type, stop)
}

/** 统一首尾边界槽的挂载、非原子态摘除与重挂后焦点恢复 */
export function ensureMirrorEdgeAttached(opts: {
  islandRoot: HTMLElement
  targetId: string
  input: HTMLElement
  slot: HTMLElement
  position: 'first' | 'last'
  isActive?: () => boolean
  isWanted: () => boolean
  setWanted: (v: boolean) => void
  onFocusLost: () => void
}): boolean {
  const row = mirrorEdgeTargetRow(opts.islandRoot, opts.targetId)
  const flow = row ? mirrorEdgeRowFlow(row) : null
  if (!flow) return false
  if (opts.isActive && !opts.isActive()) {
    if (opts.slot.parentElement) opts.slot.remove()
    if (opts.isWanted() || document.activeElement === opts.input) {
      opts.setWanted(false)
      opts.onFocusLost()
    }
    return false
  }
  const aligned =
    opts.slot.parentElement === flow &&
    (opts.position === 'first' ? flow.firstElementChild === opts.slot : flow.lastElementChild === opts.slot)
  if (!aligned) {
    const hadFocus = opts.isWanted() || document.activeElement === opts.input
    if (opts.position === 'first') flow.insertBefore(opts.slot, flow.firstChild)
    else flow.appendChild(opts.slot)
    if (hadFocus) {
      opts.input.focus({ preventScroll: true })
      placeCaretAtEdgeEnd(opts.input)
    }
  }
  return true
}

/**
 * 监听岛内结构变动并在槽位脱位时调用 `ensureAttached`：
 * 先判槽位是否已在目标 `.blk-flow` 的期望位置且激活态一致，短路跳过无关 DOM 变动。
 */
export function observeMirrorEdgeSlot(opts: {
  islandRoot: HTMLElement
  targetId: string
  slot: HTMLElement
  position: 'first' | 'last'
  isActive?: () => boolean
  ensureAttached: () => void
}): MutationObserver | null {
  if (typeof MutationObserver === 'undefined') return null
  const mo = new MutationObserver((records) => {
    if (records.every((r) => opts.slot.contains(r.target))) return
    const row = mirrorEdgeTargetRow(opts.islandRoot, opts.targetId)
    const flow = row ? mirrorEdgeRowFlow(row) : null
    const active = !opts.isActive || opts.isActive()
    const aligned =
      flow !== null &&
      opts.slot.parentElement === flow &&
      (opts.position === 'first' ? flow.firstElementChild === opts.slot : flow.lastElementChild === opts.slot)
    if (active && aligned) return
    if (!active && !opts.slot.parentElement) return
    opts.ensureAttached()
  })
  mo.observe(opts.islandRoot, { childList: true, subtree: true })
  return mo
}
