/**
 * 对话内右侧子智能体管理面板：紧凑两行列表、详情钻取、底部完成/失败/总计。
 * 只渲染 buildSubagentPanelModel 给出的真实行；没有真实控制能力时不画停止按钮。
 */
import { t, type MsgId } from '../../core/infra/msg.ts'
import type {
  SubagentPanelCounts, SubagentPanelModel, SubagentPanelRow, SubagentPanelStatus,
} from '../../core/ai/subagent-panel.ts'
import type { CliAgentId } from '../../core/ai/agent-defs.ts'
import type { DelegationAvailability, DelegationBlockReason } from '../../core/ai/delegation.ts'
import { renderAgentMark } from '../agent-icons.ts'
import { renderIcon } from '../../view/icons.ts'
import { createMarkdownStreamRenderer } from './assistant-markdown.ts'
import { sameAiPlan } from '../../core/ai/plan.ts'
import { createAssistantPlanView } from './assistant-plan.ts'
import { assistantAgentLabel, subagentDurationText } from './assistant-work.ts'

export interface AssistantSubagentsOptions {
  agentForModel: (model: string) => CliAgentId | undefined
  onClose: () => void
  onCancel: (row: SubagentPanelRow) => void
  onOpenChat?: (row: SubagentPanelRow) => void
  draftRoom: () => number | null
  onDraft: (text: string) => void
  onInsertResult?: (text: string) => void
}

export interface AssistantSubagentsUpdate {
  open: boolean
  layout: 'wide' | 'drawer'
  now: number
  stoppingKey: string | null
  canCancel: boolean
  canOpenChat?: boolean
  availability?: DelegationAvailability
}

export interface AssistantSubagentsView {
  readonly element: HTMLElement
  update(model: SubagentPanelModel, options: AssistantSubagentsUpdate): void
  openAgent(id: string, parentRunId?: string, childSessionId?: string): boolean
  refreshDraft(): void
  detailOpen(): boolean
  closeDetail(focusRow?: boolean): boolean
  resetDetail(): void
  focusClose(): void
  destroy(): void
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.textContent = text
  node.className = cls
  return node
}

function statusKey(status: SubagentPanelStatus): MsgId {
  switch (status) {
    case 'running': return 'ui.ai.subagent.status.running'
    case 'completed': return 'ui.ai.subagent.status.completed'
    case 'failed': return 'ui.ai.subagent.status.failed'
    case 'cancelled': return 'ui.ai.subagent.status.cancelled'
    case 'interrupted': return 'ui.ai.delegation.status.interrupted'
    case 'unreported': return 'ui.ai.subagent.status.unreported'
  }
}

function sourceKey(source: SubagentPanelRow['source']): MsgId {
  switch (source) {
    case 'delegated': return 'ui.ai.subagentPanel.source.delegated'
    case 'native': return 'ui.ai.subagentPanel.source.native'
    case 'tool': return 'ui.ai.subagentPanel.source.tool'
  }
}

function availabilityKey(reason: DelegationBlockReason): MsgId {
  switch (reason) {
    case 'delegation-off': return 'ui.ai.subagentPanel.unavailable.delegationOff'
    case 'read-only': return 'ui.ai.subagentPanel.unavailable.readOnly'
    case 'unsupported-route': return 'ui.ai.subagentPanel.unavailable.unsupportedRoute'
    case 'nested': return 'ui.ai.subagentPanel.unavailable.nested'
  }
}

function firstLine(text: string, max: number): string {
  const line = text.split(/\r?\n/).map(part => part.trim()).find(part => part !== '') ?? ''
  return line.length > max ? `${line.slice(0, max)}…` : line
}

function previewOf(row: SubagentPanelRow): { text: string; error: boolean } {
  const error = row.error.trim()
  if (error !== '') return { text: firstLine(error, 200), error: true }
  const result = row.result.trim()
  if (result !== '') return { text: firstLine(result, 160), error: false }
  return { text: firstLine(row.task, 160), error: false }
}

