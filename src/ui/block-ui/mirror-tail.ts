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
 * - `#`/`##`：尾格自己保留触发串（`#查询词`/`##查询词`），交共享的正文触发选择器
 *   打开标签/页面/成员候选；写入落点由装配层区分（源块标签 / 宿主行内追加），
 *   取消清掉尾格不残留，绝不写源正文。
 */
import {
  mirrorTailArrowShouldEnter,
  mirrorTailMouseShouldLand,
  mirrorTailPasteText,
  mirrorTailTagQuery,
  plainLen,
  tagIdsOf,
  type Block,
} from '../../core/index.ts'
import { isUndoKey } from '../../core/infra/dispatch.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'
import {
  isMirrorCollapseShortcut,
  isMirrorDeleteBlockShortcut,
  isMirrorGlobalShortcut,
} from './mirror-boundary-keys.ts'

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

export interface MirrorTailDeps {
  hostId: string
  targetId: string
  islandRoot: HTMLElement
  getEditor: () => BlockEditor | null
  getTarget: () => Block | undefined
  /** 给宿主内容追加文本（走宿主编辑器事务/撤销）；成功会触发宿主重画、本岛销毁 */
  appendTail: (hostId: string, text: string) => boolean
  /** 尾格按 Enter：在宿主下方同级换行（插入同级空块，不建子块、不转回普通引用） */
  onEnterAfter?: () => boolean
  /** 尾格按 Enter 的旧回退：在宿主建第一个空子块、落光标、退回普通引用 */
  enterHostChild?: () => boolean
  /** 打开/刷新共享的 `#`/`##` 选择器（`restore` 在取消/选中关菜单后把焦点还给尾部） */
  openHash: (req: {
    hostId: string
    targetId: string
    anchor: DOMRect
    query: string
    instanceOnly: boolean
    restore: () => void
  }) => void
  /** 尾格按 ↑ / ↓ 沿宿主可见行继续导航（与普通上下导航同一落点口径） */
  onMoveVertical?: (dir: -1 | 1) => void
  /** 当前配置的折叠快捷键：折/展当前摆放的镜像岛 */
  onToggleCollapse?: () => boolean
  /** 覆盖层打开时按键归覆盖层（与 dispatch 的 layerOpen 同口径） */
  keysBlocked?: () => boolean
  /** 清掉当前尾部的 `#`/`##` 选择器 */
  closeHash: () => void
  /** 尾格紧贴镜像元素时按退格：移除宿主行的镜像引用元素（同一行变普通空行） */
  onRemoveReference?: () => boolean
  /** 岛内 mousedown 被捕获层截住时，手动收掉开着的一次性菜单 */
  dismissMenus?: () => void
  /** 自动镜像页根行的原位标题（若存在）：尾部落点按 ← 返回标题/标签，鼠标点标题不落尾格 */
  focusTitleEnd?: () => boolean
  /** 单元素镜像框选态：尾格按 ← 先回到框选原子（不得径自进入内部正文/标题） */
  onExitLeft?: () => boolean
  /** 尾部落点焦点变化通知（更新细蓝圆角选中框） */
  onTailFocusChange?: (focused: boolean) => void
  /** 是否仍处于镜像原子态（收起或无子块）：展开后尾格不挂载、不抢键与点击 */
  isActive?: () => boolean
}

export interface MirrorTailHandle {
  focus: () => boolean
  isFocused: () => boolean
  dispose: () => void
}

