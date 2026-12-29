import { t } from '../../core/infra/msg.ts'
import { ASSISTANT_ADD_EVENT, type AssistantAddDetail } from '../../core/ai/assistant-material.ts'
import { fixedSpace } from '../../view/fixed-space.ts'
import { renderIcon } from '../../view/icons.ts'
import { registerOverlayRoot } from '../../view/overlay-roots.ts'
import { placeNear } from '../../view/place.ts'
import { groupTitle } from './group-titles.ts'
import type { Row } from './layers.ts'
import {
  assistantCompletionKey,
  assistantPickAction,
  assistantReplaceRange,
  assistantTriggerAt,
  type AssistantTrigger,
  type AssistantTriggerChar,
} from './assistant-completion-logic.ts'

export interface AssistantCompletionOptions {
  source: (ch: AssistantTriggerChar, query: string, input?: HTMLTextAreaElement) => Row[]
}

let activeDismiss: ((clearSuppressed: boolean) => void) | null = null

/** 收起当前候补浮层（切视图/隐藏输入框时由外层调用；缺省保留已完成引用抑制态，clearSuppressed 用于换草稿/换会话） */
export function dismissAssistantCompletion(): void
export function dismissAssistantCompletion(clearSuppressed: boolean): void
export function dismissAssistantCompletion(clearSuppressed = false): void {
  activeDismiss?.(clearSuppressed)
}

type Rect = { left: number; top: number; right: number; bottom: number }

function isQuestion(target: EventTarget | null): target is HTMLTextAreaElement {
  return target instanceof HTMLTextAreaElement && target.classList.contains('batch-question')
}

function usable(el: HTMLTextAreaElement): boolean {
  return el.isConnected && !el.disabled && !el.closest('[hidden]')
}

/**
 * Caret rectangle via an offscreen mirror with the textarea's computed text
 * metrics. The mirror is removed in `finally`; callers fall back to the
 * textarea box when layout is unavailable.
 */
function caretRect(el: HTMLTextAreaElement, position: number): Rect | null {
  if (!document.body) return null
  const rect = el.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return null
  const style = getComputedStyle(el)
  const mirror = document.createElement('div')
  const s = mirror.style
  s.position = 'fixed'
  s.visibility = 'hidden'
  s.pointerEvents = 'none'
  s.left = CSS.px(rect.left).toString()
  s.top = CSS.px(rect.top).toString()
  s.width = CSS.px(el.offsetWidth > 0 ? el.offsetWidth : rect.width).toString()
  s.height = 'auto'
  s.boxSizing = 'border-box'
  s.font = style.font
  s.fontFamily = style.fontFamily
  s.fontSize = style.fontSize
  s.fontWeight = style.fontWeight
  s.fontStyle = style.fontStyle
  s.lineHeight = style.lineHeight
  s.letterSpacing = style.letterSpacing
  s.textAlign = style.textAlign
  s.textIndent = style.textIndent
  s.textTransform = style.textTransform
  s.whiteSpace = 'pre-wrap'
  s.overflowWrap = 'break-word'
  s.wordBreak = 'break-word'
  s.padding = style.padding
  s.border = style.border
  s.tabSize = style.tabSize
  mirror.textContent = el.value.slice(0, position)
  const marker = document.createElement('span')
  marker.textContent = '\u200b'
  mirror.append(marker)
  document.body.append(mirror)
  try {
    const mr = marker.getBoundingClientRect()
    const left = mr.left - el.scrollLeft
    const top = mr.top - el.scrollTop
    const line = mr.height > 0 ? mr.height : Number.parseFloat(style.lineHeight) || 16
    return { left, top, right: left, bottom: top + line }
  } finally {
    mirror.remove()
  }
}

function renderLabel(label: HTMLElement, row: Row): void {
  if (row.parts && row.parts.length > 0) {
    for (const part of row.parts) {
      if (part.mark === true) {
        const mark = document.createElement('mark')
        mark.textContent = part.text
        label.append(mark)
      } else {
        label.append(document.createTextNode(part.text))
      }
    }
  } else {
    label.textContent = row.label
  }
}

