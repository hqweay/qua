/**
 * 助手输入区的 Agent / 原生模式选择控件（沿用 pickOne 单选原语）。
 *
 * 状态由装配层给出：只列当前可选 Agent；失效选择以占位项明确提示重选，
 * 模式只列真实声明可选的项。发送中由调用方传 disabled 锁定。
 */
import { t } from '../../core/infra/msg.ts'
import { pickOne } from '../chrome/pick-one.ts'

export const ASSISTANT_AGENT_INVALID_VALUE = '__assistant_agent_invalid__'
export const ASSISTANT_AGENT_MODE_INVALID_VALUE = '__assistant_agent_mode_invalid__'

export interface AssistantAgentOptionView {
  value: string
  label: string
  group?: 'builtin' | 'acp'
}

export interface AssistantAgentModeView {
  visible: boolean
  options: readonly { value: string; label: string }[]
  selected: string
  defaultLabel: string
  invalid: boolean
  error: string
}

export interface AssistantAgentViewState {
  visible: boolean
  options: readonly AssistantAgentOptionView[]
  selected: string
  placeholder: string
  invalid: boolean
  error: string
  mode: AssistantAgentModeView
}

export interface AssistantAgentSource {
  state: () => AssistantAgentViewState
  selectAgent: (value: string) => void
  selectMode: (value: string) => void
}

export interface AssistantAgentView {
  refresh: (disabled: boolean) => void
  destroy: () => void
}

function optionSignature(options: readonly { value: string; label: string; group?: string }[]): string {
  return JSON.stringify(options.map(option => [option.value, option.label, option.group ?? '']))
}

export function mountAssistantAgent(slot: HTMLElement, source: AssistantAgentSource): AssistantAgentView {
  const root = document.createElement('div')
  root.className = 'assistant-agent'
  root.dataset.assistantAgent = ''
  const agentSelect = pickOne({
    options: [],
    value: '',
    className: 'assistant-agent-select',
    ariaLabel: t('ui.ai.agent.select'),
    onChange: value => {
      if (value === ASSISTANT_AGENT_INVALID_VALUE) return
      source.selectAgent(value)
      refresh(false)
    },
  })
  agentSelect.dataset.assistantAgentSelect = ''
  const modeSelect = pickOne({
    options: [],
    value: '',
    className: 'assistant-agent-mode-select',
    ariaLabel: t('ui.ai.agent.mode.label'),
    onChange: value => {
      if (value === ASSISTANT_AGENT_MODE_INVALID_VALUE) return
      source.selectMode(value)
      refresh(false)
    },
  })
  modeSelect.dataset.assistantAgentMode = ''
  const error = document.createElement('span')
  error.className = 'assistant-agent-error ui-ellipsis'
  error.setAttribute('role', 'status')
  error.hidden = true
  root.append(agentSelect, modeSelect, error)
  slot.replaceChildren(root)

  let agentKey = ''
  let modeKey = ''
  let disposed = false

  function refresh(disabled: boolean): void {
    if (disposed) return
    const state = source.state()
    root.hidden = !state.visible
    if (!state.visible) {
      agentSelect.disabled = true
      modeSelect.disabled = true
      error.hidden = true
      return
    }
    const placeholder = state.invalid
      ? { value: ASSISTANT_AGENT_INVALID_VALUE, label: state.error || state.placeholder }
      : { value: '', label: state.placeholder }
    const nextAgentKey = JSON.stringify([state.options, placeholder])
    if (nextAgentKey !== agentKey) {
      agentKey = nextAgentKey
      agentSelect.replaceChildren()
      const ph = document.createElement('option')
      ph.value = placeholder.value
      ph.textContent = placeholder.label
      agentSelect.append(ph)
      let lastGroup = ''
      let groupEl: HTMLOptGroupElement | null = null
      for (const option of state.options) {
        const item = document.createElement('option')
        item.value = option.value
        item.textContent = option.label
        if (option.group !== undefined) {
          const groupLabel = t(option.group === 'builtin' ? 'ui.ai.agent.group.builtin' : 'ui.ai.agent.group.acp')
          if (!groupEl || lastGroup !== groupLabel) {
            groupEl = document.createElement('optgroup')
            groupEl.label = groupLabel
            agentSelect.append(groupEl)
            lastGroup = groupLabel
          }
          groupEl.append(item)
        } else {
          groupEl = null
          lastGroup = ''
          agentSelect.append(item)
        }
      }
    }
    agentSelect.value = state.invalid ? ASSISTANT_AGENT_INVALID_VALUE : state.selected
    if (agentSelect.value !== (state.invalid ? ASSISTANT_AGENT_INVALID_VALUE : state.selected)) {
      agentSelect.value = ASSISTANT_AGENT_INVALID_VALUE
    }
    agentSelect.disabled = disabled
    agentSelect.dataset.invalid = state.invalid ? '1' : '0'
    agentSelect.title = state.invalid ? state.error : state.placeholder

    const mode = state.mode
    modeSelect.hidden = !mode.visible
    if (mode.visible) {
      const modeOptions = mode.invalid
        ? [{ value: ASSISTANT_AGENT_MODE_INVALID_VALUE, label: mode.error }, { value: '', label: mode.defaultLabel }, ...mode.options]
        : [{ value: '', label: mode.defaultLabel }, ...mode.options]
      const nextModeKey = optionSignature(modeOptions)
      if (nextModeKey !== modeKey) {
        modeKey = nextModeKey
        modeSelect.replaceChildren()
        for (const option of modeOptions) {
          const item = document.createElement('option')
          item.value = option.value
          item.textContent = option.label
          modeSelect.append(item)
        }
      }
      modeSelect.value = mode.invalid ? ASSISTANT_AGENT_MODE_INVALID_VALUE : mode.selected
      if (modeSelect.value !== (mode.invalid ? ASSISTANT_AGENT_MODE_INVALID_VALUE : mode.selected)) {
        modeSelect.value = ASSISTANT_AGENT_MODE_INVALID_VALUE
      }
      modeSelect.disabled = disabled
      modeSelect.dataset.invalid = mode.invalid ? '1' : '0'
      modeSelect.title = mode.invalid ? mode.error : mode.defaultLabel
    } else {
      modeSelect.disabled = true
      modeSelect.dataset.invalid = '0'
    }

    const message = state.error || (mode.visible ? mode.error : '')
    error.hidden = message === ''
    error.textContent = message
    error.title = message
    root.dataset.invalid = state.invalid || (mode.visible && mode.invalid) ? '1' : '0'
  }

  refresh(false)
  return {
    refresh,
    destroy: () => {
      if (disposed) return
      disposed = true
      root.remove()
    },
  }
}