export function mountMirrorTail(deps: MirrorTailDeps): MirrorTailHandle {
  const tail = document.createElement('span')
  tail.className = 'mirror-tail'
  tail.dataset.mirrorTail = '1'
  tail.contentEditable = 'true'
  tail.spellcheck = false

  // 必须隔一层 contenteditable="false" 断链：嵌套在 .embed-mirror (contenteditable="true")
  // 里时 Chromium 会把焦点归给外层宿主，导致尾部落点无法稳定聚焦及键盘接管。
  const tailSlot = document.createElement('span')
  tailSlot.className = 'mirror-tail-slot'
  tailSlot.contentEditable = 'false'
  tailSlot.setAttribute('data-edit-island', '1')
  tailSlot.appendChild(tail)

  let composing = false
  let tailWanted = false
  /** 尾格此刻正在敲 `#`/`##` 触发串（文本留在尾格里，取消即清） */
  let tagTyping = false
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
    if (deps.isActive && !deps.isActive()) {
      if (tailSlot.parentElement) tailSlot.remove()
      if (tailWanted || document.activeElement === tail) {
        tailWanted = false
        deps.onTailFocusChange?.(false)
      }
      return false
    }
    if (tailSlot.parentElement !== flow || flow.lastElementChild !== tailSlot) {
      const hadFocus = tailWanted || document.activeElement === tail
      flow.appendChild(tailSlot)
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

  const focusTail = (): boolean => {
    if (!ensureAttached()) return false
    clearTagNav()
    tagTyping = false
    tail.textContent = ''
    tail.focus({ preventScroll: true })
    tailWanted = true
    putCaretAtEnd()
    return document.activeElement === tail
  }

  const anchorRect = (): DOMRect => {
    const rect = tail.getBoundingClientRect()
    if (rect.width > 0 || rect.height > 0) return rect
    const row = targetRow()
    const tx = row ? rowTx(row) : null
    return tx?.getBoundingClientRect() ?? new DOMRect(0, 0, 0, 0)
  }

  const exitToSourceEnd = (): void => {
    if (deps.onExitLeft?.()) return
    if (deps.focusTitleEnd?.()) return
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

  const restoreAfterHash = (): void => {
    tagTyping = false
    tail.textContent = ''
    if (!tail.isConnected) return
    clearTagNav()
    tailWanted = true
    tail.focus({ preventScroll: true })
    putCaretAtEnd()
  }

  const syncHashTrigger = (text: string): void => {
    const hit = mirrorTailTagQuery(text)
    if (hit) {
      tagTyping = true
      deps.openHash({
        hostId: deps.hostId,
        targetId: deps.targetId,
        anchor: anchorRect(),
        query: hit.query,
        instanceOnly: hit.instanceOnly,
        restore: restoreAfterHash,
      })
      return
    }
    if (text === '') {
      tagTyping = false
      tail.textContent = ''
      deps.closeHash()
      return
    }
    // 语法结束（标点/`###`/超长）：关掉浮层，把已敲的字按普通尾部输入交给宿主
    tagTyping = false
    tail.textContent = ''
    deps.closeHash()
    commitHost(text)
  }

  const setHashText = (next: string): void => {
    tail.textContent = next
    putCaretAtEnd()
    syncHashTrigger(next)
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
    targetRow()?.setAttribute('data-mirror-edge', 'tail')
    deps.onTailFocusChange?.(true)
    putCaretAtEnd()
  })
  tail.addEventListener('blur', () => {
    targetRow()?.removeAttribute('data-mirror-edge')
    // 行重画把尾元素摘下来时也会失焦；此时仍要保住「用户本在尾部输入」的意图，
    // 等 MutationObserver 接回新行后把焦点还回来。只有用户真点到别处才免责。
    if (tail.isConnected && document.activeElement !== tail) {
      tailWanted = false
      deps.onTailFocusChange?.(false)
    }
  })
  tail.addEventListener('mousedown', (e) => {
    e.stopPropagation()
    clearTagNav()
    deps.dismissMenus?.()
    tailWanted = true
  })
  tail.addEventListener('keydown', (e) => {
    if (!e.isComposing && !composing && !tagTyping && isUndoKey(e, IS_MAC)) {
      // dispatch.ts 在 capture 拦了原生撤销、依赖 bubble 派发；尾格平时放行给应用撤销栈
      return
    }
    if (
      !e.isComposing &&
      !composing &&
      !tagTyping &&
      !deps.keysBlocked?.() &&
      isMirrorDeleteBlockShortcut(e, deps.getEditor()?.ctxKeys(), IS_MAC)
    ) {
      // 删除块命令（含自定义键）走全局派发：尾格不拦这一键
      return
    }
    if (e.isComposing || composing) {
      e.stopPropagation()
      return
    }
    if (tagTyping) {
      e.stopPropagation()
      if (e.key === 'Backspace') {
        e.preventDefault()
        const next = (tail.textContent ?? '').slice(0, -1)
        if (next === '') {
          tagTyping = false
          tail.textContent = ''
          deps.closeHash()
        } else {
          setHashText(next)
        }
        return
      }
      if (
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight' ||
        e.key === 'Backspace' ||
        e.key === 'Delete' ||
        e.key === 'Enter'
      ) {
        e.preventDefault()
      }
      return
    }
    if (!deps.keysBlocked?.() && deps.onToggleCollapse && isMirrorCollapseShortcut(e, deps.getEditor()?.ctxKeys(), IS_MAC)) {
      e.preventDefault()
      e.stopPropagation()
      deps.onToggleCollapse()
      return
    }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault()
      e.stopPropagation()
      if (deps.keysBlocked?.()) return
      tailWanted = false
      targetRow()?.removeAttribute('data-mirror-edge')
      deps.onMoveVertical?.(e.key === 'ArrowUp' ? -1 : 1)
      return
    }
    if (e.key === 'ArrowLeft') {
      e.stopPropagation()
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
    if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      if (!e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
        tailWanted = false
        targetRow()?.removeAttribute('data-mirror-edge')
        if (deps.onEnterAfter) deps.onEnterAfter()
        else deps.enterHostChild?.()
      }
      return
    }
    if (e.key === 'Backspace') {
      e.preventDefault()
      e.stopPropagation()
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) deps.onRemoveReference?.()
      return
    }
    if (e.key === 'ArrowRight' || e.key === 'Delete') {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if (!isMirrorGlobalShortcut(e, IS_MAC)) e.stopPropagation()
  })
  tail.addEventListener('beforeinput', (e) => {
    e.stopPropagation()
    if (committed) {
      e.preventDefault()
      return
    }
    const ev = e as InputEvent
    if (composing || ev.isComposing || ev.inputType === 'insertCompositionText') return
    if (tagTyping) {
      if (ev.inputType === 'insertText' || ev.inputType === 'insertReplacementText') {
        const data = ev.data ?? ''
        if (data === '') return
        e.preventDefault()
        setHashText((tail.textContent ?? '') + data)
        return
      }
      if (ev.inputType === 'deleteContentBackward') {
        e.preventDefault()
        const next = (tail.textContent ?? '').slice(0, -1)
        if (next === '') {
          tagTyping = false
          tail.textContent = ''
          deps.closeHash()
        } else {
          setHashText(next)
        }
        return
      }
      if (ev.inputType.startsWith('insertFromPaste')) return
      e.preventDefault()
      return
    }
    if (ev.inputType === 'insertText' || ev.inputType === 'insertReplacementText') {
      const data = ev.data ?? ''
      if (data === '') return
      e.preventDefault()
      if (mirrorTailTagQuery(data)) {
        tagTyping = true
        setHashText(data)
      } else {
        commitHost(data)
      }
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
    if (!tagTyping) tail.textContent = ''
  })
  tail.addEventListener('compositionupdate', (e) => e.stopPropagation())
  tail.addEventListener('compositionend', (e) => {
    e.stopPropagation()
    if (!composing) return
    composing = false
    const data = (e as CompositionEvent).data ?? ''
    if (tagTyping) {
      const cur = tail.textContent ?? ''
      const next = data !== '' && !cur.endsWith(data) ? cur + data : cur
      setHashText(next)
      return
    }
    const text = data !== '' ? data : (tail.textContent ?? '')
    tail.textContent = ''
    commitHost(text)
  })
  tail.addEventListener('input', (e) => {
    e.stopPropagation()
    if (committed) return
    const ev = e as InputEvent
    if (composing || ev.isComposing) return
    if (tagTyping) return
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
    if (text === '') return
    if (tagTyping) {
      setHashText((tail.textContent ?? '') + text)
      return
    }
    commitHost(text)
  })

  /* 鼠标：点击根行里非源正文/非标签/非控件的右侧空白（含无标签时的正文右侧）落尾部，
     不要求先点到标签右侧。源正文 `.tx`、标签、原子、块标、折叠、标题与子块行一律不抢；
     左侧留白归首格（`.mirror-head`）。 */
  const blankRightAt = (e: MouseEvent): boolean => {
    if (e.button !== 0) return false
    if (deps.isActive && !deps.isActive()) return false
    const targetEl = e.target instanceof Element ? e.target : null
    if (!targetEl || targetEl.closest('.mirror-tail, .mirror-head')) return false
    const row = targetEl.closest<HTMLElement>('.blk')
    if (!row || row.dataset.depth !== '0' || row.dataset.blockId !== deps.targetId) return false
    const onInteractive = Boolean(
      targetEl.closest(
        '.tx, .mirror-title, .blk-tags, .atom, [data-atom-id], .marker, .fold, .left, [data-fold-for], [data-fold-line-for], .blk-alias, .blk-meta, button, a, input, select, textarea',
      ),
    )
    if (!mirrorTailMouseShouldLand({ rootRow: true, onInteractive })) return false
    let right = -Infinity
    const addRight = (el: Element | null): void => {
      if (!el) return
      const r = el.getBoundingClientRect()
      if (r.width > 0 || r.height > 0) right = Math.max(right, r.right)
    }
    addRight(row.querySelector(':scope > .blk-flow > .mirror-title'))
    addRight(row.querySelector(':scope > .blk-flow > .mirror-title-slot > .mirror-title'))
    addRight(row.querySelector(':scope > .blk-flow > .blk-tags'))
    addRight(row.querySelector(':scope > .blk-flow > .tx'))
    if (Number.isFinite(right) && e.clientX <= right) return false
    return !Number.isFinite(right) || e.clientX > right
  }
  const onDown = (e: MouseEvent): void => {
    if (!blankRightAt(e)) return
    e.preventDefault()
    e.stopPropagation()
    deps.dismissMenus?.()
    focusTail()
  }
  // click 是独立事件：点在行容器空白上时，岛的单击落光标会抢走刚给尾格的焦点
  const onClick = (e: MouseEvent): void => {
    if (!blankRightAt(e)) return
    e.preventDefault()
    e.stopPropagation()
    deps.dismissMenus?.()
    focusTail()
  }
  deps.islandRoot.addEventListener('mousedown', onDown, true)
  deps.islandRoot.addEventListener('click', onClick, true)

  /* 键盘 →：源根行正文末尾进入尾部。挂在岛根**冒泡**（岛编辑器之后）：
     标签导航先接管时行带 data-tag-nav，不抢；它退出标签列后 attr 清掉，落到尾部。
     没有标签/标签导航不在时直接接管，且只在根行正文末尾生效，源正文子块里不抢。 */
  let arrowPre: { row: HTMLElement } | null = null
  const onKeyCapture = (e: KeyboardEvent): void => {
    arrowPre = null
    if (deps.isActive && !deps.isActive()) return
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

  // tailSlot 带 data-edit-island="1"，持焦点期间 EditableBlock 的 reloader 会冻结；
  // 源块标签变化（如尾部 # 归类或 Ctrl+Z 撤销）需原地重画根行以同步标签芯片，并保持尾部焦点。
  const tagsKeyOf = (b: Block | undefined): string => (b ? tagIdsOf(b).join(',') : '')
  let lastTagsKey = tagsKeyOf(deps.getTarget())
  const offStore = deps.getEditor()?.store.subscribe((_source, ids) => {
    if (ids && ids.length > 0 && !ids.includes(deps.targetId)) return
    const nextKey = tagsKeyOf(deps.getTarget())
    if (nextKey === lastTagsKey) return
    lastTagsKey = nextKey
    if (document.activeElement !== tail || composing || tagTyping) return
    const ed = deps.getEditor()
    if (!ed?.blockEl(deps.targetId)) return
    tailWanted = true
    ed.renderBlock(deps.targetId)
    ensureAttached()
    tail.focus({ preventScroll: true })
    putCaretAtEnd()
  })

  if (typeof MutationObserver !== 'undefined') {
    const mo = new MutationObserver((records) => {
      if (records.every((r) => tailSlot.contains(r.target))) return
      const row = targetRow()
      const flow = row ? rowFlow(row) : null
      const active = !deps.isActive || deps.isActive()
      if (active && flow && tailSlot.parentElement === flow && flow.lastElementChild === tailSlot) return
      if (!active && !tailSlot.parentElement) return
      ensureAttached()
    })
    mo.observe(deps.islandRoot, { childList: true, subtree: true })
    ensureAttached()
    return {
      focus: focusTail,
      isFocused: () => tailWanted,
      dispose: () => {
        offStore?.()
        mo.disconnect()
        deps.islandRoot.removeEventListener('mousedown', onDown, true)
        deps.islandRoot.removeEventListener('click', onClick, true)
        deps.islandRoot.removeEventListener('keydown', onKeyCapture, true)
        deps.islandRoot.removeEventListener('keydown', onKeyBubble)
        deps.onTailFocusChange?.(false)
        tailSlot.remove()
      },
    }
  }
  ensureAttached()
  return {
    focus: focusTail,
    isFocused: () => tailWanted,
    dispose: () => {
      offStore?.()
      deps.islandRoot.removeEventListener('mousedown', onDown, true)
      deps.islandRoot.removeEventListener('click', onClick, true)
      deps.islandRoot.removeEventListener('keydown', onKeyCapture, true)
      deps.islandRoot.removeEventListener('keydown', onKeyBubble)
      deps.onTailFocusChange?.(false)
      tailSlot.remove()
    },
  }
}
