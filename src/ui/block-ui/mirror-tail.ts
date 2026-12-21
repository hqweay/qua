/**
 * **镜像引用后的宿主尾部落点**：一块只含普通引用的镜像，在源行之后提供一个真实的
 * 可编辑落点（`.mirror-tail`）。落在这里的文本经 `appendTail` 写宿主块正文
 * （自动退回普通引用），不经过岛内源行 `.tx`，所以绝不会误改源正文。
 *
 * - 鼠标：镜像根行里不在源正文/标签/原子/控件上的空白点击落尾部；
 * - 键盘：源根行正文末尾按 → 进尾部；与 Dev 的块标签方向键导航兼容（它接管时
 *   行带 `data-tag-nav='1'`，不抢；它退出标签列后下一次 → 落到尾部）；
 * - IME：组合期文本留在尾部元素里，`compositionend` 一次性提交到宿主；
 * - 粘贴：取纯文本折单行后提交宿主；
 * - `#`：不开宿主正文，交装配层打开**写源块 `_tags`** 的标签选择器；取消不写任何内容。
 */
import {
  mirrorTailArrowShouldEnter,
  mirrorTailMouseShouldLand,
  mirrorTailPasteText,
  mirrorTailTagQuery,
  plainLen,
  type Block,
} from '../../core/index.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'

export interface MirrorTailDeps {
  hostId: string
  targetId: string
  islandRoot: HTMLElement
  getEditor: () => BlockEditor | null
  getTarget: () => Block | undefined
  /** 给宿主内容追加文本（走宿主编辑器事务/撤销）；成功会触发宿主重画、本岛销毁 */
  appendTail: (hostId: string, text: string) => boolean
  /** 打开写源块 `_tags` 的标签选择器；`restore` 在取消/选中关菜单后把焦点还给尾部 */
  openTagPicker: (hostId: string, targetId: string, anchor: DOMRect, query: string, restore: () => void) => void
  /** 岛内 mousedown 被捕获层截住时，手动收掉开着的一次性菜单 */
  dismissMenus?: () => void
}

