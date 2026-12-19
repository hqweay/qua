import { t } from '../../core/infra/msg.ts'
import { assistantKind } from '../../core/ai/assistant.ts'
import { ASSISTANT_ADD_EVENT } from '../../core/ai/assistant-material.ts'
import { isAttachmentSourceId, type AssistantAttachmentRawFile } from '../../core/ai/assistant-attachments.ts'
import {
  defaultAssistantPermission, type AssistantPermissionMode, type AssistantPermissionState,
} from '../../core/ai/assistant-permission.ts'
import { batchPlan, validBatchValue, type BatchReview, type Cell } from '../../core/ai/batch.ts'
import { batchBudget } from '../../core/ai/recipe.ts'
import { cardinalityOf, choicesForDef, propKindOf, propLabel, UNIT_PROP } from '../../core/props/props.ts'
import { displayNameOf } from '../../core/identity/alias.ts'
import type { Block } from '../../core/model/model.ts'
import { renderIcon, type IconName } from '../../view/icons.ts'
import {
  mountAssistantReasoning, type AssistantReasoningState, type AssistantReasoningView,
} from './assistant-reasoning.ts'
import {
  EMPTY_ASSISTANT_ATTACHMENTS_VIEW, mountAssistantAttachments,
  type AssistantAttachmentsView, type AssistantAttachmentsViewState,
} from './assistant-attachments.ts'
import { mountAssistantPermission, type AssistantPermissionView } from './assistant-permission.ts'

export interface AssistantMaterialChip {
  id: string
  kind: 'page' | 'block'
  name: string
  tip?: string
}

export interface AssistantControls {
  restart: () => void
  configure: () => void
  models: () => { value: string; label: string }[]
  selected: () => string
  select: (value: string) => void
  addMaterial: (detail: unknown) => boolean
  reasoning: () => AssistantReasoningState | null
  selectReasoning: (value: string) => void
  permission: () => AssistantPermissionState
  selectPermission: (mode: AssistantPermissionMode) => void
  attachments: () => AssistantAttachmentsViewState
  importAttachments: (files: readonly AssistantAttachmentRawFile[]) => void
  removeAttachment: (id: string) => void
  confirmAttachmentSend: () => void
  cancelAttachmentSend: () => void
  invalidateAttachmentSend: () => void
}

/** External drag/reference modules use the dispatch return value; only a synchronous success prevents default. */
export function forwardAssistantAdd(
  event: { detail: unknown; preventDefault: () => void },
  add: (detail: unknown) => boolean,
): boolean {
  if (add(event.detail) !== true) return false
  event.preventDefault()
  return true
}

/** 与 overlays.css 的并排断点一致：以下覆盖正文，以上与右槽并排并让 #app 额外缩窄。 */
const WIDE_MIN_WIDTH = 1280
const PANEL_DEFAULT_WIDTH = 340
const PANEL_MIN_WIDTH = 300
const PANEL_MAX_WIDTH = 560
/** 三槽网格的最小工作区宽度；助手最宽时也不能把它挤没。 */
const APP_MIN_WIDTH = 920