function footerText(counts: SubagentPanelCounts): string {
  return t('ui.ai.subagentPanel.summary', {
    completed: counts.completed,
    failed: counts.failed,
    total: counts.total,
  })
}

type SubagentFilter = 'all' | Exclude<SubagentPanelStatus, 'interrupted'>

export function subagentMatchesFilter(row: SubagentPanelRow, filter: SubagentFilter): boolean {
  switch (filter) {
    case 'all': return true
    case 'running': return row.status === 'running'
    case 'completed': return row.status === 'completed'
    case 'failed': return row.status === 'failed' || row.status === 'interrupted'
    case 'cancelled': return row.status === 'cancelled'
    case 'unreported': return row.status === 'unreported'
  }
}

export function subagentDraft(row: SubagentPanelRow) {
  if (row.status === 'completed' && row.result.trim()) return { kind: 'result', text: row.result } as const
  if (row.source !== 'tool' && row.task.trim() && (subagentMatchesFilter(row, 'failed') || row.status === 'cancelled')) {
    return { kind: 'task', text: row.task } as const
  }
  return null
}

export function findSubagentPanelRow(
  rows: readonly SubagentPanelRow[], id: string, parentRunId?: string, childSessionId?: string,
): SubagentPanelRow | undefined {
  const candidates = rows.filter(row => row.source !== 'tool'
    && (parentRunId === undefined || row.parentRunId === parentRunId))
  const exactIdRows = candidates.filter(row => row.id === id)
  return (parentRunId === undefined ? exactIdRows.at(-1) : exactIdRows[0])
    ?? (childSessionId === undefined ? undefined : candidates.find(row => row.childSessionId === childSessionId))
}

function filterCount(rows: readonly SubagentPanelRow[], filter: SubagentFilter): number {
  return rows.reduce((count, row) => count + (subagentMatchesFilter(row, filter) ? 1 : 0), 0)
}

interface RowHandle {
  el: HTMLLIElement
  button: HTMLButtonElement
  name: HTMLElement
  status: HTMLElement
  sep: HTMLElement
  elapsed: HTMLElement
  model: HTMLElement
  metaSep: HTMLElement
  preview: HTMLElement
  avatar: HTMLElement
  dot: HTMLElement
  trailing: HTMLElement
  nameText: string
  statusRaw: string
  statusText: string
  elapsedText: string
  modelText: string
  previewText: string
  previewError: boolean
  ariaText: string
}

function createRowHandle(row: SubagentPanelRow): RowHandle {
  const li = el('li', '', 'batch-subagent-item')
  li.dataset.subagentKey = row.key
  const button = el('button', '', 'batch-subagent-row')
  button.type = 'button'
  button.dataset.subagentKey = row.key

  const avatar = el('span', '', 'batch-subagent-avatar')
  avatar.setAttribute('aria-hidden', 'true')
  renderIcon(avatar, 'lucide:bot', 'bot', 'sm')
  const dot = el('span', '', 'batch-subagent-dot')
  dot.setAttribute('aria-hidden', 'true')
  dot.dataset.status = row.status
  avatar.append(dot)

  const main = el('span', '', 'batch-subagent-main')
  const top = el('span', '', 'batch-subagent-top')
  const name = el('span', '', 'batch-subagent-name ui-ellipsis')
  const trailing = el('span', '', 'batch-subagent-trailing')
  const status = el('span', '', 'batch-subagent-status')
  const sep = el('span', '·', 'batch-subagent-sep')
  const elapsed = el('span', '', 'batch-subagent-elapsed')
  trailing.append(status, sep, elapsed)
  top.append(name, trailing)
  const meta = el('span', '', 'batch-subagent-meta')
  const model = el('span', '', 'batch-subagent-model ui-ellipsis')
  const metaSep = el('span', '·', 'batch-subagent-meta-sep')
  const preview = el('span', '', 'batch-subagent-preview ui-ellipsis')
  meta.append(model, metaSep, preview)
  main.append(top, meta)
  button.append(avatar, main)
  li.append(button)
  return {
    el: li, button, name, status, sep, elapsed, model, metaSep, preview, trailing, avatar, dot,
    nameText: '', statusRaw: '', statusText: '', elapsedText: '', modelText: '',
    previewText: '', previewError: false, ariaText: '',
  }
}

