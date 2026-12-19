import { t } from '../../core/infra/msg.ts'
import type { ReasoningCapability, ReasoningOptionId } from '../../core/ai/reasoning.ts'
import { pickOne } from '../chrome/pick-one.ts'

export interface AssistantReasoningState {
  capability: ReasoningCapability | null
  selected: string
}

export interface AssistantReasoningSource {
  state: () => AssistantReasoningState
  select: (value: string) => void
}

export interface AssistantReasoningView {
  refresh: (disabled: boolean) => void
  destroy: () => void
}

export interface AssistantReasoningChoice {
  value: string
  label: string
  tip: string
}

const OPTION_LABEL = {
  off: 'ui.ai.reasoning.off',
  minimal: 'ui.ai.reasoning.minimal',
  low: 'ui.ai.reasoning.low',
  medium: 'ui.ai.reasoning.medium',
  high: 'ui.ai.reasoning.high',
  xhigh: 'ui.ai.reasoning.xhigh',
  max: 'ui.ai.reasoning.max',
} as const

const OPTION_SHORT_LABEL = {
  off: 'ui.ai.reasoning.shortOff',
  minimal: 'ui.ai.reasoning.minimal',
  low: 'ui.ai.reasoning.low',
  medium: 'ui.ai.reasoning.medium',
  high: 'ui.ai.reasoning.high',
  xhigh: 'ui.ai.reasoning.xhigh',
  max: 'ui.ai.reasoning.max',
} as const

function reasoningOptionBaseLabel(id: ReasoningOptionId): string {
  if (id.startsWith('variant:')) {
    const variant = id.slice('variant:'.length)
    return variant || id
  }
  const key = OPTION_LABEL[id as keyof typeof OPTION_LABEL]
  return key ? t(key) : id
}

function reasoningShortBaseLabel(id: ReasoningOptionId): string {
  if (id.startsWith('variant:')) {
    const variant = id.slice('variant:'.length)
    return variant || id
  }
  const key = OPTION_SHORT_LABEL[id as keyof typeof OPTION_SHORT_LABEL]
  return key ? t(key) : id
}

export function reasoningDefaultLabel(capability: ReasoningCapability): string {
  return t(capability.status === 'unsupported' ? 'ui.ai.reasoning.defaultUnsupported' : 'ui.ai.reasoning.default')
}

export function reasoningOptionLabel(capability: ReasoningCapability, id: ReasoningOptionId, fields: Record<string, unknown>): string {
  const base = reasoningOptionBaseLabel(id)
  if (capability.status !== 'unknown') return base
  const keys = Object.keys(fields)
  return keys.length ? `${base} · ${keys.join('/')}` : base
}

export function reasoningTip(capability: ReasoningCapability): string {
  if (capability.status === 'unsupported') return t('ui.ai.reasoning.unsupportedTip')
  const params = capability.params.join(', ') || 'reasoning_effort'
  if (capability.status === 'unknown') return t('ui.ai.reasoning.unknownTip', { params })
  return t('ui.ai.reasoning.tip', { params })
}

/** Trigger 后缀只显示短词；真正的选项列表在模型选择器右栏。 */
export function reasoningShortLabel(state: AssistantReasoningState): string {
  const capability = state.capability
  if (!capability || capability.status === 'unsupported' || capability.options.length === 0) return ''
  const chosen = capability.options.find(option => option.id === state.selected)
  return chosen ? reasoningShortBaseLabel(chosen.id) : t('ui.ai.reasoning.shortDefault')
}

/** 思考档位列：默认项恒在首位，不支持/无选项时返回空列表由调用方显示安静说明。 */
export function reasoningChoices(state: AssistantReasoningState): AssistantReasoningChoice[] {
  const capability = state.capability
  if (!capability || capability.status === 'unsupported' || capability.options.length === 0) return []
  const tip = reasoningTip(capability)
  const choices: AssistantReasoningChoice[] = [
    { value: '', label: t('ui.ai.reasoning.shortDefault'), tip: `${reasoningDefaultLabel(capability)} · ${tip}` },
  ]
  for (const option of capability.options) {
    const label = reasoningOptionBaseLabel(option.id)
    const full = reasoningOptionLabel(capability, option.id, option.fields)
    choices.push({
      value: option.id,
      label,
      tip: full === label ? tip : `${full} · ${tip}`,
    })
  }
  return choices
}

/**
 * 兼容垫片：原生 `.assistant-reasoning-select` 留在隐藏槽位里供旧断言读取值与选项，
 * 实际交互由模型选择器右栏与触发按钮后缀承担。
 */
export function mountAssistantReasoning(slot: HTMLElement, source: AssistantReasoningSource): AssistantReasoningView {
  const root = document.createElement('span')
  root.className = 'assistant-reasoning'
  root.hidden = true
  let select: HTMLSelectElement | undefined
  let optionsKey = ''
  let locked = false

  const refresh = (disabled: boolean) => {
    locked = disabled
    root.hidden = true
    const { capability, selected } = source.state()
    if (!capability) {
      optionsKey = ''
      if (select) select.disabled = true
      return
    }
    const current = capability.options.some(option => option.id === selected) ? selected : ''
    const tip = reasoningTip(capability)
    const effectiveDisabled = disabled || capability.status === 'unsupported'
    root.dataset.status = capability.status
    root.dataset.tip = tip
    const nextKey = JSON.stringify([
      capability.status,
      reasoningDefaultLabel(capability),
      capability.options.map(option => [option.id, reasoningOptionLabel(capability, option.id, option.fields)]),
    ])
    if (!select || nextKey !== optionsKey) {
      const next = pickOne({
        options: capability.options.map(option => ({
          value: option.id,
          label: reasoningOptionLabel(capability, option.id, option.fields),
        })),
        value: current,
        placeholder: { value: '', label: reasoningDefaultLabel(capability) },
        onChange: value => {
          source.select(value)
          refresh(locked)
        },
        className: 'assistant-reasoning-select',
        ariaLabel: t('ui.ai.reasoning.label'),
        disabled: effectiveDisabled,
      })
      next.dataset.tip = tip
      next.title = tip
      if (select) select.replaceWith(next)
      else root.append(next)
      select = next
      optionsKey = nextKey
    } else {
      select.value = current
      select.disabled = effectiveDisabled
      select.dataset.tip = tip
      select.title = tip
    }
  }

  slot.replaceChildren(root)
  refresh(false)
  return {
    refresh,
    destroy: () => {
      root.remove()
    },
  }
}