function clampWidth(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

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

type Turn = { question: string; text: string; sources: { id: string; text: string; name?: string }[] }
type CardState = 'input' | 'generating' | 'review' | 'conflict' | 'submitting' | 'result'

function sourceText(source: { id: string; text: string }) {
  return source.text.replace(/\s+/g, ' ').trim() || source.id
}

function splitModelLabel(label: string): { model: string; provider: string } {
  const at = label.lastIndexOf(' · ')
  return at > 0 ? { model: label.slice(at + 3), provider: label.slice(0, at) } : { model: label, provider: '' }
}

let modelMenuSeq = 0

export class BatchCard {
  private root = el('aside', '', 'ai-batch')
  private resizeHandle = el('div', '', 'batch-resize')
  private body = el('div', '', 'batch-body')
  private footer = el('div', '', 'icon-proposals-footer')
  private status = el('div', '', 'batch-status')
  private question = el('textarea', '', 'batch-question')
  private toggle: HTMLButtonElement
  private expandBtn: HTMLButtonElement
  private newChatBtn: HTMLButtonElement
  private settingsBtn: HTMLButtonElement
  private sendBtn!: HTMLButtonElement
  private materials = el('div', '', 'batch-materials')
  private recipientLine = el('p', '', 'batch-recipient')
  private guide = el('div', '', 'batch-config-guide')
  private guideText = el('span', '', 'batch-guide-text')
  private guideBtn!: HTMLButtonElement
  private modelConfigBtn!: HTMLButtonElement
  private modelPicker = el('div', '', 'batch-model-picker')
  private modelBtn!: HTMLButtonElement
  private modelMenu!: HTMLDivElement
  private modelName = el('span', '', 'batch-model-name ui-ellipsis')
  private modelProvider = el('span', '', 'batch-model-provider ui-ellipsis')
  private modelChoices: { value: string; label: string }[] = []
  private modelSelected = ''
  private modelActive = -1
  private modelMenuOpen = false
  private readonly modelMenuId = `batch-model-menu-${++modelMenuSeq}`
  private readonly attachmentSlot = el('div', '', 'batch-slot')
  private readonly reasoningSlot = el('div', '', 'batch-slot')
  private readonly permissionSlot = el('div', '', 'batch-slot')
  private readonly slotObservers: MutationObserver[] = []
  private reasoningView: AssistantReasoningView | undefined
  private attachmentsView: AssistantAttachmentsView | undefined
  private permissionView: AssistantPermissionView | undefined
  private composer = el('div', '', 'batch-composer')
  private focusEditor: () => void
  private locate: (id: string) => void
  private controls: AssistantControls | undefined
  private history: Turn[] = []
  private state: CardState = 'input'
  private modelCount = 0
  private recipientText = ''
  private sendMode: 'send' | 'stop' = 'send'
  private includedCount = 0
  private currentRecipient: ((question: string) => string) | undefined
  private currentSubmit: ((q: string) => void) | undefined
  private currentConfigure: (() => void) | undefined
  private stopFn: (() => void) | undefined
  private savedScroll = 0
  private preferredWidth = PANEL_DEFAULT_WIDTH
  private stopResize: (() => void) | undefined
  private readonly onViewportResize = () => {
    this.syncPanelWidth()
    if (this.modelMenuOpen) this.closeModelMenu()
    if (!this.root.hidden) this.autoGrow()
  }
  private readonly onModelOutside = (e: Event) => {
    if (!this.modelMenuOpen) return
    const target = e.target
    if (target instanceof Node && this.modelPicker.contains(target)) return
    this.closeModelMenu()
  }
  private readonly onModelFocusIn = (e: FocusEvent) => {
    if (!this.modelMenuOpen) return
    const target = e.target
    if (target instanceof Node && this.modelPicker.contains(target)) return
    this.closeModelMenu()
  }

  constructor(count: number, focusEditor: () => void, locate: (id: string) => void) {
    this.focusEditor = focusEditor
    this.locate = id => {
      if (this.root.dataset.view === 'expanded') this.setView('sidebar')
      if (window.innerWidth < WIDE_MIN_WIDTH) this.fold(true)
      locate(id)
    }
    this.includedCount = count
    const title = t('cmd.ai.assistant')
    this.root.setAttribute('aria-label', title)

    const titleWrap = el('div', '', 'batch-title')
    const titleIco = el('span', '', 'batch-title-ico')
    renderIcon(titleIco, 'lucide:sparkles', 'sparkles', 'sm')
    titleWrap.append(titleIco, el('strong', title))
    this.newChatBtn = iconButton('message-square-plus', t('ui.ai.assistant.newChat'), () => {
      if (!this.isLocked()) this.controls?.restart()
    })
    this.settingsBtn = iconButton('settings', t('ui.ai.assistant.settings'), () => {
      if (!this.isLocked()) this.openConfigure()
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

    this.resizeHandle.setAttribute('role', 'separator')
    this.resizeHandle.setAttribute('aria-orientation', 'vertical')
    this.resizeHandle.setAttribute('aria-label', t('ui.dock.resize'))
    this.resizeHandle.dataset.tip = t('ui.dock.resize')
    this.resizeHandle.addEventListener('mousedown', e => this.startResize(e))
    this.resizeHandle.addEventListener('dblclick', e => {
      e.preventDefault()
      this.preferredWidth = PANEL_DEFAULT_WIDTH
      this.syncPanelWidth()
    })

    this.buildComposer()
    this.refreshModels()

    this.status.setAttribute('role', 'status')
    this.status.hidden = true
    this.footer.hidden = true
    this.root.append(this.resizeHandle, head, this.body, this.status, this.footer, this.composer)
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
    document.body.append(this.root)
    this.mountReasoning()
    this.refreshAttachments()
    this.refreshPermission()
    window.addEventListener('resize', this.onViewportResize)
    this.syncPanelWidth()
  }

  private effectiveWidth() {
    const max = Math.min(PANEL_MAX_WIDTH, window.innerWidth - APP_MIN_WIDTH)
    return clampWidth(this.preferredWidth, PANEL_MIN_WIDTH, max)
  }

  /** 宽屏并排时宽度由面板决定并写回 body，供 #app 的让宽公式读取；覆盖/收起时为 0。 */
  private syncPanelWidth() {
    const beside = !this.root.hidden && this.root.dataset.view !== 'expanded' && window.innerWidth >= WIDE_MIN_WIDTH
    const width = beside ? this.effectiveWidth() : 0
    document.body.style.setProperty('--assistant-panel-width', CSS.px(width).toString())
  }

  private startResize(e: MouseEvent) {
    if (e.button !== 0 || window.innerWidth < WIDE_MIN_WIDTH || this.root.dataset.view === 'expanded') return
    this.stopResize?.()
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const startWidth = this.effectiveWidth()
    let moved = false
    const move = (ev: MouseEvent) => {
      if (Math.abs(ev.clientX - startX) >= 1) moved = true
      if (!moved) return
      const max = Math.min(PANEL_MAX_WIDTH, window.innerWidth - APP_MIN_WIDTH)
      this.preferredWidth = clampWidth(startWidth + startX - ev.clientX, PANEL_MIN_WIDTH, max)
      this.syncPanelWidth()
    }
    const end = () => this.stopResize?.()
    this.stopResize = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', end)
      window.removeEventListener('blur', end)
      delete document.body.dataset.assistantResizing
      this.stopResize = undefined
    }
    document.body.dataset.assistantResizing = '1'
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', end)
    window.addEventListener('blur', end)
  }

  private covering() {
    return this.root.dataset.view === 'expanded' || window.innerWidth < WIDE_MIN_WIDTH
  }

  private trapTab(e: KeyboardEvent) {
    const focusable = [...this.root.querySelectorAll<HTMLElement>('button, select, textarea, input, summary, [tabindex]:not([tabindex="-1"])')]
      .filter(el => !el.hidden && !el.closest('[hidden]') && !(el as HTMLButtonElement).disabled && el.tabIndex >= 0 && el.getClientRects().length > 0)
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
    if (!visible) {
      this.closeModelMenu()
      this.permissionView?.close()
    }
    this.root.hidden = !visible
    this.root.dataset.view = expanded ? 'expanded' : 'sidebar'
    // 展开（覆盖整页）时也要保留「返回侧栏 + 收起助手」两个出口。
    this.toggle.hidden = false
    this.toggle.setAttribute('aria-expanded', String(visible))
    if (expanded !== wasExpanded) {
      const label = t(expanded ? 'ui.ai.assistant.backToSidebar' : 'ui.ai.assistant.expand')
      this.expandBtn.setAttribute('aria-label', label)
      this.expandBtn.dataset.tip = label
      this.expandBtn.setAttribute('aria-expanded', String(expanded))
      const icon: IconName = expanded ? 'minimize-2' : 'maximize-2'
      renderIcon(this.expandBtn, `lucide:${icon}`, icon, 'sm')
    }
    this.syncPanelWidth()
    if (visible) this.autoGrow()
    if ((wasExpanded && !expanded) || (wasHidden && visible)) this.body.scrollTop = this.savedScroll
  }

  private buildComposer() {
    this.materials.setAttribute('role', 'group')
    this.materials.setAttribute('aria-label', t('ui.ai.batch.material', { n: 0 }))

    this.question.rows = 2
    this.question.placeholder = t('ui.ai.assistant.placeholder')
    this.question.setAttribute('aria-label', t('ui.ai.batch.prompt'))
    this.question.addEventListener('input', () => {
      this.autoGrow()
      this.controls?.invalidateAttachmentSend()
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
        if (this.state === 'input' && !this.isLocked()) this.submitQuestion()
      }
    })
    this.question.addEventListener(ASSISTANT_ADD_EVENT, e => {
      forwardAssistantAdd(e as CustomEvent<unknown>, detail => this.controls?.addMaterial?.(detail) === true)
    })

    this.recipientLine.hidden = true
    this.guideText.textContent = t('ui.ai.noConfig')
    this.guideBtn = textIconButton('settings', t('ui.ai.batch.config'), () => {
      if (!this.isLocked()) this.openConfigure()
    }, 'batch-config-link')
    this.guide.hidden = true
    this.guide.append(this.guideText, this.guideBtn)

    this.modelBtn = el('button', '', 'batch-model')
    this.modelBtn.type = 'button'
    this.modelBtn.setAttribute('aria-haspopup', 'listbox')
    this.modelBtn.setAttribute('aria-expanded', 'false')
    this.modelBtn.setAttribute('aria-controls', this.modelMenuId)
    this.modelBtn.setAttribute('aria-label', t('ui.ai.assistant.model'))
    const modelChev = el('span', '', 'batch-model-chev')
    renderIcon(modelChev, 'lucide:chevron-down', 'chevron-down', 'sm')
    const modelText = el('span', '', 'batch-model-text')
    modelText.append(this.modelName, this.modelProvider)
    this.modelBtn.append(modelText, modelChev)
    this.modelBtn.addEventListener('click', () => {
      if (this.modelBtn.disabled) return
      if (this.modelMenuOpen) this.closeModelMenu(true)
      else this.openModelMenu('selected')
    })
    this.modelBtn.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        e.stopPropagation()
        this.openModelMenu(e.key === 'ArrowUp' ? 'last' : 'selected')
      } else if (e.key === 'Escape' && this.modelMenuOpen) {
        e.preventDefault()
        e.stopPropagation()
        this.closeModelMenu(true)
      }
    })
    this.modelMenu = el('div', '', 'batch-model-menu')
    this.modelMenu.id = this.modelMenuId
    this.modelMenu.setAttribute('role', 'listbox')
    this.modelMenu.setAttribute('aria-label', t('ui.ai.assistant.model'))
    this.modelMenu.tabIndex = -1
    this.modelMenu.hidden = true
    this.modelMenu.addEventListener('keydown', e => this.onModelMenuKeydown(e))
    this.modelPicker.append(this.modelBtn, this.modelMenu)

    this.modelConfigBtn = textIconButton('settings', t('ui.ai.batch.config'), () => {
      if (!this.isLocked()) this.openConfigure()
    }, 'batch-config-btn')
    this.modelConfigBtn.querySelector('span')?.classList.add('ui-ellipsis')
    this.sendBtn = el('button', '', 'batch-send')
    this.sendBtn.type = 'button'
    this.sendBtn.onclick = () => {
      if (this.state === 'generating') {
        this.stopFn?.()
        return
      }
      if (this.state === 'input' && !this.isLocked()) this.submitQuestion()
    }

    this.setupSlot(this.attachmentSlot, 'attachment')
    this.setupSlot(this.reasoningSlot, 'reasoning')
    this.setupSlot(this.permissionSlot, 'permission')
    const toolsLeft = el('div', '', 'batch-tools-left')
    toolsLeft.append(this.attachmentSlot, this.modelPicker, this.modelConfigBtn, this.reasoningSlot, this.permissionSlot)
    const bottom = el('div', '', 'batch-composer-bottom')
    bottom.append(toolsLeft, this.sendBtn)
    this.composer.append(this.materials, this.question, this.recipientLine, this.guide, bottom)
    this.setSendButton('send')
  }

  private setupSlot(slot: HTMLDivElement, name: 'attachment' | 'reasoning' | 'permission') {
    slot.dataset.assistantSlot = name
    if (typeof MutationObserver === 'undefined') return
    const hasContent = () => {
      for (const node of slot.childNodes) {
        if (node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() !== '') return true
        if (node instanceof HTMLElement && !node.hidden) return true
      }
      return false
    }
    slot.hidden = true
    const sync = () => {
      const next = !hasContent()
      if (slot.hidden !== next) slot.hidden = next
    }
    const observer = new MutationObserver(sync)
    observer.observe(slot, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['hidden'],
    })
    this.slotObservers.push(observer)
  }

  private mountReasoning() {
    if (this.reasoningView) return
    const slot = this.root.querySelector<HTMLElement>('[data-assistant-slot="reasoning"]')
    if (!slot) return
    this.reasoningView = mountAssistantReasoning(slot, {
      state: () => this.controls?.reasoning() ?? { capability: null, selected: '' },
      select: value => {
        this.controls?.selectReasoning(value)
        this.refreshReasoning()
      },
    })
  }

  private refreshReasoning() {
    this.mountReasoning()
    this.reasoningView?.refresh(this.state !== 'input' || !this.controls)
  }

  private mountAttachments() {
    if (this.attachmentsView) return
    const slot = this.root.querySelector<HTMLElement>('[data-assistant-slot="attachment"]')
    if (!slot) return
    this.attachmentsView = mountAssistantAttachments(this.composer, slot, {
      state: () => this.controls?.attachments() ?? EMPTY_ASSISTANT_ATTACHMENTS_VIEW,
      importFiles: files => this.controls?.importAttachments(files),
      remove: id => this.controls?.removeAttachment(id),
      confirm: () => this.controls?.confirmAttachmentSend(),
      cancel: () => this.controls?.cancelAttachmentSend(),
    })
  }

  private refreshAttachments() {
    this.mountAttachments()
    this.attachmentsView?.refresh(this.state !== 'input' || !this.controls)
  }

  private mountPermission() {
    if (this.permissionView) return
    const slot = this.root.querySelector<HTMLElement>('[data-assistant-slot="permission"]')
    if (!slot) return
    this.permissionView = mountAssistantPermission(slot, {
      state: () => this.controls?.permission() ?? defaultAssistantPermission(),
      select: mode => {
        this.controls?.selectPermission(mode)
        this.refreshPermission()
      },
      modelLabel: () => {
        const item = this.modelChoices.find(entry => entry.value === this.modelSelected)
        return item?.label ?? ''
      },
    })
  }

  private refreshPermission() {
    this.mountPermission()
    this.permissionView?.refresh(!this.controls || this.state === 'submitting')
  }

  private modelOptionEls() {
    return [...this.modelMenu.querySelectorAll<HTMLButtonElement>('.batch-model-option')]
  }

  private positionModelMenu() {
    this.modelMenu.style.left = CSS.px(0).toString()
    const rootRect = this.root.getBoundingClientRect()
    const composerRect = this.composer.getBoundingClientRect()
    const triggerRect = this.modelBtn.getBoundingClientRect()
    const viewport = window.innerWidth || document.documentElement.clientWidth || 0
    const margin = 8
    const width = Math.max(180, Math.min(280, Math.min(composerRect.width || 280, (viewport || 340) - margin * 2)))
    this.modelMenu.style.width = CSS.px(width).toString()
    const rightLimit = (viewport || 340) - margin
    let shift = triggerRect.left + width > rightLimit ? rightLimit - (triggerRect.left + width) : 0
    const leftLimit = (rootRect.left || 0) + margin
    if (triggerRect.left + shift < leftLimit) shift = leftLimit - triggerRect.left
    this.modelMenu.style.left = CSS.px(shift).toString()
  }

  private openModelMenu(initial: 'selected' | 'last') {
    if (this.modelMenuOpen || this.modelChoices.length === 0 || this.state !== 'input' || this.isLocked()) return
    this.modelMenuOpen = true
    this.modelMenu.hidden = false
    this.modelPicker.dataset.open = '1'
    this.modelBtn.setAttribute('aria-expanded', 'true')
    this.positionModelMenu()
    const selectedIndex = this.modelChoices.findIndex(item => item.value === this.modelSelected)
    const index = selectedIndex >= 0 ? selectedIndex : initial === 'last' ? this.modelChoices.length - 1 : 0
    this.setModelActive(index)
    this.modelMenu.focus({ preventScroll: true })
    document.addEventListener('pointerdown', this.onModelOutside, true)
    document.addEventListener('mousedown', this.onModelOutside, true)
    document.addEventListener('focusin', this.onModelFocusIn, true)
  }

  private closeModelMenu(returnFocus = false) {
    if (!this.modelMenuOpen) return
    this.modelMenuOpen = false
    this.modelMenu.hidden = true
    delete this.modelPicker.dataset.open
    this.modelBtn.setAttribute('aria-expanded', 'false')
    this.modelMenu.removeAttribute('aria-activedescendant')
    this.modelActive = -1
    for (const option of this.modelOptionEls()) delete option.dataset.active
    document.removeEventListener('pointerdown', this.onModelOutside, true)
    document.removeEventListener('mousedown', this.onModelOutside, true)
    document.removeEventListener('focusin', this.onModelFocusIn, true)
    if (returnFocus && !this.modelBtn.disabled && !this.modelPicker.hidden && !this.root.hidden) {
      this.modelBtn.focus({ preventScroll: true })
    }
  }

  private setModelActive(index: number) {
    const options = this.modelOptionEls()
    if (!options.length) {
      this.modelActive = -1
      this.modelMenu.removeAttribute('aria-activedescendant')
      return
    }
    const next = Math.min(Math.max(index, 0), options.length - 1)
    this.modelActive = next
    for (let i = 0; i < options.length; i++) {
      const option = options[i]!
      if (i === next) option.dataset.active = '1'
      else delete option.dataset.active
    }
    const active = options[next]!
    this.modelMenu.setAttribute('aria-activedescendant', active.id)
    active.scrollIntoView?.({ block: 'nearest' })
  }

  private onModelMenuKeydown(e: KeyboardEvent) {
    if (!this.modelMenuOpen) return
    if (e.isComposing || e.keyCode === 229) {
      e.stopPropagation()
      return
    }
    const options = this.modelOptionEls()
    if (!options.length) return
    let next = -1
    if (e.key === 'ArrowDown') next = this.modelActive < 0 ? 0 : (this.modelActive + 1) % options.length
    else if (e.key === 'ArrowUp') next = this.modelActive < 0 ? options.length - 1 : (this.modelActive - 1 + options.length) % options.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = options.length - 1
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      const value = options[this.modelActive]?.dataset.value
      if (value) this.chooseModel(value)
      return
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      this.closeModelMenu(true)
      return
    } else if (e.key === 'Tab') {
      this.closeModelMenu(true)
      return
    }
    if (next >= 0) {
      e.preventDefault()
      e.stopPropagation()
      this.setModelActive(next)
    }
  }

  private chooseModel(value: string) {
    if (!this.controls || this.state !== 'input' || this.isLocked()) return
    this.closeModelMenu(true)
    if (!value) return
    this.controls.select(value)
    this.refreshModels()
    this.refreshRecipient()
    this.refreshControls()
  }

  private isLocked() {
    return this.state !== 'input' && this.state !== 'result'
  }

  private canConfigure() {
    return Boolean(this.controls?.configure || this.currentConfigure)
  }

  private openConfigure() {
    if (this.isLocked()) return
    if (this.controls) this.controls.configure()
    else this.currentConfigure?.()
  }

  private autoGrow() {
    this.question.style.height = 'auto'
    const max = Math.min(180, Math.max(72, Math.floor(window.innerHeight * 0.32)))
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

  private renderModelMenu() {
    this.modelMenu.replaceChildren()
    this.modelMenu.removeAttribute('aria-activedescendant')
    this.modelActive = -1
    for (let index = 0; index < this.modelChoices.length; index++) {
      const item = this.modelChoices[index]!
      const parts = splitModelLabel(item.label)
      const selected = item.value === this.modelSelected
      const option = el('button', '', 'batch-model-option')
      option.type = 'button'
      option.tabIndex = -1
      option.id = `${this.modelMenuId}-option-${index}`
      option.dataset.value = item.value
      option.setAttribute('role', 'option')
      option.setAttribute('aria-selected', String(selected))
      if (selected) option.dataset.selected = '1'
      const check = el('span', '', 'batch-model-check')
      if (selected) renderIcon(check, 'lucide:check', 'check', 'sm')
      const text = el('span', '', 'batch-model-option-text')
      text.append(el('span', parts.model, 'batch-model-option-name ui-ellipsis'))
      if (parts.provider) text.append(el('span', parts.provider, 'batch-model-option-provider ui-ellipsis'))
      option.append(check, text)
      option.addEventListener('mouseenter', () => this.setModelActive(index))
      option.addEventListener('mousedown', e => e.preventDefault())
      option.addEventListener('click', e => {
        e.preventDefault()
        e.stopPropagation()
        this.chooseModel(item.value)
      })
      this.modelMenu.append(option)
    }
  }

  private refreshModels() {
    const controls = this.controls
    const models = controls ? controls.models() : []
    const selected = controls ? controls.selected() : ''
    const matched = models.some(item => item.value === selected)
    this.modelCount = models.length
    this.modelChoices = models.map(item => ({ value: item.value, label: item.label }))
    this.modelSelected = selected
    if (this.modelMenuOpen) this.closeModelMenu()
    this.modelPicker.hidden = models.length === 0
    this.modelConfigBtn.hidden = models.length !== 0
    this.modelBtn.dataset.placeholder = matched ? '0' : '1'
    const item = models.find(entry => entry.value === selected)
    if (matched && item) {
      const parts = splitModelLabel(item.label)
      this.modelName.textContent = parts.model
      this.modelProvider.textContent = parts.provider
      this.modelProvider.hidden = parts.provider === ''
      this.modelBtn.setAttribute('aria-label', t('ui.ai.assistant.model') + ' · ' + item.label)
    } else {
      const placeholder = selected ? t('ui.ai.assistant.modelUnavailable') : t('ui.ai.assistant.modelPlaceholder')
      this.modelName.textContent = placeholder
      this.modelProvider.textContent = ''
      this.modelProvider.hidden = true
      this.modelBtn.setAttribute('aria-label', t('ui.ai.assistant.model') + ' · ' + placeholder)
    }
    this.renderModelMenu()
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
    const locked = this.isLocked()
    this.newChatBtn.disabled = locked || !this.controls
    this.settingsBtn.disabled = locked || !this.canConfigure()
    this.guideBtn.disabled = locked || !this.canConfigure()
    this.modelConfigBtn.disabled = locked || !this.canConfigure()
    const editable = this.state === 'input'
    this.refreshReasoning()
    this.refreshAttachments()
    this.refreshPermission()
    if (!editable && this.modelMenuOpen) this.closeModelMenu()
    this.modelBtn.disabled = !editable
    this.question.disabled = !editable
    for (const control of this.materials.querySelectorAll<HTMLButtonElement>('button')) {
      control.disabled = !editable
    }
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
    this.sendBtn.disabled = this.state !== 'input' || locked || this.includedCount <= 0 ||
      !this.recipientText || !this.question.value.trim() || !this.currentSubmit
  }

  private submitQuestion() {
    const q = this.question.value.trim()
    if (!q || this.includedCount <= 0 || !this.recipientText || !this.currentSubmit || this.isLocked()) return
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
          if (isAttachmentSourceId(source.id)) {
            const name = source.name || t('ui.ai.attachments.unnamed')
            const label = t('ui.ai.attachments.source', { name, text })
            const cite = el('span', '', 'batch-cite batch-cite-attachment')
            cite.setAttribute('aria-label', label)
            cite.dataset.tip = label
            const citeIco = el('span', '', 'batch-cite-ico')
            renderIcon(citeIco, 'lucide:paperclip', 'paperclip', 'sm')
            cite.append(citeIco, el('span', name, 'batch-cite-tag ui-ellipsis'), el('span', text, 'batch-cite-label ui-ellipsis'))
            cites.append(cite)
            continue
          }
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
    this.autoGrow()
    if (this.state === 'input') this.question.focus()
    else if (this.state === 'generating') this.sendBtn.focus()
    else this.footer.querySelector<HTMLElement>('button')?.focus()
  }

  remove() {
    this.closeModelMenu()
    this.reasoningView?.destroy()
    this.reasoningView = undefined
    this.attachmentsView?.destroy()
    this.attachmentsView = undefined
    this.permissionView?.destroy()
    this.permissionView = undefined
    for (const observer of this.slotObservers) observer.disconnect()
    this.slotObservers.length = 0
    this.stopResize?.()
    window.removeEventListener('resize', this.onViewportResize)
    document.body.style.setProperty('--assistant-panel-width', CSS.px(0).toString())
    this.root.remove()
    this.focusEditor()
  }

  answer(question: string, text: string, sources: { id: string; text: string; name?: string }[]) {
    this.history.push({
      question,
      text,
      sources: sources.map(source => ({ id: source.id, text: source.text, ...(source.name ? { name: source.name } : {}) })),
    })
    this.question.value = ''
    this.autoGrow()
    if (this.state === 'input') {
      this.renderInputBody()
      this.scrollBottom()
    }
    this.refreshControls()
  }

  private renderMaterials(chips: AssistantMaterialChip[], sourceCount: number, remove: (id: string) => boolean) {
    const box = this.materials
    box.replaceChildren()
    box.setAttribute('aria-label', t('ui.ai.batch.material', { n: sourceCount }))
    if (!chips.length) box.append(el('span', t('ui.ai.batch.noMaterial'), 'batch-material-empty'))
    for (const chip of chips) {
      const wrap = el('span', '', 'batch-chip')
      wrap.dataset.kind = chip.kind
      const name = el('button', chip.name, 'batch-chip-name ui-ellipsis')
      name.type = 'button'
      if (chip.tip) name.dataset.tip = chip.tip
      name.onclick = () => this.locate(chip.id)
      const close = iconButton('x', t('ui.ai.batch.remove', { text: chip.name }), () => {
        if (this.state === 'input' && !this.isLocked()) remove(chip.id)
      }, 'batch-icon-btn batch-chip-remove batch-remove')
      wrap.append(name, close)
      box.append(wrap)
    }
    box.append(el('span', t('ui.ai.batch.count', { n: sourceCount, max: batchBudget.maxBlocks }), 'batch-material-count'))
  }

  compose(chips: AssistantMaterialChip[], sourceCount: number, recipient: (question: string) => string, submit: (q: string) => void,
    configure: () => void, remove: (id: string) => boolean, error = '', totalSources = sourceCount) {
    this.state = 'input'
    this.stopFn = undefined
    this.currentRecipient = recipient
    this.currentSubmit = submit
    this.currentConfigure = configure
    this.root.dataset.state = 'input'
    this.footer.hidden = true
    this.footer.replaceChildren()
    this.composer.hidden = false
    this.includedCount = totalSources
    this.materials.hidden = chips.length === 0 && sourceCount === 0 && totalSources > 0
    this.refreshModels()
    this.refreshRecipient()
    this.renderInputBody()
    this.setStatus(error, error ? 'error' : 'normal')
    this.renderMaterials(chips, sourceCount, remove)
    this.autoGrow()
    this.setSendButton('send')
    this.refreshControls()
    if (!this.root.hidden) this.question.focus()
    if (this.history.length) this.scrollBottom()
    else this.body.scrollTop = 0
  }

  generating(n: number, stop: () => void, attachmentCount = 0) {
    this.state = 'generating'
    this.stopFn = stop
    this.currentSubmit = undefined
    this.root.dataset.state = 'generating'
    this.footer.hidden = true
    this.footer.replaceChildren()
    this.composer.hidden = false
    this.renderInputBody()
    this.setStatus(attachmentCount > 0
      ? t('ui.ai.attachments.progress', { n })
      : t(assistantKind(this.question.value) === 'batch' ? 'ui.ai.batch.progress' : 'ui.ai.assistant.progress', { n }))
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
    if (this.controls?.permission().mode === 'collab') {
      const retract = button(t('ui.ai.permission.retract'), () => {
        if ((this.state !== 'review' && this.state !== 'conflict') || this.controls?.permission().mode !== 'collab') return
        this.controls.selectPermission('read')
        this.refreshPermission()
      })
      retract.dataset.permissionRetract = ''
      retract.dataset.tip = t('ui.ai.permission.retractTip')
      actions.push(retract)
    }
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
