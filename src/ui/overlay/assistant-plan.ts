import { t } from '../../core/infra/msg.ts'
import { sameAiPlan, type AiPlan, type AiPlanStep } from '../../core/ai/plan.ts'
import { encodeMdast } from '../../core/markdown/encode.ts'
import type { MdRoot } from '../../core/markdown/decode.ts'
import { renderIcon } from '../../view/icons.ts'

export interface AssistantPlanViewOptions {
  onInsert?: (markdown: string) => void
  onContinue?: (draft: string) => void
  compact?: boolean
}

export interface AssistantPlanView {
  root: HTMLElement
  resume?: HTMLButtonElement
  update(plan: AiPlan, active: boolean): void
  collapse(): void
}

interface PlanRow {
  root: HTMLLIElement
  marker: HTMLSpanElement
  text: HTMLSpanElement
  status: HTMLSpanElement
}

export function assistantPlanMarkdown(plan: AiPlan): string {
  const tree: MdRoot = {
    type: 'root',
    children: [{
      type: 'list',
      ordered: false,
      spread: false,
      children: plan.steps.map(step => ({
        type: 'listItem',
        spread: false,
        checked: step.status === 'completed',
        children: [{
          type: 'paragraph',
          spread: false,
          children: [{ type: 'text', value: step.step.replace(/[\r\n\u2028\u2029]+/g, ' ') }],
        }],
      })),
    }],
  }
  return encodeMdast(tree, true).trimEnd()
}

function makeRow(): PlanRow {
  const root = document.createElement('li')
  root.className = 'batch-plan-step'
  const marker = document.createElement('span')
  marker.className = 'batch-plan-step-marker'
  marker.setAttribute('aria-hidden', 'true')
  const text = document.createElement('span')
  text.className = 'batch-plan-step-text'
  const status = document.createElement('span')
  status.className = 'batch-plan-step-status ui-ellipsis'
  root.append(marker, text, status)
  return { root, marker, text, status }
}

export function continuePlanDraft(plan: AiPlan): string {
  const steps = plan.steps.filter(step => step.status !== 'completed')
  return steps.length ? t('ui.ai.plan.continuePrompt') + '\n' + assistantPlanMarkdown({ steps }) : ''
}

function stepLabel(step: AiPlanStep, isNext: boolean): string {
  if (step.status === 'completed') return t('ui.ai.plan.stepComplete')
  if (step.status === 'in_progress') return t('ui.ai.plan.stepActive')
  return isNext ? t('ui.ai.plan.next') : t('ui.ai.plan.stepPending')
}

