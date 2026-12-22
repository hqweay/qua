/**
 * **自动镜像页根行的原位标题编辑器**：
 *   - 把页根行的主别名叶子直接画在 `.blk-flow` 里（普通正文同号同字重），与带 `#` 的
 *     紧凑标签芯片同一行流动；
 *   - 标题内编辑只通过 `renameTarget` 走安全主别名改名（保留层级前缀、唯一性校验、
 *     撤销、IME），绝不碰源块描述或宿主正文；
 *   - 选中/悬停/尾格聚焦/标签导航时用 `.mirror-hug-ring` 贴合「块标＋标题＋标签」画细蓝圆角框；
 *   - 标题原位编辑时切为整行浅色边界，并在光标上方短暂浮出黄色笔形胶囊提示
 *     「正在同步编辑 N 处」（真实计数；未知时仅提示「正在同步编辑原页」）。
 */
import {
  isAutoMirrorPageRoot,
  mirrorSyncEditCount,
  mirrorTailPasteText,
  mirrorTitleLeaf,
  type Block,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { isUndoKey } from '../../core/infra/dispatch.ts'
import { createIcon } from '../../view/icons.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'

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
  /** 标签导航激活或派发打开键时把岛编辑器设为活动编辑器 */
  onActivateEditor?: () => void
  /** 点入标题时收掉开着的一次性菜单 */
  dismissMenus?: () => void
}

export interface MirrorTitleHandle {
  focusEnd: (keepTagNav?: boolean) => boolean
  hasTitle: () => boolean
  setTailFocused: (focused: boolean) => void
  dispose: () => void
}

const BADGE_VISIBLE_MS = 2200
const HUG_PAD_X = 5
const HUG_PAD_Y = 2
// 与 blocks.css 中 [data-mirror-state='editing']::before 的 top/bottom 边框位置同源
const EDIT_BORDER_TOP = 0
const EDIT_BORDER_OVERLAP = 1

