import { t } from '../../core/infra/msg.ts'
import { ASSISTANT_ADD_EVENT, type AssistantAddDetail } from '../../core/ai/assistant-material.ts'
import { renderIcon } from '../../view/icons.ts'
import { placeNear } from '../../view/place.ts'
import { groupTitle } from './group-titles.ts'
import type { Row } from './layers.ts'
import {
  assistantCompletionKey,
  assistantPickAction,
  assistantReplaceRange,
  assistantTriggerAt,
  type AssistantTrigger,
} from './assistant-completion-logic.ts'

export interface AssistantCompletionOptions {
  source: (ch: '@' | '#', query: string) => Row[]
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
  let dismissed: { el: HTMLTextAreaElement; ch: AssistantTrigger['ch']; from: number } | null = null
  let suppressInput: HTMLTextAreaElement | null = null
  const composing = new WeakSet<HTMLTextAreaElement>()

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
      dismissed = { el: current.el, ch: current.trigger.ch, from: current.trigger.from }
    }
    closePopup()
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
      empty.textContent = t(trigger.ch === '#' ? 'ui.ai.complete.tagEmpty' : 'ui.ai.complete.empty')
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
        const label = document.createElement('span')
        label.className = 'assistant-completion-label ui-ellipsis'
        renderLabel(label, row)
        const hint = document.createElement('span')
        hint.className = 'assistant-completion-hint ui-ellipsis'
        hint.textContent = row.hint ?? ''
        item.append(ico, label, hint)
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
    foot.textContent = t(trigger.ch === '#' && trigger.tagAction ? 'ui.ai.complete.tagHint' : 'ui.ai.complete.hint')
  }

  function positionPopup(el: HTMLTextAreaElement, trigger: AssistantTrigger, box: HTMLElement): void {
    const vw = window.innerWidth || document.documentElement.clientWidth || 0
    const vh = window.innerHeight || document.documentElement.clientHeight || 0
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
    const measured = box.getBoundingClientRect()
    const placed = placeNear({
      boxW: measured.width || width || 320,
      boxH: measured.height,
      vw,
      vh,
      anchor,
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
    if (action.kind === 'complete-tag') {
      const next = assistantReplaceRange(el.value, trigger.from, trigger.to, action.replacement)
      if (!next) return
      // Keep the completed `#标签名` from immediately re-opening the list while
      // the user continues typing the batch instruction.
      dismissed = { el, ch: trigger.ch, from: trigger.from }
      closePopup()
      applyValue(el, next)
      return
    }
    const event = new CustomEvent<AssistantAddDetail>(ASSISTANT_ADD_EVENT, {
      cancelable: true,
      detail: action.detail,
    })
    el.dispatchEvent(event)
    if (!event.defaultPrevented) {
      closePopup()
      return
    }
    const next = assistantReplaceRange(el.value, trigger.from, trigger.to, '')
    closePopup()
    if (next) applyValue(el, next)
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
      dismissed = null
      if (current?.el === el) closePopup()
      return
    }
    if (dismissed && dismissed.el === el && dismissed.ch === trigger.ch && dismissed.from === trigger.from) {
      closePopup()
      return
    }
    if (dismissed && (dismissed.el !== el || dismissed.ch !== trigger.ch || dismissed.from !== trigger.from)) {
      dismissed = null
    }
    let nextRows: Row[]
    try {
      nextRows = opts.source(trigger.ch, trigger.query)
    } catch {
      nextRows = []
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
    popup.hidden = false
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
    const action = assistantCompletionKey({
      key: e.key,
      isComposing: e.isComposing || composing.has(el),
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
    closePopup()
  }

  const onMouseDown = (e: MouseEvent): void => {
    if (!current || popup.hidden) return
    const target = e.target
    if (!(target instanceof Node)) return
    if (popup.contains(target) || target === current.el) return
    dismissCurrent()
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
    if (!current.el.isConnected) closePopup()
    else positionPopup(current.el, current.trigger, popup)
  }

  const onResize = (): void => {
    if (!current || popup.hidden) return
    if (!current.el.isConnected) closePopup()
    else positionPopup(current.el, current.trigger, popup)
  }

  document.addEventListener('input', onInput, true)
  document.addEventListener('keydown', onKeydown, true)
  document.addEventListener('compositionstart', onCompositionStart, true)
  document.addEventListener('compositionend', onCompositionEnd, true)
  document.addEventListener('focusout', onFocusOut, true)
  document.addEventListener('mousedown', onMouseDown, true)
  document.addEventListener('click', onClick, true)
  document.addEventListener('keyup', onKeyup, true)
  document.addEventListener('selectionchange', onSelectionChange)
  document.addEventListener('scroll', onScroll, true)
  window.addEventListener('resize', onResize)

  return () => {
    document.removeEventListener('input', onInput, true)
    document.removeEventListener('keydown', onKeydown, true)
    document.removeEventListener('compositionstart', onCompositionStart, true)
    document.removeEventListener('compositionend', onCompositionEnd, true)
    document.removeEventListener('focusout', onFocusOut, true)
    document.removeEventListener('mousedown', onMouseDown, true)
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('keyup', onKeyup, true)
    document.removeEventListener('selectionchange', onSelectionChange)
    document.removeEventListener('scroll', onScroll, true)
    window.removeEventListener('resize', onResize)
    closePopup()
    popup.remove()
    dismissed = null
    suppressInput = null
  }
}
