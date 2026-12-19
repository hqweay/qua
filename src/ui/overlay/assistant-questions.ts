/**
 * AI 向用户提问的交互卡片（思源 question 卡片同类，Qua token 样式）。
 *
 * - 所有模型提供的文本只用 textContent 写入，绝不拼 HTML。
 * - radio/checkbox 用原生控件（键盘方向键/空格/Tab 可达）；自定义输入 Enter 提交。
 * - 提交按钮在每题都有选项或非空自定义回答前保持 disabled；提交后禁用控件并保留已选摘要。
 * - 历史卡片（live=false）只读展示；取消/过期卡片禁用控件并说明原因。
 */
import { t } from '../../core/infra/msg.ts'
import {
  AI_QUESTION_CUSTOM_MAX,
  type AiQuestionAnswer,
  type AiQuestionCard,
  type AiQuestionItem,
  type AiQuestionReason,
  type AiQuestionStatus,
} from '../../core/ai/question.ts'
import { renderIcon } from '../../view/icons.ts'

let questionViewSeq = 0

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.textContent = text
  node.className = cls
  return node
}

function statusLabel(status: AiQuestionStatus): string {
  switch (status) {
    case 'pending': return t('ui.ai.question.status.pending')
    case 'answered': return t('ui.ai.question.status.answered')
    case 'cancelled': return t('ui.ai.question.status.cancelled')
    case 'expired': return t('ui.ai.question.status.expired')
  }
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

export interface QuestionCardOptions {
  live?: boolean
  onAnswer?: (id: string, answers: AiQuestionAnswer[]) => boolean
}

interface QuestionControls {
  options: { input: HTMLInputElement; option: HTMLElement }[]
  custom?: HTMLInputElement
}

export class QuestionCardView {
  readonly root: HTMLElement
  private readonly id: string
  private readonly questions: AiQuestionItem[]
  private readonly live: boolean
  private readonly onAnswer?: (id: string, answers: AiQuestionAnswer[]) => boolean
  private readonly selected: Set<string>[]
  private readonly customValues: string[]
  private readonly controls: QuestionControls[] = []
  private readonly statusEl: HTMLElement
  private readonly detailEl: HTMLElement
  private readonly footEl: HTMLElement
  private readonly answersEl: HTMLElement
  private submitBtn: HTMLButtonElement | null = null
  private status: AiQuestionStatus
  private submitting = false

  constructor(card: AiQuestionCard, options: QuestionCardOptions = {}) {
    this.id = card.id
    this.questions = card.questions
    this.live = options.live === true
    this.onAnswer = options.onAnswer
    this.selected = card.questions.map(() => new Set<string>())
    this.customValues = card.questions.map(() => '')
    this.status = card.status
    this.root = el('section', '', 'batch-question-card')
    this.root.dataset.questionId = card.id
    this.root.dataset.status = card.status
    this.root.setAttribute('role', 'group')
    this.root.setAttribute('aria-label', t('ui.ai.question.cardLabel'))

    const head = el('header', '', 'batch-question-head')
    const ico = el('span', '', 'batch-question-head-ico')
    ico.setAttribute('aria-hidden', 'true')
    renderIcon(ico, 'lucide:circle-help', 'circle-help', 'sm')
    this.statusEl = el('span', statusLabel(card.status), 'batch-question-status')
    this.statusEl.dataset.status = card.status
    head.append(ico, el('span', t('ui.ai.question.title'), 'batch-question-head-title'), this.statusEl)
    this.root.append(head)

    const items = el('div', '', 'batch-question-items')
    for (let qi = 0; qi < card.questions.length; qi++) {
      items.append(this.buildQuestion(card.questions[qi]!, qi))
    }
    this.root.append(items)
    this.answersEl = el('div', '', 'batch-question-answers')
    this.answersEl.hidden = true
    this.root.append(this.answersEl)

    const foot = el('footer', '', 'batch-question-foot')
    this.footEl = foot
    this.detailEl = el('div', '', 'batch-question-detail')
    foot.append(this.detailEl)
    if (this.live) {
      const submit = el('button', t('ui.ai.question.submit'), 'batch-question-submit')
      submit.type = 'button'
      submit.addEventListener('click', () => this.submit())
      this.submitBtn = submit
      foot.append(submit)
    }
    this.root.append(foot)

    if (card.status === 'answered') this.applyAnswers(card.answers ?? [])
    if (!this.live || card.status !== 'pending') this.finalize(card.status, card.reason, card.answers)
    else this.refreshPending()
  }

  private buildQuestion(question: AiQuestionItem, qi: number): HTMLElement {
    const item = el('div', '', 'batch-question-item')
    item.dataset.qi = String(qi)
    if (question.header) {
      item.append(el('div', question.header, 'batch-question-item-header'))
    }
    item.append(el('div', question.question, 'batch-question-text'))
    const controls: QuestionControls = { options: [] }
    if (question.options.length > 0) {
      const group = el('div', '', 'batch-question-options')
      if (question.multiple) group.setAttribute('role', 'group')
      else group.setAttribute('role', 'radiogroup')
      group.setAttribute('aria-label', question.header ? `${question.header} · ${question.question}` : question.question)
      const name = `batch-question-${++questionViewSeq}-${qi}`
      for (const option of question.options) {
        const label = el('label', '', 'batch-question-option')
        const input = document.createElement('input')
        input.type = question.multiple ? 'checkbox' : 'radio'
        input.name = name
        input.value = option.label
        input.disabled = !this.live
        input.addEventListener('change', () => {
          if (input.type === 'radio') this.selected[qi] = new Set(input.checked ? [option.label] : [])
          else if (input.checked) this.selected[qi]!.add(option.label)
          else this.selected[qi]!.delete(option.label)
          this.syncOptionState(qi)
          this.refreshPending()
        })
        const body = el('span', '', 'batch-question-option-body')
        body.append(el('span', option.label, 'batch-question-option-label'))
        if (option.description) body.append(el('span', option.description, 'batch-question-option-desc'))
        label.append(input, body)
        group.append(label)
        controls.options.push({ input, option: label })
      }
      item.append(group)
      const multipleHint = el('div', '', 'batch-question-multiple-hint')
      if (question.multiple) {
        multipleHint.textContent = t('ui.ai.question.multipleHint')
        item.append(multipleHint)
      }
    }
    if (question.custom) {
      const input = document.createElement('input')
      input.type = 'text'
      input.className = 'batch-question-custom'
      input.maxLength = AI_QUESTION_CUSTOM_MAX
      input.placeholder = t('ui.ai.question.customPlaceholder')
      input.autocomplete = 'off'
      input.spellcheck = false
      input.disabled = !this.live
      input.setAttribute('aria-label', `${question.question} · ${t('ui.ai.question.customPlaceholder')}`)
      input.addEventListener('input', () => {
        this.customValues[qi] = input.value
        this.refreshPending()
      })
      input.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return
        event.preventDefault()
        if (this.submitBtn && !this.submitBtn.disabled) this.submit()
      })
      item.append(input)
      controls.custom = input
    }
    this.controls[qi] = controls
    return item
  }

  private syncOptionState(qi: number): void {
    const controls = this.controls[qi]
    if (!controls) return
    for (const entry of controls.options) {
      entry.option.classList.toggle('is-selected', entry.input.checked)
    }
  }

  private applyAnswers(answers: readonly AiQuestionAnswer[]): void {
    for (const answer of answers) {
      const controls = this.controls[answer.index]
      if (!controls) continue
      this.selected[answer.index] = new Set(answer.selected)
      this.customValues[answer.index] = answer.custom
      for (const entry of controls.options) entry.input.checked = answer.selected.includes(entry.input.value)
      this.syncOptionState(answer.index)
      if (controls.custom) controls.custom.value = answer.custom
    }
  }

  private allAnswered(): boolean {
    return this.questions.every((_, qi) => {
      const selected = this.selected[qi]?.size ?? 0
      const custom = (this.customValues[qi] ?? '').trim()
      return selected > 0 || custom !== ''
    })
  }

  private refreshPending(): void {
    if (this.status !== 'pending' || !this.submitBtn) return
    this.submitBtn.disabled = this.submitting || !this.allAnswered()
    this.submitBtn.setAttribute('aria-disabled', String(this.submitBtn.disabled))
    const complete = this.allAnswered()
    this.detailEl.textContent = complete ? '' : t('ui.ai.question.hint')
    this.detailEl.dataset.required = complete ? '0' : '1'
    this.detailEl.hidden = complete
  }

  private collectAnswers(): AiQuestionAnswer[] | null {
    if (!this.allAnswered()) return null
    return this.questions.map((question, index) => {
      const picked = this.selected[index] ?? new Set<string>()
      const selected = question.options.map(option => option.label).filter(label => picked.has(label))
      return { index, selected, custom: (this.customValues[index] ?? '').trim() }
    })
  }

  private submit(): void {
    if (!this.live || this.submitting || this.status !== 'pending') return
    if (!this.onAnswer) return
    const answers = this.collectAnswers()
    if (!answers) return
    this.submitting = true
    this.setInputsDisabled(true)
    if (this.submitBtn) {
      this.submitBtn.disabled = true
      this.submitBtn.textContent = t('ui.ai.question.submitting')
    }
    const accepted = this.onAnswer(this.id, answers)
    if (accepted) return
    this.submitting = false
    this.setInputsDisabled(false)
    if (this.submitBtn) this.submitBtn.textContent = t('ui.ai.question.submit')
    this.refreshPending()
  }

  private setInputsDisabled(disabled: boolean): void {
    for (const controls of this.controls) {
      for (const entry of controls.options) entry.input.disabled = disabled
      if (controls.custom) controls.custom.disabled = disabled
    }
  }

  /** 已回答/取消/过期/历史只读：控件禁用、按钮消失、保留已选与答案摘要。 */
  private finalize(
    status: AiQuestionStatus,
    reason: AiQuestionReason | undefined,
    answers?: readonly AiQuestionAnswer[],
  ): void {
    this.status = status
    this.root.dataset.status = status
    this.statusEl.dataset.status = status
    this.statusEl.textContent = statusLabel(status)
    this.setInputsDisabled(true)
    if (this.submitBtn) {
      this.submitBtn.disabled = true
      this.submitBtn.hidden = true
    }
    this.detailEl.hidden = false
    this.detailEl.dataset.required = '0'
    this.detailEl.textContent = statusDetail(status, reason)
    // 思源式收尾：已回答后只留回答摘要，不保留空的底部操作条
    this.footEl.hidden = status === 'answered'
    if (status === 'answered' && answers && answers.length > 0) {
      this.renderAnswers(answers)
    }
  }

  private renderAnswers(answers: readonly AiQuestionAnswer[]): void {
    this.answersEl.replaceChildren()
    const head = el('div', t('ui.ai.question.answersLabel'), 'batch-question-answers-head')
    this.answersEl.append(head)
    for (const answer of answers) {
      const question = this.questions[answer.index]
      const values = [...answer.selected, ...(answer.custom !== '' ? [answer.custom] : [])]
      if (!question || values.length === 0) continue
      const row = el('div', '', 'batch-question-answer-row')
      if (question.header) row.append(el('span', question.header, 'batch-question-answer-q'))
      row.append(el('span', values.join(' · '), 'batch-question-answer-v'))
      this.answersEl.append(row)
    }
    this.answersEl.hidden = this.answersEl.childElementCount <= 1
  }

  update(card: AiQuestionCard): void {
    if (card.status === this.status && card.status !== 'answered') return
    if (card.status === 'pending') return
    if (card.status === 'answered') this.applyAnswers(card.answers ?? [])
    this.finalize(card.status, card.reason, card.answers)
  }
}

