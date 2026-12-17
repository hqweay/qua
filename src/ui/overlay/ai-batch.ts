import { t } from '../../core/infra/msg.ts'
import { batchPlan, validBatchValue, type BatchReview, type Cell } from '../../core/ai/batch.ts'
import { cardinalityOf, choicesForDef, propKindOf, propLabel, UNIT_PROP } from '../../core/props/props.ts'
import { displayNameOf } from '../../core/identity/alias.ts'
import type { Block } from '../../core/model/model.ts'

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = '') {
  const node = document.createElement(tag)
  node.textContent = text
  node.className = cls
  return node
}

function button(text: string, run: () => void, primary = false) {
  const b = el('button', text, 'ui-btn')
  b.type = 'button'
  b.onclick = run
  if (primary) b.dataset.active = '1'
  return b
}

function label(def: Block, defs: Block[]) {
  const name = propLabel(def)
  return defs.some(d => d.id !== def.id && propLabel(d) === name) ? name + ' · ' + def.id : name
}

function shown(def: Block, value: unknown) {
  const choices = choicesForDef(def)
  return (Array.isArray(value) ? value : [value]).map(v =>
    choices.find(c => c.id === v)?.label ?? (v === '' ? '“”' : String(v)),
  ).join(' / ') + String(def.props?.[UNIT_PROP] ?? '')
}

function editCell(cell: Extract<Cell, { kind: 'fill' }>, name: string, update: () => void) {
  const kind = propKindOf(cell.def)
  const many = cardinalityOf(cell.def) === 'many'
  const input = kind === 'select' || kind === 'checkbox' ? el('select') : el('input')
  input.setAttribute('aria-label', name)
  if (input instanceof HTMLSelectElement) {
    input.multiple = many
    const items = kind === 'select' ? choicesForDef(cell.def) : [true, false].map(v => ({ id: String(v), label: String(v) }))
    const values = Array.isArray(cell.value) ? cell.value : [String(cell.value)]
    for (const item of items) input.add(new Option(item.label, item.id, false, values.includes(item.id)))
  } else {
    input.type = kind === 'number' ? 'number' : kind === 'date' ? 'date' : 'text'
    input.step = 'any'
    input.value = many ? JSON.stringify(cell.value) : String(cell.value)
  }
  const mark = el('small', cell.edited ? t('ui.ai.batch.edited') : '')
  input.oninput = () => {
    let next: unknown = input.value
    if (input instanceof HTMLSelectElement && many) next = [...input.selectedOptions].map(o => o.value)
    else if (kind === 'checkbox') next = input.value === 'true'
    else if (kind === 'number' && input instanceof HTMLInputElement) next = input.valueAsNumber
    else if (many) {
      try { next = JSON.parse(input.value) } catch { next = null }
    }
    const ok = validBatchValue(cell.def, next)
    input.setCustomValidity(ok ? '' : t('ui.ai.batch.skip'))
    if (ok) {
      cell.value = next
      cell.edited = true
    }
    mark.textContent = t(ok ? 'ui.ai.batch.edited' : 'ui.ai.batch.skip')
    update()
  }
  const box = el('div', '', 'batch-edit')
  box.append(input, String(cell.def.props?.[UNIT_PROP] ?? ''), mark)
  return box
}

export class BatchCard {
  private root = el('aside', '', 'ai-batch')
  private body = el('div', '', 'batch-body')
  private footer = el('div', '', 'icon-proposals-footer')
  private status = el('div')
  private question = el('textarea')
  private toggle: HTMLButtonElement
  private focusEditor: () => void
  private locate: (id: string) => void