function updateRow(handle: RowHandle, row: SubagentPanelRow, now: number, agent: CliAgentId | undefined): void {
  if (handle.avatar.dataset.agent !== agent) {
    if (agent) renderAgentMark(handle.avatar, agent)
    else {
      delete handle.avatar.dataset.agent
      renderIcon(handle.avatar, 'lucide:bot', 'bot', 'sm')
    }
    handle.avatar.append(handle.dot)
  }
  handle.el.dataset.status = row.status
  handle.el.dataset.source = row.source
  handle.button.dataset.status = row.status
  handle.button.dataset.source = row.source
  const name = assistantAgentLabel(row)
  if (handle.nameText !== name) {
    handle.nameText = name
    handle.name.textContent = name
  }
  const statusText = t(statusKey(row.status))
  if (handle.statusRaw !== row.status || handle.statusText !== statusText) {
    handle.dot.dataset.status = row.status
    handle.statusRaw = row.status
    handle.statusText = statusText
    handle.status.textContent = statusText
    handle.status.dataset.status = row.status
  }
  const elapsedText = subagentDurationText(row, now)
  if (handle.elapsedText !== elapsedText) {
    handle.elapsedText = elapsedText
    handle.elapsed.textContent = elapsedText
    handle.elapsed.hidden = elapsedText === ''
  }
  handle.sep.hidden = elapsedText === ''
  const modelText = row.model
  if (handle.modelText !== modelText) {
    handle.modelText = modelText
    handle.model.textContent = modelText
    handle.model.hidden = modelText === ''
  }
  const preview = previewOf(row)
  if (handle.previewText !== preview.text) {
    handle.previewText = preview.text
    handle.preview.textContent = preview.text
    handle.preview.hidden = preview.text === ''
  }
  if (handle.previewError !== preview.error) {
    handle.previewError = preview.error
    handle.preview.dataset.tone = preview.error ? 'error' : 'text'
  }
  handle.metaSep.hidden = !(modelText !== '' && preview.text !== '')
  const ariaParts = [name, statusText, elapsedText, modelText, preview.text].filter(part => part !== '' && part !== '·')
  const ariaText = ariaParts.join(' · ')
  if (handle.ariaText !== ariaText) {
    handle.ariaText = ariaText
    handle.button.setAttribute('aria-label', ariaText)
  }
}