/** 流式区域里的提问卡片列表：按 id 复用视图，避免流式重绘清掉正在输入的自定义回答。 */
export class QuestionCardList {
  readonly root: HTMLElement
  private readonly views = new Map<string, QuestionCardView>()
  private readonly onAnswer?: (id: string, answers: AiQuestionAnswer[]) => boolean

  constructor(onAnswer?: (id: string, answers: AiQuestionAnswer[]) => boolean) {
    this.root = el('div', '', 'batch-questions')
    this.root.hidden = true
    this.onAnswer = onAnswer
  }

  update(cards: readonly AiQuestionCard[] | undefined): void {
    const list = cards ?? []
    this.root.hidden = list.length === 0
    const ids = new Set(list.map(card => card.id))
    for (const [id, view] of this.views) {
      if (ids.has(id)) continue
      view.root.remove()
      this.views.delete(id)
    }
    let previous: HTMLElement | null = null
    for (const card of list) {
      let view = this.views.get(card.id)
      if (!view) {
        view = new QuestionCardView(card, { live: true, ...(this.onAnswer ? { onAnswer: this.onAnswer } : {}) })
        this.views.set(card.id, view)
      } else {
        view.update(card)
      }
      const next: Node | null = previous ? previous.nextElementSibling : this.root.firstElementChild
      if (next !== view.root) this.root.insertBefore(view.root, next)
      previous = view.root
    }
  }
}

/** 历史消息里的只读提问卡片组（重开后展示已提交/过期状态，不可再作答）。 */
export function renderQuestionCards(cards: readonly AiQuestionCard[]): HTMLElement | null {
  if (cards.length === 0) return null
  const box = el('div', '', 'batch-msg-questions')
  for (const card of cards) {
    box.append(new QuestionCardView(card, { live: false }).root)
  }
  return box
}