  constructor(count: number, focusEditor: () => void, locate: (id: string) => void) {
    this.focusEditor = focusEditor
    this.locate = locate
    const title = t('cmd.ai.batch')
    this.root.setAttribute('aria-label', title)
    this.toggle = button('−', () => this.fold(!this.body.hidden))
    this.toggle.setAttribute('aria-label', t('ui.ai.batch.collapse'))
    this.toggle.setAttribute('aria-expanded', 'true')
    const head = el('header')
    head.append(el('strong', title), this.toggle)
    this.status.setAttribute('role', 'status')
    this.root.append(head, el('small', t('ui.ai.batch.range', { n: count })), this.status, this.body, this.footer)
    this.question.placeholder = t('ui.ai.batch.hint')
    this.question.setAttribute('aria-label', t('ui.ai.batch.prompt'))
    this.question.rows = 3
    this.root.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !e.isComposing) this.fold(true)
      e.stopPropagation()
    })
    document.body.append(this.root)
  }

  fold(collapsed: boolean) {
    this.body.hidden = this.footer.hidden = this.status.hidden = collapsed
    this.toggle.textContent = collapsed ? '+' : '−'
    this.toggle.setAttribute('aria-expanded', String(!collapsed))
    this.toggle.setAttribute('aria-label', t(collapsed ? 'cmd.ai.batch' : 'ui.ai.batch.collapse'))
    if (collapsed) this.focusEditor()
    else this.root.querySelector<HTMLElement>('textarea, .icon-proposals-footer button')?.focus()
  }

  remove() {
    this.root.remove()
    this.focusEditor()
  }

  private render(state: string, status: string, ...buttons: HTMLButtonElement[]) {
    this.root.dataset.state = state
    this.status.textContent = status
    this.body.replaceChildren()
    this.footer.replaceChildren(...buttons)
  }

  compose(material: { id: string; text: string }[], recipient: () => string, submit: (q: string) => void,
    configure: () => void, close: () => void, error = '') {
    const send = button(t('ui.ai.batch.send'), () => submit(this.question.value.trim()), true)
    const hint = el('small')
    const refresh = () => {
      const model = recipient()
      hint.textContent = model || t('ui.ai.noConfig')
      send.disabled = !model || !this.question.value.trim()
    }
    this.render('input', error, send, button(t('ui.ai.batch.config'), configure), button(t('ui.ai.steps.cancel'), close))
    this.question.onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && !e.shiftKey) {
        e.preventDefault()
        send.click()
      }
    }
    this.question.onfocus = this.question.oninput = refresh
    const sources = el('details')
    sources.append(el('summary', t('ui.ai.batch.material', { n: material.length })))
    for (const { id, text } of material) {
      const source = button(text || id, () => this.locate(id))
      source.className = 'batch-source'
      sources.append(source)
    }
    this.body.append(el('div', t('ui.ai.batch.prompt')), this.question, hint, sources)
    refresh()
    this.question.focus()
  }

  generating(n: number, stop: () => void) {
    const cancel = button(t('ui.ai.batch.stop'), stop)
    this.render('generating', t('ui.ai.batch.progress', { n }), cancel)
    cancel.focus()
  }

  review(review: BatchReview, excluded: Set<string>, changes: string[], apply: () => void,
    refresh: (() => void) | null, back: () => void, close: () => void) {
    const { input, rows } = review
    const conflict = changes.length > 0
    const submit = button(t('ui.ai.batch.refresh'), conflict ? refresh ?? close : apply, true)
    submit.dataset.batchApply = ''
    const actions = refresh ? [submit, button(t('ui.ai.batch.back'), back)] : []
    this.render(conflict ? 'conflict' : 'review', '', ...actions, button(t('ui.ai.steps.cancel'), close))
    if (conflict) {
      this.body.append(el('strong', t('ui.ai.batch.conflict')))
      if (!refresh) this.body.append(el('div', t('ui.ai.batch.stale')))
      for (const id of changes) {
        const b = [...input.targets, input.tag, ...input.defs].find(b => b.id === id)
        this.body.append(button(b ? displayNameOf(b) || id : id, () => this.locate(id)))
      }
    }
    const stats = el('div')
    const fields = el('div')
    this.body.append(el('strong', '#' + displayNameOf(input.tag)), stats, fields)
    if (!input.defs.length) this.body.append(el('small', t('ui.ai.batch.none')))
    if (review.missing.length) this.body.append(el('small', t('ui.ai.batch.missing', { fields: review.missing.join(' / ') })))
    const details = el('details')
    details.append(el('summary', t('ui.ai.batch.check')))
    const update = () => {
      const plan = batchPlan(review, excluded)
      this.status.textContent = t('ui.ai.batch.summary', {
        n: rows.length, hits: rows.filter(r => r.match).length, count: plan.ids.size, excluded: excluded.size,
        unchanged: rows.filter(r => r.match && !excluded.has(r.id) && !plan.ids.has(r.id)).length,
      })
      stats.textContent = t('ui.ai.batch.stats', { tags: plan.added, kept: plan.kept, skipped: plan.skipped })
      const counts = input.defs.filter(d => plan.fills.has(d.id)).map(d => label(d, input.defs) + ' × ' + plan.fills.get(d.id))
      fields.textContent = counts.length ? t('ui.ai.batch.fields', { fields: counts.join(' · ') }) : ''
      if (!conflict) {
        submit.textContent = t('ui.ai.batch.apply', { n: plan.ids.size })
        submit.disabled = !plan.ids.size || !!details.querySelector(':invalid')
      }
    }
    for (const row of rows) {
      const line = el('section')
      const include = el('input')
      include.type = 'checkbox'
      include.checked = !excluded.has(row.id)
      include.disabled = !row.match
      include.setAttribute('aria-label', t('ui.ai.batch.include', { text: row.text }))
      const enableEdits = () => {
        for (const control of line.querySelectorAll<HTMLInputElement | HTMLSelectElement>('.batch-edit input, .batch-edit select')) {
          control.disabled = conflict || !include.checked
        }
      }
      include.onchange = () => {
        if (include.checked) excluded.delete(row.id)
        else excluded.add(row.id)
        enableEdits()
        update()
      }
      const source = button(row.text || row.id, () => this.locate(row.id))
      source.className = 'batch-source'
      const head = el('header')
      head.append(include, source)
      line.append(head, el('small', row.match ? (row.add ? '+ #' + displayNameOf(input.tag) : t('ui.ai.batch.existing')) : t('ui.ai.batch.miss')))
      if (row.add && row.quote !== row.text) line.append(el('q', row.quote))
      if (row.match && !row.add && !row.cells.some(c => c.kind === 'fill')) line.append(el('small', t('ui.ai.batch.already')))
      for (const cell of row.cells) {
        const name = label(cell.def, input.defs)
        const caption = cell.kind === 'keep' ? t('ui.ai.batch.keep', { value: shown(cell.def, cell.value) })
          : t(cell.kind === 'fill' ? 'ui.ai.batch.blank' : 'ui.ai.batch.skip')
        line.append(el('div', name + ' · ' + caption))
        if (cell.kind === 'fill') line.append(editCell(cell, name, update), el('q', cell.evidence))
      }
      enableEdits()
      details.append(line)
    }
    this.body.append(details)
    update()
    if (this.root.contains(document.activeElement) || document.activeElement === document.body) details.querySelector('summary')?.focus()
  }

  submitting() { this.render('submitting', t('ui.ai.batch.submitting')) }

  finish(message: string, close: () => void, id?: string, undo?: () => void) {
    const actions = []
    if (id) actions.push(button(t('ui.ai.batch.locate'), () => this.locate(id)))
    if (undo) actions.push(button(t('cmd.history.undo'), undo))
    actions.push(button(t('ui.ai.steps.close'), close))
    this.render('result', message, ...actions)
    if (undo) this.body.append(el('small', t('ui.ai.batch.undoHint')))
    if (document.activeElement === document.body) actions[0]?.focus()
  }
}