export function mountMirrorTail(deps: MirrorTailDeps): () => void {
  const tail = document.createElement('span')
  tail.className = 'mirror-tail'
  tail.dataset.mirrorTail = '1'
  tail.contentEditable = 'true'
  tail.spellcheck = false

  let composing = false
  let tailWanted = false
  /** 一次尾部提交后元素即将随宿主重画被摘掉：后续同批 input/composition 回声不再重复提交 */
  let committed = false

  const targetRow = (): HTMLElement | null => {
    const row = deps.islandRoot.querySelector<HTMLElement>('.blk[data-depth="0"]')
    return row?.dataset.blockId === deps.targetId ? row : null
  }
  const rowFlow = (row: HTMLElement): HTMLElement | null =>
    row.querySelector<HTMLElement>(':scope > .blk-flow')
  const rowTx = (row: HTMLElement): HTMLElement | null =>
    row.querySelector<HTMLElement>(':scope > .blk-flow > .tx')

  const putCaretAtEnd = (): void => {
    if (document.activeElement !== tail) return
    const sel = document.getSelection()
    if (!sel) return
    const range = document.createRange()
    range.selectNodeContents(tail)
    range.collapse(false)
    sel.removeAllRanges()
    sel.addRange(range)
  }

  const ensureAttached = (): boolean => {
    const row = targetRow()
    const flow = row ? rowFlow(row) : null
    if (!flow) return false
    if (tail.parentElement !== flow || flow.lastElementChild !== tail) {
      const hadFocus = tailWanted || document.activeElement === tail
      flow.appendChild(tail)
      if (hadFocus) {
        tail.focus({ preventScroll: true })
        putCaretAtEnd()
      }
    }
    return true
  }

  /** 尾部是独立的可编辑面：进来就结束块标签键盘选中态（焦点转移被 stopPropagation 截住，编辑器自己清不到）。 */
  const clearTagNav = (): void => {
    deps.getEditor()?.tagNav.clear()
  }

  const focusTail = (): void => {
    if (!ensureAttached()) return
    clearTagNav()
    tail.textContent = ''
    tail.focus({ preventScroll: true })
    tailWanted = true
    putCaretAtEnd()
  }

  const exitToSourceEnd = (): void => {
    const ed = deps.getEditor()
    const b = deps.getTarget()
    if (ed && b) {
      ed.placeCaretAndFocus(deps.targetId, plainLen(b.content))
      return
    }
    tail.blur()
  }

  const commitHost = (text: string): void => {
    if (text === '' || composing || committed) return
    committed = true
    tail.textContent = ''
    tailWanted = false
    if (!deps.appendTail(deps.hostId, text)) committed = false
  }

  const openTagPicker = (query: string): void => {
    tail.textContent = ''
    const row = targetRow()
    const tx = row ? rowTx(row) : null
    const rect = tail.getBoundingClientRect()
    const anchor =
      rect.width > 0 || rect.height > 0
        ? rect
        : (tx?.getBoundingClientRect() ?? new DOMRect(0, 0, 0, 0))
    deps.openTagPicker(deps.hostId, deps.targetId, anchor, query, () => {
      if (tail.isConnected) focusTail()
    })
  }

  const stop = (e: Event): void => {
    e.stopPropagation()
  }

  /* 仅停止冒泡（焦点/鼠标仍走原生行为）：尾部不属于岛内正文，不能让岛编辑器/外层编辑器
     把它们当成源行或宿主行事件。 */
  const passiveStop = [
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
  for (const type of passiveStop) tail.addEventListener(type, stop)

  tail.addEventListener('focus', () => {
    clearTagNav()
    tailWanted = true
    putCaretAtEnd()
  })
  tail.addEventListener('blur', () => {
    // 行重画把尾元素摘下来时也会失焦；此时仍要保住「用户本在尾部输入」的意图，
    // 等 MutationObserver 接回新行后把焦点还回来。只有用户真点到别处才免责。
    if (tail.isConnected && document.activeElement !== tail) tailWanted = false
  })
  tail.addEventListener('mousedown', (e) => {
    e.stopPropagation()
    clearTagNav()
    deps.dismissMenus?.()
    tailWanted = true
  })
  tail.addEventListener('keydown', (e) => {
    e.stopPropagation()
    if (e.isComposing || composing) return
    if (e.key === 'ArrowLeft') {
      const sel = document.getSelection()
      const atStart =
        !sel || sel.rangeCount === 0
          ? true
          : ((): boolean => {
              const r = sel.getRangeAt(0)
              if (!r.collapsed || !tail.contains(r.startContainer)) return false
              if (r.startContainer === tail) return r.startOffset === 0
              return r.startOffset === 0
            })()
      if (atStart) {
        e.preventDefault()
        exitToSourceEnd()
      }
      return
    }
    if (e.key === 'ArrowRight' || e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Enter') {
      e.preventDefault()
    }
  })
  tail.addEventListener('beforeinput', (e) => {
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
      const query = mirrorTailTagQuery(data)
      if (query !== null) openTagPicker(query)
      else commitHost(data)
      return
    }
    if (ev.inputType.startsWith('insertFromPaste')) return
    e.preventDefault()
  })
  tail.addEventListener('compositionstart', (e) => {
    e.stopPropagation()
    if (committed) return
    composing = true
    tailWanted = true
    tail.textContent = ''
  })
  tail.addEventListener('compositionupdate', (e) => e.stopPropagation())
  tail.addEventListener('compositionend', (e) => {
    e.stopPropagation()
    if (!composing) return
    composing = false
    const data = (e as CompositionEvent).data ?? ''
    const text = data !== '' ? data : (tail.textContent ?? '')
    tail.textContent = ''
    commitHost(text)
  })
  tail.addEventListener('input', (e) => {
    e.stopPropagation()
    if (committed) return
    const ev = e as InputEvent
    if (composing || ev.isComposing) return
    const text = tail.textContent ?? ''
    if (text !== '') {
      tail.textContent = ''
      commitHost(text)
    }
  })
  tail.addEventListener('paste', (e) => {
    e.stopPropagation()
    e.preventDefault()
    if (committed) return
    const ev = e as ClipboardEvent
    const raw = ev.clipboardData?.getData('text/plain') ?? ''
    const text = mirrorTailPasteText(raw)
    if (text !== '') commitHost(text)
  })

  /* 鼠标：点击根行里非源正文/非标签/非控件的空白（含无标签时的正文右侧）落尾部，
     不要求先点到标签右侧。源正文 `.tx`、标签、原子、块标、子块行一律不抢。 */
  const onDown = (e: MouseEvent): void => {
    if (e.button !== 0) return
    const targetEl = e.target instanceof Element ? e.target : null
    if (!targetEl || targetEl.closest('.mirror-tail')) return
    const row = targetEl.closest<HTMLElement>('.blk')
    if (!row || row.dataset.depth !== '0' || row.dataset.blockId !== deps.targetId) return
    const onInteractive = Boolean(
      targetEl.closest(
        '.tx, .blk-tags, .atom, .marker, .fold, .left, .blk-alias, .blk-meta, button, a, input, select, textarea',
      ),
    )
    if (!mirrorTailMouseShouldLand({ rootRow: true, onInteractive })) return
    e.preventDefault()
    e.stopPropagation()
    deps.dismissMenus?.()
    focusTail()
  }
  deps.islandRoot.addEventListener('mousedown', onDown, true)

  /* 键盘 →：源根行正文末尾进入尾部。挂在岛根**冒泡**（岛编辑器之后）：
     标签导航先接管时行带 data-tag-nav，不抢；它退出标签列后 attr 清掉，落到尾部。
     没有标签/标签导航不在时直接接管，且只在根行正文末尾生效，源正文子块里不抢。 */
  let arrowPre: { row: HTMLElement } | null = null
  const onKeyCapture = (e: KeyboardEvent): void => {
    arrowPre = null
    if (e.key !== 'ArrowRight' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return
    if (e.isComposing || deps.getEditor()?.probe.isComposing) return
    const targetEl = e.target instanceof Element ? e.target : null
    if (!targetEl || targetEl.closest('.mirror-tail')) return
    const row = targetRow()
    const tx = row ? rowTx(row) : null
    const target = deps.getTarget()
    if (!row || !tx || !target) return
    const sel = document.getSelection()
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return
    const r = sel.getRangeAt(0)
    if (!tx.contains(r.startContainer)) return
    const model = deps.getEditor()?.readSel()
    if (!model) return
    const txAtEnd =
      model.aBlock === deps.targetId &&
      model.hBlock === deps.targetId &&
      model.aOff === model.hOff &&
      model.aOff >= plainLen(target.content)
    if (!txAtEnd) return
    arrowPre = { row }
  }
  const onKeyBubble = (e: KeyboardEvent): void => {
    if (!arrowPre) return
    const pre = arrowPre
    arrowPre = null
    const tagNavAfter = pre.row.dataset.tagNav === '1'
    if (
      !mirrorTailArrowShouldEnter({
        key: e.key,
        ...(e.shiftKey ? { shiftKey: true } : {}),
        ...(e.ctrlKey ? { ctrlKey: true } : {}),
        ...(e.altKey ? { altKey: true } : {}),
        ...(e.metaKey ? { metaKey: true } : {}),
        rootRow: true,
        txAtEnd: true,
        tagNavAfter,
      })
    ) {
      return
    }
    if (!e.defaultPrevented) e.preventDefault()
    e.stopPropagation()
    focusTail()
  }
  deps.islandRoot.addEventListener('keydown', onKeyCapture, true)
  deps.islandRoot.addEventListener('keydown', onKeyBubble)
  if (typeof MutationObserver !== 'undefined') {
    const mo = new MutationObserver((records) => {
      if (records.every((r) => tail.contains(r.target))) return
      ensureAttached()
    })
    mo.observe(deps.islandRoot, { childList: true, subtree: true })
    ensureAttached()
    return () => {
      mo.disconnect()
      deps.islandRoot.removeEventListener('mousedown', onDown, true)
      deps.islandRoot.removeEventListener('keydown', onKeyCapture, true)
      deps.islandRoot.removeEventListener('keydown', onKeyBubble)
      tail.remove()
    }
  }
  ensureAttached()
  return () => {
    deps.islandRoot.removeEventListener('mousedown', onDown, true)
    deps.islandRoot.removeEventListener('keydown', onKeyCapture, true)
    deps.islandRoot.removeEventListener('keydown', onKeyBubble)
    tail.remove()
  }
}