/** A stable, snapshot-driven plan panel for live, historical, and child assistant runs. */
export function createAssistantPlanView(options: AssistantPlanViewOptions = {}): AssistantPlanView {
  const root = document.createElement('section')
  root.className = 'batch-plan'
  root.dataset.active = 'false'
  root.setAttribute('aria-label', t('ui.ai.plan.title'))

  const header = document.createElement('div')
  header.className = 'batch-plan-header'
  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.className = 'batch-plan-toggle'
  const icon = document.createElement('span')
  icon.className = 'batch-plan-icon'
  icon.setAttribute('aria-hidden', 'true')
  renderIcon(icon, 'lucide:list-checks', 'square-check', 'sm')
  const title = document.createElement('span')
  title.className = 'batch-plan-title'
  title.textContent = t('ui.ai.plan.title')
  const progress = document.createElement('span')
  progress.className = 'batch-plan-progress ui-ellipsis'
  const toggleLabel = document.createElement('span')
  toggleLabel.className = 'batch-plan-toggle-label ui-ellipsis'
  const chevron = document.createElement('span')
  chevron.className = 'batch-plan-chevron'
  chevron.setAttribute('aria-hidden', 'true')
  toggle.append(icon, title, progress, toggleLabel, chevron)
  header.append(toggle)

  const summary = document.createElement('div')
  summary.className = 'batch-plan-summary'
  const summaryLabel = document.createElement('span')
  summaryLabel.className = 'batch-plan-summary-label'
  const summaryText = document.createElement('span')
  summaryText.className = 'batch-plan-summary-text ui-ellipsis'
  summary.append(summaryLabel, summaryText)

  const explanation = document.createElement('p')
  explanation.className = 'batch-plan-explanation'
  explanation.hidden = true

  const track = document.createElement('progress')
  track.className = 'batch-plan-track'
  track.max = 1
  track.value = 0
  track.setAttribute('aria-label', t('ui.ai.plan.title'))

  const list = document.createElement('ol')
  list.className = 'batch-plan-list'
  list.hidden = options.compact === true
  toggle.setAttribute('aria-expanded', String(!list.hidden))

  const insert = document.createElement('button')
  insert.type = 'button'
  insert.className = 'batch-plan-insert'
  insert.dataset.aiPlanInsert = ''
  const add = document.createElement('span')
  renderIcon(add, 'lucide:file-plus', 'file-plus', 'sm')
  insert.append(add, t('ui.ai.plan.insert'))
  insert.hidden = options.onInsert === undefined
  insert.addEventListener('click', () => options.onInsert?.(assistantPlanMarkdown(currentPlan)))

  const body = document.createElement('div')
  body.className = 'batch-plan-body'
  body.append(summary, track, list, explanation)
  const footer = document.createElement('div')
  footer.className = 'batch-plan-footer'
  const resume = document.createElement('button')
  resume.type = 'button'
  resume.className = 'batch-plan-resume'
  resume.dataset.msgLockable = '1'
  resume.dataset.actionLabel = t('ui.ai.plan.continue')
  resume.dataset.actionTip = t('ui.ai.plan.continueTip')
  resume.textContent = t('ui.ai.plan.continue')
  resume.hidden = true
  resume.addEventListener('click', () => {
    const draft = continuePlanDraft(currentPlan)
    if (draft) options.onContinue?.(draft)
  })
  footer.append(insert, resume)
  root.append(header, body, footer)

  const rows: PlanRow[] = []
  let currentPlan: AiPlan = { steps: [] }
  let lastActive = false
  const syncExpanded = (): void => {
    explanation.hidden = list.hidden || explanation.textContent === ''
    footer.hidden = list.hidden || (insert.hidden && resume.hidden)
    toggle.setAttribute('aria-expanded', String(!list.hidden))
    toggleLabel.textContent = t(list.hidden ? 'ui.ai.plan.expand' : 'ui.ai.plan.collapse')
  }
  const setExpanded = (expanded: boolean): void => {
    list.hidden = !expanded
    syncExpanded()
  }
  toggle.addEventListener('click', () => setExpanded(list.hidden))
  const update = (plan: AiPlan, active: boolean): void => {
    if (sameAiPlan(plan, currentPlan) && active === lastActive) return
    currentPlan = plan
    lastActive = active
    const completed = plan.steps.reduce((count, step) => count + Number(step.status === 'completed'), 0)
    const nextIndex = plan.steps.findIndex(step => step.status !== 'completed')
    const activeIndex = plan.steps.findIndex(step => step.status === 'in_progress')
    const focusIndex = activeIndex >= 0 ? activeIndex : nextIndex
    progress.textContent = t('ui.ai.plan.progress', { done: String(completed), total: String(plan.steps.length) })
    track.max = Math.max(1, plan.steps.length)
    track.value = completed
    track.setAttribute('aria-valuetext', progress.textContent)
    root.dataset.active = String(active)
    root.dataset.complete = String(focusIndex < 0)
    explanation.textContent = plan.explanation ?? ''
    resume.hidden = !options.onContinue || active || focusIndex < 0
    syncExpanded()
    summary.hidden = focusIndex < 0
    if (focusIndex >= 0) {
      const focused = plan.steps[focusIndex]!
      summaryLabel.textContent = t(focused.status === 'in_progress'
        ? active ? 'ui.ai.plan.active' : 'ui.ai.plan.unfinished'
        : 'ui.ai.plan.next')
      summaryText.textContent = focused.step
      summaryText.title = focused.step
    }

    while (rows.length < plan.steps.length) {
      const row = makeRow()
      rows.push(row)
      list.append(row.root)
    }
    while (rows.length > plan.steps.length) rows.pop()!.root.remove()
    for (let index = 0; index < plan.steps.length; index++) {
      const step = plan.steps[index]!
      const row = rows[index]!
      row.root.dataset.status = step.status
      row.root.dataset.current = String(index === focusIndex)
      row.text.textContent = step.step
      row.status.textContent = step.status === 'in_progress' && !active
        ? t('ui.ai.plan.unfinished')
        : stepLabel(step, index === focusIndex)
    }
    insert.disabled = plan.steps.length === 0
  }

  syncExpanded()
  return { root, resume, update, collapse: () => setExpanded(false) }
}
