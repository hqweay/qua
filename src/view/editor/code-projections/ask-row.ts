/** Shared cancellable composer for validated code drafts. */
import type { WriteControl, WriterAccess } from '../../../core/ai/code-writer.ts'
import { t } from '../../../core/infra/msg.ts'
import { EDIT_ISLAND_ATTR } from '../edit-island.ts'

export interface AskDraft {
  readonly code: string
  readonly summary?: string
  readonly preview?: (host: HTMLElement) => void | (() => void)
  current(): boolean
  apply(): void | boolean
}

export type AskOutcome = { ok: true; draft: AskDraft } | { ok: false; text: string }
export interface AskExample { label: string; need: string }
export interface AskRunControl extends WriteControl { progress(text: string): void }

export interface AskRow {
  readonly el: HTMLElement
  show(): void
  open(need?: string): void
  close(): void
  start(need: string): void
  dispose(): void
}

type Revision = { need: string; draft: AskDraft }
type State =
  | { kind: 'editing'; previous?: Revision }
  | { kind: 'running'; controller: AbortController; previous?: Revision; preview: string }
  | { kind: 'ready'; revision: Revision }
  | { kind: 'failed'; previous?: Revision }

const waiting = new Map<string, string | undefined>()
const mounted = new Map<string, AskRow>()

export function openAskRow(id: string, need?: string): void {
  const row = mounted.get(id)
  if (row) row.open(need)
  else waiting.set(id, need)
}

