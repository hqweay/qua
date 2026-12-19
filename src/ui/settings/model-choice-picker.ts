/**
 * 设置页的模型选择浮层：复用助手模型选择器的分组/搜索/收藏/最近/键盘交互，
 * 但由触发按钮打开并贴按钮下沿（上方放不下时翻到上沿），选择后即收起并归还焦点。
 */
import {
  mountAssistantModelPicker,
  type AssistantModelChoice,
  type AssistantModelPickerHandle,
} from '../overlay/assistant-model-picker.ts'
import type { AssistantReasoningState } from '../overlay/assistant-reasoning.ts'

export interface SettingsModelPickerOptions {
  id: string
  trigger: HTMLElement
  choices: readonly AssistantModelChoice[]
  leading?: readonly AssistantModelChoice[]
  selected: string
  favorites: () => readonly string[]
  recent: () => readonly string[]
  reasoning?: () => AssistantReasoningState | null
  onChoose: (value: string) => void
  onToggleFavorite: (value: string) => void
  onReasoning?: (value: string) => void
  onClose?: () => void
}

export interface SettingsModelPickerHandle {
  refresh: () => void
  close: () => void
  destroy: () => void
}

export function openSettingsModelPicker(opts: SettingsModelPickerOptions): SettingsModelPickerHandle {
  let closed = false
  let handle: AssistantModelPickerHandle | undefined

  const cleanup = (): void => {
    document.removeEventListener('pointerdown', onOutside, true)
    document.removeEventListener('mousedown', onOutside, true)
    document.removeEventListener('focusin', onFocusIn, true)
    document.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('resize', onResize)
    handle?.destroy()
    handle = undefined
  }

  const close = (returnFocus = false): void => {
    if (closed) return
    closed = true
    cleanup()
    opts.onClose?.()
    if (returnFocus && opts.trigger.isConnected) opts.trigger.focus({ preventScroll: true })
  }

  const onOutside = (event: Event): void => {
    if (closed || !handle) return
    const target = event.target
    if (target instanceof Node && (handle.element.contains(target) || opts.trigger.contains(target))) return
    close(false)
  }

  const onFocusIn = (event: FocusEvent): void => {
    if (closed || !handle) return
    const target = event.target
    if (target === document.body || target === document.documentElement) return
    if (target instanceof Node && (handle.element.contains(target) || opts.trigger.contains(target))) return
    close(false)
  }

  const onResize = (): void => {
    if (closed || !handle) return
    handle.positionNear(opts.trigger, { maxWidth: 480, maxHeight: 420 })
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (closed || event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
    event.preventDefault()
    event.stopPropagation()
    close(true)
  }

  handle = mountAssistantModelPicker({
    id: opts.id,
    callbacks: {
      state: () => ({
        models: opts.choices,
        selected: opts.selected,
        reasoning: opts.reasoning?.() ?? null,
        favorites: opts.favorites(),
        recent: opts.recent(),
        leading: opts.leading ?? [],
      }),
      chooseModel: value => {
        if (closed) return
        opts.onChoose(value)
        close(true)
      },
      chooseReasoning: value => {
        if (closed) return
        opts.onReasoning?.(value)
        handle?.refresh()
      },
      toggleFavorite: value => {
        if (closed) return
        opts.onToggleFavorite(value)
        handle?.refresh()
      },
      close: returnFocus => close(returnFocus),
    },
  })
  document.body.append(handle.element)
  handle.open('selected')
  handle.positionNear(opts.trigger, { maxWidth: 480, maxHeight: 420 })
  document.addEventListener('pointerdown', onOutside, true)
  document.addEventListener('mousedown', onOutside, true)
  document.addEventListener('focusin', onFocusIn, true)
  document.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('resize', onResize)

  return {
    refresh: () => {
      if (!closed) handle?.refresh()
    },
    close: () => close(false),
    destroy: () => close(false),
  }
}
