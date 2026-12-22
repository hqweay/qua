/**
 * **镜像引用前的宿主头部落点（`.mirror-head`）**：
 * 与 `.mirror-tail` 对称的宿主边界输入格，挂在岛根行 `.blk-flow` 首位。
 * 落在这里的文字/IME/粘贴经 `prependHead` 插入宿主引用之前（变为 `文字[引用]`），
 * 光标落在新插入文字末尾，宿主退回普通引用；绝不改源块正文或标签。
 */
import { mirrorTailPasteText } from '../../core/index.ts'
import { isUndoKey } from '../../core/infra/dispatch.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'
import {
  isMirrorCollapseShortcut,
  isMirrorDeleteBlockShortcut,
  isMirrorGlobalShortcut,
} from './mirror-boundary-keys.ts'

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

export interface MirrorHeadDeps {
  hostId: string
  targetId: string
  islandRoot: HTMLElement
  prependHead: (hostId: string, text: string) => boolean
  /** 按 → / Esc 回到镜像元素框选态（不进入源标题或标签） */
  onSelectHost: () => void
  /** 按 ↑ / ↓ 从当前宿主沿可见行继续导航 */
  onMoveVertical: (dir: -1 | 1) => void
  /** 当前配置的折叠快捷键：折/展当前摆放的镜像岛 */
  onToggleCollapse?: () => boolean
  /** 覆盖层打开时按键归覆盖层（与 dispatch 的 layerOpen 同口径） */
  keysBlocked?: () => boolean
  /** 内层镜像编辑器（读取当前键位解析上下文） */
  getEditor?: () => BlockEditor | null
  onHeadFocusChange?: (focused: boolean) => void
  /** 首格按 Enter：在宿主行上方插入同级空块（不改源块、不拆镜像） */
  onEnterBefore?: () => boolean
  /** 首格行首按退格：遵从普通行首语义（有上一块则合并，根/首块吞掉） */
  onBackspaceStart?: () => boolean
  /** 进入首格前先关掉开着的一次性菜单（与尾格同一条） */
  dismissMenus?: () => void
  /** 是否仍处于镜像原子态（收起或无子块）：展开后首格不挂载、不抢键与点击 */
  isActive?: () => boolean
}

export interface MirrorHeadHandle {
  focus: () => boolean
  isFocused: () => boolean
  dispose: () => void
}

