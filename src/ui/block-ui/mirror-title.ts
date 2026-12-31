/**
 * **自动镜像页根行的原位标题编辑器**：
 *   - 把页根行的主别名叶子直接画在 `.blk-flow` 里（普通正文同号同字重），与带 `#` 的
 *     紧凑标签芯片同一行流动；
 *   - 标题内编辑只通过 `renameTarget` 走安全主别名改名（保留层级前缀、唯一性校验、
 *     撤销、IME），绝不碰源块描述或宿主正文；
 *   - 框选（宿主单元素选中）时用 `.mirror-hug-ring` 贴合「块标＋标题＋标签」画细蓝圆角框；
 *     悬停/失焦/尾格首格落点不再画框（不能靠 hover/focus 重现）；
 *   - 标题原位编辑时切为整行浅色边界，并在光标上方短暂浮出黄色笔形胶囊提示
 *     「正在同步编辑 N 处」（真实计数；未知时仅提示「正在同步编辑原页」）。
 */
import {
  detectTrigger,
  isAutoMirrorAliasRoot,
  mirrorSyncEditCount,
  mirrorTailPasteText,
  mirrorTitleLeaf,
  tagIdsOf,
  type Block,
  type TriggerHit,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { isUndoKey } from '../../core/infra/dispatch.ts'
import { resolveKey } from '../../core/infra/bindings.ts'
import { createIcon } from '../../view/icons.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'
import {
  createMirrorHugRingEl,
  observeMirrorHostSelection,
  positionMirrorHugRing,
} from './mirror-hug-ring.ts'

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

export interface MirrorTitleDeps {
  hostId: string
  targetId: string
  islandRoot: HTMLElement
  getEditor: () => BlockEditor | null
  getTarget: () => Block | undefined
  /** 安全改名（走 `deferAliasGate` / `aliasState` / `writeRename` / 单笔撤销）；返回是否已接纳/提交 */
  renameTarget: (hostId: string, targetId: string, nextLeaf: string) => boolean
  /** 标题末尾按 →（无标签或越过最后一枚标签）进入宿主尾部落点 */
  onEnterTail: () => void
  /** Esc 取消 / Enter 提交标题编辑后交回外层同一宿主的蓝框元素选中（展开态返回 false） */
  onExitToHost?: () => boolean
  /** 标签导航激活或派发打开键时把岛编辑器设为活动编辑器 */
  onActivateEditor?: () => void
  /** 点入标题时收掉开着的一次性菜单 */
  dismissMenus?: () => void
  /** 打开/刷新共享的 `#` 触发选择器（别名只选标签写源，不弹 `@`/富文本） */
  openTrigger?: (req: {
    ch: '#'
    anchor: DOMRect
    query: string
    instanceOnly: boolean
    restore: () => void
  }) => void
  /** 清掉标题打开的触发选择器 */
  closeTrigger?: () => void
}

export interface MirrorTitleHandle {
  focusStart: (keepTagNav?: boolean) => boolean
  focusEnd: (keepTagNav?: boolean) => boolean
  hasTitle: () => boolean
  isEditing: () => boolean
  captureOffset: () => number | null
  restoreFocus: (offset: number, opts?: { keepTagNav?: boolean }) => boolean
  refreshVisual: () => void
  setTailFocused: (focused: boolean) => void
  dispose: () => void
}

const BADGE_VISIBLE_MS = 2200
// 与 blocks.css 中 [data-mirror-state='editing']::before 的 top/bottom 边框位置同源
const EDIT_BORDER_TOP = 0
const EDIT_BORDER_OVERLAP = 1

export function mountMirrorTitle(deps: MirrorTitleDeps): MirrorTitleHandle {
  const title = document.createElement('span')
  title.className = 'mirror-title'
  title.dataset.mirrorTitle = '1'
  title.spellcheck = false
  title.setAttribute('role', 'textbox')
  title.setAttribute('aria-label', t('ui.mirror.titleLabel'))

  // 必须隔一层 contenteditable="false" 断链：嵌套在 .embed-mirror (contenteditable="true")
  // 里时 Chromium 会把光标归给外层宿主，导致 focus 不触发且 Enter 误拆源块。
  const titleSlot = document.createElement('span')
  titleSlot.className = 'mirror-title-slot'
  titleSlot.contentEditable = 'false'
  titleSlot.setAttribute('data-edit-island', '1')
  titleSlot.appendChild(title)

  const hugRing = createMirrorHugRingEl()

  const badge = document.createElement('span')
  badge.className = 'mirror-sync-badge'
  badge.setAttribute('role', 'status')
  badge.setAttribute('aria-live', 'polite')
  badge.contentEditable = 'false'
  const badgeText = document.createElement('span')
  badgeText.className = 'mirror-sync-badge-text ui-ellipsis'
  badge.append(createIcon('pencil', 'sm'), badgeText)

  let composing = false
  let titleFocused = false
  let titleWanted = false
  let cancelling = false
  let badgeTimer: number | null = null
  let badgeRaf: number | null = null
  let lastBadgePos: string | null = null
  let lastSyncedLeaf = ''
  /** 标题里正在敲的触发串（临时；绝不写进别名） */
  let titleTrigger: {
    ch: '#'
    from: number
    to: number
    query: string
    instanceOnly: boolean
  } | null = null
  let lastCaretOffset: number | null = null
  /** 行重画/重新挂载期间：标题被 DOM 摘下来不算用户失焦，不提交也不清焦点意图 */
  let reattaching = false
  let boundRow: HTMLElement | null = null
  let resizeObserver: ResizeObserver | null = null
  let disposed = false

  const targetRow = (): HTMLElement | null => {
    const row = deps.islandRoot.querySelector<HTMLElement>('.blk[data-depth="0"][data-mirror-page-root="1"]')
    return row?.dataset.blockId === deps.targetId ? row : null
  }
  const rowFlow = (row: HTMLElement): HTMLElement | null =>
    row.querySelector<HTMLElement>(':scope > .blk-flow')
  const rowTags = (row: HTMLElement): HTMLElement | null =>
    row.querySelector<HTMLElement>(':scope > .blk-flow > .blk-tags')
  const rowTail = (row: HTMLElement): HTMLElement | null =>
    row.querySelector<HTMLElement>(':scope > .blk-flow > .mirror-tail-slot, :scope > .blk-flow > .mirror-tail')

  const leafText = (): string => {
    const target = deps.getTarget()
    return target ? mirrorTitleLeaf(target) : ''
  }

  const syncTitleText = (force = false): void => {
    if (disposed || composing) return
    const next = leafText()
    const cur = title.textContent ?? ''
    const isEditing = titleFocused || document.activeElement === title
    // 外部撤销/改名在标题无未提交本地改动时仍要同步刷新；正在输入新字时不打断
    if (!force && isEditing && cur !== lastSyncedLeaf) return
    if (cur !== next) title.textContent = next
    lastSyncedLeaf = next
  }

  const putCaretAtEdge = (end: boolean): void => {
    if (document.activeElement !== title) return
    const sel = document.getSelection()
    if (!sel) return
    const range = document.createRange()
    range.selectNodeContents(title)
    range.collapse(!end)
    sel.removeAllRanges()
    sel.addRange(range)
  }
  const putCaretAtEnd = (): void => putCaretAtEdge(true)

  const caretOffset = (): number | null => {
    const sel = document.getSelection()
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null
    const r = sel.getRangeAt(0)
    if (!title.contains(r.startContainer)) return null
    const pre = document.createRange()
    pre.selectNodeContents(title)
    pre.setEnd(r.startContainer, r.startOffset)
    return pre.toString().length
  }

  const setCaretOffset = (offset: number): void => {
    const sel = document.getSelection()
    if (!sel) return
    const range = document.createRange()
    const node = title.firstChild
    if (node && node.nodeType === Node.TEXT_NODE) {
      const len = (node as Text).length
      range.setStart(node, Math.max(0, Math.min(offset, len)))
      range.collapse(true)
    } else {
      range.selectNodeContents(title)
      range.collapse(offset <= 0)
    }
    sel.removeAllRanges()
    sel.addRange(range)
  }

  const selectTitleAll = (): void => {
    const sel = document.getSelection()
    if (!sel) return
    const range = document.createRange()
    range.selectNodeContents(title)
    sel.removeAllRanges()
    sel.addRange(range)
  }

  const anchorRect = (): DOMRect => {
    const sel = document.getSelection()
    if (sel && sel.rangeCount > 0 && title.contains(sel.getRangeAt(0).startContainer)) {
      const r = sel.getRangeAt(0).getBoundingClientRect()
      if (r.width > 0 || r.height > 0 || r.top > 0 || r.left > 0) return r
    }
    const r = title.getBoundingClientRect()
    if (r.width > 0 || r.height > 0) return r
    return targetRow()?.getBoundingClientRect() ?? new DOMRect(0, 0, 0, 0)
  }

  const detectTitleTrigger = (): (Omit<TriggerHit, 'ch'> & { ch: '#'; caret: number }) | null => {
    if (composing) return null
    const sel = document.getSelection()
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null
    const r = sel.getRangeAt(0)
    if (!title.contains(r.startContainer)) return null
    const pre = document.createRange()
    pre.selectNodeContents(title)
    pre.setEnd(r.startContainer, r.startOffset)
    const before = pre.toString()
    const hit = detectTrigger(before, { composing })
    // 别名模式只认 `#`；`@`/`/` 不弹浮层（`##` 在调用侧按字面量处理）
    if (!hit || hit.ch !== '#') return null
    return { ...hit, ch: '#', caret: before.length }
  }

  const stripActiveTrigger = (): { text: string; caret: number } | null => {
    const st = titleTrigger
    titleTrigger = null
    if (!st) return null
    const full = title.textContent ?? ''
    const selCaret = caretOffset()
    const end = selCaret !== null && selCaret >= st.from ? Math.max(st.to, selCaret) : st.to
    const text = full.slice(0, st.from) + full.slice(end)
    const caret = Math.min(st.from, text.length)
    if (full !== text) title.textContent = text
    return { text, caret }
  }

  const restoreTitleTrigger = (): void => {
    const res = stripActiveTrigger()
    if (!res) return
    if (titleWanted || titleFocused) {
      title.focus({ preventScroll: true })
      setCaretOffset(res.caret)
    }
    syncVisualState()
  }

  /** 触发语法自然结束（标点/`@` 字面量/光标移走）：只摘触发串，保留后面的合法字符与光标 */
  const endTriggerKeepingTail = (): void => {
    const st = titleTrigger
    titleTrigger = null
    if (!st) {
      deps.closeTrigger?.()
      return
    }
    const full = title.textContent ?? ''
    const caret = caretOffset()
    const start = Math.min(st.from, full.length)
    const end = Math.min(st.to, full.length)
    const text = full.slice(0, start) + full.slice(end)
    const nextCaret = caret === null ? start : caret >= end ? caret - (end - start) : Math.min(caret, text.length)
    deps.closeTrigger?.()
    if (full !== text) title.textContent = text
    if (titleWanted || titleFocused) {
      title.focus({ preventScroll: true })
      setCaretOffset(Math.max(0, Math.min(nextCaret, text.length)))
    }
    syncVisualState()
  }

  const syncTitleTrigger = (): void => {
    const open = deps.openTrigger
    if (disposed || !open) return
    if (composing) return
    if (!titleFocused && document.activeElement !== title) {
      if (titleTrigger) endTriggerKeepingTail()
      return
    }
    const hit = detectTitleTrigger()
    if (!hit) {
      if (titleTrigger) endTriggerKeepingTail()
      return
    }
    // `##` 在别名里是普通字面量：关掉旧触发面，保留已敲的 `##`
    if (hit.instanceOnly === true) {
      if (titleTrigger) {
        titleTrigger = null
        deps.closeTrigger?.()
      }
      return
    }
    const st0 = titleTrigger
    const hitTo = hit.caret
    if (st0 && (st0.ch !== hit.ch || st0.from !== hit.from)) {
      const oldBeforeNew = st0.to <= hit.from
      const newBeforeOld = hitTo <= st0.from
      if (oldBeforeNew || newBeforeOld) {
        const full = title.textContent ?? ''
        const start = Math.min(st0.from, st0.to)
        const end = Math.max(st0.from, st0.to)
        const cutEnd = Math.min(end, full.length)
        const cutStart = Math.min(start, cutEnd)
        const removed = cutEnd - cutStart
        const nextFull = full.slice(0, cutStart) + full.slice(cutEnd)
        const nextCaret = hit.caret >= cutEnd ? hit.caret - removed : hit.caret
        titleTrigger = null
        deps.closeTrigger?.()
        if ((title.textContent ?? '') !== nextFull) title.textContent = nextFull
        if (titleWanted || titleFocused) {
          title.focus({ preventScroll: true })
          setCaretOffset(Math.max(0, Math.min(nextCaret, nextFull.length)))
        }
        return syncTitleTrigger()
      }
    }
    if (st0 && st0.ch === hit.ch && st0.from === hit.from) {
      st0.to = hitTo
      st0.query = hit.query
      st0.instanceOnly = false
    } else {
      titleTrigger = {
        ch: hit.ch,
        from: hit.from,
        to: hitTo,
        query: hit.query,
        instanceOnly: false,
      }
    }
    open({
      ch: hit.ch,
      anchor: anchorRect(),
      query: hit.query,
      instanceOnly: false,
      restore: restoreTitleTrigger,
    })
  }

  const isCaretAtEnd = (): boolean => {
    const sel = document.getSelection()
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false
    const r = sel.getRangeAt(0)
    if (!title.contains(r.startContainer)) return false
    const probe = document.createRange()
    probe.selectNodeContents(title)
    probe.setStart(r.endContainer, r.endOffset)
    return probe.toString() === ''
  }

  const clearBadgeTimer = (): void => {
    if (badgeTimer !== null) {
      window.clearTimeout(badgeTimer)
      badgeTimer = null
    }
    if (badgeRaf !== null) {
      window.cancelAnimationFrame(badgeRaf)
      badgeRaf = null
    }
  }

  const hideBadge = (): void => {
    clearBadgeTimer()
    lastBadgePos = null
    delete badge.dataset.visible
  }

  const clipBounds = (el: HTMLElement): { top: number; bottom: number; left: number; right: number } => {
    let top = 0
    let bottom = window.innerHeight
    let left = 0
    let right = window.innerWidth
    const topbar = document.getElementById('topbar')
    if (topbar) {
      const tr = topbar.getBoundingClientRect()
      if (tr.height > 0) top = Math.max(top, tr.bottom)
    }
    let p = el.parentElement
    while (p && p !== document.body) {
      const st = getComputedStyle(p)
      if (/(auto|scroll|hidden|clip)/.test(st.overflowY)) {
        const r = p.getBoundingClientRect()
        top = Math.max(top, r.top)
        bottom = Math.min(bottom, r.bottom)
      }
      if (/(auto|scroll|hidden|clip)/.test(st.overflowX)) {
        const r = p.getBoundingClientRect()
        left = Math.max(left, r.left)
        right = Math.min(right, r.right)
      }
      p = p.parentElement
    }
    return { top, bottom, left, right }
  }

  const updateBadgePosition = (row: HTMLElement): void => {
    if (getComputedStyle(badge).position === 'static') return
    const rowRect = row.getBoundingClientRect()
    if (rowRect.width <= 0 || rowRect.height <= 0) return
    let anchorRect = title.getBoundingClientRect()
    const sel = document.getSelection()
    if (sel && sel.rangeCount > 0 && title.contains(sel.getRangeAt(0).startContainer)) {
      const r = sel.getRangeAt(0).getBoundingClientRect()
      if (r.height > 0 || r.top > 0 || r.left > 0) anchorRect = r
    }
    const badgeW = badge.offsetWidth || 108
    const badgeH = badge.offsetHeight || 16
    const clip = clipBounds(row)
    const minLeft = Math.max(0, clip.left - rowRect.left)
    const maxLeft = Math.max(minLeft, Math.min(rowRect.width, clip.right - rowRect.left) - badgeW)
    const rawLeft = anchorRect.left - rowRect.left - 4
    const left = Math.round(Math.max(minLeft, Math.min(rawLeft, maxLeft)))
    // 贴合编辑上边框以减少遮住上一行文字；若会被顶栏/滚动容器裁切则翻到下边框
    const aboveTop = EDIT_BORDER_TOP + EDIT_BORDER_OVERLAP - badgeH
    const belowTop = rowRect.height - EDIT_BORDER_OVERLAP
    const topClipped = rowRect.top + aboveTop < clip.top
    const bottomFits = rowRect.top + belowTop + badgeH <= clip.bottom
    const top = Math.round(topClipped && bottomFits ? belowTop : aboveTop)
    const key = `${left},${top}`
    if (key === lastBadgePos) return
    lastBadgePos = key
    badge.style.transform = `translate3d(${CSS.px(left).toString()}, ${CSS.px(top).toString()}, 0)`
  }

  const syncBadgePos = (): void => {
    if (!titleFocused || badge.dataset.visible !== '1') return
    const row = targetRow()
    if (row) updateBadgePosition(row)
  }

  const scheduleBadgePos = (): void => {
    if (badgeRaf !== null) window.cancelAnimationFrame(badgeRaf)
    badgeRaf = window.requestAnimationFrame(() => {
      badgeRaf = null
      syncBadgePos()
    })
  }

  const showBadgeBriefly = (): void => {
    const row = targetRow()
    const ed = deps.getEditor()
    if (!row || !ed || !titleFocused || ed.tagNav.active) {
      hideBadge()
      return
    }
    const count = mirrorSyncEditCount({
      known: ed.badgeSourcesKnown(deps.targetId),
      edges: ed.badgeSourcesOf(deps.targetId),
      hostId: deps.hostId,
      targetId: deps.targetId,
    })
    badgeText.textContent =
      count !== null
        ? t('ui.mirror.editingPlaces', { count })
        : t('ui.mirror.editingSource')
    badge.dataset.visible = '1'
    updateBadgePosition(row)
    clearBadgeTimer()
    badgeTimer = window.setTimeout(() => {
      badgeTimer = null
      delete badge.dataset.visible
    }, BADGE_VISIBLE_MS)
  }

  const syncVisualState = (): void => {
    const row = targetRow()
    if (!row) return
    const ed = deps.getEditor()
    const readOnly = ed?.readOnly === true
    if (title.contentEditable !== String(!readOnly)) {
      title.contentEditable = String(!readOnly)
      title.setAttribute('aria-readonly', String(readOnly))
    }
    const tagNavHere = ed?.tagNav.current()?.blockId === deps.targetId
    const hostSelected = hostSelection.isSelected()
    const atomic = row.dataset.hasChildren !== '1' || row.dataset.collapsed === '1'
    const innerFocused = deps.islandRoot.contains(document.activeElement) && !titleFocused
    const state = titleFocused ? 'editing' : hostSelected && atomic && !innerFocused ? 'selected' : 'idle'
    row.dataset.mirrorState = state
    if (state === 'selected') positionMirrorHugRing(hugRing, row, title)
    if (state !== 'editing' || tagNavHere) hideBadge()
  }

  const hostSelection = observeMirrorHostSelection(deps.islandRoot, syncVisualState)
  const onFocusChange = (): void => syncVisualState()
  deps.islandRoot.addEventListener('focusin', onFocusChange)
  deps.islandRoot.addEventListener('focusout', onFocusChange)

  const bindRow = (row: HTMLElement | null): void => {
    if (boundRow === row) return
    boundRow = row
    resizeObserver?.disconnect()
    if (!row) return
    if (typeof ResizeObserver !== 'undefined') {
      if (!resizeObserver) {
        resizeObserver = new ResizeObserver(() => {
          syncVisualState()
          if (badge.dataset.visible === '1' && boundRow) updateBadgePosition(boundRow)
        })
      }
      resizeObserver.observe(row)
    }
  }

  const ensureAttached = (): boolean => {
    if (disposed) return false
    const target = deps.getTarget()
    if (!isAutoMirrorAliasRoot(target)) {
      bindRow(null)
      titleSlot.remove()
      hugRing.remove()
      badge.remove()
      return false
    }
    const row = targetRow()
    const flow = row ? rowFlow(row) : null
    if (!row || !flow) {
      bindRow(null)
      titleSlot.remove()
      hugRing.remove()
      badge.remove()
      return false
    }
    bindRow(row)
    const before = rowTags(row) ?? rowTail(row)
    const hadFocus = titleWanted || document.activeElement === title
    if (titleSlot.parentElement !== flow || (before && titleSlot.nextSibling !== before)) {
      reattaching = true
      try {
        if (before) flow.insertBefore(titleSlot, before)
        else flow.appendChild(titleSlot)
      } finally {
        reattaching = false
      }
    }
    if (hugRing.parentElement !== row) row.appendChild(hugRing)
    if (badge.parentElement !== row) row.appendChild(badge)
    hostSelection.sync()
    syncTitleText()
    if (hadFocus && document.activeElement !== title) {
      title.focus({ preventScroll: true })
      if (lastCaretOffset !== null) setCaretOffset(lastCaretOffset)
      else putCaretAtEnd()
    }
    syncVisualState()
    return true
  }

  const commitRename = (): void => {
    if (composing || cancelling) return
    if (titleTrigger) {
      stripActiveTrigger()
      deps.closeTrigger?.()
    }
    const nextLeaf = (title.textContent ?? '').replace(/\r?\n/g, ' ').trim()
    if (!deps.getEditor()?.readOnly) deps.renameTarget(deps.hostId, deps.targetId, nextLeaf)
    syncTitleText(true)
  }

  const focusAt = (edge: 'start' | 'end', keepTagNav = false): boolean => {
    if (deps.getEditor()?.readOnly || !ensureAttached()) return false
    if (!keepTagNav) deps.getEditor()?.tagNav.clear()
    else deps.onActivateEditor?.()
    titleWanted = true
    titleFocused = true
    title.focus({ preventScroll: true })
    deps.onActivateEditor?.()
    if (!keepTagNav) putCaretAtEdge(edge === 'end')
    syncVisualState()
    return true
  }
  const focusStart = (keepTagNav = false): boolean => focusAt('start', keepTagNav)
  const focusEnd = (keepTagNav = false): boolean => focusAt('end', keepTagNav)
  const isEditing = (): boolean => titleFocused || document.activeElement === title
  const captureOffset = (): number | null => {
    if (!isEditing()) return null
    const off = caretOffset()
    if (off !== null) {
      lastCaretOffset = off
      return off
    }
    return lastCaretOffset ?? 0
  }
  const restoreFocus = (offset: number, opts: { keepTagNav?: boolean } = {}): boolean => {
    if (deps.getEditor()?.readOnly || !ensureAttached()) return false
    if (opts.keepTagNav !== true) deps.getEditor()?.tagNav.clear()
    cancelling = false
    titleWanted = true
    titleFocused = true
    deps.onActivateEditor?.()
    title.focus({ preventScroll: true })
    const max = (title.textContent ?? '').length
    const at = Math.max(0, Math.min(offset, max))
    setCaretOffset(at)
    lastCaretOffset = at
    syncVisualState()
    return document.activeElement === title
  }

  const stop = (e: Event): void => {
    e.stopPropagation()
  }

  for (const type of ['focus', 'focusin', 'focusout', 'dblclick', 'copy', 'cut'] as const) {
    title.addEventListener(type, stop)
  }
  for (const type of ['mouseup', 'click', 'keyup'] as const) {
    title.addEventListener(type, (e) => {
      e.stopPropagation()
      syncBadgePos()
      if (titleTrigger && titleFocused) syncTitleTrigger()
    })
  }
  const onSelectionChange = (): void => {
    syncBadgePos()
    if (titleFocused) {
      const off = caretOffset()
      if (off !== null) lastCaretOffset = off
      if (titleTrigger && !composing) syncTitleTrigger()
    }
  }
  document.addEventListener('selectionchange', onSelectionChange)

  title.addEventListener('mousedown', (e) => {
    if (deps.getEditor()?.readOnly) return
    e.stopPropagation()
    deps.getEditor()?.tagNav.clear()
    deps.dismissMenus?.()
    titleWanted = true
  })

  title.addEventListener('focus', () => {
    titleFocused = true
    titleWanted = true
    syncVisualState()
    if (!deps.getEditor()?.tagNav.active) {
      showBadgeBriefly()
      // 点击聚焦时 focus 早于浏览器落定光标 Range，下一帧按真实插入点校准
      scheduleBadgePos()
    }
  })

  title.addEventListener('blur', () => {
    if (!title.isConnected || reattaching) return
    if (titleTrigger) {
      stripActiveTrigger()
      deps.closeTrigger?.()
    }
    const wasFocused = titleFocused
    titleFocused = false
    titleWanted = false
    hideBadge()
    if (wasFocused && !cancelling && !composing) {
      deps.getEditor()?.tagNav.rememberAndClear()
      commitRename()
    } else if (wasFocused) {
      deps.getEditor()?.tagNav.clear()
    }
    cancelling = false
    syncVisualState()
  })

  title.addEventListener('keydown', (e) => {
    if (!e.isComposing && !composing) {
      const ed0 = deps.getEditor()
      // 标签选中态的打开键放行冒泡至 dispatch.ts，复用同一套三表绑定与按 id 导航
      if (ed0 && ed0.tagNav.current()?.blockId === deps.targetId && ed0.tagNav.isOpenKey(e)) {
        deps.onActivateEditor?.()
        return
      }
      // dispatch.ts 在 capture 拦了原生撤销、依赖 bubble 派发；无未提交本地编辑时放行
      if (!ed0?.tagNav.active && isUndoKey(e, IS_MAC) && (title.textContent ?? '') === lastSyncedLeaf) {
        return
      }
      // 折叠快捷键与删除块命令走既有绑定表（含自定义键），放行给 dispatch 当普通块命令处理
      const cmd0 = ed0 && !ed0.tagNav.active ? resolveKey(e, ed0.ctxKeys(), IS_MAC).hit?.command : undefined
      if (cmd0 === 'core.editor/toggle-collapse' || cmd0 === 'core.block/delete') return
    }
    e.stopPropagation()
    if (e.isComposing || composing) return
    // 别名不接富文本格式快捷键（保持纯文本；Ctrl/Cmd+B/I/U/E/` 不落标记）
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = e.key.toLowerCase()
      if (['b', 'i', 'u', 'e', '`'].includes(k)) {
        e.preventDefault()
        return
      }
      if (k === 'a' && !e.shiftKey) {
        e.preventDefault()
        selectTitleAll()
        return
      }
    }
    const ed = deps.getEditor()
    if (ed && ed.tagNav.current()?.blockId === deps.targetId) {
      const handled = ed.tagNav.handleExternalKey(e, {
        onExitLeft: () => {
          titleWanted = true
          titleFocused = true
          title.focus({ preventScroll: true })
          putCaretAtEnd()
          syncVisualState()
        },
        onExitRight: () => {
          titleFocused = false
          titleWanted = false
          hideBadge()
          deps.onEnterTail()
          syncVisualState()
        },
        onAfterRemove: (hasMore) => {
          titleWanted = true
          titleFocused = true
          if (ensureAttached()) {
            title.focus({ preventScroll: true })
            if (!hasMore) putCaretAtEnd()
          }
          syncVisualState()
        },
      })
      if (handled) {
        e.preventDefault()
        syncVisualState()
        return
      }
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      if (titleTrigger) {
        deps.closeTrigger?.()
        if (titleTrigger) restoreTitleTrigger()
        return
      }
      cancelling = true
      titleWanted = false
      titleFocused = false
      hideBadge()
      syncTitleText(true)
      title.blur()
      cancelling = false
      deps.onExitToHost?.()
      syncVisualState()
      return
    }
    if (e.key === 'Enter') {
      if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return
      e.preventDefault()
      if (titleTrigger) {
        deps.closeTrigger?.()
        if (titleTrigger) restoreTitleTrigger()
        return
      }
      titleWanted = false
      titleFocused = false
      hideBadge()
      commitRename()
      title.blur()
      deps.onExitToHost?.()
      syncVisualState()
      return
    }
    if (e.key === 'ArrowRight' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (!titleTrigger && isCaretAtEnd()) {
        e.preventDefault()
        if (ed && ed.tagNav.enterEdge(deps.targetId, 'first')) {
          deps.onActivateEditor?.()
          hideBadge()
          syncVisualState()
        } else {
          titleFocused = false
          titleWanted = false
          hideBadge()
          deps.onEnterTail()
          syncVisualState()
        }
      }
    }
  })

  title.addEventListener('beforeinput', (e) => {
    e.stopPropagation()
    const ev = e as InputEvent
    if (ev.inputType === 'insertParagraph' || ev.inputType === 'insertLineBreak') {
      e.preventDefault()
      return
    }
    if (ev.inputType.startsWith('format')) e.preventDefault()
  })

  title.addEventListener('compositionstart', (e) => {
    e.stopPropagation()
    composing = true
    showBadgeBriefly()
  })

  title.addEventListener('compositionupdate', (e) => {
    e.stopPropagation()
    const row = targetRow()
    if (row && badge.dataset.visible === '1') updateBadgePosition(row)
  })

  title.addEventListener('compositionend', (e) => {
    e.stopPropagation()
    composing = false
    showBadgeBriefly()
    syncVisualState()
    syncTitleTrigger()
  })

  title.addEventListener('input', (e) => {
    e.stopPropagation()
    if (composing) return
    showBadgeBriefly()
    syncVisualState()
    syncTitleTrigger()
  })

  title.addEventListener('paste', (e) => {
    e.stopPropagation()
    e.preventDefault()
    const raw = (e as ClipboardEvent).clipboardData?.getData('text/plain') ?? ''
    const clean = mirrorTailPasteText(raw)
    if (clean === '') return
    const sel = document.getSelection()
    if (sel && sel.rangeCount > 0 && title.contains(sel.getRangeAt(0).startContainer)) {
      const range = sel.getRangeAt(0)
      range.deleteContents()
      const node = document.createTextNode(clean)
      range.insertNode(node)
      range.setStartAfter(node)
      range.collapse(true)
      sel.removeAllRanges()
      sel.addRange(range)
    } else {
      title.textContent = (title.textContent ?? '') + clean
      putCaretAtEnd()
    }
    showBadgeBriefly()
    syncVisualState()
    syncTitleTrigger()
  })

  const mo =
    typeof MutationObserver !== 'undefined'
      ? new MutationObserver((records) => {
          if (
            records.every(
              (r) =>
                titleSlot.contains(r.target) || hugRing.contains(r.target) || badge.contains(r.target),
            )
          ) {
            return
          }
          ensureAttached()
        })
      : null
  mo?.observe(deps.islandRoot, { childList: true, subtree: true })

  // 撤销/外部改名时 EditableBlock 可能因焦点在尾格/岛内而暂缓重装；这里直接跟着 store
  // 刷新页名叶子（正在输入/组合期仍不打断），并在标签归属变化时原地重画根行让 chip 立即显示。
  const tagsKeyOf = (b: Block | undefined): string => (b ? tagIdsOf(b).join(',') : '')
  let lastTagsKey = tagsKeyOf(deps.getTarget())
  const store = deps.getEditor()?.store
  const offStore = store?.subscribe((_source, ids) => {
    if (ids && ids.length > 0 && !ids.includes(deps.targetId)) return
    const nextTagsKey = tagsKeyOf(deps.getTarget())
    if (nextTagsKey !== lastTagsKey) {
      lastTagsKey = nextTagsKey
      const ed = deps.getEditor()
      if (ed?.blockEl(deps.targetId)) {
        reattaching = true
        try {
          ed.renderBlock(deps.targetId)
        } finally {
          reattaching = false
        }
        ensureAttached()
        return
      }
    }
    syncTitleText()
    syncVisualState()
  })

  ensureAttached()

  return {
    focusStart,
    focusEnd,
    hasTitle: () => title.isConnected && isAutoMirrorAliasRoot(deps.getTarget()),
    isEditing,
    captureOffset,
    restoreFocus,
    refreshVisual: () => syncVisualState(),
    setTailFocused: (_focused: boolean) => {
      syncVisualState()
    },
    dispose: () => {
      disposed = true
      clearBadgeTimer()
      hostSelection.dispose()
      deps.islandRoot.removeEventListener('focusin', onFocusChange)
      deps.islandRoot.removeEventListener('focusout', onFocusChange)
      document.removeEventListener('selectionchange', onSelectionChange)
      offStore?.()
      mo?.disconnect()
      resizeObserver?.disconnect()
      bindRow(null)
      titleSlot.remove()
      hugRing.remove()
      badge.remove()
    },
  }
}
