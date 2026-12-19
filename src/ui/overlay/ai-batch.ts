import { t } from '../../core/infra/msg.ts'
import { assistantKind } from '../../core/ai/assistant.ts'
import { batchPlan, validBatchValue, type BatchReview, type Cell } from '../../core/ai/batch.ts'
import { cardinalityOf, choicesForDef, propKindOf, propLabel, UNIT_PROP } from '../../core/props/props.ts'
import { displayNameOf } from '../../core/identity/alias.ts'
import type { Block } from '../../core/model/model.ts'
import { renderIcon, type IconName } from '../../view/icons.ts'

export interface AssistantControls {
  restart: () => void
  configure: () => void
  models: () => { value: string; label: string }[]
  selected: () => string
  select: (value: string) => void
}

/** 与 overlays.css 的停靠断点一致：以下沿用覆盖降级，以上占右槽。 */
const WIDE_MIN_WIDTH = 1180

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

function iconButton(name: IconName, label: string, run: () => void, cls = 'batch-icon-btn') {
  const b = el('button', '', cls)
  b.type = 'button'
  b.setAttribute('aria-label', label)
  b.dataset.tip = label
  renderIcon(b, `lucide:${name}`, name, 'sm')
  b.onclick = run
  return b
}

function textIconButton(name: IconName, label: string, run: () => void, cls: string) {
  const b = iconButton(name, label, run, cls)
  b.append(el('span', label))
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

type Turn = { question: string; text: string; sources: { id: string; text: string }[] }
type CardState = 'input' | 'generating' | 'review' | 'conflict' | 'submitting' | 'result'

function sourceText(source: { id: string; text: string }) {
  return source.text.replace(/\s+/g, ' ').trim() || source.id
}

export class BatchCard {
  private root = el('aside', '', 'ai-batch')
  private body = el('div', '', 'batch-body')
  private footer = el('div', '', 'icon-proposals-footer')
  private status = el('div', '', 'batch-status')
  private range = el('span', '', 'batch-scope-count ui-ellipsis')
  private question = el('textarea', '', 'batch-question')
  private toggle: HTMLButtonElement
  private expandBtn: HTMLButtonElement
  private newChatBtn: HTMLButtonElement
  private settingsBtn: HTMLButtonElement
  private sendBtn!: HTMLButtonElement
  private scopeBtn!: HTMLButtonElement
  private scopeName = el('span', '', 'batch-scope-name ui-ellipsis')
  private scopeChev = el('span', '', 'batch-scope-chev')
  private materials = el('div', '', 'batch-materials')
  private recipientLine = el('p', '', 'batch-recipient')
  private guide = el('div', '', 'batch-config-guide')
  private guideText = el('span', '', 'batch-guide-text')
  private guideBtn!: HTMLButtonElement
  private modelSelect!: HTMLSelectElement
  private modelConfigBtn!: HTMLButtonElement
  private composer = el('div', '', 'batch-composer')
  private focusEditor: () => void
  private locate: (id: string) => void
  private page: { id: string; name: string } | undefined
  private controls: AssistantControls | undefined
  private history: Turn[] = []
  private state: CardState = 'input'
  private materialsOpen = false
  private modelCount = 0
  private recipientText = ''
  private sendMode: 'send' | 'stop' = 'send'
  private materialCount = 0
  private includedCount = 0
  private currentRecipient: ((question: string) => string) | undefined
  private currentSubmit: ((q: string) => void) | undefined
  private currentConfigure: (() => void) | undefined
  private stopFn: (() => void) | undefined
  private selectAll: HTMLInputElement | undefined
  private savedScroll = 0

  constructor(count: number, focusEditor: () => void, locate: (id: string) => void, page?: { id: string; name: string }) {
    this.focusEditor = focusEditor
    this.locate = id => {
      if (this.root.dataset.view === 'expanded') this.setView('sidebar')
      if (window.innerWidth < WIDE_MIN_WIDTH) this.fold(true)
      locate(id)
    }
    this.page = page
    this.materialCount = count
    this.includedCount = count
    const title = t('cmd.ai.assistant')
    this.root.setAttribute('aria-label', title)

    const titleWrap = el('div', '', 'batch-title')
    const titleIco = el('span', '', 'batch-title-ico')
    renderIcon(titleIco, 'lucide:sparkles', 'sparkles', 'sm')
    titleWrap.append(titleIco, el('strong', title))
    this.newChatBtn = iconButton('message-square-plus', t('ui.ai.assistant.newChat'), () => {
      if (!this.isBusy()) this.controls?.restart()
    })
    this.settingsBtn = iconButton('settings', t('ui.ai.assistant.settings'), () => {
      if (!this.isBusy()) this.openConfigure()
    })
    this.expandBtn = iconButton('maximize-2', t('ui.ai.assistant.expand'), () =>
      this.setView(this.root.dataset.view === 'expanded' ? 'sidebar' : 'expanded'))
    this.expandBtn.setAttribute('aria-expanded', 'false')
    this.toggle = iconButton('panel-right-close', t('ui.ai.batch.collapse'), () => this.fold(true))
    this.toggle.setAttribute('aria-expanded', 'true')
    const head = el('header', '', 'batch-head')
    const actions = el('div', '', 'batch-head-actions')
    actions.append(this.newChatBtn, this.settingsBtn, this.expandBtn, this.toggle)
    head.append(titleWrap, actions)

    this.buildComposer()

    this.status.setAttribute('role', 'status')
    this.status.hidden = true
    this.footer.hidden = true
    this.root.append(head, this.body, this.status, this.footer, this.composer)
    this.root.dataset.state = 'input'
    this.root.dataset.view = 'sidebar'
    this.root.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
        if (this.root.dataset.view === 'expanded') this.setView('sidebar')
        else this.fold(true)
      } else if (e.key === 'Tab' && this.covering()) {
        this.trapTab(e)
      }
      e.stopPropagation()
    })
    this.refreshControls()
    document.getElementById('dock-right')!.append(this.root)
  }

  private covering() {
    return this.root.dataset.view === 'expanded' || window.innerWidth < WIDE_MIN_WIDTH
  }

  private trapTab(e: KeyboardEvent) {
    const focusable = [...this.root.querySelectorAll<HTMLElement>('button, select, textarea, input, summary, [tabindex]:not([tabindex="-1"])')]
      .filter(el => !el.hidden && !el.closest('[hidden]') && !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0)
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (!first || !last) return
    const active = document.activeElement
    if (e.shiftKey ? active === first || !this.root.contains(active) : active === last || !this.root.contains(active)) {
      e.preventDefault()
      const next = e.shiftKey ? last : first
      next.focus()
    }
  }

  private setView(view: 'sidebar' | 'expanded' | 'hidden') {
    const wasHidden = this.root.hidden
    const wasExpanded = this.root.dataset.view === 'expanded'
    const expanded = view === 'expanded'
    const visible = view !== 'hidden'
    if (!wasHidden && !wasExpanded && view !== 'sidebar') this.savedScroll = this.body.scrollTop
    this.root.hidden = !visible
    this.root.dataset.view = expanded ? 'expanded' : 'sidebar'
    this.toggle.hidden = expanded
    this.toggle.setAttribute('aria-expanded', String(visible))
    if (expanded !== wasExpanded) {
      const label = t(expanded ? 'ui.ai.assistant.backToSidebar' : 'ui.ai.assistant.expand')
      this.expandBtn.setAttribute('aria-label', label)
      this.expandBtn.dataset.tip = label
      this.expandBtn.setAttribute('aria-expanded', String(expanded))
      const icon: IconName = expanded ? 'minimize-2' : 'maximize-2'
      renderIcon(this.expandBtn, `lucide:${icon}`, icon, 'sm')
    }
    if ((wasExpanded && !expanded) || (wasHidden && visible)) this.body.scrollTop = this.savedScroll
  }

  private buildComposer() {
    this.scopeBtn = el('button', '', 'batch-scope')
    this.scopeBtn.type = 'button'
    const scopeIco = el('span', '', 'batch-scope-ico')
    renderIcon(scopeIco, 'lucide:layers', 'layers', 'sm')
    if (this.page) this.scopeName.textContent = this.page.name
    else this.scopeName.hidden = true
    this.range.textContent = t('ui.ai.batch.range', { n: this.materialCount })
    renderIcon(this.scopeChev, 'lucide:chevron-down', 'chevron-down', 'sm')
    this.scopeBtn.append(scopeIco, this.scopeName, this.range, this.scopeChev)
    this.scopeBtn.setAttribute('aria-label', t('ui.ai.batch.material', { n: this.materialCount }))
    this.scopeBtn.setAttribute('aria-expanded', 'false')
    this.scopeBtn.onclick = () => {
      if (this.isBusy()) return
      this.setMaterialsOpen(!this.materialsOpen)
    }
    this.materialsOpen = false
    this.materials.hidden = true

    this.question.rows = 2
    this.question.placeholder = t('ui.ai.assistant.placeholder')
    this.question.setAttribute('aria-label', t('ui.ai.batch.prompt'))
    this.question.addEventListener('input', () => {
      this.autoGrow()
      this.refreshRecipient()
      this.refreshControls()
    })
    this.question.addEventListener('focus', () => {
      this.refreshRecipient()
      this.refreshControls()
    })
    this.question.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault()
        if (this.state === 'input' && !this.isBusy()) this.submitQuestion()
      }
    })

    this.recipientLine.hidden = true
    this.guideText.textContent = t('ui.ai.noConfig')
    this.guideBtn = textIconButton('settings', t('ui.ai.batch.config'), () => {
      if (!this.isBusy()) this.openConfigure()
    }, 'batch-config-link')
    this.guide.hidden = true
    this.guide.append(this.guideText, this.guideBtn)

    this.modelSelect = el('select', '', 'batch-model')
    this.modelSelect.setAttribute('aria-label', t('ui.ai.assistant.model'))
    this.modelSelect.onchange = () => {
      if (!this.controls) return
      const value = this.modelSelect.value
      if (!value) return
      this.controls.select(value)
      this.refreshModels()
      this.refreshRecipient()
      this.refreshControls()
    }
    this.modelConfigBtn = textIconButton('settings', t('ui.ai.batch.config'), () => {
      if (!this.isBusy()) this.openConfigure()
    }, 'batch-config-btn')
    this.sendBtn = el('button', '', 'batch-send')
    this.sendBtn.type = 'button'
    this.sendBtn.onclick = () => {
      if (this.state === 'generating') {
        this.stopFn?.()
        return
      }
      if (this.state === 'input' && !this.isBusy()) this.submitQuestion()
    }

    const top = el('div', '', 'batch-composer-top')
    top.append(this.scopeBtn)
    const bottom = el('div', '', 'batch-composer-bottom')
    bottom.append(this.modelSelect, this.modelConfigBtn, this.sendBtn)
    this.composer.append(top, this.materials, this.question, this.recipientLine, this.guide, bottom)
    this.setSendButton('send')
  }

  private isBusy() {
    return this.state === 'generating' || this.state === 'submitting'
  }

  private setMaterialsOpen(open: boolean) {
    this.materialsOpen = open
    this.materials.hidden = !open
    this.scopeBtn.setAttribute('aria-expanded', String(open))
    renderIcon(this.scopeChev, open ? 'lucide:chevron-up' : 'lucide:chevron-down',
      open ? 'chevron-up' : 'chevron-down', 'sm')
  }

  private canConfigure() {
    return Boolean(this.controls?.configure || this.currentConfigure)
  }

  private openConfigure() {
    if (this.isBusy()) return
    if (this.controls) this.controls.configure()
    else this.currentConfigure?.()
  }

  private autoGrow() {
    this.question.style.height = 'auto'
    const max = Math.min(160, Math.max(56, Math.floor(window.innerHeight * 0.32)))
    const next = Math.min(this.question.scrollHeight, max)
    this.question.style.height = CSS.px(next).toString()
  }

  private scrollBottom() {
    this.body.scrollTop = this.body.scrollHeight
  }

  private setSendButton(mode: 'send' | 'stop') {
    this.sendMode = mode
    this.sendBtn.dataset.mode = mode
    if (mode === 'stop') {
      this.sendBtn.setAttribute('aria-label', t('ui.ai.batch.stop'))
      this.sendBtn.dataset.tip = t('ui.ai.batch.stop')
      renderIcon(this.sendBtn, 'lucide:square', 'square', 'sm')
    } else {
      const label = assistantKind(this.question.value) === 'batch' ? t('ui.ai.batch.send') : t('ui.ai.assistant.send')
      this.sendBtn.setAttribute('aria-label', label)
      this.sendBtn.dataset.tip = label
      renderIcon(this.sendBtn, 'lucide:arrow-up', 'arrow-up', 'sm')
    }
  }

  private refreshModels() {
    const controls = this.controls
    const models = controls ? controls.models() : []
    const selected = controls ? controls.selected() : ''
    const matched = models.some(item => item.value === selected)
    this.modelCount = models.length
    this.modelSelect.replaceChildren()
    if (!matched) {
      const placeholder = new Option(
        selected ? t('ui.ai.assistant.modelUnavailable') : t('ui.ai.assistant.modelPlaceholder'),
        '',
      )
      placeholder.disabled = true
      placeholder.selected = true
      this.modelSelect.add(placeholder)
    }
    for (const item of models) {
      this.modelSelect.add(new Option(item.label, item.value, false, matched && item.value === selected))
    }
    this.modelSelect.value = matched ? selected : ''
    this.modelSelect.hidden = models.length === 0
    this.modelConfigBtn.hidden = models.length !== 0
  }

  private refreshRecipient() {
    const text = this.currentRecipient ? this.currentRecipient(this.question.value) : ''
    this.recipientText = text
    const hasModels = this.modelCount > 0
    if (text && hasModels) {
      this.recipientLine.textContent = text
      this.recipientLine.hidden = false
      this.guide.hidden = true
    } else {
      this.recipientLine.hidden = true
      this.guideText.textContent = text || t('ui.ai.noConfig')
      this.guideBtn.hidden = !hasModels
      this.guide.hidden = false
    }
  }

  private refreshControls() {
    const busy = this.isBusy()
    this.newChatBtn.disabled = busy || !this.controls
    this.settingsBtn.disabled = busy || !this.canConfigure()
    this.guideBtn.disabled = busy || !this.canConfigure()
    this.modelConfigBtn.disabled = busy || !this.canConfigure()
    this.scopeBtn.disabled = busy
    this.modelSelect.disabled = busy
    this.question.disabled = busy
    for (const control of this.materials.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) {
      control.disabled = busy
    }
    if (!busy && this.selectAll && this.materialCount === 0) this.selectAll.disabled = true
    this.toggle.disabled = false
    if (this.state === 'generating') {
      if (this.sendMode !== 'stop') this.setSendButton('stop')
      this.sendBtn.disabled = !this.stopFn
      return
    }
    if (this.sendMode !== 'send') this.setSendButton('send')
    const label = assistantKind(this.question.value) === 'batch' ? t('ui.ai.batch.send') : t('ui.ai.assistant.send')
    if (this.sendBtn.getAttribute('aria-label') !== label) {
      this.sendBtn.setAttribute('aria-label', label)
      this.sendBtn.dataset.tip = label
    }
    this.sendBtn.disabled = this.state !== 'input' || busy || this.includedCount <= 0 ||
      !this.recipientText || !this.question.value.trim() || !this.currentSubmit
  }

  private submitQuestion() {
    const q = this.question.value.trim()
    if (!q || this.includedCount <= 0 || !this.recipientText || !this.currentSubmit || this.isBusy()) return
    this.currentSubmit(q)
  }

  private renderMessages() {
    if (!this.history.length) return
    const list = el('div', '', 'batch-messages')
    for (const turn of this.history) {
      list.append(el('div', turn.question, 'batch-msg batch-msg-user'))
      const answer = el('div', '', 'batch-msg batch-msg-answer')
      answer.append(el('div', turn.text, 'batch-answer-text'))
      if (turn.sources.length) {
        const cites = el('div', '', 'batch-sources')
        for (const source of turn.sources) {
          const text = sourceText(source)
          const cite = el('button', '', 'batch-cite')
          cite.type = 'button'
          cite.setAttribute('aria-label', t('ui.ai.assistant.source', { text }))
          cite.dataset.tip = t('ui.ai.assistant.source', { text })
          const citeIco = el('span', '', 'batch-cite-ico')
          renderIcon(citeIco, 'lucide:link', 'link', 'sm')
          cite.append(citeIco, el('span', t('ui.ai.assistant.sourceTag'), 'batch-cite-tag'), el('span', text, 'batch-cite-label ui-ellipsis'))
          cite.onclick = () => this.locate(source.id)
          cites.append(cite)
        }
        answer.append(cites)
      }
      list.append(answer)
    }
    this.body.append(list)
  }

  private renderEmpty() {
    const empty = el('div', '', 'batch-empty')
    empty.append(el('div', t('ui.ai.assistant.emptyTitle'), 'batch-empty-title'))
    const suggestions = el('div', '', 'batch-suggestions')
    for (const text of [t('ui.ai.assistant.example1'), t('ui.ai.batch.hint')]) {
      const item = el('button', text, 'batch-suggestion')
      item.type = 'button'
      item.onclick = () => {
        this.question.value = text
        this.question.dispatchEvent(new Event('input'))
        this.question.focus()
      }
      suggestions.append(item)
    }
    empty.append(suggestions)
    this.body.append(empty)
  }

  private renderInputBody() {
    this.body.replaceChildren()
    this.renderMessages()
    if (!this.history.length && this.state === 'input') this.renderEmpty()
  }

  private setStatus(text: string, tone: 'normal' | 'error' = 'normal') {
    this.status.textContent = text
    this.status.dataset.tone = tone
    this.status.hidden = !text
  }

  bindAssistant(controls: AssistantControls) {
    this.controls = controls
    this.refreshModels()
    this.refreshRecipient()
    this.refreshControls()
  }

  fold(collapsed: boolean) {
    if (collapsed) {
      this.setView('hidden')
      this.focusEditor()
      return
    }
    this.setView('sidebar')
    this.refreshModels()
    this.refreshRecipient()
    this.refreshControls()
    if (this.state === 'input') this.question.focus()
    else if (this.state === 'generating') this.sendBtn.focus()
    else this.footer.querySelector<HTMLElement>('button')?.focus()
  }

  remove() {
    this.root.remove()
    this.focusEditor()
  }

  answer(question: string, text: string, sources: { id: string; text: string }[]) {
    this.history.push({ question, text, sources: sources.map(source => ({ id: source.id, text: source.text })) })
    this.question.value = ''
    this.autoGrow()
    if (this.state === 'input') {
      this.renderInputBody()
      this.scrollBottom()
    }
    this.refreshControls()
  }

  compose(material: { id: string; text: string }[], omitted: Set<string>, recipient: (question: string) => string, submit: (q: string) => void,
    configure: () => void, _close: () => void, error = '') {
    this.state = 'input'
    this.stopFn = undefined
    this.currentRecipient = recipient
    this.currentSubmit = submit
    this.currentConfigure = configure
    this.root.dataset.state = 'input'
    this.footer.hidden = true
    this.footer.replaceChildren()
    this.composer.hidden = false
    this.refreshModels()
    this.refreshRecipient()
    this.renderInputBody()
    this.setStatus(error, error ? 'error' : 'normal')

    const materialBox = this.materials
    materialBox.replaceChildren()
    const all = el('input')
    this.selectAll = all
    all.type = 'checkbox'
    all.setAttribute('aria-label', t('ui.ai.batch.selectAll'))
    const allLabel = el('label', '', 'batch-all')
    allLabel.append(all, el('span', t('ui.ai.batch.selectAll')))
    materialBox.append(allLabel)
    if (this.page) {
      const pageButton = button(this.page.name, () => this.locate(this.page!.id))
      pageButton.className = 'batch-source batch-page ui-ellipsis'
      materialBox.append(pageButton)
    }
    const checks = new Map<string, HTMLInputElement>()
    const rows = new Map<string, HTMLElement>()
    const refreshMaterial = () => {
      const n = material.filter(m => !omitted.has(m.id)).length
      this.materialCount = material.length
      this.includedCount = n
      this.range.textContent = t('ui.ai.batch.range', { n })
      this.scopeBtn.setAttribute('aria-label', t('ui.ai.batch.material', { n }))
      all.checked = material.length > 0 && n === material.length
      all.indeterminate = n > 0 && n < material.length
      all.disabled = material.length === 0
      for (const [id, check] of checks) {
        check.checked = !omitted.has(id)
        rows.get(id)?.toggleAttribute('data-omitted', omitted.has(id))
      }
      this.setMaterialsOpen(this.materialsOpen)
      this.refreshControls()
    }
    all.onchange = () => {
      for (const [id, check] of checks) {
        check.checked = all.checked
        if (all.checked) omitted.delete(id)
        else omitted.add(id)
      }
      refreshMaterial()
    }
    for (const { id, text } of material) {
      const line = el('div', '', 'batch-material-row')
      const check = el('input')
      check.type = 'checkbox'
      check.checked = !omitted.has(id)
      check.setAttribute('aria-label', t('ui.ai.batch.include', { text: text || id }))
      checks.set(id, check)
      check.onchange = () => {
        if (check.checked) omitted.delete(id)
        else omitted.add(id)
        refreshMaterial()
      }
      const source = el('button', text || id, 'batch-source batch-material-source')
      source.type = 'button'
      source.onclick = () => this.locate(id)
      const remove = iconButton('x', t('ui.ai.batch.remove', { text: text || id }), () => {
        check.checked = false
        omitted.add(id)
        refreshMaterial()
      }, 'batch-icon-btn batch-remove')
      line.append(check, source, remove)
      rows.set(id, line)
      materialBox.append(line)
    }
    refreshMaterial()
    this.autoGrow()
    this.setSendButton('send')
    this.refreshControls()
    if (!this.root.hidden) this.question.focus()
    if (this.history.length) this.scrollBottom()
    else this.body.scrollTop = 0
  }

  generating(n: number, stop: () => void) {
    this.state = 'generating'
    this.stopFn = stop
    this.currentSubmit = undefined
    this.root.dataset.state = 'generating'
    this.footer.hidden = true
    this.footer.replaceChildren()
    this.composer.hidden = false
    this.setMaterialsOpen(false)
    this.renderInputBody()
    this.setStatus(assistantKind(this.question.value) === 'batch' ? t('ui.ai.batch.progress', { n }) : t('ui.ai.assistant.progress', { n }))
    this.setSendButton('stop')
    this.refreshControls()
    this.scrollBottom()
  }

  review(review: BatchReview, excluded: Set<string>, changes: string[], apply: () => void,
    refresh: (() => void) | null, back: () => void, close: () => void) {
    const { input, rows } = review
    const conflict = changes.length > 0
    this.state = conflict ? 'conflict' : 'review'
    this.stopFn = undefined
    this.currentSubmit = undefined
    this.root.dataset.state = this.state
    this.composer.hidden = true
    this.footer.hidden = false
    const submit = button(t('ui.ai.batch.refresh'), conflict ? refresh ?? close : apply, true)
    submit.dataset.batchApply = ''
    const actions = refresh ? [submit, button(t('ui.ai.batch.back'), back)] : []
    this.footer.replaceChildren(...actions, button(t('ui.ai.steps.cancel'), close))
    this.body.replaceChildren()
    this.renderMessages()
    const content = el('div', '', 'batch-review')
    this.body.append(content)
    if (conflict) {
      content.append(el('strong', t('ui.ai.batch.conflict')))
      if (!refresh) content.append(el('div', t('ui.ai.batch.stale')))
      for (const id of changes) {
        const b = [...input.targets, input.tag, ...input.defs].find(b => b.id === id)
        content.append(button(b ? displayNameOf(b) || id : id, () => this.locate(id)))
      }
    }
    const stats = el('div')
    const fields = el('div')
    content.append(el('strong', '#' + displayNameOf(input.tag)), stats, fields)
    if (!input.defs.length) content.append(el('small', t('ui.ai.batch.none')))
    if (review.missing.length) content.append(el('small', t('ui.ai.batch.missing', { fields: review.missing.join(' / ') })))
    const details = el('details')
    details.append(el('summary', t('ui.ai.batch.check')))
    const update = () => {
      const plan = batchPlan(review, excluded)
      this.setStatus(t('ui.ai.batch.summary', {
        n: rows.length, hits: rows.filter(r => r.match).length, count: plan.ids.size, excluded: excluded.size,
        unchanged: rows.filter(r => r.match && !excluded.has(r.id) && !plan.ids.has(r.id)).length,
      }))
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
    content.append(details)
    update()
    this.refreshControls()
    if (this.history.length) content.scrollIntoView({ block: 'start' })
    if (this.root.contains(document.activeElement) || document.activeElement === document.body) details.querySelector('summary')?.focus()
  }

  submitting() {
    this.state = 'submitting'
    this.stopFn = undefined
    this.currentSubmit = undefined
    this.root.dataset.state = 'submitting'
    this.composer.hidden = true
    this.footer.hidden = true
    this.footer.replaceChildren()
    this.body.replaceChildren()
    this.renderMessages()
    this.setStatus(t('ui.ai.batch.submitting'))
    this.refreshControls()
  }

  finish(message: string, close: () => void, id?: string, undo?: () => void) {
    this.state = 'result'
    this.stopFn = undefined
    this.currentSubmit = undefined
    this.root.dataset.state = 'result'
    this.composer.hidden = true
    this.footer.hidden = false
    const actions = []
    if (id) actions.push(button(t('ui.ai.batch.locate'), () => this.locate(id)))
    if (undo) actions.push(button(t('cmd.history.undo'), undo))
    actions.push(button(t('ui.ai.steps.close'), close))
    this.footer.replaceChildren(...actions)
    this.body.replaceChildren()
    this.renderMessages()
    this.setStatus(message)
    if (undo) this.body.append(el('small', t('ui.ai.batch.undoHint')))
    this.refreshControls()
    if (document.activeElement === document.body) actions[0]?.focus()
  }
}