export function createAssistantSubagentsView(
  options: AssistantSubagentsOptions,
): AssistantSubagentsView {
  let destroyed = false
  let model: SubagentPanelModel = {
    rows: [],
    counts: { total: 0, running: 0, completed: 0, failed: 0, cancelled: 0 },
  }
  let current: AssistantSubagentsUpdate = {
    open: false, layout: 'wide', now: Date.now(), stoppingKey: null, canCancel: false,
  }
  let detailKey: string | null = null
  let lastDetailSignature: readonly unknown[] = []
  let detailRow: SubagentPanelRow | null = null
  let noticeText = ''
  let activeFilter: SubagentFilter = 'all'
  const rows = new Map<string, RowHandle>()

  const root = el('aside', '', 'batch-subagents')
  root.hidden = true
  root.setAttribute('role', 'complementary')
  root.setAttribute('aria-label', t('ui.ai.subagentPanel.title'))

  const head = el('header', '', 'batch-subagents-head')
  const headIco = el('span', '', 'batch-subagents-head-ico')
  headIco.setAttribute('aria-hidden', 'true')
  renderIcon(headIco, 'lucide:bot', 'bot', 'sm')
  const title = el('strong', t('ui.ai.subagentPanel.title'), 'batch-subagents-title ui-ellipsis')
  const headCount = el('span', '', 'batch-subagents-head-count')
  const closeBtn = el('button', '', 'batch-icon-btn batch-subagents-close')
  closeBtn.type = 'button'
  closeBtn.setAttribute('aria-label', t('ui.ai.subagentPanel.close'))
  closeBtn.dataset.tip = t('ui.ai.subagentPanel.close')
  renderIcon(closeBtn, 'lucide:x', 'x', 'sm')
  closeBtn.addEventListener('click', () => options.onClose())
  head.append(headIco, title, headCount, closeBtn)

  const body = el('div', '', 'batch-subagents-body')
  const listView = el('div', '', 'batch-subagents-list-view')
  const notice = el('div', '', 'batch-subagents-notice')
  notice.hidden = true
  notice.setAttribute('role', 'status')
  const filters = el('div', '', 'batch-subagents-filters')
  filters.setAttribute('role', 'group')
  filters.setAttribute('aria-label', t('ui.ai.subagentPanel.title'))
  const filterButtons = new Map<SubagentFilter, HTMLButtonElement>()
  const filterLabel: Record<SubagentFilter, MsgId> = {
    all: 'ui.ai.subagentPanel.filter.all',
    running: 'ui.ai.subagentPanel.filter.running',
    completed: 'ui.ai.subagentPanel.filter.completed',
    failed: 'ui.ai.subagentPanel.filter.failed',
    cancelled: 'ui.ai.subagentPanel.filter.cancelled',
    unreported: 'ui.ai.subagent.status.unreported',
  }
  for (const filter of ['all', 'running', 'failed', 'unreported', 'completed', 'cancelled'] as const) {
    const button = el('button', '', 'batch-subagents-filter')
    button.type = 'button'
    button.dataset.filter = filter
    button.addEventListener('click', () => {
      activeFilter = filter
      updateList()
    })
    filterButtons.set(filter, button)
    filters.append(button)
  }
  const list = el('ul', '', 'batch-subagents-list')
  list.setAttribute('aria-label', t('ui.ai.subagentPanel.title'))
  const empty = el('div', '', 'batch-subagents-empty')
  const emptyIco = el('span', '', 'batch-subagents-empty-ico')
  emptyIco.setAttribute('aria-hidden', 'true')
  renderIcon(emptyIco, 'lucide:bot', 'bot', 'md')
  empty.append(emptyIco, el('p', t('ui.ai.subagentPanel.empty'), 'batch-subagents-empty-text'))
  const filterEmpty = el('div', t('ui.ai.subagentPanel.filter.empty'), 'batch-subagents-filter-empty')
  filterEmpty.hidden = true
  listView.append(notice, filters, list, empty, filterEmpty)

  const detail = el('div', '', 'batch-subagents-detail')
  detail.hidden = true
  const detailHead = el('div', '', 'batch-subagents-detail-head')
  const backBtn = el('button', '', 'batch-icon-btn batch-subagents-back')
  backBtn.type = 'button'
  backBtn.setAttribute('aria-label', t('ui.ai.subagentPanel.back'))
  backBtn.dataset.tip = t('ui.ai.subagentPanel.back')
  renderIcon(backBtn, 'lucide:arrow-left', 'arrow-left', 'sm')
  backBtn.addEventListener('click', () => closeDetail(true))
  const detailTitle = el('strong', '', 'batch-subagents-detail-title ui-ellipsis')
  const detailStatus = el('span', '', 'batch-subagents-detail-status')
  detailHead.append(backBtn, detailTitle, detailStatus)
  const detailMeta = el('div', '', 'batch-subagents-detail-meta ui-ellipsis')
  const detailScroll = el('div', '', 'batch-subagents-detail-scroll')
  const taskSection = el('section', '', 'batch-subagents-section')
  const taskHeading = el('h4', t('ui.ai.subagentPanel.section.task'), 'batch-subagents-section-title')
  const taskBody = el('div', '', 'batch-subagents-section-body')
  taskSection.append(taskHeading, taskBody)
  const errorSection = el('section', '', 'batch-subagents-section')
  const errorHeading = el('h4', t('ui.ai.subagentPanel.section.error'), 'batch-subagents-section-title')
  const errorBody = el('div', '', 'batch-subagents-section-body batch-subagents-section-body-error')
  errorSection.append(errorHeading, errorBody)
  const resultSection = el('section', '', 'batch-subagents-section')
  const resultHeading = el('h4', t('ui.ai.subagentPanel.section.result'), 'batch-subagents-section-title')
  const resultBody = el('div', '', 'batch-subagents-section-body batch-markdown')
  const resultMarkdown = createMarkdownStreamRenderer(resultBody)
  resultSection.append(resultHeading, resultBody)
  const planSection = el('section', '', 'batch-subagents-plan')
  let planView: ReturnType<typeof createAssistantPlanView> | undefined
  const detailEmpty = el('div', '', 'batch-subagents-detail-empty')
  const detailActions = el('div', '', 'batch-subagents-detail-actions')
  const openChatBtn = el('button', '', 'batch-subagents-open-chat')
  openChatBtn.type = 'button'
  const openChatIco = el('span', '', 'batch-subagents-open-chat-ico')
  openChatIco.setAttribute('aria-hidden', 'true')
  renderIcon(openChatIco, 'lucide:message-square', 'message-square', 'sm')
  const openChatLabel = el('span', t('ui.ai.subagentPanel.openChat'), 'batch-subagents-open-chat-label')
  openChatBtn.append(openChatIco, openChatLabel)
  openChatBtn.hidden = typeof options.onOpenChat !== 'function' || current.canOpenChat === false
  openChatBtn.addEventListener('click', () => {
    if (!detailRow || !options.onOpenChat) return
    options.onOpenChat(detailRow)
  })
  const insertResultBtn = el('button', '', 'batch-subagents-insert-result')
  insertResultBtn.type = 'button'
  insertResultBtn.textContent = t('ui.ai.subagentPanel.insertResult')
  insertResultBtn.addEventListener('click', () => {
    const draft = detailRow && subagentDraft(detailRow)
    if (draft?.kind === 'result') options.onInsertResult?.(draft.text)
  })
  const draftBtn = el('button', '', 'batch-subagents-draft')
  draftBtn.type = 'button'
  const draftLimit = el('span', '', 'batch-subagents-draft-limit')
  draftLimit.setAttribute('role', 'status')
  draftLimit.hidden = true
  draftBtn.addEventListener('click', () => {
    const draft = detailRow && subagentDraft(detailRow)
    if (draft && !draftBtn.hidden && !draftBtn.disabled) options.onDraft(draft.text)
  })
  const stopBtn = el('button', '', 'batch-subagents-stop')
  stopBtn.type = 'button'
  const stopIco = el('span', '', 'batch-subagents-stop-ico')
  stopIco.setAttribute('aria-hidden', 'true')
  renderIcon(stopIco, 'lucide:square', 'square', 'sm')
  const stopLabel = el('span', '', 'batch-subagents-stop-label')
  stopBtn.append(stopIco, stopLabel)
  stopBtn.addEventListener('click', () => {
    if (!detailRow || detailRow.status !== 'running' || !detailRow.canStop || current.stoppingKey !== null) return
    options.onCancel(detailRow)
  })
  detailActions.append(openChatBtn, draftBtn, insertResultBtn, stopBtn, draftLimit)
  detailScroll.append(detailEmpty, taskSection, planSection, errorSection, resultSection)
  detail.append(detailHead, detailMeta, detailScroll, detailActions)

  body.append(listView, detail)
  const footer = el('footer', '', 'batch-subagents-footer ui-ellipsis')
  const resize = el('div', '', 'batch-subagents-resize')
  resize.tabIndex = 0
  resize.setAttribute('role', 'separator')
  resize.setAttribute('aria-orientation', 'vertical')
  resize.setAttribute('aria-label', t('ui.dock.resize'))
  resize.dataset.tip = t('ui.dock.resize')
  const setWidth = (width: number): void => {
    root.style.setProperty('--panel-width', CSS.px(width).toString())
  }
  resize.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary) return
    event.preventDefault()
    resize.setPointerCapture(event.pointerId)
    const start = root.getBoundingClientRect().width + event.clientX
    resize.onpointermove = move => {
      if (move.pointerId === event.pointerId) setWidth(start - move.clientX)
    }
  })
  resize.onlostpointercapture = () => { resize.onpointermove = null }
  resize.ondblclick = () => root.style.removeProperty('--panel-width')
  resize.onkeydown = event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    event.stopPropagation()
    setWidth(root.offsetWidth + (event.key === 'ArrowLeft' ? 24 : -24))
  }
  const sizeObserver = new ResizeObserver(() => {
    if (!root.hidden && root.parentElement?.clientWidth) {
      resize.setAttribute('aria-valuenow', String(Math.round(100 * root.offsetWidth / root.parentElement.clientWidth)))
    }
  })
  sizeObserver.observe(root)
  root.append(resize, head, body, footer)

  const rowByKey = (key: string): SubagentPanelRow | undefined =>
    model.rows.find(row => row.key === key)

  function updateList(): void {
    const visible = model.rows.filter(row => subagentMatchesFilter(row, activeFilter))
    for (const filter of filterButtons.keys()) {
      const button = filterButtons.get(filter)!
      const count = filterCount(model.rows, filter)
      button.hidden = filter !== 'all' && filter !== activeFilter && count === 0
      button.textContent = t(filterLabel[filter]) + ' ' + count
      button.setAttribute('aria-pressed', String(activeFilter === filter))
    }
    const visibleKeys = new Set(visible.map(row => row.key))
    for (const [key, handle] of rows) {
      if (!visibleKeys.has(key)) handle.el.remove()
    }
    visible.forEach((row, index) => {
      const handle = rows.get(row.key)
      if (!handle) return
      handle.el.dataset.orderIndex = String(index)
      const at = list.children[index] ?? null
      if (at !== handle.el) list.insertBefore(handle.el, at)
    })
    empty.hidden = model.rows.length > 0
    filterEmpty.hidden = model.rows.length === 0 || visible.length > 0
    list.hidden = visible.length === 0
    filters.hidden = model.rows.length === 0
  }

  const syncVisibility = (): void => {
    root.hidden = !current.open
    const detailActive = detailKey !== null && detailRow !== null
    listView.hidden = detailActive
    detail.hidden = !detailActive
  }

  function refreshDraft(): void {
    const draft = detailRow && subagentDraft(detailRow)
    const room = draft ? options.draftRoom() : null
    const full = !!draft && room !== null && draft.text.length > room
    if (draftBtn.hidden !== (room === null)) draftBtn.hidden = room === null
    if (draftBtn.disabled === full) return
    draftBtn.disabled = full
    draftLimit.hidden = !full
    draftLimit.textContent = full ? t('ui.ai.subagentPanel.draftLimit') : ''
  }

  function renderDetailRow(row: SubagentPanelRow, now: number, focus: boolean): void {
    const statusText = t(statusKey(row.status))
    detailTitle.textContent = assistantAgentLabel(row)
    detailTitle.title = row.id
    detailStatus.textContent = statusText
    detailStatus.dataset.status = row.status
    const elapsedText = subagentDurationText(row, now)
    const metaParts = [t(sourceKey(row.source))]
    if (row.model !== '') metaParts.push(row.model)
    if (elapsedText !== '') metaParts.push(elapsedText)
    detailMeta.textContent = metaParts.join(' · ')
    taskSection.hidden = row.task.trim() === ''
    taskBody.textContent = row.task
    errorSection.hidden = row.error.trim() === ''
    errorBody.textContent = row.error
    resultSection.hidden = row.result.trim() === ''
    const changedTask = detailRow?.key !== row.key
    if (changedTask || (row.status === 'running' && detailRow?.status !== 'running')) resultMarkdown.reset()
    if (row.status === 'running') resultMarkdown.update(row.result)
    else if (changedTask || detailRow?.result !== row.result || detailRow.status === 'running') resultMarkdown.finish(row.result)
    planSection.hidden = !row.plan
    if (row.plan) {
      if (!planView || detailRow?.key !== row.key) {
        planView = createAssistantPlanView({ compact: true, onInsert: options.onInsertResult })
        planSection.replaceChildren(planView.root)
      }
      planView.update(row.plan, row.status === 'running')
    } else if (planView) {
      planView.root.remove()
      planView = undefined
    }
    const draft = subagentDraft(row)
    insertResultBtn.hidden = !options.onInsertResult || draft?.kind !== 'result'
    draftBtn.dataset.draft = draft?.kind ?? ''
    draftBtn.textContent = t(draft?.kind === 'task' ? 'ui.ai.subagentPanel.retryTask' : 'ui.ai.subagentPanel.carryResult')
    draftBtn.dataset.tip = t(draft?.kind === 'task' ? 'ui.ai.subagentPanel.retryTip' : 'ui.ai.subagentPanel.carryTip')
    detailRow = row
    refreshDraft()
    const hasBody = row.task.trim() !== '' || row.error.trim() !== '' || row.result.trim() !== ''
      || (row.plan?.steps.length ?? 0) > 0
    detailEmpty.hidden = hasBody && (row.status !== 'unreported' || row.result.trim() !== '' || row.error.trim() !== '')
    detailEmpty.textContent = row.status === 'running' ? t('ui.ai.subagentPanel.runningNoResult')
      : row.status === 'unreported' ? t('ui.ai.subagentPanel.unreportedHint')
        : t('ui.ai.subagentPanel.noResult')
    const canStop = row.canStop && current.canCancel && row.taskId !== undefined
    openChatBtn.hidden = typeof options.onOpenChat !== 'function' || current.canOpenChat === false
    const modeText = t(row.continuationMode === 'native' ? 'ui.ai.childThread.modeNative' : 'ui.ai.childThread.modeLocal')
    openChatBtn.dataset.mode = row.continuationMode
    openChatBtn.dataset.tip = t(row.continuationMode === 'native' ? 'ui.ai.childThread.modeNativeTip' : 'ui.ai.childThread.modeLocalTip')
    openChatBtn.setAttribute('aria-label', `${t('ui.ai.subagentPanel.openChat')} · ${modeText}`)
    stopBtn.hidden = !canStop
    stopBtn.disabled = !canStop || current.stoppingKey !== null
    const stopping = current.stoppingKey === row.key
    stopLabel.textContent = t(stopping ? 'ui.ai.subagentPanel.stopping' : 'ui.ai.subagentPanel.stop')
    stopBtn.dataset.stopping = stopping ? '1' : '0'
    stopBtn.setAttribute('aria-label', stopLabel.textContent)
    if (focus) {
      detailScroll.scrollTop = 0
      backBtn.focus({ preventScroll: true })
    }
  }

  function syncDetail(now: number, forceFocus = false): void {
    if (detailKey === null) {
      detailRow = null
      syncVisibility()
      return
    }
    const row = rowByKey(detailKey)
    if (!row) {
      closeDetail(detail.contains(document.activeElement))
      return
    }
    const signature = [
      row.key, row.name, row.status, row.model, row.result, row.error, row.task, row.canStop,
      row.taskId, row.continuationMode, current.stoppingKey, current.canCancel,
      current.canOpenChat ?? true, subagentDurationText(row, now),
    ]
    const changed = signature.some((value, i) => value !== lastDetailSignature[i]) || !sameAiPlan(row.plan, detailRow?.plan)
    if (changed) {
      lastDetailSignature = signature
      renderDetailRow(row, now, forceFocus && row.key === detailKey)
    } else {
      detailRow = row
    }
    syncVisibility()
  }

  function openDetail(key: string): void {
    if (!rowByKey(key)) return
    detailKey = key
    lastDetailSignature = []
    syncDetail(current.now, true)
  }

  function openAgent(id: string, parentRunId?: string, childSessionId?: string): boolean {
    const row = findSubagentPanelRow(model.rows, id, parentRunId, childSessionId)
    if (!row) return false
    openDetail(row.key)
    return true
  }

  function closeDetail(focusRow = false): boolean {
    if (detailKey === null) return false
    const previousKey = detailKey
    resetDetail()
    if (focusRow && current.open) {
      const handle = rows.get(previousKey)
      if (handle?.button.isConnected) handle.button.focus({ preventScroll: true })
      else closeBtn.focus({ preventScroll: true })
    }
    return true
  }

  function resetDetail(): void {
    detailKey = null
    detailRow = null
    lastDetailSignature = []
    planView?.root.remove()
    planView = undefined
    resultMarkdown.reset()
    for (const node of [detailTitle, taskBody, errorBody, detailMeta, detailStatus]) node.replaceChildren()
    syncVisibility()
  }

  const onListKeyDown = (event: KeyboardEvent): void => {
    if (event.isComposing || event.keyCode === 229) return
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return
    const buttons = [...list.querySelectorAll<HTMLButtonElement>('.batch-subagent-row')]
    if (!buttons.length) return
    const active = document.activeElement
    const index = buttons.indexOf(active as HTMLButtonElement)
    let next = index
    if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % buttons.length
    else if (event.key === 'ArrowUp') next = index < 0 ? buttons.length - 1 : (index - 1 + buttons.length) % buttons.length
    else if (event.key === 'Home') next = 0
    else next = buttons.length - 1
    event.preventDefault()
    event.stopPropagation()
    buttons[next]?.focus()
  }
  list.addEventListener('keydown', onListKeyDown)

  function destroy(): void {
    if (destroyed) return
    destroyed = true
    sizeObserver.disconnect()
    list.removeEventListener('keydown', onListKeyDown)
    closeBtn.onclick = null
    backBtn.onclick = null
    openChatBtn.onclick = null
    stopBtn.onclick = null
    root.remove()
  }

  return {
    element: root,
    update(nextModel, updateOptions): void {
      if (destroyed) return
      model = nextModel
      current = { ...updateOptions }
      const availability = updateOptions.availability
      const blocked = availability !== undefined && !availability.available ? availability : null
      if (blocked && nextModel.rows.length === 0) {
        const text = t(availabilityKey(blocked.reason))
        notice.dataset.reason = blocked.reason
        if (noticeText !== text) {
          noticeText = text
          notice.textContent = text
        }
        notice.hidden = false
      } else {
        delete notice.dataset.reason
        if (noticeText !== '') {
          noticeText = ''
          notice.textContent = ''
        }
        notice.hidden = true
      }
      root.dataset.layout = updateOptions.layout
      root.dataset.open = updateOptions.open ? '1' : '0'
      root.dataset.count = String(nextModel.counts.total)
      root.dataset.running = String(nextModel.counts.running)
      headCount.textContent = String(nextModel.counts.total)
      headCount.hidden = nextModel.counts.total === 0
      footer.textContent = footerText(nextModel.counts)
      footer.hidden = nextModel.counts.total === 0

      const seen = new Set<string>()
      for (const row of nextModel.rows) {
        seen.add(row.key)
        let handle = rows.get(row.key)
        if (!handle) {
          handle = createRowHandle(row)
          handle.button.addEventListener('click', () => openDetail(row.key))
          rows.set(row.key, handle)
        }
        updateRow(handle, row, updateOptions.now, options.agentForModel(row.model))
      }
      for (const [key, handle] of [...rows.entries()]) {
        if (seen.has(key)) continue
        handle.el.remove()
        rows.delete(key)
      }
      updateList()
      syncDetail(updateOptions.now)
    },
    detailOpen: () => detailKey !== null && detailRow !== null,
    refreshDraft,
    openAgent,
    closeDetail,
    resetDetail,
    focusClose: () => {
      if (!root.hidden) closeBtn.focus({ preventScroll: true })
    },
    destroy,
  }
}
