import { t } from '../../core/infra/msg.ts'
import { aiReviewContext, aiReviewTitle, openAiReviewPending, type AiReviewOpenOpts } from './ai-review.ts'
import type { Layers } from './layers.ts'

export interface TodoSelection {
  rows: readonly { id: string; text: string }[]
  hint: string
  onPick: (ids: Set<string>) => void
}

function renderSelection(host: HTMLElement, o: TodoSelection, layers: Layers, model?: string, context?: string): void {
  const sources = context !== undefined
  host.classList.add('icon-proposals')
  host.replaceChildren()
  if (sources) host.dataset.aiSourcesReady = ''
  else host.dataset.aiStepsReady = ''
  host.append(aiReviewTitle(host, sources ? 'ui.ai.todos.sources' : 'ui.ai.builtin.extractTodos'))
  const label = aiReviewContext(model)
  if (label) host.append(label)
  const hint = document.createElement('p')
  hint.className = 'icon-proposals-hint'
  hint.textContent = o.hint
  const list = document.createElement('div')
  list.className = 'icon-proposals-list'
  if (sources) {
    const parent = document.createElement('div')
    parent.className = 'icon-proposals-text'
    parent.textContent = t('ui.ai.todos.context', { text: context || t('ui.ai.steps.emptyBlock') })
    list.append(parent)
  }
  const selected = new Set(o.rows.map(row => row.id))
  const footer = document.createElement('div')
  footer.className = 'icon-proposals-footer'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'ui-btn'
  cancel.textContent = t('ui.confirm.cancel')
  cancel.addEventListener('click', () => layers.closePopover())
  const apply = document.createElement('button')
  apply.type = 'button'
  apply.className = 'ui-btn icon-proposals-apply'
  if (sources) apply.dataset.aiSourcesSend = ''
  else apply.dataset.aiStepsApply = ''
  const refresh = (): void => {
    apply.disabled = !selected.size
    apply.textContent = t(sources ? 'ui.ai.todos.send' : 'ui.ai.todos.apply', { n: String(selected.size) })
  }
  for (const row of o.rows) {
    const line = document.createElement('label')
    line.className = 'icon-proposals-row'
    if (sources) line.dataset.aiSourceRow = row.id
    else line.dataset.aiStepsRow = row.id
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.checked = true
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selected.add(row.id)
      else selected.delete(row.id)
      refresh()
    })
    const text = document.createElement('span')
    text.className = 'icon-proposals-text'
    text.textContent = row.text
    line.append(checkbox, text)
    list.append(line)
  }
  apply.addEventListener('click', () => {
    if (!selected.size) return
    layers.closePopover()
    o.onPick(selected)
  })
  refresh()
  footer.append(apply, cancel)
  host.append(hint, list, footer)
}

export function chooseTodoSources(o: TodoSelection, layers: Layers, anchor: AiReviewOpenOpts['anchor'], model: string, context: string): void {
  layers.openPopover(host => renderSelection(host, o, layers, model, context), anchor?.() ? anchor : null)
}

export function openTodoReview(o: AiReviewOpenOpts) {
  return openAiReviewPending<TodoSelection>({
    ...o, dataPrefix: 'aiSteps', title: 'ui.ai.builtin.extractTodos', render: renderSelection,
  })
}