export function createAskRow(
  id: string | null,
  opts: {
    placeholder: string
    note: string
    examples?: readonly AskExample[]
    writer?: WriterAccess
    applyLabel?: string
    run(need: string, control: AskRunControl, previous?: string): Promise<AskOutcome>
    toggled(): void
  },
): AskRow {
  const el = document.createElement('section')
  el.className = 'blk-ask'
  el.hidden = true
  el.dataset.askComposer = ''
  el.setAttribute(EDIT_ISLAND_ATTR, '1')
  el.contentEditable = 'false'
  for (const type of ['keydown', 'beforeinput', 'input', 'compositionstart', 'compositionend', 'paste', 'copy', 'cut'] as const)
    el.addEventListener(type, (e) => e.stopPropagation())

  const form = document.createElement('form')
  form.className = 'blk-ask-form'
  form.dataset.askForm = ''
  const input = document.createElement('textarea')
  input.rows = 2
  input.className = 'ui-field blk-ask-input'
  input.placeholder = opts.placeholder
  input.setAttribute('aria-label', opts.placeholder)
  input.dataset.askNeed = ''
  const go = document.createElement('button')
  go.type = 'submit'
  go.className = 'ui-btn blk-ask-go'
  go.dataset.askRun = ''
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'ui-btn blk-ask-close'
  close.textContent = '×'
  close.setAttribute('aria-label', t('ui.ask.close'))
  close.dataset.tip = t('ui.ask.close')
  close.dataset.askClose = ''
  const status = document.createElement('div')
  status.className = 'blk-ask-status'
  status.setAttribute('role', 'status')
  status.dataset.askStatus = ''
  form.append(input, go)

  const examples = document.createElement('div')
  examples.className = 'blk-ask-examples'
  examples.dataset.askExamples = ''
  for (const example of opts.examples ?? []) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'blk-ask-example'
    button.textContent = example.label
    button.dataset.askExample = ''
    button.addEventListener('click', () => {
      input.value = example.need
      syncInput()
      input.focus()
    })
    examples.append(button)
  }

  const writer = document.createElement('div')
  writer.className = 'blk-ask-writer'
  const heading = document.createElement('strong')
  heading.hidden = id === null
  const label = document.createElement('span')
  label.className = 'ui-ellipsis'
  label.dataset.askWriterLabel = ''
  const configure = document.createElement('button')
  configure.type = 'button'
  configure.className = 'blk-ask-configure'
  configure.textContent = t('ui.ask.configure')
  configure.dataset.askConfigure = ''
  configure.addEventListener('click', () => opts.writer?.configure?.())
  const switchView = document.createElement('button')
  switchView.type = 'button'
  switchView.dataset.askSource = ''
  switchView.hidden = true
  writer.append(heading, label, configure, switchView, close)

  const request = document.createElement('div')
  request.className = 'blk-ask-request'
  request.hidden = true
  const summary = document.createElement('div')
  summary.className = 'blk-ask-summary'
  summary.dataset.askSummary = ''
  const preview = document.createElement('pre')
  preview.className = 'blk-ask-preview'
  preview.dataset.askPreview = ''
  preview.hidden = true
  const visual = document.createElement('div')
  visual.dataset.askResult = ''
  visual.className = 'blk-ask-result'
  visual.hidden = true
  const actions = document.createElement('div')
  actions.className = 'blk-ask-draft-actions'
  const apply = document.createElement('button')
  apply.type = 'button'
  apply.className = 'ui-btn blk-ask-apply'
  apply.dataset.askApply = ''
  const continueDraft = document.createElement('button')
  continueDraft.type = 'button'
  continueDraft.className = 'blk-ask-continue'
  continueDraft.textContent = t('ui.ask.continue')
  continueDraft.dataset.askContinue = ''
  const discard = document.createElement('button')
  discard.type = 'button'
  discard.className = 'blk-ask-discard'
  discard.textContent = t('ui.ask.discard')
  discard.dataset.askDiscard = ''
  const restore = document.createElement('button')
  restore.type = 'button'
  restore.className = 'blk-ask-continue'
  restore.textContent = t('ui.ask.restore')
  restore.dataset.askRestore = ''
  actions.append(apply, continueDraft, restore, discard)
  el.append(form, examples, writer, request, status, summary, visual, preview, actions)

  let state: State = { kind: 'editing' }
  let disposed = false
  let cleanup: (() => void) | void
  const clearResult = (): void => {
    cleanup?.()
    cleanup = undefined
    visual.replaceChildren()
    visual.hidden = true
    switchView.hidden = true
  }
  const showResult = (rendered: boolean): void => {
    visual.hidden = !rendered
    preview.hidden = rendered
    switchView.textContent = t(rendered ? 'ui.ask.source' : 'ui.ask.result')
  }
  switchView.addEventListener('click', () => showResult(visual.hidden))
  const renderPreview = (text: string): void => {
    preview.hidden = text === ''
    if (preview.textContent === text) return
    const follow = preview.scrollHeight - preview.clientHeight - preview.scrollTop <= 2
    preview.textContent = text
    if (follow && state.kind === 'running') preview.scrollTop = preview.scrollHeight
    if (state.kind === 'ready') preview.scrollTop = 0
  }
  const syncInput = (): void => {
    const busy = state.kind === 'running'
    const empty = input.value.trim() === ''
    go.disabled = !busy && (empty || !configure.hidden)
    examples.hidden = !(opts.examples?.length && state.kind === 'editing' && empty && !state.previous)
  }
  const refreshWriter = (): void => {
    const name = opts.writer?.label() ?? ''
    label.textContent = name || (opts.writer ? t('ui.ask.available') : '')
    label.title = name
    configure.hidden = !opts.writer?.configure || name !== ''
    syncInput()
  }
  const showStatus = (message: string, bad = false): void => {
    status.textContent = message
    status.hidden = message === ''
    status.toggleAttribute('data-bad', bad)
  }
  const paint = (message = '', bad = false): void => {
    const running = state.kind === 'running'
    const ready = state.kind === 'ready'
    const revision = state.kind === 'ready' ? state.revision : state.previous
    const draft = revision?.draft
    el.toggleAttribute('data-busy', running)
    el.dataset.state = state.kind
    const widget = el.dataset.askKind === 'widget'
    heading.textContent = t(widget ? 'ui.ask.writeWidget' : el.dataset.askKind === 'chart' ? 'ui.ask.writeChart' : 'ui.ask.writeQuery')
    form.hidden = ready
    request.textContent = id === null && state.kind === 'ready' ? state.revision.need : ''
    request.hidden = !request.textContent
    input.readOnly = running
    input.placeholder = draft ? t('ui.ask.refineHint') : opts.placeholder
    go.textContent = t(running ? 'ui.ask.stop' : draft ? 'ui.ask.refine' : 'ui.ask.go')
    showStatus(message, bad)
    refreshWriter()
    apply.textContent = opts.applyLabel ?? t(widget ? 'ui.ask.applyWidget' : 'ui.ask.apply')
    const text = state.kind === 'running' ? state.preview : draft?.code ?? ''
    clearResult()
    renderPreview(text)
    if (!el.hidden && ready && draft?.preview) {
      visual.hidden = false
      cleanup = draft.preview(visual)
      switchView.hidden = visual.childElementCount === 0
      showResult(!switchView.hidden)
    }
    summary.hidden = !draft?.summary || running
    summary.textContent = draft?.summary ?? ''
    actions.hidden = running || !draft
    apply.hidden = !ready
    continueDraft.hidden = !ready
    restore.hidden = ready
  }
  const cancel = (): void => {
    if (state.kind !== 'running') return
    const { controller, previous } = state
    state = { kind: 'editing', ...(previous ? { previous } : {}) }
    controller.abort()
  }
  const begin = (need: string, previous?: Revision): void => {
    if (previous && !previous.draft.current()) {
      paint(t('ui.ask.changed'), true)
      return
    }
    cancel()
    const controller = new AbortController()
    state = { kind: 'running', controller, ...(previous ? { previous } : {}), preview: '' }
    paint(t('ui.ask.writing'))
    void opts.run(need, {
      signal: controller.signal,
      progress: (text) => {
        if (state.kind === 'running' && state.controller === controller) showStatus(text)
      },
      preview: (text) => {
        if (state.kind !== 'running' || state.controller !== controller || controller.signal.aborted) return
        state.preview = text
        renderPreview(text)
      },
    }, previous?.draft.code).then((result) => {
      if (disposed || state.kind !== 'running' || state.controller !== controller || controller.signal.aborted) return
      if (result.ok) {
        const wasEditing = document.activeElement === input || document.activeElement === go
        state = { kind: 'ready', revision: { need, draft: result.draft } }
        paint(t('ui.ask.ready'))
        if (wasEditing && !el.hidden && el.isConnected) continueDraft.focus({ preventScroll: true })
      } else {
        state = { kind: 'failed', ...(previous ? { previous } : {}) }
        input.value = need
        paint(result.text, true)
      }
    }, (error: unknown) => {
      if (disposed || state.kind !== 'running' || state.controller !== controller || controller.signal.aborted) return
      state = { kind: 'failed', ...(previous ? { previous } : {}) }
      input.value = need
      paint(error instanceof Error ? error.message : String(error), true)
    })
  }
  const focus = (): void => {
    requestAnimationFrame(() => {
      if (!disposed && !el.hidden) (state.kind === 'ready' ? continueDraft : input).focus()
    })
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    if (state.kind === 'running') {
      cancel()
      paint(opts.note)
      return
    }
    const need = input.value.trim()
    if (state.kind === 'ready' || need === '' || !configure.hidden) return
    begin(need, state.previous)
  })
  const finish = (): void => {
    row.close()
    // 写回会重建投影。把焦点交还编辑器，下一次撤销才有 editorTextFocus。
    opts.writer?.focusEditor?.()
  }
  input.addEventListener('input', syncInput)
  input.addEventListener('focus', () => { if (state.kind !== 'running') refreshWriter() })
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault()
      form.requestSubmit()
    } else if (event.key === 'Escape' && !event.isComposing) finish()
  })
  close.addEventListener('click', finish)
  apply.addEventListener('click', () => {
    if (state.kind !== 'ready') return
    const { draft } = state.revision
    if (!draft.current() || draft.apply() === false) {
      paint(t('ui.ask.changed'), true)
      return
    }
    input.value = ''
    state = { kind: 'editing' }
    finish()
  })
  continueDraft.addEventListener('click', () => {
    if (state.kind !== 'ready') return
    if (!state.revision.draft.current()) {
      paint(t('ui.ask.changed'), true)
      return
    }
    state = { kind: 'editing', previous: state.revision }
    input.value = ''
    paint(opts.note)
    focus()
  })
  restore.addEventListener('click', () => {
    if (state.kind === 'running' || state.kind === 'ready' || !state.previous) return
    state = { kind: 'ready', revision: state.previous }
    paint(t('ui.ask.ready'))
    focus()
  })
  discard.addEventListener('click', () => {
    if (state.kind === 'running') return
    state = { kind: 'editing' }
    input.value = ''
    paint(t('ui.ask.discarded'))
    focus()
  })

  const row: AskRow = {
    el,
    show() {
      if (disposed || !el.hidden) return
      el.hidden = false
      paint(state.kind === 'ready' ? t('ui.ask.ready') : opts.note)
      opts.toggled()
    },
    open(need) {
      if (disposed) return
      if (need !== undefined && state.kind !== 'running') input.value = need
      row.show()
      syncInput()
      focus()
    },
    close() {
      if (disposed) return
      cancel()
      el.hidden = true
      paint()
      opts.toggled()
    },
    start(need) {
      if (disposed) return
      row.show()
      input.value = need
      begin(need)
    },
    dispose() {
      if (disposed) return
      disposed = true
      clearResult()
      cancel()
      if (id !== null && mounted.get(id) === row) mounted.delete(id)
    },
  }
  if (id !== null) mounted.set(id, row)
  if (id !== null && waiting.has(id)) {
    const need = waiting.get(id)
    waiting.delete(id)
    queueMicrotask(() => { if (!disposed && mounted.get(id) === row) row.open(need) })
  }
  return row
}
