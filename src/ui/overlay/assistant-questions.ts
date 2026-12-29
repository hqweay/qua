/**
 * AI 向用户提问：输入框上方的内联作答面板 + 历史/引导中的纯文本问答。
 *
 * - 模型提供的文本只用 textContent 写入，绝不拼 HTML。
 * - 作答面板只渲染当前一题（多问题显示 1/N），自定义回答复用聊天输入框。
 * - 提交后不再保留交互卡片：问题与回答以纯文本留在会话记录里。
 */
import { t } from '../../core/infra/msg.ts'
import {
  formatAiQuestionAnsweredText,
  type AiQuestionCard,
  type AiQuestionItem,
  type AiQuestionReason,
  type AiQuestionStatus,
} from '../../core/ai/question.ts'
import { renderIcon } from '../../view/icons.ts'

let questionPanelSeq = 0

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.textContent = text
  node.className = cls
  return node
}

function statusDetail(status: AiQuestionStatus, reason: AiQuestionReason | undefined): string {
  if (status === 'pending') return t('ui.ai.question.hint')
  if (status === 'answered') return ''
  if (reason === 'timeout') return t('ui.ai.question.detail.timeout')
  if (status === 'expired') return t('ui.ai.question.detail.expired')
  if (reason === 'session-changed') return t('ui.ai.question.detail.sessionChanged')
  if (reason === 'stopped') return t('ui.ai.question.detail.stopped')
  return t('ui.ai.question.detail.cancelled')
}

/** 单张提问卡的纯文本：已答为「问题\n回答」多题空行分隔；取消/过期附状态说明。 */
export function formatQuestionCardPlainText(card: AiQuestionCard): string {
  if (card.status === 'answered' && card.answers?.length) {
    const answered = formatAiQuestionAnsweredText(card.questions, card.answers)
    if (answered !== '') return answered
  }
  const questions = card.questions.map(question => question.question).join('\n\n')
  const detail = statusDetail(card.status, card.reason)
  if (detail === '') return questions
  return questions === '' ? detail : `${questions}\n${detail}`
}

/** 行内容器里的提问面板：同一题只更新选中/禁用态，不重建控件，避免键盘焦点丢失。 */
export interface QuestionPanelState {
  card: AiQuestionCard
  questionIndex: number
  selected: ReadonlySet<string>
  custom: string
  collapsed: boolean
  submitting: boolean
}

export interface QuestionPanelCallbacks {
  onSelectOption: (index: number, checked: boolean) => void
  onToggleCollapse: () => void
  onCancel: () => void
}

export class QuestionPanelView {
  readonly root: HTMLElement
  private readonly callbacks: QuestionPanelCallbacks
  private readonly namePrefix = `batch-question-${++questionPanelSeq}`
  private key = ''
  private optionInputs: HTMLInputElement[] = []
  private optionRows: HTMLElement[] = []
  private toggleBtn: HTMLButtonElement | null = null
  private cancelBtn: HTMLButtonElement | null = null
  private collapsedText: HTMLElement | null = null

  constructor(callbacks: QuestionPanelCallbacks) {
    this.callbacks = callbacks
    this.root = el('section', '', 'batch-question-card batch-question-panel')
    this.root.setAttribute('role', 'group')
    this.root.setAttribute('aria-live', 'polite')
    this.root.setAttribute('aria-label', t('ui.ai.question.cardLabel'))
    this.root.dataset.status = 'pending'
  }

  render(state: QuestionPanelState): void {
    const card = state.card
    const qi = Math.max(0, Math.min(state.questionIndex, card.questions.length - 1))
    const question = card.questions[qi]!
    const key = `${card.id}\u0000${qi}\u0000${card.questions.length}`
    if (key !== this.key) {
      this.key = key
      this.build(card, question, qi)
    }
    this.root.dataset.questionId = card.id
    this.root.dataset.status = 'pending'
    this.root.dataset.collapsed = state.collapsed ? '1' : '0'
    this.root.dataset.submitting = state.submitting ? '1' : '0'
    if (this.toggleBtn) {
      this.toggleBtn.setAttribute('aria-expanded', String(!state.collapsed))
      const label = state.collapsed ? t('ui.ai.question.expand') : t('ui.ai.question.collapse')
      this.toggleBtn.title = label
      this.toggleBtn.dataset.tip = label
    }
    if (this.collapsedText) {
      this.collapsedText.hidden = !state.collapsed
      this.collapsedText.textContent = question.question
    }
    if (this.cancelBtn) {
      this.cancelBtn.disabled = state.submitting
    }
    for (let i = 0; i < this.optionInputs.length; i++) {
      const input = this.optionInputs[i]!
      const row = this.optionRows[i]!
      const checked = state.selected.has(input.value)
      input.checked = checked
      input.disabled = state.submitting
      row.classList.toggle('is-selected', checked)
    }
  }