export function mountMirrorTitle(deps: MirrorTitleDeps): MirrorTitleHandle {
  const title = document.createElement('span')
  title.className = 'mirror-title'
  title.dataset.mirrorTitle = '1'
  title.contentEditable = 'true'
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

  const hugRing = document.createElement('span')
  hugRing.className = 'mirror-hug-ring'
  hugRing.setAttribute('aria-hidden', 'true')
  hugRing.contentEditable = 'false'

  const badge = document.createElement('span')
  badge.className = 'mirror-sync-badge'
  badge.setAttribute('role', 'status')
  badge.setAttribute('aria-live', 'polite')
  badge.contentEditable = 'false'
  const badgeText = document.createElement('span')
  badgeText.className = 'mirror-sync-badge-text'
  badge.append(createIcon('pencil', 'sm'), badgeText)

  let composing = false
  let titleFocused = false
  let titleWanted = false
  let tailFocused = false
  let rowHovered = false
  let cancelling = false
  let badgeTimer: number | null = null
  let badgeRaf: number | null = null
  let lastBadgePos: string | null = null
  let lastSyncedLeaf = ''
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

  const putCaretAtEnd = (): void => {
    if (document.activeElement !== title) return
    const sel = document.getSelection()
    if (!sel) return
    const range = document.createRange()
    range.selectNodeContents(title)
    range.collapse(false)
    sel.removeAllRanges()
    sel.addRange(range)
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

  const updateHugRing = (row: HTMLElement): void => {
    const rowRect = row.getBoundingClientRect()
    if (rowRect.width <= 0 || rowRect.height <= 0) return
    const marker =
      row.querySelector<HTMLElement>(':scope > .left > .marker') ??
      row.querySelector<HTMLElement>(':scope > .left')
    const tags = rowTags(row)
    const items: DOMRect[] = []
    if (marker) {
      const r = marker.getBoundingClientRect()
      if (r.width > 0 || r.height > 0) items.push(r)
    }
    for (const r of Array.from(title.getClientRects())) {
      if (r.width > 0 || r.height > 0) items.push(r)
    }
    if (items.length === 0) {
      const r = title.getBoundingClientRect()
      if (r.width > 0 || r.height > 0) items.push(r)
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
    const left = minL - rowRect.left - HUG_PAD_X
    const top = minT - rowRect.top - HUG_PAD_Y
    const width = Math.max(0, maxR - minL + HUG_PAD_X * 2)
    const height = Math.max(0, maxB - minT + HUG_PAD_Y * 2)
    hugRing.style.left = CSS.px(Math.round(left)).toString()
    hugRing.style.top = CSS.px(Math.round(top)).toString()
    hugRing.style.width = CSS.px(Math.round(width)).toString()
    hugRing.style.height = CSS.px(Math.round(height)).toString()
  }

  const syncVisualState = (): void => {
    const row = targetRow()
    if (!row) return
    const ed = deps.getEditor()
    const tagNavHere = ed?.tagNav.current()?.blockId === deps.targetId
    const state =
      titleFocused && !tagNavHere
        ? 'editing'
        : rowHovered || tailFocused || tagNavHere
          ? 'selected'
          : 'idle'
    row.dataset.mirrorState = state
    if (state === 'selected') updateHugRing(row)
    if (state !== 'editing') hideBadge()
  }

  const onRowEnter = (): void => {
    rowHovered = true
    syncVisualState()
  }
  const onRowLeave = (): void => {
    rowHovered = false
    syncVisualState()
  }

  const bindRow = (row: HTMLElement | null): void => {
    if (boundRow === row) return
    if (boundRow) {
      boundRow.removeEventListener('mouseenter', onRowEnter)
      boundRow.removeEventListener('mouseleave', onRowLeave)
    }
    boundRow = row
    resizeObserver?.disconnect()
    if (!row) return
    row.addEventListener('mouseenter', onRowEnter)
    row.addEventListener('mouseleave', onRowLeave)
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
    if (!isAutoMirrorPageRoot(target)) {
      bindRow(null)
      titleSlot.remove()
      hugRing.remove()
      badge.remove()
      return false
    }
    const row = targetRow()
    const flow = row ? rowFlow(row) : null
    if (!row || !flow) return false
    bindRow(row)
    const before = rowTags(row) ?? rowTail(row)
    const hadFocus = titleWanted || document.activeElement === title
    if (titleSlot.parentElement !== flow || (before && titleSlot.nextSibling !== before)) {
      if (before) flow.insertBefore(titleSlot, before)
      else flow.appendChild(titleSlot)
    }
    if (hugRing.parentElement !== row) row.appendChild(hugRing)
    if (badge.parentElement !== row) row.appendChild(badge)
    syncTitleText()
    if (hadFocus && document.activeElement !== title) {
      title.focus({ preventScroll: true })
      putCaretAtEnd()
    }
    syncVisualState()
    return true
  }

  const commitRename = (): void => {
    if (composing || cancelling) return
    const nextLeaf = (title.textContent ?? '').replace(/\r?\n/g, ' ').trim()
    const accepted = deps.renameTarget(deps.hostId, deps.targetId, nextLeaf)
    if (!accepted) syncTitleText(true)
    else syncTitleText(true)
  }

  const focusEnd = (keepTagNav = false): boolean => {
    if (!ensureAttached()) return false
    if (!keepTagNav) deps.getEditor()?.tagNav.clear()
    else deps.onActivateEditor?.()
    titleWanted = true
    titleFocused = true
    title.focus({ preventScroll: true })
    if (!keepTagNav) putCaretAtEnd()
    syncVisualState()
    return true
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
    })
  }
  const onSelectionChange = (): void => {
    syncBadgePos()
  }
  document.addEventListener('selectionchange', onSelectionChange)

  title.addEventListener('mousedown', (e) => {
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
    if (!title.isConnected) return
    const wasFocused = titleFocused
    titleFocused = false
    titleWanted = false
    hideBadge()
    if (wasFocused && !cancelling && !composing) {
      deps.getEditor()?.tagNav.clear()
      commitRename()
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
    }
    e.stopPropagation()
    if (e.isComposing || composing) return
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
      cancelling = true
      titleWanted = false
      titleFocused = false
      hideBadge()
      syncTitleText(true)
      title.blur()
      cancelling = false
      syncVisualState()
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      titleWanted = false
      titleFocused = false
      hideBadge()
      commitRename()
      title.blur()
      syncVisualState()
      return
    }
    if (e.key === 'ArrowRight' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (isCaretAtEnd()) {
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
    }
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
  })

  title.addEventListener('input', (e) => {
    e.stopPropagation()
    if (composing) return
    showBadgeBriefly()
    syncVisualState()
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
  // 刷新页名叶子（正在输入/组合期仍不打断）。
  const store = deps.getEditor()?.store
  const offStore = store?.subscribe((_source, ids) => {
    if (ids && ids.length > 0 && !ids.includes(deps.targetId)) return
    syncTitleText()
    syncVisualState()
  })

  ensureAttached()

  return {
    focusEnd,
    hasTitle: () => title.isConnected && isAutoMirrorPageRoot(deps.getTarget()),
    setTailFocused: (focused: boolean) => {
      tailFocused = focused
      syncVisualState()
    },
    dispose: () => {
      disposed = true
      clearBadgeTimer()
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
