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

const OPTION_LABEL = {
  off: 'ui.ai.reasoning.off',
  low: 'ui.ai.reasoning.low',
  medium: 'ui.ai.reasoning.medium',
  high: 'ui.ai.reasoning.high',
  max: 'ui.ai.reasoning.max',
} as const satisfies Record<ReasoningOptionId, string>

function defaultLabel(capability: ReasoningCapability): string {
  return t(capability.status === 'unsupported' ? 'ui.ai.reasoning.defaultUnsupported' : 'ui.ai.reasoning.default')
}

function optionLabel(capability: ReasoningCapability, id: ReasoningOptionId, fields: Record<string, unknown>): string {
  const base = t(OPTION_LABEL[id])
  if (capability.status !== 'unknown') return base
  const keys = Object.keys(fields)
  return keys.length ? `${base} · ${keys.join('/')}` : base
}

function tipFor(capability: ReasoningCapability): string {
  if (capability.status === 'unsupported') return t('ui.ai.reasoning.unsupportedTip')
  const params = capability.params.join(', ') || 'reasoning_effort'
  if (capability.status === 'unknown') return t('ui.ai.reasoning.unknownTip', { params })
  return t('ui.ai.reasoning.tip', { params })
}

/** 挂到 BatchCard 预留的 `[data-assistant-slot='reasoning']`；只建自己的下拉，不碰兄弟工具。 */
export function mountAssistantReasoning(slot: HTMLElement, source: AssistantReasoningSource): AssistantReasoningView {
  const root = document.createElement('span')
  root.className = 'assistant-reasoning'
  const label = document.createElement('span')
  label.className = 'assistant-reasoning-label'
  label.textContent = t('ui.ai.reasoning.label')
  let select: HTMLSelectElement | undefined
  let optionsKey = ''
  let locked = false
  const refresh = (disabled: boolean) => {
    locked = disabled
    const { capability, selected } = source.state()
    if (!capability) {
      root.hidden = true
      return
    }
    root.hidden = false
    root.dataset.status = capability.status
    const current = capability.options.some(option => option.id === selected) ? selected : ''
    const tip = tipFor(capability)
    root.dataset.tip = tip
    root.title = tip
    const effectiveDisabled = locked || capability.status === 'unsupported'
    const nextKey = JSON.stringify([
      capability.status,
      defaultLabel(capability),
      capability.options.map(option => [option.id, optionLabel(capability, option.id, option.fields)]),
    ])
    if (!select || nextKey !== optionsKey) {
      const next = pickOne({
        options: capability.options.map(option => ({
          value: option.id,
          label: optionLabel(capability, option.id, option.fields),
        })),
        value: current,
        placeholder: { value: '', label: defaultLabel(capability) },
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
      else root.append(label, next)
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