  focusOption(): void {
    const target = this.optionInputs.find(input => !input.disabled && input.checked)
      ?? this.optionInputs.find(input => !input.disabled)
    target?.focus({ preventScroll: true })
  }

  private build(card: AiQuestionCard, question: AiQuestionItem, qi: number): void {
    this.root.replaceChildren()
    this.optionInputs = []
    this.optionRows = []
    const head = el('header', '', 'batch-question-head')
    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'batch-question-toggle'
    toggle.setAttribute('aria-expanded', 'true')
    const title = el('span', question.header ?? t('ui.ai.question.title'), 'batch-question-head-title')
    const collapsedText = el('span', question.question, 'batch-question-collapsed-text ui-ellipsis')
    collapsedText.hidden = true
    const count = el('span', `${qi + 1}/${card.questions.length}`, 'batch-question-count')
    count.hidden = card.questions.length <= 1
    const chev = el('span', '', 'batch-question-chev')
    chev.setAttribute('aria-hidden', 'true')
    renderIcon(chev, 'lucide:chevron-down', 'chevron-down', 'sm')
    toggle.append(title, collapsedText, count, chev)
    toggle.addEventListener('click', () => this.callbacks.onToggleCollapse())
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'batch-question-cancel'
    cancel.setAttribute('aria-label', t('ui.ai.question.cancel'))
    cancel.title = t('ui.ai.question.cancel')
    cancel.dataset.tip = t('ui.ai.question.cancel')
    renderIcon(cancel, 'lucide:x', 'x', 'sm')
    cancel.addEventListener('click', event => {
      event.preventDefault()
      event.stopPropagation()
      this.callbacks.onCancel()
    })
    head.append(toggle, cancel)
    this.toggleBtn = toggle
    this.cancelBtn = cancel
    this.collapsedText = collapsedText

    const body = el('div', '', 'batch-question-panel-body')
    body.append(el('div', question.question, 'batch-question-text'))
    if (question.options.length > 0) {
      const group = el('div', '', 'batch-question-options')
      group.setAttribute('role', question.multiple ? 'group' : 'radiogroup')
      group.setAttribute('aria-label', question.header ? `${question.header} · ${question.question}` : question.question)
      const name = `${this.namePrefix}-${qi}`
      question.options.forEach((option, index) => {
        const row = el('label', '', 'batch-question-option')
        const input = document.createElement('input')
        input.type = question.multiple ? 'checkbox' : 'radio'
        input.name = name
        input.value = option.label
        input.addEventListener('change', () => {
          this.callbacks.onSelectOption(index, input.checked)
        })
        const bodySpan = el('span', '', 'batch-question-option-body')
        bodySpan.append(el('span', option.label, 'batch-question-option-label'))
        if (option.description) bodySpan.append(el('span', option.description, 'batch-question-option-desc'))
        const shortcut = el('kbd', `Alt+${index + 1}`, 'batch-question-shortcut')
        row.append(input, bodySpan, shortcut)
        group.append(row)
        this.optionInputs.push(input)
        this.optionRows.push(row)
      })
      body.append(group)
    }
    if (question.multiple) {
      body.append(el('div', t('ui.ai.question.multipleHint'), 'batch-question-multiple-hint'))
    }
    this.root.append(head, body)
  }
}

/** 历史/引导中断记录里的提问纯文本组（非交互）。 */
export function renderQuestionCards(cards: readonly AiQuestionCard[]): HTMLElement | null {
  if (cards.length === 0) return null
  const box = el('div', '', 'batch-msg-questions batch-msg-questions-plain')
  for (const card of cards) {
    const text = formatQuestionCardPlainText(card)
    if (text === '') continue
    const block = el('div', text, 'batch-question-plain')
    block.dataset.questionId = card.id
    box.append(block)
  }
  return box.childElementCount > 0 ? box : null
}