export function mountMirrorHead(deps: MirrorHeadDeps): MirrorHeadHandle {
  const head = document.createElement('span')
  head.className = 'mirror-head'
  head.dataset.mirrorHead = '1'
  head.contentEditable = 'true'
  head.spellcheck = false

  // 同样隔一层 contenteditable="false" 断链，避免 Chromium 把焦点归给外层 .embed-mirror
  const headSlot = document.createElement('span')
  headSlot.className = 'mirror-head-slot'
  headSlot.contentEditable = 'false'
  headSlot.setAttribute('data-edit-island', '1')
  headSlot.appendChild(head)

  let composing = false
  let headWanted = false
  let committed = false

  const targetRow = (): HTMLElement | null => {
    const row = deps.islandRoot.querySelector<HTMLElement>('.blk[data-depth="0"]')
    return row?.dataset.blockId === deps.targetId ? row : null
  }
  const rowFlow = (row: HTMLElement): HTMLElement | null =>
    row.querySelector<HTMLElement>(':scope > .blk-flow')

  const putCaretAtEnd = (): void => {
    if (document.activeElement !== head) return
    const sel = document.getSelection()
    if (!sel) return
    const range = document.createRange()
    range.selectNodeContents(head)
    range.collapse(false)
    sel.removeAllRanges()
    sel.addRange(range)
  }

  const ensureAttached = (): boolean => {
    const row = targetRow()
    const flow = row ? rowFlow(row) : null
    if (!flow) return false
    if (deps.isActive && !deps.isActive()) {
      if (headSlot.parentElement) headSlot.remove()
      if (headWanted || document.activeElement === head) {
        headWanted = false
        deps.onHeadFocusChange?.(false)
      }
      return false
    }
    if (headSlot.parentElement !== flow || flow.firstElementChild !== headSlot) {
      const hadFocus = headWanted || document.activeElement === head
      flow.insertBefore(headSlot, flow.firstChild)
      if (hadFocus) {
        head.focus({ preventScroll: true })
        putCaretAtEnd()
      }
    }
    return true
  }

  const focusHead = (): boolean => {
    if (!ensureAttached()) return false
    head.textContent = ''
    headWanted = true
    deps.dismissMenus?.()
    head.focus({ preventScroll: true })
    putCaretAtEnd()
    return document.activeElement === head
  }

  const commitHost = (text: string): void => {
    if (text === '' || composing || committed) return
    committed = true
    head.textContent = ''
    headWanted = false
    if (!deps.prependHead(deps.hostId, text)) committed = false
  }

  const stop = (e: Event): void => {
    e.stopPropagation()
  }
  for (const type of ['focus', 'focusin', 'focusout', 'mouseup', 'click', 'dblclick', 'keyup', 'copy', 'cut'] as const) {
    head.addEventListener(type, stop)
  }

  head.addEventListener('focus', () => {
    headWanted = true
    targetRow()?.setAttribute('data-mirror-edge', 'head')
    deps.onHeadFocusChange?.(true)
    putCaretAtEnd()
  })
  head.addEventListener('blur', () => {
    targetRow()?.removeAttribute('data-mirror-edge')
    if (head.isConnected && document.activeElement !== head) {
      headWanted = false
      deps.onHeadFocusChange?.(false)
    }
  })
  head.addEventListener('mousedown', (e) => {
    e.stopPropagation()
    deps.dismissMenus?.()
    headWanted = true
  })
  head.addEventListener('keydown', (e) => {
    if (!e.isComposing && !composing && isUndoKey(e, IS_MAC)) return
    if (
      !e.isComposing &&
      !composing &&
      !deps.keysBlocked?.() &&
      isMirrorDeleteBlockShortcut(e, deps.getEditor?.()?.ctxKeys(), IS_MAC)
    ) {
      // 删除块命令（含自定义键）走全局派发：首格不拦这一键
      return
    }
    if (e.isComposing || composing) {
      e.stopPropagation()
      return
    }
    if (!deps.keysBlocked?.() && deps.onToggleCollapse && isMirrorCollapseShortcut(e, deps.getEditor?.()?.ctxKeys(), IS_MAC)) {
      e.preventDefault()
      e.stopPropagation()
      deps.onToggleCollapse()
      return
    }
    if (e.key === 'ArrowRight' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault()
      e.stopPropagation()
      headWanted = false
      deps.onSelectHost()
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      headWanted = false
      deps.onSelectHost()
      return
    }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault()
      e.stopPropagation()
      if (deps.keysBlocked?.()) return
      headWanted = false
      deps.onMoveVertical(e.key === 'ArrowUp' ? -1 : 1)
      return
    }
    if (e.key === 'Backspace') {
      e.preventDefault()
      e.stopPropagation()
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) deps.onBackspaceStart?.()
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      if (!e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
        headWanted = false
        targetRow()?.removeAttribute('data-mirror-edge')
        deps.onEnterBefore?.()
      }
      return
    }
    if (e.key === 'ArrowLeft' || e.key === 'Delete') {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if (!isMirrorGlobalShortcut(e, IS_MAC)) e.stopPropagation()
  })
  head.addEventListener('beforeinput', (e) => {
    e.stopPropagation()
    if (committed) {
      e.preventDefault()
      return
    }
    const ev = e as InputEvent
    if (composing || ev.isComposing || ev.inputType === 'insertCompositionText') return
    if (ev.inputType === 'insertText' || ev.inputType === 'insertReplacementText') {
      const data = ev.data ?? ''
      if (data === '') return
      e.preventDefault()
      commitHost(data)
      return
    }
    if (ev.inputType.startsWith('insertFromPaste')) return
    e.preventDefault()
  })
  head.addEventListener('compositionstart', (e) => {
    e.stopPropagation()
    if (committed) return
    composing = true
    headWanted = true
    head.textContent = ''
  })
  head.addEventListener('compositionupdate', (e) => e.stopPropagation())
  head.addEventListener('compositionend', (e) => {
    e.stopPropagation()
    if (!composing) return
    composing = false
    const data = (e as CompositionEvent).data ?? ''
    const text = data !== '' ? data : (head.textContent ?? '')
    head.textContent = ''
    commitHost(text)
  })
  head.addEventListener('input', (e) => {
    e.stopPropagation()
    if (committed) return
    const ev = e as InputEvent
    if (composing || ev.isComposing) return
    const text = head.textContent ?? ''
    if (text !== '') {
      head.textContent = ''
      commitHost(text)
    }
  })
  head.addEventListener('paste', (e) => {
    e.stopPropagation()
    e.preventDefault()
    if (committed) return
    const raw = (e as ClipboardEvent).clipboardData?.getData('text/plain') ?? ''
    const text = mirrorTailPasteText(raw)
    if (text !== '') commitHost(text)
  })

  /* 鼠标：点根行左侧留白（块标/折叠/标题/标签/正文之外）立即进入首格，显出可见光标；
     不抢块标、折叠、标题、标签与源正文，也不把点击吸进源块正文。 */
  const blankLeftAt = (e: MouseEvent): boolean => {
    if (e.button !== 0) return false
    if (deps.isActive && !deps.isActive()) return false
    const targetEl = e.target instanceof Element ? e.target : null
    if (!targetEl || targetEl.closest('.mirror-head, .mirror-tail')) return false
    const row = targetEl.closest<HTMLElement>('.blk')
    if (!row || row.dataset.depth !== '0' || row.dataset.blockId !== deps.targetId) return false
    if (
      targetEl.closest(
        '.tx, .mirror-title, .blk-tags, .atom, [data-atom-id], .marker, .fold, [data-fold-for], [data-fold-line-for], [data-check-for], [data-prop-for], [data-drag-for], .grip, .blk-alias, .blk-meta, button, a, input, select, textarea',
      )
    ) {
      return false
    }
    const contentEl =
      row.querySelector<HTMLElement>('.mirror-title') ??
      row.querySelector<HTMLElement>(':scope > .blk-flow > .tx')
    let left = contentEl?.getBoundingClientRect().left ?? NaN
    if (!Number.isFinite(left) || left <= 0) {
      const flow = rowFlow(row)
      left = flow?.getBoundingClientRect().left ?? NaN
    }
    return Number.isFinite(left) && e.clientX < left
  }
  const onDown = (e: MouseEvent): void => {
    if (!blankLeftAt(e)) return
    e.preventDefault()
    e.stopPropagation()
    deps.dismissMenus?.()
    focusHead()
  }
  // click 是独立事件：mousedown 接管后若不在 click 再拦一次，岛的空白单击会把焦点抢回去
  const onClick = (e: MouseEvent): void => {
    if (!blankLeftAt(e)) return
    e.preventDefault()
    e.stopPropagation()
    deps.dismissMenus?.()
    focusHead()
  }
  deps.islandRoot.addEventListener('mousedown', onDown, true)
  deps.islandRoot.addEventListener('click', onClick, true)

  const mo =
    typeof MutationObserver !== 'undefined'
      ? new MutationObserver((records) => {
          if (records.every((r) => headSlot.contains(r.target))) return
          const row = targetRow()
          const flow = row ? rowFlow(row) : null
          const active = !deps.isActive || deps.isActive()
          if (active && flow && headSlot.parentElement === flow && flow.firstElementChild === headSlot) return
          if (!active && !headSlot.parentElement) return
          ensureAttached()
        })
      : null
  mo?.observe(deps.islandRoot, { childList: true, subtree: true })
  ensureAttached()

  return {
    focus: focusHead,
    isFocused: () => headWanted,
    dispose: () => {
      deps.islandRoot.removeEventListener('mousedown', onDown, true)
      deps.islandRoot.removeEventListener('click', onClick, true)
      mo?.disconnect()
      deps.onHeadFocusChange?.(false)
      headSlot.remove()
    },
  }
}