/**
 * Install the assistant composer completion controller once per document.
 * It delegates to `.batch-question` textareas, so cards can be created/removed
 * without extra wiring in their lifecycle. Listens in capture phase so an open
 * menu consumes Enter/Tab/arrows/Escape before the textarea's send or the
 * card's fold handler runs.
 */
export function installAssistantCompletion(opts: AssistantCompletionOptions): () => void {
  const popup = document.createElement('div')
  popup.className = 'assistant-completion'
  popup.hidden = true
  popup.setAttribute('role', 'listbox')
  const list = document.createElement('div')
  list.className = 'assistant-completion-list'
  const foot = document.createElement('div')
  foot.className = 'assistant-completion-foot'
  popup.append(list, foot)
  ;(document.body ?? document.documentElement).append(popup)

  let current: { el: HTMLTextAreaElement; trigger: AssistantTrigger } | null = null
  let rows: Row[] = []
  let active = 0
  /** Suppresses the inserted `@name`/`#name` token itself until it is edited or cleared. */
  let dismissed: {
    el: HTMLTextAreaElement
    ch: AssistantTrigger['ch']
    from: number
    prefix: string
    caret: number
  } | null = null
  let suppressInput: HTMLTextAreaElement | null = null
  const composing = new WeakSet<HTMLTextAreaElement>()

  const dismissActive = (clearSuppressed: boolean): void => {
    if (clearSuppressed) dismissed = null
    closePopup()
  }

  function closePopup(): void {
    current = null
    rows = []
    active = 0
    popup.hidden = true
    list.replaceChildren()
    foot.textContent = ''
  }

  function dismissCurrent(): void {
    if (current) {
      const { el, trigger } = current
      dismissed = {
        el, ch: trigger.ch, from: trigger.from,
        prefix: el.value.slice(trigger.from, trigger.to), caret: trigger.to,
      }
    } else {
      dismissed = null
    }
    closePopup()
  }

  function dismissInserted(el: HTMLTextAreaElement, trigger: AssistantTrigger, replacement: string): void {
    dismissed = {
      el, ch: trigger.ch, from: trigger.from, prefix: replacement,
      caret: trigger.from + replacement.length,
    }
  }

  function setActive(index: number): void {
    active = index
    for (const node of Array.from(list.querySelectorAll<HTMLElement>('.assistant-completion-item'))) {
      const on = Number(node.dataset.index) === active
      if (on) {
        node.dataset.active = '1'
        node.setAttribute('aria-selected', 'true')
        node.scrollIntoView?.({ block: 'nearest' })
      } else {
        delete node.dataset.active
        node.setAttribute('aria-selected', 'false')
      }
    }
  }

  function move(delta: number): void {
    if (rows.length === 0) return
    let next = active
    for (let step = 0; step < rows.length; step++) {
      next = (next + delta + rows.length) % rows.length
      if (!rows[next]?.disabled) {
        setActive(next)
        return
      }
    }
  }

  function renderRows(trigger: AssistantTrigger): void {
    list.replaceChildren()
    if (rows.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'assistant-completion-empty'
      empty.textContent = t(
        trigger.ch === '#' ? 'ui.ai.complete.tagEmpty' : trigger.ch === '/' ? 'ui.ai.complete.skillEmpty' : 'ui.ai.complete.empty',
      )
      list.append(empty)
    } else {
      let lastGroup = ''
      rows.forEach((row, i) => {
        const group = groupTitle(row.group)
        if (group && group !== lastGroup) {
          lastGroup = group
          const head = document.createElement('div')
          head.className = 'assistant-completion-group'
          head.textContent = group
          list.append(head)
        }
        const item = document.createElement('div')
        item.className = 'assistant-completion-item'
        item.id = `assistant-completion-option-${i}`
        item.dataset.index = String(i)
        item.setAttribute('role', 'option')
        item.setAttribute('aria-selected', i === active ? 'true' : 'false')
        if (i === active) item.dataset.active = '1'
        if (row.disabled) item.setAttribute('aria-disabled', 'true')
        const ico = document.createElement('span')
        ico.className = 'assistant-completion-ico'
        if (row.icon) renderIcon(ico, row.icon, 'circle-help', 'sm')
        else if (row.icon !== undefined) {
          // Empty string reserves the identity slot without inventing an icon.
        } else {
          ico.textContent = '·'
        }
        if (row.description !== undefined || row.badge !== undefined) {
          item.classList.add('assistant-completion-item--skill')
          const main = document.createElement('span')
          main.className = 'assistant-completion-main'
          const label = document.createElement('span')
          label.className = 'assistant-completion-label ui-ellipsis'
          renderLabel(label, row)
          const desc = document.createElement('span')
          desc.className = 'assistant-completion-desc ui-ellipsis'
          desc.textContent = [row.description, row.hint]
            .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
            .join(' · ')
          main.append(label, desc)
          const badge = document.createElement('span')
          badge.className = 'assistant-completion-badge ui-ellipsis'
          badge.textContent = row.badge ?? ''
          item.append(ico, main, badge)
        } else {
          const label = document.createElement('span')
          label.className = 'assistant-completion-label ui-ellipsis'
          renderLabel(label, row)
          const hint = document.createElement('span')
          hint.className = 'assistant-completion-hint ui-ellipsis'
          hint.textContent = row.hint ?? ''
          item.append(ico, label, hint)
        }
        if (row.keyHint) {
          const key = document.createElement('span')
          key.className = 'assistant-completion-key'
          key.textContent = row.keyHint
          item.append(key)
        }
        item.addEventListener('mouseenter', () => {
          if (active !== i) setActive(i)
        })
        item.addEventListener('mousedown', (e) => {
          e.preventDefault()
          e.stopPropagation()
          if (e.button === 0) choose(i)
        })
        item.addEventListener('click', (e) => {
          e.preventDefault()
          e.stopPropagation()
          choose(i)
        })
        list.append(item)
      })
    }
    foot.textContent = t(
      trigger.ch === '/'
        ? 'ui.ai.complete.skillHint'
        : trigger.ch === '#' && trigger.tagAction ? 'ui.ai.complete.tagHint' : 'ui.ai.complete.hint',
    )
  }

  function positionPopup(el: HTMLTextAreaElement, trigger: AssistantTrigger, box: HTMLElement): void {
    const { vw, vh, rect } = fixedSpace(box)
    const pad = 8
    const gap = 6
    const width = Math.min(360, Math.max(0, vw - pad * 2))
    if (width > 0) box.style.width = CSS.px(width).toString()
    const listMax = Math.max(40, Math.min(260, vh - pad * 2 - 36))
    list.style.maxHeight = CSS.px(listMax).toString()
    const caret = caretRect(el, trigger.to)
    const elRect = el.getBoundingClientRect()
    const anchor: Rect = caret ?? {
      left: elRect.left,
      top: elRect.bottom,
      right: elRect.left,
      bottom: elRect.bottom,
    }
    const placed = placeNear({
      boxW: box.offsetWidth || width || 320,
      boxH: box.offsetHeight,
      vw,
      vh,
      anchor: rect(anchor),
      side: 'below',
      align: 'left',
      gap,
      pad,
    })
    box.style.left = CSS.px(Math.round(placed.left)).toString()
    box.style.top = CSS.px(Math.round(placed.top)).toString()
    box.dataset.placement = placed.flipped ? 'above' : 'below'
  }

  function applyValue(el: HTMLTextAreaElement, next: { value: string; caret: number }): void {
    el.value = next.value
    el.setSelectionRange(next.caret, next.caret)
    if (document.activeElement !== el) el.focus({ preventScroll: true })
    suppressInput = el
    try {
      el.dispatchEvent(new Event('input', { bubbles: true }))
    } finally {
      if (suppressInput === el) suppressInput = null
    }
  }

  function choose(index: number): void {
    const state = current
    if (!state) return
    const row = rows[index]
    if (!row || row.disabled) return
    const el = state.el
    const trigger = state.trigger
    const action = assistantPickAction(trigger, row)
    if (!action) return
    if (action.kind === 'complete-tag' || action.kind === 'complete-skill') {
      const next = assistantReplaceRange(el.value, trigger.from, trigger.to, action.replacement)
      if (!next) {
        closePopup()
        return
      }
      // Keep the completed token (`#标签名` / `/技能名`) from immediately re-opening the list while
      // the user continues typing after it.
      dismissInserted(el, trigger, action.replacement)
      closePopup()
      applyValue(el, next)
      return
    }
    // 先收起并标记完成态，再派发添加事件：事件引起的重绘/同步不能在插入后把浮层重新点亮。
    const event = new CustomEvent<AssistantAddDetail>(ASSISTANT_ADD_EVENT, {
      cancelable: true,
      detail: action.detail,
    })
    dismissInserted(el, trigger, action.replacement)
    closePopup()
    el.dispatchEvent(event)
    if (!event.defaultPrevented) return
    const next = assistantReplaceRange(el.value, trigger.from, trigger.to, action.replacement)
    if (!next) return
    // Keep the readable @reference in place and do not reopen the candidate list.
    dismissInserted(el, trigger, action.replacement)
    applyValue(el, next)
  }

  function pickActive(): void {
    if (rows.length === 0) {
      dismissCurrent()
      return
    }
    const row = rows[active]
    if (!row || row.disabled) return
    choose(active)
  }

  function sync(el: HTMLTextAreaElement): void {
    if (!isQuestion(el) || !usable(el)) {
      if (current?.el === el) closePopup()
      return
    }
    if (el.selectionStart !== el.selectionEnd) {
      if (current?.el === el) closePopup()
      return
    }
    const caret = el.selectionStart
    if (caret === null) {
      if (current?.el === el) closePopup()
      return
    }
    const trigger = assistantTriggerAt(el.value, caret, { composing: composing.has(el) })
    if (!trigger) {
      if (dismissed && (dismissed.el !== el || !el.value.includes(dismissed.prefix))) dismissed = null
      if (current?.el === el) closePopup()
      return
    }
    if (dismissed) {
      const token = el.value.slice(trigger.from, trigger.to)
      const sameCh = dismissed.el === el && dismissed.ch === trigger.ch
      const exactOrDeleting = sameCh
        && trigger.from === dismissed.from
        && (token === dismissed.prefix || dismissed.prefix.startsWith(token))
      if (exactOrDeleting) {
        closePopup()
        return
      }
      dismissed = null
    }
    let nextRows: Row[]
    try {
      const input = trigger.ch === '/' && trigger.from === 0 ? el : undefined
      nextRows = opts.source(trigger.ch, trigger.query, input)
    } catch {
      nextRows = []
    }
    if (trigger.ch === '/' && nextRows.length === 0) {
      // `/usr` 这类路径片段没有命中技能时不弹空菜单，保持普通正文输入
      dismissed = null
      if (current?.el === el) closePopup()
      return
    }
    const keyChanged =
      !current ||
      current.el !== el ||
      current.trigger.ch !== trigger.ch ||
      current.trigger.from !== trigger.from ||
      current.trigger.query !== trigger.query ||
      current.trigger.tagAction !== trigger.tagAction
    if (keyChanged) active = 0
    current = { el, trigger }
    rows = nextRows
    if (active < 0 || active >= rows.length) active = 0
    if (rows[active]?.disabled) {
      const firstEnabled = rows.findIndex((row) => !row.disabled)
      active = firstEnabled >= 0 ? firstEnabled : 0
    }
    renderRows(trigger)
    if (popup.hidden) {
      popup.hidden = false
      registerOverlayRoot(popup)
    }
    positionPopup(el, trigger, popup)
  }

  const onInput = (e: Event): void => {
    if (!isQuestion(e.target)) return
    const el = e.target
    if (suppressInput === el) {
      suppressInput = null
      return
    }
    const input = e as InputEvent
    if (composing.has(el) || input.isComposing === true) {
      if (current?.el === el) closePopup()
      return
    }
    sync(el)
  }

  const onKeydown = (e: KeyboardEvent): void => {
    if (!isQuestion(e.target)) return
    const el = e.target
    if (!current || current.el !== el || popup.hidden) return
    if (e.isComposing || composing.has(el) || e.keyCode === 229) return
    // 空格结束当前候选：让空格正常落进正文，但本段 @ 查询不再重新弹出。
    if (e.key === ' ' || e.key === 'Spacebar') {
      dismissCurrent()
      return
    }
    const action = assistantCompletionKey({
      key: e.key,
      isComposing: false,
      keyCode: e.keyCode,
      shiftKey: e.shiftKey,
    })
    if (action === 'ignore' || action === 'pass') return
    e.preventDefault()
    e.stopPropagation()
    e.stopImmediatePropagation()
    if (action === 'up' || action === 'tab-prev') move(-1)
    else if (action === 'down' || action === 'tab-next') move(1)
    else if (action === 'close') dismissCurrent()
    else if (action === 'pick') pickActive()
  }

  const onCompositionStart = (e: CompositionEvent): void => {
    if (!isQuestion(e.target)) return
    const el = e.target
    composing.add(el)
    if (current?.el === el) closePopup()
  }

  const onCompositionEnd = (e: CompositionEvent): void => {
    if (!isQuestion(e.target)) return
    const el = e.target
    composing.delete(el)
    sync(el)
  }

  const onFocusOut = (e: FocusEvent): void => {
    if (!isQuestion(e.target) || !current || current.el !== e.target) return
    const related = e.relatedTarget
    if (related instanceof Node && popup.contains(related)) return
    dismissCurrent()
  }

  const onPointerDown = (e: Event): void => {
    if (!current || popup.hidden) return
    const target = e.target
    if (!(target instanceof Node)) return
    if (popup.contains(target)) return
    // 点空白（含 textarea 内空白）先收起并抑制当前触发串，不靠点击/选区事件重新点亮。
    dismissCurrent()
  }

  const onWindowBlur = (): void => {
    if (current) dismissCurrent()
  }

  const onClick = (e: MouseEvent): void => {
    if (!isQuestion(e.target)) return
    if (current && current.el === e.target) sync(e.target)
  }

  const onKeyup = (e: KeyboardEvent): void => {
    if (!isQuestion(e.target) || !current || current.el !== e.target) return
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) sync(e.target)
  }

  const onSelectionChange = (): void => {
    if (!current || popup.hidden) return
    if (document.activeElement === current.el) sync(current.el)
  }

  const onScroll = (e: Event): void => {
    if (!current || popup.hidden) return
    const target = e.target
    if (target instanceof Node && popup.contains(target)) return
    if (!usable(current.el)) closePopup()
    else positionPopup(current.el, current.trigger, popup)
  }

  const onResize = (): void => {
    if (!current || popup.hidden) return
    if (!usable(current.el)) closePopup()
    else positionPopup(current.el, current.trigger, popup)
  }

  document.addEventListener('input', onInput, true)
  document.addEventListener('keydown', onKeydown, true)
  document.addEventListener('compositionstart', onCompositionStart, true)
  document.addEventListener('compositionend', onCompositionEnd, true)
  document.addEventListener('focusout', onFocusOut, true)
  document.addEventListener('pointerdown', onPointerDown, true)
  document.addEventListener('mousedown', onPointerDown, true)
  document.addEventListener('click', onClick, true)
  document.addEventListener('keyup', onKeyup, true)
  document.addEventListener('selectionchange', onSelectionChange)
  document.addEventListener('scroll', onScroll, true)
  window.addEventListener('resize', onResize)
  window.addEventListener('blur', onWindowBlur)

  activeDismiss = dismissActive
  return () => {
    document.removeEventListener('input', onInput, true)
    document.removeEventListener('keydown', onKeydown, true)
    document.removeEventListener('compositionstart', onCompositionStart, true)
    document.removeEventListener('compositionend', onCompositionEnd, true)
    document.removeEventListener('focusout', onFocusOut, true)
    document.removeEventListener('pointerdown', onPointerDown, true)
    document.removeEventListener('mousedown', onPointerDown, true)
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('keyup', onKeyup, true)
    document.removeEventListener('selectionchange', onSelectionChange)
    document.removeEventListener('scroll', onScroll, true)
    window.removeEventListener('resize', onResize)
    window.removeEventListener('blur', onWindowBlur)
    if (activeDismiss === dismissActive) activeDismiss = null
    closePopup()
    popup.remove()
    dismissed = null
    suppressInput = null
  }
}
