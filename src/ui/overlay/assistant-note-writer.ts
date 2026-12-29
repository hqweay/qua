import { t } from '../../core/infra/msg.ts'
import { createAskRow, type AskOutcome, type AskRow, type AskRunControl } from '../../view/editor/code-projections/ask-row.ts'
import { renderIcon } from '../../view/icons.ts'

type NoteKind = 'sql' | 'chart' | 'widget'

export interface AssistantNoteTarget {
  place: string
  model: string
  widget: boolean
  current(): boolean
  release?(): void
  run(kind: NoteKind, need: string, control: AskRunControl, previous?: string): Promise<AskOutcome>
}

type NoteSetup = 'permission' | 'model'
export type OpenNoteWriter = () => AssistantNoteTarget | { error: string; setup?: NoteSetup }

export function createAssistantNoteWriter(
  composer: HTMLElement,
  openTarget: () => ReturnType<OpenNoteWriter> | undefined,
  plainDraft: () => string | null,
  focus: () => void,
  configure: (setup: NoteSetup) => void,
  composerChanged: () => void,
) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'batch-icon-btn batch-note-button'
  button.dataset.assistantNoteTools = ''
  button.dataset.tip = t('ui.ai.noteWriter.tools')
  button.setAttribute('aria-label', button.dataset.tip)
  button.setAttribute('aria-expanded', 'false')
  button.hidden = true
  renderIcon(button, 'lucide:file-plus', 'file-plus', 'sm')
  const createLabel = document.createElement('span')
  createLabel.className = 'batch-note-create-label'
  createLabel.textContent = t('ui.ai.noteWriter.create')
  button.append(createLabel)

  const panel = document.createElement('section')
  panel.dataset.noteWriter = ''
  panel.className = 'batch-note-writer'
  panel.hidden = true
  const heading = document.createElement('div')
  heading.className = 'batch-note-head'
  const title = document.createElement('strong')
  const place = document.createElement('span')
  place.className = 'ui-ellipsis'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'batch-icon-btn'
  cancel.setAttribute('aria-label', t('ui.ask.close'))
  renderIcon(cancel, 'lucide:x', 'x', 'sm')
  heading.append(title, place, cancel)
  const body = document.createElement('div')
  body.className = 'batch-note-body'
  panel.append(heading, body)
  let active: { target: AssistantNoteTarget; row?: AskRow } | null = null

  const close = (restore = false): void => {
    if (panel.hidden) return
    const target = active?.target
    const row = active?.row
    active = null
    row?.dispose()
    target?.release?.()
    body.replaceChildren()
    panel.hidden = true
    button.setAttribute('aria-expanded', 'false')
    composer.removeAttribute('data-note-writing')
    if (row) composerChanged()
    if (restore) focus()
  }

  const show = (moveFocus = true): void => {
    const target = openTarget()
    if (!target) return close()
    if (!moveFocus && 'error' in target && body.firstElementChild?.textContent === target.error) return
    button.setAttribute('aria-expanded', 'true')
    panel.hidden = false
    title.textContent = t('ui.ai.noteWriter.title')
    cancel.hidden = false
    const hint = document.createElement('div')
    hint.className = 'batch-note-hint'
    hint.setAttribute('role', 'status')
    place.textContent = ''
    place.removeAttribute('title')
    if ('error' in target) {
      hint.textContent = target.error
      hint.dataset.noteWriterError = ''
      body.replaceChildren(hint)
      const { setup } = target
      if (setup) {
        const action = document.createElement('button')
        action.type = 'button'
        action.className = 'ui-btn batch-note-setup'
        action.dataset.noteSetup = setup
        action.textContent = t(setup === 'permission' ? 'ui.ai.noteWriter.changePermission' : 'ui.ai.assistant.openSettings')
        action.onclick = () => configure(setup)
        body.append(action)
        if (moveFocus) action.focus()
      } else if (moveFocus) cancel.focus()
      return
    }
    active = { target }
    place.textContent = t('ui.ai.noteWriter.target', { place: target.place })
    place.title = place.textContent
    const choices = document.createElement('div')
    choices.className = 'batch-note-choices'
    for (const kind of ['sql', 'chart', 'widget'] as const) {
      if (kind === 'widget' && !target.widget) continue
      const option = document.createElement('button')
      option.type = 'button'
      option.className = 'ui-btn'
      option.dataset.noteCreate = kind
      const label = t(`ui.ai.noteWriter.${kind}`)
      const icon = kind === 'sql' ? 'database' : kind === 'chart' ? 'chart-column' : 'app-window'
      renderIcon(option, 'lucide:' + icon, icon, 'md')
      option.append(document.createTextNode(label))
      option.onclick = () => {
        if (!active || active.target !== target) return
        const draft = plainDraft()
        const sql = kind === 'sql'
        const widget = kind === 'widget'
        const row = createAskRow(null, {
          placeholder: t(widget ? 'ui.widget.askPlaceholder' : sql ? 'ui.ai.noteWriter.sqlPlaceholder' : 'ui.ai.noteWriter.chartPlaceholder'),
          note: t(draft === null ? 'ui.ai.noteWriter.plain' : `ui.ai.noteWriter.${kind}Note`),
          applyLabel: t(widget ? 'ui.ai.noteWriter.insertWidget' : sql ? 'ui.ai.noteWriter.insertSql' : 'ui.ai.noteWriter.insertChart'),
          writer: { label: () => target.model },
          run: (need, control, previous) => target.run(kind, need, control, previous),
          toggled: () => { if (row.el.hidden) close(true) },
        })
        active.row = row
        row.el.dataset.askKind = kind
        title.textContent = label
        cancel.hidden = true
        composer.dataset.noteWriting = kind
        composerChanged()
        body.replaceChildren(row.el)
        row.open(draft ?? '')
      }
      choices.append(option)
    }
    hint.textContent = t(plainDraft() === null ? 'ui.ai.noteWriter.plain' : 'ui.ai.noteWriter.prompt')
    body.replaceChildren(choices, hint)
    if (moveFocus) choices.querySelector('button')?.focus()
  }

  button.onclick = () => panel.hidden ? show() : close(true)
  cancel.onclick = () => close(true)
  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing) return
    event.preventDefault()
    event.stopPropagation()
    close(true)
  })
  return {
    button, panel, close,
    closeInvalid() {
      if (active && !active.target.current()) close()
    },
    sync(enabled: boolean) {
      button.hidden = !enabled
      if (!enabled || panel.hidden) return close()
      if (!active) show(false)
      else if (!active.target.current()) {
        close()
        show(false)
      }
    },
  }
}
