import { t } from '../../core/infra/msg.ts'
import { assistantCitationLocatable, assistantIntent, assistantLocateAllowed, parseAssistantModelValue } from '../../core/ai/assistant.ts'
import type {
  AssistantContextHandoffNotice, AssistantModelEndpoint, AssistantModelSwitchNotice,
} from '../../core/ai/assistant-model-memory.ts'
import { ASSISTANT_ADD_EVENT } from '../../core/ai/assistant-material.ts'
import { assistantLocalPathsFromPaste } from '../../core/ai/assistant-paste.ts'
import {
  assistantSessionDayBucket, assistantSessionDayKey, filterAssistantSessions, groupAssistantSessions,
  type AssistantChildThreadMeta, type AssistantSessionGroupKind, type AssistantSessionMention,
  type AssistantSessionMessageAttachment,
} from '../../core/ai/assistant-sessions.ts'
import {
  ASSISTANT_MINIMAP_HIT_TOLERANCE, ASSISTANT_MINIMAP_MIN_ITEMS,
  ASSISTANT_MINIMAP_NAV_REACH, ASSISTANT_MINIMAP_PREVIEW_INSET,
  deriveAssistantMinimapItems, groupAssistantMinimapMarks,
  resolveAssistantMinimapCurrentIndex, resolveAssistantMinimapGeometry,
  resolveAssistantMinimapIndexFromPointer,
  resolveAssistantMinimapMarkCount, resolveAssistantMinimapMarkIndex,
  resolveAssistantMinimapNaturalHeight,
  resolveAssistantMinimapPreviewMaxWidth, resolveAssistantMinimapPreviewTop,
  resolveAssistantMinimapScrollTop, resolveAssistantMinimapTopPercent, stepAssistantMinimapIndex,
  type AssistantMinimapItem,
} from '../../core/ai/assistant-minimap.ts'
import { forwardAssistantMinimapWheel, stopAssistantMinimapWheel } from './assistant-minimap-wheel.ts'
import { truncateAssistantPlainText } from '../../core/ai/markdown.ts'
import {
  attachmentKindOf, isAttachmentSourceId,
  type AssistantAttachmentRawFile, type AssistantAttachmentSummary,
} from '../../core/ai/assistant-attachments.ts'
import {
  assistantInlineTokenPresence, assistantMentionPlaceholder,
  insertAssistantInlinePlaceholders, removedAssistantInlineTokens, removeAssistantInlinePlaceholder,
  splitAssistantInlineSegments, type AssistantInlineContext, type AssistantInlineSkill, type AssistantInlineTokenPresence,
} from '../../core/ai/assistant-tokens.ts'
import {
  defaultAssistantPermission, type AssistantPermissionMode, type AssistantPermissionState,
} from '../../core/ai/assistant-permission.ts'
import { batchPlan, validBatchValue, type BatchReview, type Cell } from '../../core/ai/batch.ts'
import type { ProposalReview } from '../../core/ai/proposal.ts'
import {
  assistantQuotePreview, assistantQuotedMessageText, assistantResponseQuoteText, normalizeAssistantQuoteText,
  splitAssistantQuotes, type AssistantQuote, type AssistantQuoteAddResult,
} from '../../core/ai/assistant-quotes.ts'
import {
  assistantComposerKeyAction, cloneAssistantSteers,
  type AssistantQueueItem, type AssistantQueueState, type AssistantSteerRecord,
} from '../../core/ai/assistant-queue.ts'
import { cardinalityOf, choicesForDef, propKindOf, propLabel, UNIT_PROP } from '../../core/props/props.ts'
import { displayNameOf } from '../../core/identity/alias.ts'
import type { Block } from '../../core/model/model.ts'
import type { AiToolInfo } from '../../core/ai/stream.ts'
import type { AiSubagentInfo } from '../../core/ai/subagents.ts'
import type { DelegatedTaskStatusView, DelegationAvailability } from '../../core/ai/delegation.ts'
import {
  buildSubagentPanelModel, subagentPanelRowFromInfo,
  type SubagentPanelModel, type SubagentPanelRow,
} from '../../core/ai/subagent-panel.ts'
import type { AiOutputSpeed } from '../../core/ai/output-speed.ts'
import { renderIcon, type IconName } from '../../view/icons.ts'
import {
  assistantMessageClock, assistantMessageDateTime, assistantOutputSpeedLabel, assistantOutputSpeedText,
  assistantWorkSummary, createAssistantWorkView, createMarkdownStreamRenderer, formatWorkDuration,
  renderAssistantMarkdownElement, renderMarkdownInto, type AssistantWorkSnapshot, type AssistantWorkView,
  type MarkdownStreamRenderer,
} from './assistant-work.ts'
import { dismissAssistantCompletion } from './assistant-completion.ts'
import {
  mountAssistantReasoning, reasoningShortLabel, type AssistantReasoningState, type AssistantReasoningView,
} from './assistant-reasoning.ts'
import {
  assistantModelGroups, assistantProviderInitials, assistantProviderTone, mountAssistantModelPicker,
  splitModelLabel, type AssistantAgentViewState, type AssistantModelChoice, type AssistantModelGroup,
  type AssistantModelPickerHandle,
} from './assistant-model-picker.ts'
import { AssistantQuotaPopover } from './assistant-quota-popover.ts'
import type { AssistantUsagePanelDeps } from './assistant-usage-panel.ts'
import type { QuotaSnapshot } from '../../core/ai/quota.ts'
import type { QuotaProviderTarget } from '../../core/ai/quota-aggregate.ts'
import { renderAgentMark } from '../agent-icons.ts'
import {
  assistantAttachmentIcon, assistantAttachmentMeta, EMPTY_ASSISTANT_ATTACHMENTS_VIEW, mountAssistantAttachments,
  readAssistantAttachmentFiles,
  type AssistantAttachmentsView, type AssistantAttachmentsViewState,
} from './assistant-attachments.ts'
import { mountAssistantPermission, type AssistantPermissionView } from './assistant-permission.ts'
import { createAssistantSubagentsView, type AssistantSubagentsView } from './assistant-subagents.ts'
import type { AiQuestionAnswer, AiQuestionCard } from '../../core/ai/question.ts'
import { placeNear } from '../../view/place.ts'
import { QuestionPanelView, formatQuestionCardPlainText, renderQuestionCards } from './assistant-questions.ts'
import {
  bindAssistantSelectionToolbar, type AssistantSelectionToolbarHandle,
} from './assistant-selection-toolbar.ts'
import {
  createAssistantQuoteEditor, type AssistantQuoteEditorHandle, type AssistantQuoteEditorSessionKind,
} from './assistant-quote-editor.ts'

export interface AssistantMaterialChip {
  id: string
  kind: 'page' | 'block'
  name: string
  tip?: string
}

export interface AssistantSessionItem {
  id: string
  title: string
  preview: string
  createdAt: number
  favorite: boolean
  active: boolean
  busy: boolean
}

export interface AssistantSessionsView {
  activeId: string | null
  items: AssistantSessionItem[]
}

export interface AssistantControls {
  newSession: () => void
  configure: (view: 'dock' | 'tab') => void
  /** 右侧共享面板开关（仅影响右槽侧面，不碰中心助手标签页） */
  collapseSide: () => void
  expandToTab: () => void
  backToSidebar: () => void
  closeTabView: () => void
  draft: () => string
  draftChanged: (value: string) => void
  history: () => readonly AssistantTurn[]
  /** 父对话内查看委派任务状态/结果（复用主进程任务记录） */
  delegatedTasks?: () => readonly DelegatedTaskStatusView[]
  /** 主动拉取当前会话委派任务列表（面板轮询/取消后） */
  refreshDelegatedTasks?: () => void
  /** 停止运行中的委派任务（仅主会话有真实取消能力时提供） */
  cancelDelegatedTask?: (taskId: string) => Promise<boolean>
  /** 点击右侧任务打开独立可交互子对话 */
  openChildThread?: (row: SubagentPanelRow) => void
  /** 当前会话委派可用性（与发送门禁同一判据；仅决定提示，不拦历史续聊） */
  delegationAvailability?: () => DelegationAvailability
  /** 当前会话若为子对话，返回其元数据（否则 null） */
  activeChildThread?: () => AssistantChildThreadMeta | null
  /** 从子对话返回原父对话 */
  returnFromChildThread?: () => void
  /** 当前库 id（子智能体面板只在同库历史里聚合，不跨库） */
  libraryId?: () => string
  models: () => readonly AssistantModelChoice[]
  selected: () => string
  select: (value: string) => void
  /** 当前会话的 Agent / 原生模式选择状态（选择在会话内持久） */
  agents: () => AssistantAgentViewState
  selectAgent: (value: string) => void
  selectAgentMode: (value: string) => void
  /** 全部已配置提供商的稳定目标清单（额度弹窗汇总；空数组显示空态） */
  quotaTargets?: () => readonly QuotaProviderTarget[]
  /** 读取当前选中模型所属配置的实际额度（共享设置页读取；缺省显示不支持） */
  readQuota?: (configId: string) => Promise<QuotaSnapshot>
  /** 读取当前库的 Token 用量统计元数据（按库隔离） */
  tokenUsage?: AssistantUsagePanelDeps
  favoriteModels: () => readonly string[]
  recentModels: () => readonly string[]
  toggleFavorite: (value: string) => void
  addMaterial: (detail: unknown) => boolean
  removeMaterial: (id: string) => boolean
  reasoning: () => AssistantReasoningState | null
  selectReasoning: (value: string) => void
  permission: () => AssistantPermissionState
  selectPermission: (mode: AssistantPermissionMode) => void
  /** 已启用技能（`/技能名` 命令 token 高亮用；缺省不识别） */
  skills?: () => readonly AssistantInlineSkill[]
  attachments: () => AssistantAttachmentsViewState
  importAttachments: (files: readonly AssistantAttachmentRawFile[]) => readonly AssistantAttachmentSummary[]
  importLocalPaths: (paths: readonly string[]) => Promise<readonly AssistantAttachmentSummary[]>
  removeAttachment: (id: string) => void
  confirmAttachmentSend: () => void
  cancelAttachmentSend: () => void
  invalidateAttachmentSend: () => void
  sessions: () => AssistantSessionsView
  selectSession: (id: string) => void
  renameSession: (id: string, title: string) => void
  toggleFavoriteSession: (id: string) => void
  deleteSession: (id: string) => void
  /** 提交运行中提问卡的回答（仅 live 卡片可用；历史卡片只读） */
  answerQuestion: (id: string, answers: readonly AiQuestionAnswer[]) => boolean
  /** 取消运行中的提问（回传 cancelled，助手继续或结束） */
  cancelQuestion?: (id: string) => boolean
  /** 待发引用（与草稿、可选批注、回复上下文一样随会话保存） */
  quotes: () => readonly AssistantQuote[]
  addQuote: (text: string) => AssistantQuoteAddResult
  setReply: (text: string) => AssistantQuoteAddResult
  updateQuoteComment: (id: string, comment: string) => boolean
  removeQuote: (id: string) => boolean
  /** 会话级发送队列快照（内存）；dock/tab/侧聊各自 runtime 隔离 */
  queue: () => AssistantQueueState
  enqueueDraft: () => boolean
  steerDraft: () => boolean
  removeQueueItem: (id: string) => void
  updateQueueItem: (id: string, text: string) => boolean
  queueItemNow: (id: string) => boolean
  resumeQueue: () => void
  /** 打开独立侧聊；侧聊自己的 composer 不提供此动作 */
  askInSideChat?: (text: string) => boolean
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

/** 面板并排所需的最小卡片宽度（再窄就变卡片内抽屉） */
const SUBAGENT_PANEL_WIDE_MIN = 760

/** 与 overlays.css 的窄窗助手独占列断点一致（max-width 839） */
const NARROW_MAX_WIDTH = 839

/** 队列超过这个数先折叠前三条，其余经「显示全部」展开。 */
const QUEUE_VISIBLE_ROWS = 3

function narrowLayout(): boolean {
  return window.innerWidth <= NARROW_MAX_WIDTH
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

export interface AssistantTurn {
  question: string
  text: string
  /** 该轮模型运行的 runId（迟到子代理结果按它归属原轮，旧数据缺省） */
  runId?: string
  sources: { id: string; text: string; name?: string }[]
  mentions?: AssistantSessionMention[]
  attachments?: AssistantSessionMessageAttachment[]
  reasoning?: string
  /** 该轮模型真实模型名（用于子智能体面板；旧数据缺省） */
  model?: string
  /** 该轮实际成功使用的提供方实例与模型端点（用于恢复与历史核对；旧数据缺省） */
  usedEndpoint?: AssistantModelEndpoint
  modelSwitch?: AssistantModelSwitchNotice
  contextHandoff?: AssistantContextHandoffNotice
  tools?: AiToolInfo[]
  subagents?: AiSubagentInfo[]
  libraryId?: string
  workMs?: number
  askedAt?: number
  answeredAt?: number
  outputSpeed?: AiOutputSpeed
  questions?: AiQuestionCard[]
  quotes?: AssistantQuote[]
  steers?: AssistantSteerRecord[]
  interrupted?: true
}
type CardState = 'input' | 'generating' | 'review' | 'conflict' | 'proposal' | 'submitting' | 'result' | 'empty'

function sourceText(source: { id: string; text: string }) {
  return source.text.replace(/\s+/g, ' ').trim() || source.id
}

function assistantEndpointNoticeLabel(endpoint: AssistantModelEndpoint, includeProvider: boolean): string {
  if (!includeProvider) return endpoint.model
  const provider = endpoint.providerName.trim() || endpoint.providerKey
  return `${provider} · ${endpoint.model}`
}

function assistantEndpointIdentityChanged(from: AssistantModelEndpoint, to: AssistantModelEndpoint): boolean {
  return from.providerKey !== to.providerKey || from.configId !== to.configId
}

function delegatedStatusLabel(status: DelegatedTaskStatusView['status']): string {
  switch (status) {
    case 'completed': return t('ui.ai.subagent.status.completed')
    case 'failed': return t('ui.ai.subagent.status.failed')
    case 'cancelled': return t('ui.ai.subagent.status.cancelled')
    case 'interrupted': return t('ui.ai.delegation.status.interrupted')
    case 'running': return t('ui.ai.subagent.status.running')
  }
}

function delegatedPreviewText(task: DelegatedTaskStatusView): string {
  const error = (task.error ?? '').trim()
  const summary = (task.summary ?? '').trim()
  const raw = error !== '' ? error : summary
  if (raw !== '') {
    const line = raw.replace(/\s+/g, ' ')
    return line.length > 240 ? `${line.slice(0, 240)}…` : line
  }
  return task.status === 'running' ? '' : t('ui.ai.delegation.emptyResult')
}

function delegatedElapsedText(task: DelegatedTaskStatusView): string {
  const start = task.startedAt
  const end = task.completedAt
  if (typeof start !== 'number' || typeof end !== 'number' || start <= 0 || end < start) return ''
  return formatWorkDuration(end - start)
}

let modelMenuSeq = 0
let sessionsPanelSeq = 0
let quotaPopoverSeq = 0
let titleMenuSeq = 0
let subagentPanelSeq = 0
let sourcePreviewSeq = 0

export class BatchCard {
  private root = el('aside', '', 'ai-batch')
  private body = el('div', '', 'batch-body')
  private footer = el('div', '', 'icon-proposals-footer')
  private status = el('div', '', 'batch-status')
  private titleText = el('strong', t('cmd.ai.assistant'), 'batch-title-text ui-ellipsis')
  private titleMenu = el('div', '', 'batch-title-menu')
  private readonly titleMenuId = `batch-title-menu-${++titleMenuSeq}`
  private titleMenuOpen = false
  private titleMenuActive = -1
  private titleMenuItems: HTMLButtonElement[] = []
  private titleInput: HTMLInputElement | null = null
  private titleRenamingId: string | null = null
  private titleRenameCancel: (() => void) | null = null
  private question = el('textarea', '', 'batch-question')
  private questionWrap = el('div', '', 'batch-question-wrap')
  private questionMirror = el('div', '', 'batch-question-mirror')
  private materialChips: readonly AssistantMaterialChip[] = []
  private attachmentItems: readonly AssistantAttachmentSummary[] = []
  private presentTokens: AssistantInlineTokenPresence = { mentions: new Set(), attachments: new Set() }
  private lastSelection = { start: 0, end: 0 }
  private selectionKnown = false
  private textSyncDepth = 0
  private exitBtn: HTMLButtonElement
  private expandBtn: HTMLButtonElement
  private sessionsToggleBtn: HTMLButtonElement
  private sessionsPanel = el('div', '', 'batch-sessions')
  private sessionsSearch = el('input', '', 'batch-sessions-search-input')
  private sessionsList = el('div', '', 'batch-sessions-list')
  private sessionsCount = el('span', '', 'batch-sessions-count')
  private sessionsPanelOpen = false
  private sessionsQuery = ''
  private editingSessionId: string | null = null
  private pendingQuestion = ''
  private pendingSteers: AssistantSteerRecord[] = []
  private queueSessionId: string | null | undefined = undefined
  private queueKey = ''
  private queueEditingId: string | null = null
  private queueEditingValue = ''
  private queueShowAll = false
  private lastActiveSessionId: string | null = null
  private knownSessionIds = new Set<string>()
  private renderedSessionId: string | null = null
  private lastHistoryCount = 0
  private sessionEnterTimer: number | null = null
  private readonly sessionsPanelId = `batch-sessions-${++sessionsPanelSeq}`
  private newChatBtn: HTMLButtonElement
  private sendBtn!: HTMLButtonElement
  private stopBtn!: HTMLButtonElement
  private queueBtn!: HTMLButtonElement
  private composerHint = el('div', '', 'batch-composer-hint')
  private queueBox = el('div', '', 'batch-queue')
  private materials = el('div', '', 'batch-materials')
  private replyRow = el('div', '', 'batch-reply')
  private replyKey = ''
  private quoteRow = el('div', '', 'batch-quotes')
  private quoteKey = ''
  private pendingQuotes: AssistantQuote[] = []
  private selectionToolbar: AssistantSelectionToolbarHandle | undefined
  private quoteEditor: AssistantQuoteEditorHandle | undefined
  private modelConfigBtn!: HTMLButtonElement
  private modelPicker = el('div', '', 'batch-model-picker')
  private modelBtn!: HTMLButtonElement
  private modelPickerView: AssistantModelPickerHandle | undefined
  private modelBadge = el('span', '', 'batch-model-badge')
  private modelName = el('span', '', 'batch-model-name ui-ellipsis')
  private modelEffort = el('span', '', 'batch-model-effort ui-ellipsis')
  private modelChoices: AssistantModelChoice[] = []
  private modelGroups: AssistantModelGroup[] = []
  private agentsByModel = new Map<string, AssistantModelChoice['agent']>()
  private modelSelected = ''
  private modelMenuOpen = false
  private readonly modelMenuId = `batch-model-menu-${++modelMenuSeq}`
  private quotaBtn!: HTMLButtonElement
  private quotaPopover: AssistantQuotaPopover | null = null
  private readonly quotaPopoverId = `batch-quota-pop-${++quotaPopoverSeq}`
  private modelPermissionFooter = el('div', '', 'batch-model-permission')
  private modelWarning = el('div', '', 'batch-model-warning ui-ellipsis')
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
  private state: CardState = 'input'
  private modelCount = 0
  private recipientText = ''
  private sendMode: 'send' | 'steer' | 'answer' = 'send'
  private currentRecipient: ((question: string) => string) | undefined
  private currentSubmit: ((q: string) => void) | undefined
  private currentConfigure: (() => void) | undefined
  private stopFn: (() => void) | undefined
  private streamSnapshot: AssistantWorkSnapshot | null = null
  private streamPaintQueued = false
  private streamRoot: HTMLElement | null = null
  private streamWorkHost: HTMLElement | null = null
  private streamWorkView: AssistantWorkView | null = null
  private questionPanelHost = el('div', '', 'batch-question-host')
  private questionPanelView: QuestionPanelView | undefined
  private liveQuestionCards: readonly AiQuestionCard[] = []
  private activeQuestionCardId: string | null = null
  private readonly questionAnswerStates = new Map<string, {
    questionIndex: number
    selected: Set<string>[]
    custom: string[]
    collapsed: boolean
    submitting: boolean
  }>()
  private answerSavedDraft: string | null = null
  private answerSavedSelection = { start: 0, end: 0 }
  private questionAdvanceTimer: number | null = null
  private streamQuestionAnswersHost: HTMLElement | null = null
  private streamQuestionAnswersKey = ''
  private streamMarkdown: MarkdownStreamRenderer | null = null
  private streamTextRendered = ''
  private readonly workOpen = new Map<string, boolean>()
  private workTimer: number | null = null
  // 只保存离开末尾的会话，缺省跟随最新一轮。换宽重排后以消息为锚恢复。
  private readingPositions = new Map<string, { index: number; offset: number }>()
  private chatWrap = el('div', '', 'batch-chat')
  private main = el('div', '', 'batch-main')
  private shell = el('div', '', 'batch-shell')
  private delegatedBox = el('section', '', 'batch-delegated')
  private delegatedKey = ''
  private delegatedTasks: readonly DelegatedTaskStatusView[] = []
  private subagentScrim = el('div', '', 'batch-subagents-scrim')
  private childBar = el('div', '', 'batch-child-bar')
  private childBackBtn = el('button', '', 'batch-child-back')
  private childModeBadge = el('span', '', 'batch-child-mode')
  private childStatusText = el('span', '', 'batch-child-status')
  private childStopBtn = el('button', '', 'batch-child-stop')
  private childStopping = false
  private readonly subagentPanelId = `batch-subagents-${++subagentPanelSeq}`
  private subagentsToggleBtn!: HTMLButtonElement
  private subagentBadge = el('span', '', 'batch-subagents-count')
  private subagentsView!: AssistantSubagentsView
  private subagentPanelOpen = false
  private subagentLayout: 'wide' | 'drawer' = 'wide'
  private subagentTimer: number | null = null
  private subagentTick = 0
  private subagentLiveDirty = false
  private stoppingTaskKey: string | null = null
  private subagentModel: SubagentPanelModel = {
    rows: [],
    counts: { total: 0, running: 0, completed: 0, failed: 0, cancelled: 0 },
  }
  private scrollEnd = el('div', '', 'batch-scroll-end')
  private scrollEndBtn = el('button', '', 'batch-scroll-end-btn')
  private scrollEndShown = false
  private minimap = el('div', '', 'batch-minimap')
  private minimapStage = el('div', '', 'batch-minimap-stage')
  private minimapPrev = el('button', '', 'batch-minimap-nav batch-minimap-nav-prev')
  private minimapNext = el('button', '', 'batch-minimap-nav batch-minimap-nav-next')
  private minimapRail = el('button', '', 'batch-minimap-rail')
  private minimapTrack = el('span', '', 'batch-minimap-track')
  private minimapPreview = el('div', '', 'batch-minimap-preview')
  private minimapPreviewQuestion = el('span', '', 'batch-minimap-preview-question ui-ellipsis')
  private minimapPreviewAnswer = el('span', '', 'batch-minimap-preview-answer')
  private minimapItems: AssistantMinimapItem[] = []
  private minimapMarksKey = ''
  private minimapMarkCount = 0
  private minimapPreviewIndex: number | null = null
  private minimapCurrentIndex: number | null = null
  private minimapAtEnd = false
  private minimapVisibleItems = new Set<number>()
  private minimapPreviewLeft = 0
  private minimapSessionId: string | null | undefined = undefined
  private minimapRaf: number | null = null
  private minimapLayoutRaf: number | null = null
  private minimapResizeObserver: ResizeObserver | null = null
  private minimapJumpTimer: number | null = null
  private minimapJumpTarget: HTMLElement | null = null
  private minimapPointerId: number | null = null
  private minimapPointerStartY = 0
  private minimapDragging = false
  private quoteHighlightTimer: number | null = null
  private sourcePreviewEl: HTMLElement | null = null
  private sourcePreviewAnchor: HTMLElement | null = null
  private readonly onViewportResize = () => {
    if (this.modelMenuOpen) this.closeModelMenu()
    this.hideSourcePreview()
    if (!this.root.hidden) {
      this.autoGrow()
      this.quoteEditor?.refresh()
      this.scheduleMinimapLayoutRefresh()
      this.refreshHeaderOverflow()
      this.syncSubagentLayout()
    }
  }
  private readonly onDocumentSelectionChange = () => {
    if (document.activeElement === this.question) this.captureSelection()
  }
  private readonly headerResize = new ResizeObserver(() => this.refreshHeaderOverflow())
  private readonly subagentResize = new ResizeObserver(() => this.syncSubagentLayout())
  private readonly composerResize = new ResizeObserver(() => this.syncComposerCompact())
  private readonly onTitleMenuOutside = (event: PointerEvent): void => {
    if (!this.titleMenuOpen) return
    const target = event.target
    if (target instanceof Node && (this.titleMenu.contains(target) || this.titleText.contains(target))) return
    this.closeTitleMenu(false)
  }
  private readonly onTitleMenuFocusIn = (event: FocusEvent): void => {
    if (!this.titleMenuOpen) return
    const target = event.target
    if (target instanceof Node && (this.titleMenu.contains(target) || this.titleText.contains(target))) return
    this.closeTitleMenu(false)
  }
  private readonly onTitleMenuResize = (): void => {
    if (this.titleMenuOpen) this.positionTitleMenu()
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
    if (target === document.body || target === document.documentElement) return
    this.closeModelMenu()
  }

  constructor(_count: number, focusEditor: () => void, locate: (id: string) => void) {
    this.focusEditor = focusEditor
    this.locate = id => {
      if (this.root.hidden) {
        locate(id)
        return
      }
      const narrow = narrowLayout()
      if (this.root.dataset.view === 'tab') {
        this.controls?.backToSidebar()
        if (narrow) this.controls?.collapseSide()
      } else if (narrow) {
        // 窄窗助手独占右槽列：定位原文先收起，让正文那一列回到屏幕上
        this.controls?.collapseSide()
      }
      locate(id)
    }
    const title = t('cmd.ai.assistant')
    this.root.setAttribute('aria-label', title)

    this.sessionsToggleBtn = iconButton('list', t('ui.ai.sessions.toggle'), () => {
      this.setSessionsPanelOpen(!this.sessionsPanelOpen)
    }, 'batch-icon-btn batch-sessions-toggle')
    this.sessionsToggleBtn.setAttribute('aria-expanded', 'false')
    this.sessionsToggleBtn.setAttribute('aria-controls', this.sessionsPanelId)
    this.newChatBtn = iconButton('message-square-plus', t('ui.ai.assistant.newChat'), () => {
      this.setSessionsPanelOpen(false)
      this.controls?.newSession()
    })
    this.subagentsToggleBtn = iconButton('bot', t('ui.ai.subagentPanel.toggle'), () => {
      const open = !this.subagentPanelOpen
      this.setSubagentPanelOpen(open)
      if (open) this.subagentsView.focusClose()
    }, 'batch-icon-btn batch-subagents-toggle')
    this.subagentsToggleBtn.setAttribute('aria-expanded', 'false')
    this.subagentsToggleBtn.setAttribute('aria-controls', this.subagentPanelId)
    this.subagentBadge.hidden = true
    this.subagentsToggleBtn.append(this.subagentBadge)
    this.expandBtn = iconButton('maximize-2', t('ui.ai.assistant.expand'), () => {
      if (this.root.dataset.view === 'tab') this.controls?.backToSidebar()
      else this.controls?.expandToTab()
    })
    this.expandBtn.setAttribute('aria-expanded', 'false')
    this.exitBtn = iconButton('arrow-left', t('ui.ai.assistant.exit'), () => this.controls?.collapseSide(), 'batch-icon-btn batch-exit-btn')
    const head = el('header', '', 'batch-head')
    const actions = el('div', '', 'batch-head-actions')
    actions.append(this.sessionsToggleBtn, this.newChatBtn, this.subagentsToggleBtn, this.expandBtn)
    head.append(this.exitBtn, this.titleText, actions)
    this.bindTitleActions()

    this.sessionsPanel.id = this.sessionsPanelId
    this.sessionsPanel.hidden = true
    this.sessionsPanel.setAttribute('role', 'region')
    this.sessionsPanel.setAttribute('aria-label', t('ui.ai.sessions.title'))
    const sessionsHead = el('div', '', 'batch-sessions-head')
    sessionsHead.append(
      el('strong', t('ui.ai.sessions.title'), 'batch-sessions-title'),
      this.sessionsCount,
      iconButton('x', t('ui.ai.sessions.close'), () => this.setSessionsPanelOpen(false), 'batch-icon-btn batch-sessions-close'),
    )
    const sessionsSearchWrap = el('div', '', 'batch-sessions-search')
    const sessionsSearchIco = el('span', '', 'batch-sessions-search-ico')
    renderIcon(sessionsSearchIco, 'lucide:search', 'search', 'sm')
    this.sessionsSearch.type = 'search'
    this.sessionsSearch.placeholder = t('ui.ai.sessions.search')
    this.sessionsSearch.setAttribute('aria-label', t('ui.ai.sessions.search'))
    this.sessionsSearch.spellcheck = false
    this.sessionsSearch.autocomplete = 'off'
    this.sessionsSearch.addEventListener('input', () => {
      this.sessionsQuery = this.sessionsSearch.value
      this.renderSessionsPanel()
    })
    this.sessionsSearch.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        this.setSessionsPanelOpen(false, true)
      } else if (e.key === 'ArrowDown') {
        const first = this.sessionsList.querySelector<HTMLButtonElement>('.batch-session-pick')
        if (first) {
          e.preventDefault()
          first.focus()
        }
      }
    })
    sessionsSearchWrap.append(sessionsSearchIco, this.sessionsSearch)
    this.sessionsPanel.append(sessionsHead, sessionsSearchWrap, this.sessionsList)

    this.buildComposer()
    this.buildMinimap()
    this.refreshModels()
    this.composerResize.observe(this.composer)

    this.status.setAttribute('role', 'status')
    this.status.hidden = true
    this.footer.hidden = true
    this.delegatedBox.hidden = true
    this.delegatedBox.setAttribute('aria-label', t('ui.ai.delegation.title'))
    this.subagentsView = createAssistantSubagentsView({
      agentForModel: model => this.agentsByModel.get(model),
      onClose: () => this.setSubagentPanelOpen(false, true),
      onCancel: row => {
        void this.cancelSubagentRow(row)
      },
      onOpenChat: row => {
        if (!this.controls?.openChildThread) return
        this.setSubagentPanelOpen(false, false)
        this.controls.openChildThread(row)
      },
    })
    this.childBar.hidden = true
    this.childBar.setAttribute('role', 'region')
    this.childBar.setAttribute('aria-label', t('ui.ai.childThread.backToParent'))
    this.childBackBtn.type = 'button'
    renderIcon(this.childBackBtn, 'lucide:arrow-left', 'arrow-left', 'sm')
    this.childBackBtn.append(el('span', t('ui.ai.childThread.backToParent')))
    this.childBackBtn.addEventListener('click', () => {
      this.controls?.returnFromChildThread?.()
    })
    this.childStopBtn.type = 'button'
    renderIcon(this.childStopBtn, 'lucide:square', 'square', 'sm')
    this.childStopBtn.append(el('span', t('ui.ai.subagentPanel.stop')))
    this.childStopBtn.addEventListener('click', () => {
      void this.cancelActiveChildThreadTask()
    })
    this.childBar.append(this.childBackBtn, this.childModeBadge, this.childStatusText, this.childStopBtn)
    this.subagentsView.element.id = this.subagentPanelId
    this.subagentScrim.hidden = true
    this.subagentScrim.setAttribute('aria-hidden', 'true')
    this.subagentScrim.addEventListener('click', () => this.setSubagentPanelOpen(false, true))
    this.main.append(this.childBar, this.chatWrap, this.delegatedBox, this.status, this.footer, this.questionPanelHost, this.composer)
    this.shell.append(this.main, this.subagentScrim, this.subagentsView.element)
    this.root.append(head, this.sessionsPanel, this.shell)
    this.root.append(this.titleMenu)
    if (this.quotaPopover) this.root.append(this.quotaPopover.element)
    this.quoteEditor = createAssistantQuoteEditor({
      onSave: (quote, comment) => this.saveQuoteComment(quote, comment),
      onCancel: (quote, kind) => this.cancelQuoteEdit(quote, kind),
      onSaved: (_quote, action) => this.finishQuoteEdit(action),
      canSaveAndSend: () => this.canSubmitNow(),
      isLocked: () => !this.canEditQuotes(),
      position: () => this.positionQuoteEditor(),
      isTrigger: target => target instanceof Element && Boolean(target.closest('.batch-quote-edit')),
    })
    this.root.append(this.quoteEditor.root)
    this.root.dataset.state = 'input'
    this.root.dataset.view = 'dock'
    this.root.dataset.subagents = 'closed'
    this.root.dataset.subagentsLayout = 'wide'
    this.root.hidden = true
    this.root.addEventListener('keydown', e => {
      if (this.isAnsweringQuestion() && this.handleQuestionShortcutKey(e)) return
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
        if (this.sourcePreviewEl && !this.sourcePreviewEl.hidden) {
          e.preventDefault()
          this.hideSourcePreview()
        } else if (this.titleMenuOpen) {
          e.preventDefault()
          this.closeTitleMenu(true)
        } else if (this.sessionsPanelOpen && (!this.sessionsDocked || !this.subagentPanelOpen || this.sessionsPanel.contains(e.target as Node))) {
          e.preventDefault()
          this.setSessionsPanelOpen(false, true)
        } else if (this.subagentPanelOpen) {
          e.preventDefault()
          if (!this.subagentsView.closeDetail(true)) this.setSubagentPanelOpen(false, true)
        } else if (this.root.dataset.view === 'tab') this.controls?.backToSidebar()
        else this.controls?.collapseSide()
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
    document.addEventListener('selectionchange', this.onDocumentSelectionChange)
    this.headerResize.observe(this.titleText)
    this.headerResize.observe(this.root)
    this.subagentResize.observe(this.root)
    this.selectionToolbar = bindAssistantSelectionToolbar({
      body: this.body,
      isEnabled: () => !this.root.hidden,
      canQuote: () => this.canEditQuotes() && Boolean(this.controls?.addQuote),
      canAsk: () => Boolean(this.controls?.askInSideChat),
      onQuote: text => this.addQuoteAndEdit(text),
      onAsk: text => this.controls?.askInSideChat?.(text) === true,
    })
  }

  private covering() {
    return !this.root.hidden && (this.root.dataset.view === 'tab' || narrowLayout())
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

  /** 视图挂进右槽或中心表面宿主；同一个实例只搬 DOM，不重建会话。 */
  mountIn(host: HTMLElement, view: 'dock' | 'tab') {
    if (this.root.parentElement !== host) host.append(this.root)
    this.showPlace(view)
  }

  /** 外部切换（侧聊/视图/会话）静默关闭批注编辑框：未保存草稿丢弃，引用本身保留。 */
  closeQuoteEditor(): void {
    this.quoteEditor?.close()
  }

  /** 不显示时停在 body 里（hidden），会话、草稿、等待中的请求都保持原样。 */
  parkHidden() {
    this.rememberReadingPosition()
    this.hideSourcePreview()
    this.selectionToolbar?.dismiss()
    this.quoteEditor?.close()
    dismissAssistantCompletion()
    this.stopWorkTimer()
    this.stopSubagentTimer()
    this.closeModelMenu()
    this.closeTitleMenu(false)
    this.cancelHeaderTitleRename()
    this.quotaPopover?.close(false)
    this.permissionView?.close()
    this.clearMinimapPreview()
    if (this.minimapRaf !== null) {
      cancelAnimationFrame(this.minimapRaf)
      this.minimapRaf = null
    }
    this.root.hidden = true
    if (this.root.parentElement !== document.body) document.body.append(this.root)
  }

  get placed(): 'dock' | 'tab' | 'hidden' {
    if (this.root.hidden) return 'hidden'
    return this.root.dataset.view === 'tab' ? 'tab' : 'dock'
  }

  get rootEl(): HTMLElement {
    return this.root
  }

  private formatSessionDate(dateKey: string, now: number): string {
    const [year, month, day] = dateKey.split('-').map(Number)
    const date = new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1)
    const lang = document.documentElement.lang || undefined
    const sameYear = date.getFullYear() === new Date(now).getFullYear()
    return date.toLocaleDateString(lang, sameYear
      ? { month: 'short', day: 'numeric' }
      : { year: 'numeric', month: 'short', day: 'numeric' })
  }

  private formatSessionGroupTitle(kind: AssistantSessionGroupKind): string {
    switch (kind) {
      case 'favorite': return t('ui.ai.sessions.group.favorite')
      case 'today': return t('ui.ai.sessions.group.today')
      case 'yesterday': return t('ui.ai.sessions.group.yesterday')
      case 'date': return ''
    }
  }

  private formatSessionCreated(item: AssistantSessionItem, now: number): string {
    const time = new Date(item.createdAt).toLocaleTimeString(document.documentElement.lang || undefined, {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
    const bucket = assistantSessionDayBucket(now, item.createdAt)
    if (bucket === 'today') return t('ui.ai.sessions.created.today', { time })
    if (bucket === 'yesterday') return t('ui.ai.sessions.created.yesterday', { time })
    return t('ui.ai.sessions.created.date', {
      date: this.formatSessionDate(assistantSessionDayKey(item.createdAt), now),
      time,
    })
  }

  private get sessionsDocked(): boolean {
    return this.root.dataset.view === 'tab' && this.root.clientWidth >= 1060
  }

  private positionSessionsPanel(): void {
    if (this.root.hidden || this.sessionsPanel.hidden) return
    this.sessionsPanel.dataset.placement = this.sessionsDocked ? 'rail' : 'popup'
    if (this.sessionsDocked) {
      this.sessionsPanel.style.removeProperty('width')
      this.sessionsPanel.style.removeProperty('left')
      this.sessionsPanel.style.removeProperty('top')
      return
    }
    const rootRect = this.root.getBoundingClientRect()
    const toggleRect = this.sessionsToggleBtn.getBoundingClientRect()
    const gap = Number.parseFloat(getComputedStyle(this.root).getPropertyValue('--ui-gap-3')) || 12
    const edge = Number.parseFloat(getComputedStyle(this.root).getPropertyValue('--ui-gap-1')) || 4
    const width = Math.min(288, Math.max(0, rootRect.width - gap * 2))
    if (width > 0) this.sessionsPanel.style.width = CSS.px(width).toString()
    const minLeft = rootRect.left + gap
    const maxLeft = Math.max(minLeft, rootRect.right - gap - width)
    const centeredUnderToggle = toggleRect.left + toggleRect.width / 2 - width / 2
    const left = Math.min(maxLeft, Math.max(minLeft, centeredUnderToggle))
    this.sessionsPanel.style.left = CSS.px(Math.round(left - rootRect.left)).toString()
    this.sessionsPanel.style.top = CSS.px(Math.round(toggleRect.bottom - rootRect.top + edge)).toString()
  }

  private readonly onSessionsOutside = (event: PointerEvent): void => {
    if (!this.sessionsPanelOpen || this.sessionsDocked) return
    const target = event.target
    if (target instanceof Node && (this.sessionsPanel.contains(target) || this.sessionsToggleBtn.contains(target))) return
    this.setSessionsPanelOpen(false)
  }

  private setSessionsPanelOpen(open: boolean, focusToggle = false): void {
    if (this.sessionsPanelOpen === open) {
      if (open) {
        this.renderSessionsPanel()
        this.positionSessionsPanel()
      }
      return
    }
    this.sessionsPanelOpen = open
    this.sessionsPanel.hidden = !open
    this.sessionsToggleBtn.setAttribute('aria-expanded', String(open))
    if (open) {
      this.quoteEditor?.close()
      this.closeTitleMenu(false)
      document.addEventListener('pointerdown', this.onSessionsOutside, true)
      this.renderSessionsPanel()
      this.positionSessionsPanel()
      if (!narrowLayout()) this.sessionsSearch.focus({ preventScroll: true })
    } else {
      document.removeEventListener('pointerdown', this.onSessionsOutside, true)
      this.editingSessionId = null
      this.sessionsQuery = ''
      this.sessionsSearch.value = ''
      if (focusToggle) this.sessionsToggleBtn.focus()
    }
  }

  private currentModelLabel(): string {
    const parsed = parseAssistantModelValue(this.controls?.selected() ?? '')
    return parsed?.model ?? ''
  }

  private syncSubagentLayout(): void {
    if (this.sessionsPanelOpen) {
      if (!this.sessionsDocked && this.sessionsPanel.dataset.placement === 'rail') this.setSessionsPanelOpen(false)
      else this.positionSessionsPanel()
    }
    const wide = !narrowLayout() && this.root.clientWidth >= SUBAGENT_PANEL_WIDE_MIN
    const next: 'wide' | 'drawer' = wide ? 'wide' : 'drawer'
    this.root.dataset.subagentsLayout = next
    if (next === this.subagentLayout) {
      this.syncSubagentScrim()
      return
    }
    this.subagentLayout = next
    this.syncSubagentScrim()
    this.refreshSubagentPanel()
  }

  private syncSubagentScrim(): void {
    this.subagentScrim.hidden = !(this.subagentPanelOpen && this.subagentLayout === 'drawer')
  }

  private updateSubagentToggle(): void {
    const running = this.subagentModel.counts.running
    const total = this.subagentModel.counts.total
    this.subagentBadge.textContent = running > 0 ? String(running) : ''
    this.subagentBadge.hidden = running === 0
    this.subagentsToggleBtn.dataset.running = String(running)
    this.subagentsToggleBtn.dataset.total = String(total)
    const label = running > 0
      ? t('ui.ai.subagentPanel.toggleRunning', { n: running })
      : t('ui.ai.subagentPanel.toggle')
    this.subagentsToggleBtn.setAttribute('aria-label', label)
    this.subagentsToggleBtn.dataset.tip = label
    this.subagentsToggleBtn.setAttribute('aria-expanded', String(this.subagentPanelOpen))
    this.subagentsToggleBtn.hidden = this.state === 'empty' || this.root.hidden
  }

  private stopSubagentTimer(): void {
    if (this.subagentTimer === null) return
    window.clearInterval(this.subagentTimer)
    this.subagentTimer = null
  }

  private syncSubagentTimer(): void {
    const need = !this.root.hidden && this.subagentPanelOpen
      && this.subagentModel.rows.some(row => row.status === 'running')
    if (need && this.subagentTimer === null) {
      this.subagentTimer = window.setInterval(() => {
        if (this.root.hidden || !this.subagentPanelOpen) {
          this.stopSubagentTimer()
          return
        }
        this.subagentTick += 1
        this.refreshSubagentPanel(Date.now())
        if (this.subagentTick % 2 === 0) this.controls?.refreshDelegatedTasks?.()
      }, 1000)
    } else if (!need) {
      this.stopSubagentTimer()
    }
  }

  private openSubagentWorkItem(item: AiSubagentInfo): void {
    if (!this.controls?.openChildThread) return
    if (this.subagentLiveDirty) {
      this.subagentLiveDirty = false
      this.refreshSubagentPanel()
    }
    let row = this.subagentModel.rows.find(entry => entry.source === 'native'
      && (entry.id === item.id || (item.toolId !== undefined && entry.toolId === item.toolId)))
    if (!row) {
      row = subagentPanelRowFromInfo(item, {
        model: this.currentModelLabel(),
        ...(item.task !== undefined ? { task: item.task } : {}),
      })
    }
    if (!row || row.id === '') return
    this.controls.openChildThread(row)
  }

  private refreshSubagentPanel(now = Date.now()): void {
    if (!this.subagentsView || !this.controls) return
    const live = this.streamSnapshot?.active ? this.streamSnapshot : null
    const liveModel = this.currentModelLabel()
    const child = this.controls.activeChildThread?.() ?? null
    const delegatedTasks = child
      ? this.delegatedTasks.filter(task => task.taskId === child.taskId)
      : this.delegatedTasks
    const model = buildSubagentPanelModel({
      libraryId: this.controls.libraryId?.() ?? '',
      turns: this.history,
      delegatedTasks,
      ...(live ? {
        live: {
          ...(live.startedAt !== undefined ? { startedAt: live.startedAt } : {}),
          ...(liveModel !== '' ? { model: liveModel } : {}),
          tools: live.tools,
          ...(live.subagents?.length ? { subagents: live.subagents } : {}),
        },
      } : {}),
      now,
    })
    this.subagentModel = model
    if (this.stoppingTaskKey !== null
      && !model.rows.some(row => row.key === this.stoppingTaskKey && row.status === 'running')) {
      this.stoppingTaskKey = null
    }
    const availability = this.controls.delegationAvailability?.()
    this.subagentsView.update(model, {
      open: this.subagentPanelOpen,
      layout: this.subagentLayout,
      now,
      stoppingKey: this.stoppingTaskKey,
      canCancel: typeof this.controls.cancelDelegatedTask === 'function',
      ...(availability !== undefined ? { availability } : {}),
    })
    this.updateSubagentToggle()
    this.syncSubagentScrim()
    this.syncSubagentTimer()
  }

  private setSubagentPanelOpen(open: boolean, focusToggle = false): void {
    if (this.subagentPanelOpen === open) {
      if (open) this.refreshSubagentPanel()
      return
    }
    this.subagentPanelOpen = open
    this.root.dataset.subagents = open ? 'open' : 'closed'
    if (!open) {
      this.stoppingTaskKey = null
      this.subagentsView.resetDetail()
      this.stopSubagentTimer()
    }
    this.refreshSubagentPanel()
    if (open) this.subagentsView.focusClose()
    else if (focusToggle && !this.root.hidden) this.subagentsToggleBtn.focus({ preventScroll: true })
  }

  private async cancelSubagentRow(row: SubagentPanelRow): Promise<void> {
    if (row.source !== 'delegated' || !row.canStop || row.taskId === undefined
      || this.stoppingTaskKey !== null) return
    const cancel = this.controls?.cancelDelegatedTask
    if (!cancel) return
    const key = row.key
    this.stoppingTaskKey = key
    this.refreshSubagentPanel()
    const ok = await cancel(row.taskId).catch(() => false)
    if (this.stoppingTaskKey === key) this.stoppingTaskKey = null
    this.refreshSubagentPanel()
    if (!ok) this.controls?.refreshDelegatedTasks?.()
  }

  private async cancelActiveChildThreadTask(): Promise<void> {
    const child = this.controls?.activeChildThread?.()
    if (!child || child.source !== 'delegated' || !child.taskId || this.childStopping) return
    const cancel = this.controls?.cancelDelegatedTask
    if (!cancel) return
    this.childStopping = true
    this.refreshChildBar()
    await cancel(child.taskId).catch(() => false)
    this.childStopping = false
    this.refreshChildBar()
    this.controls?.refreshDelegatedTasks?.()
  }

  private refreshChildBar(): void {
    const child = this.controls?.activeChildThread?.() ?? null
    this.childBar.hidden = child === null
    this.subagentsToggleBtn.hidden = child !== null
    if (!child) {
      delete this.root.dataset.childThread
      delete this.root.dataset.childMode
      this.childStopping = false
      return
    }
    this.root.dataset.childThread = '1'
    this.root.dataset.childMode = child.mode
    const modeKey = child.mode === 'native' ? 'ui.ai.childThread.modeNative' : 'ui.ai.childThread.modeLocal'
    const tipKey = child.mode === 'native' ? 'ui.ai.childThread.modeNativeTip' : 'ui.ai.childThread.modeLocalTip'
    this.childModeBadge.textContent = t(modeKey)
    this.childModeBadge.dataset.mode = child.mode
    this.childModeBadge.dataset.tip = t(tipKey)
    const liveTask = child.source === 'delegated' && child.taskId
      ? this.delegatedTasks.find(task => task.taskId === child.taskId)
      : undefined
    const status = liveTask?.status ?? child.initialStatus
    if (status) {
      this.childStatusText.hidden = false
      this.childStatusText.dataset.status = status
      this.childStatusText.textContent = delegatedStatusLabel(status)
    } else {
      this.childStatusText.hidden = true
      delete this.childStatusText.dataset.status
      this.childStatusText.textContent = ''
    }
    const canStop = child.source === 'delegated' && Boolean(child.taskId) && status === 'running'
      && typeof this.controls?.cancelDelegatedTask === 'function'
    this.childStopBtn.hidden = !canStop
    this.childStopBtn.disabled = !canStop || this.childStopping
    const stopLabel = this.childStopBtn.querySelector('span')
    if (stopLabel) stopLabel.textContent = t(this.childStopping ? 'ui.ai.subagentPanel.stopping' : 'ui.ai.subagentPanel.stop')
  }

  private renderChildSeedCard(child: AssistantChildThreadMeta): HTMLElement {
    const card = el('section', '', 'batch-child-seed')
    card.dataset.mode = child.mode
    card.dataset.source = child.source
    const liveTask = child.source === 'delegated' && child.taskId
      ? this.delegatedTasks.find(task => task.taskId === child.taskId)
      : undefined
    const status = liveTask?.status ?? child.initialStatus
    const taskText = (liveTask?.task ?? child.task ?? '').trim()
    const resultText = (liveTask?.summary ?? child.initialResult ?? '').trim()
    const errorText = (liveTask?.error ?? child.initialError ?? '').trim()
    if (child.mode === 'local') {
      card.append(el('p', t('ui.ai.childThread.localNote'), 'batch-child-seed-note'))
    }
    if (taskText !== '') {
      const sec = el('div', '', 'batch-child-seed-section')
      sec.append(el('h4', t('ui.ai.childThread.seedTask'), 'batch-child-seed-title'))
      sec.append(el('div', taskText, 'batch-child-seed-body'))
      card.append(sec)
    }
    if (status === 'running' && resultText === '' && errorText === '') {
      card.append(el('p', t('ui.ai.childThread.seedRunning'), 'batch-child-seed-note'))
    }
    if (errorText !== '') {
      const sec = el('div', '', 'batch-child-seed-section')
      sec.append(el('h4', t('ui.ai.childThread.seedError'), 'batch-child-seed-title'))
      sec.append(el('div', errorText, 'batch-child-seed-body batch-child-seed-body-error'))
      card.append(sec)
    }
    if (resultText !== '') {
      const sec = el('div', '', 'batch-child-seed-section')
      sec.append(el('h4', t('ui.ai.childThread.seedResult'), 'batch-child-seed-title'))
      const body = el('div', '', 'batch-child-seed-body batch-markdown')
      renderMarkdownInto(body, resultText)
      sec.append(body)
      card.append(sec)
    }
    return card
  }

  private refreshHeaderTitle(): void {
    const active = this.controls?.sessions().items.find(item => item.active)
    if (this.titleRenamingId !== null && active?.id !== this.titleRenamingId) this.cancelHeaderTitleRename()
    const title = active?.title || t('cmd.ai.assistant')
    if (this.titleText.textContent !== title) this.titleText.textContent = title
    this.titleText.title = title
    this.titleText.dataset.tip = title
    this.titleText.setAttribute('aria-label', title)
    this.refreshHeaderOverflow()
  }

  private bindTitleActions(): void {
    this.titleMenu.id = this.titleMenuId
    this.titleMenu.hidden = true
    this.titleMenu.setAttribute('role', 'menu')
    this.titleMenu.setAttribute('aria-label', t('ui.ai.sessions.menu.label'))
    this.titleMenu.tabIndex = -1
    this.titleText.tabIndex = 0
    this.titleText.setAttribute('role', 'button')
    this.titleText.setAttribute('aria-haspopup', 'menu')
    this.titleText.setAttribute('aria-expanded', 'false')
    this.titleText.setAttribute('aria-controls', this.titleMenuId)
    this.titleText.addEventListener('click', () => {
      if (this.titleRenamingId !== null) return
      if (this.titleMenuOpen) this.closeTitleMenu(true)
      else this.openTitleMenu()
    })
    this.titleText.addEventListener('dblclick', event => {
      event.preventDefault()
      event.stopPropagation()
      if (this.titleRenamingId !== null) return
      this.closeTitleMenu(false)
      this.beginHeaderTitleRename()
    })
    this.titleText.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        event.stopPropagation()
        if (this.titleMenuOpen) this.closeTitleMenu(true)
        else this.openTitleMenu()
      } else if (event.key === 'F2') {
        event.preventDefault()
        event.stopPropagation()
        this.closeTitleMenu(false)
        this.beginHeaderTitleRename()
      } else if (event.key === 'Escape' && this.titleMenuOpen) {
        event.preventDefault()
        event.stopPropagation()
        this.closeTitleMenu(true)
      }
    })
    this.titleMenu.addEventListener('keydown', event => {
      if (!this.titleMenuOpen) return
      if (event.isComposing || event.keyCode === 229) {
        event.stopPropagation()
        return
      }
      const count = this.titleMenuItems.length
      let next = -1
      if (event.key === 'ArrowDown') next = this.titleMenuActive < 0 ? 0 : (this.titleMenuActive + 1) % count
      else if (event.key === 'ArrowUp') next = this.titleMenuActive < 0 ? count - 1 : (this.titleMenuActive - 1 + count) % count
      else if (event.key === 'Home') next = 0
      else if (event.key === 'End') next = count - 1
      else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        event.stopPropagation()
        this.titleMenuItems[this.titleMenuActive]?.click()
        return
      } else if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        this.closeTitleMenu(true)
        return
      } else if (event.key === 'Tab') {
        this.closeTitleMenu(true)
        return
      }
      if (next >= 0 && count > 0) {
        event.preventDefault()
        event.stopPropagation()
        this.setTitleMenuActive(next)
      }
    })
  }

  private activeSession(): AssistantSessionItem | undefined {
    const view = this.controls?.sessions()
    return view?.items.find(item => item.id === view.activeId)
  }

  private setTitleMenuActive(index: number): void {
    if (this.titleMenuItems.length === 0) {
      this.titleMenuActive = -1
      this.titleMenu.removeAttribute('aria-activedescendant')
      return
    }
    const next = Math.min(Math.max(index, 0), this.titleMenuItems.length - 1)
    this.titleMenuActive = next
    for (let i = 0; i < this.titleMenuItems.length; i += 1) {
      if (i === next) this.titleMenuItems[i]!.dataset.active = '1'
      else delete this.titleMenuItems[i]!.dataset.active
    }
    const current = this.titleMenuItems[next]
    if (current) {
      this.titleMenu.setAttribute('aria-activedescendant', current.id)
      current.scrollIntoView?.({ block: 'nearest' })
    }
  }

  private renderTitleMenu(): boolean {
    const item = this.activeSession()
    this.titleMenu.replaceChildren()
    this.titleMenuItems = []
    this.titleMenuActive = -1
    if (!item || !this.controls) return false
    const entries: { label: string; icon: IconName; danger?: boolean; run: () => void }[] = [
      {
        label: t('ui.ai.sessions.menu.rename'),
        icon: 'pencil',
        run: () => this.beginHeaderTitleRename(),
      },
      {
        label: t(item.favorite ? 'ui.ai.sessions.menu.unfavorite' : 'ui.ai.sessions.menu.favorite'),
        icon: 'star',
        run: () => this.controls?.toggleFavoriteSession(item.id),
      },
      {
        label: t('ui.ai.sessions.menu.delete'),
        icon: 'trash-2',
        danger: true,
        run: () => this.controls?.deleteSession(item.id),
      },
    ]
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]!
      const button = el('button', '', 'batch-title-menu-item')
      button.type = 'button'
      button.id = `${this.titleMenuId}-item-${index}`
      button.setAttribute('role', 'menuitem')
      button.setAttribute('aria-label', entry.label)
      button.tabIndex = -1
      if (entry.danger) button.dataset.danger = '1'
      const icon = el('span', '', 'batch-title-menu-ico')
      icon.setAttribute('aria-hidden', 'true')
      renderIcon(icon, `lucide:${entry.icon}`, entry.icon, 'sm')
      button.append(icon, el('span', entry.label, 'batch-title-menu-label ui-ellipsis'))
      button.addEventListener('mouseenter', () => {
        if (this.titleMenuOpen) this.setTitleMenuActive(index)
      })
      button.addEventListener('mousedown', event => event.preventDefault())
      button.addEventListener('click', event => {
        event.preventDefault()
        event.stopPropagation()
        this.closeTitleMenu(true)
        entry.run()
      })
      this.titleMenuItems.push(button)
      this.titleMenu.append(button)
    }
    return true
  }

  private positionTitleMenu(): void {
    const rootRect = this.root.getBoundingClientRect()
    const titleRect = this.titleText.getBoundingClientRect()
    const width = this.titleMenu.offsetWidth || 180
    const left = Math.min(
      Math.max(8, titleRect.left - rootRect.left),
      Math.max(8, rootRect.width - 8 - width),
    )
    this.titleMenu.style.left = CSS.px(Math.round(left)).toString()
    this.titleMenu.style.top = CSS.px(Math.round(titleRect.bottom - rootRect.top + 4)).toString()
  }

  private openTitleMenu(): void {
    if (this.titleMenuOpen || this.titleRenamingId !== null || !this.renderTitleMenu()) return
    this.titleMenuOpen = true
    this.titleMenu.hidden = false
    this.titleText.setAttribute('aria-expanded', 'true')
    this.titleText.dataset.open = '1'
    this.positionTitleMenu()
    this.setTitleMenuActive(0)
    this.titleMenu.focus({ preventScroll: true })
    document.addEventListener('pointerdown', this.onTitleMenuOutside, true)
    document.addEventListener('focusin', this.onTitleMenuFocusIn, true)
    window.addEventListener('resize', this.onTitleMenuResize)
  }

  private closeTitleMenu(returnFocus = false): void {
    if (!this.titleMenuOpen) return
    this.titleMenuOpen = false
    this.titleMenu.hidden = true
    this.titleText.setAttribute('aria-expanded', 'false')
    delete this.titleText.dataset.open
    this.titleMenu.removeAttribute('aria-activedescendant')
    for (const item of this.titleMenuItems) delete item.dataset.active
    this.titleMenuActive = -1
    document.removeEventListener('pointerdown', this.onTitleMenuOutside, true)
    document.removeEventListener('focusin', this.onTitleMenuFocusIn, true)
    window.removeEventListener('resize', this.onTitleMenuResize)
    if (returnFocus && this.titleRenamingId === null && !this.root.hidden && this.titleText.isConnected) {
      this.titleText.focus({ preventScroll: true })
    }
  }

  private beginHeaderTitleRename(): void {
    const item = this.activeSession()
    if (!item || !this.controls || this.titleRenamingId !== null) return
    this.closeTitleMenu(false)
    this.titleRenamingId = item.id
    const input = el('input', '', 'batch-title-input')
    this.titleInput = input
    input.type = 'text'
    input.value = item.title
    input.maxLength = 80
    input.dir = 'auto'
    input.setAttribute('aria-label', t('ui.ai.sessions.renameInput', { title: item.title }))
    let finished = false
    const finish = (commit: boolean, refocus: boolean): void => {
      if (finished) return
      finished = true
      input.removeEventListener('blur', onBlur)
      const value = input.value.trim()
      input.remove()
      if (this.titleInput === input) this.titleInput = null
      this.titleRenamingId = null
      this.titleRenameCancel = null
      this.titleText.hidden = false
      if (commit && value !== '' && value !== item.title) this.controls?.renameSession(item.id, value)
      this.refreshHeaderTitle()
      if (refocus && !this.titleText.hidden) this.titleText.focus({ preventScroll: true })
    }
    const onBlur = (): void => finish(true, false)
    input.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        finish(true, true)
      } else if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        finish(false, true)
      }
    })
    input.addEventListener('blur', onBlur)
    this.titleRenameCancel = () => finish(false, false)
    this.titleText.hidden = true
    this.titleText.after(input)
    input.focus({ preventScroll: true })
    input.select()
  }

  private cancelHeaderTitleRename(): void {
    this.titleRenameCancel?.()
  }

  /** 标题过长才挂渐隐：单行省略号保留在尾巴上，右侧动作不参与收缩 */
  private refreshHeaderOverflow(): void {
    const el = this.titleText
    if (this.root.hidden) {
      delete el.dataset.overflow
      return
    }
    if (el.clientWidth === 0) return
    if (el.scrollWidth > el.clientWidth + 1) el.dataset.overflow = '1'
    else delete el.dataset.overflow
  }

  private syncComposerCompact(): void {
    const width = this.composer.clientWidth
    if (width && !this.root.hidden) this.autoGrow()
    const compact = width > 0 && width < 430 ? '1' : '0'
    if (this.composer.dataset.compact !== compact) this.composer.dataset.compact = compact
  }

  private focusSessionRenameInput(): void {
    const input = this.sessionsList.querySelector<HTMLInputElement>('.batch-session-input')
    if (!input) return
    input.focus()
    input.select()
  }

  private sessionEditRow(item: AssistantSessionItem): HTMLElement {
    const row = el('div', '', 'batch-session batch-session-editing')
    row.dataset.sessionId = item.id
    row.setAttribute('role', 'listitem')
    const input = el('input', '', 'batch-session-input')
    input.type = 'text'
    input.value = item.title
    input.maxLength = 80
    input.setAttribute('aria-label', t('ui.ai.sessions.renameInput', { title: item.title }))
    const commit = () => {
      const value = input.value
      this.editingSessionId = null
      this.controls?.renameSession(item.id, value)
      this.renderSessionsPanel()
    }
    const cancel = () => {
      this.editingSessionId = null
      this.renderSessionsPanel()
    }
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault()
        e.stopPropagation()
        commit()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        cancel()
      }
    })
    const save = iconButton('check', t('ui.ai.sessions.save'), () => commit(), 'batch-icon-btn batch-session-action')
    const cancelBtn = iconButton('x', t('ui.ai.sessions.cancel'), () => cancel(), 'batch-icon-btn batch-session-action')
    row.append(input, save, cancelBtn)
    return row
  }

  private renderSessionsPanel(): void {
    if (!this.sessionsPanelOpen) return
    this.refreshHeaderTitle()
    const view = this.controls?.sessions() ?? { activeId: null, items: [] }
    if (this.editingSessionId && !view.items.some(item => item.id === this.editingSessionId)) {
      this.editingSessionId = null
    }
    this.sessionsCount.textContent = view.items.length > 0 ? t('ui.ai.sessions.count', { n: view.items.length }) : ''
    const list = el('div', '', 'batch-session-list')
    list.setAttribute('role', 'list')
    if (view.items.length === 0) {
      const empty = el('div', '', 'batch-sessions-empty')
      empty.append(el('span', t('ui.ai.sessions.empty'), 'batch-sessions-empty-text'))
      const create = button(t('ui.ai.assistant.newChat'), () => {
        this.setSessionsPanelOpen(false)
        this.controls?.newSession()
      }, true)
      create.classList.add('batch-sessions-empty-new')
      empty.append(create)
      list.append(empty)
      this.sessionsList.replaceChildren(list)
      return
    }
    const filtered = filterAssistantSessions(view.items, this.sessionsQuery)
    if (filtered.length === 0) {
      const empty = el('div', '', 'batch-sessions-empty batch-sessions-no-match')
      empty.append(el('span', t('ui.ai.sessions.noMatch'), 'batch-sessions-empty-text'))
      list.append(empty)
      this.sessionsList.replaceChildren(list)
      return
    }
    const now = Date.now()
    const groups = groupAssistantSessions(filtered, now)
    for (const group of groups) {
      const section = el('div', '', 'batch-session-group')
      section.setAttribute('role', 'group')
      const groupTitle = group.kind === 'date' ? this.formatSessionDate(group.date, now) : this.formatSessionGroupTitle(group.kind)
      section.setAttribute('aria-label', t('ui.ai.sessions.groupLabel', { group: groupTitle, n: String(group.items.length) }))
      const head = el('div', '', 'batch-session-group-head')
      if (group.kind === 'favorite') {
        const ico = el('span', '', 'batch-session-group-ico')
        ico.setAttribute('aria-hidden', 'true')
        renderIcon(ico, 'lucide:star', 'star', 'sm')
        head.append(ico)
      }
      head.append(
        el('span', groupTitle, 'batch-session-group-title'),
        el('span', String(group.items.length), 'batch-session-group-count'),
      )
      section.append(head)
      for (const item of group.items) {
        if (this.editingSessionId === item.id) {
          section.append(this.sessionEditRow(item))
          continue
        }
        const row = el('div', '', 'batch-session')
        if (item.active) row.dataset.active = '1'
        if (item.favorite) row.dataset.favorite = '1'
        row.dataset.sessionId = item.id
        row.setAttribute('role', 'listitem')
        const pick = el('button', '', 'batch-session-pick')
        pick.type = 'button'
        if (item.active) pick.setAttribute('aria-current', 'true')
        if (item.preview && item.preview !== item.title) pick.dataset.tip = item.preview
        const top = el('span', '', 'batch-session-top')
        if (item.busy) {
          const status = el('span', '', 'batch-session-status')
          status.setAttribute('aria-label', t('ui.ai.sessions.busy'))
          status.dataset.tip = t('ui.ai.sessions.busy')
          top.append(status)
        }
        if (item.favorite) {
          const mark = el('span', '', 'batch-session-fav')
          mark.setAttribute('aria-hidden', 'true')
          renderIcon(mark, 'lucide:star', 'star', 'sm')
          top.append(mark)
        }
        top.append(el('span', item.title, 'batch-session-title ui-ellipsis'))
        pick.append(top)
        pick.append(el('span', this.formatSessionCreated(item, now), 'batch-session-created ui-ellipsis'))
        pick.onclick = () => {
          if (!this.sessionsDocked) this.setSessionsPanelOpen(false)
          this.controls?.selectSession(item.id)
        }
        const actions = el('span', '', 'batch-session-actions')
        const favoriteBtn = iconButton(
          'star',
          t(item.favorite ? 'ui.ai.sessions.unfavorite' : 'ui.ai.sessions.favorite', { title: item.title }),
          () => {
            this.controls?.toggleFavoriteSession(item.id)
          },
          `batch-icon-btn batch-session-action batch-session-favorite${item.favorite ? ' batch-session-favorite-on' : ''}`,
        )
        favoriteBtn.setAttribute('aria-pressed', String(item.favorite))
        if (item.favorite) favoriteBtn.dataset.favorite = '1'
        const renameBtn = iconButton('pencil', t('ui.ai.sessions.rename', { title: item.title }), () => {
          this.editingSessionId = item.id
          this.renderSessionsPanel()
          this.focusSessionRenameInput()
        }, 'batch-icon-btn batch-session-action')
        const deleteBtn = iconButton('trash-2', t('ui.ai.sessions.delete', { title: item.title }), () => {
          this.controls?.deleteSession(item.id)
        }, 'batch-icon-btn batch-session-action batch-session-delete')
        actions.append(favoriteBtn, renameBtn, deleteBtn)
        row.append(pick, actions)
        if (item.active) {
          const check = el('span', '', 'batch-session-check')
          renderIcon(check, 'lucide:check', 'check', 'sm')
          row.append(check)
        }
        section.append(row)
      }
      list.append(section)
    }
    this.sessionsList.replaceChildren(list)
  }

  /** 会话列表在别处（新增/切换/重命名/删除/后台完成）变化后刷新打开的面板。 */
  refreshSessions(): void {
    this.renderSessionsPanel()
  }

  private buildMinimap(): void {
    this.minimap.dataset.minimap = '1'
    this.minimap.dataset.zone = 'none'
    this.minimap.hidden = true
    this.minimapTrack.setAttribute('aria-hidden', 'true')
    this.minimapPreview.hidden = true
    this.minimapPreview.setAttribute('aria-hidden', 'true')
    this.minimapPreview.append(this.minimapPreviewQuestion, this.minimapPreviewAnswer)
    this.minimapRail.type = 'button'
    this.minimapRail.setAttribute('aria-label', t('ui.ai.minimap.label'))
    const setupNav = (button: HTMLButtonElement, direction: 'previous' | 'next', icon: 'chevron-up' | 'chevron-down') => {
      button.type = 'button'
      const label = t(direction === 'previous' ? 'ui.ai.minimap.previous' : 'ui.ai.minimap.next')
      button.setAttribute('aria-label', label)
      button.dataset.tip = label
      renderIcon(button, `lucide:${icon}`, icon, 'sm')
      button.addEventListener('click', () => this.stepMinimap(direction === 'previous' ? -1 : 1))
    }
    setupNav(this.minimapPrev, 'previous', 'chevron-up')
    setupNav(this.minimapNext, 'next', 'chevron-down')
    this.minimapStage.append(this.minimapTrack, this.minimapRail, this.minimapPrev, this.minimapNext)
    this.minimap.append(this.minimapStage)
    const scrollEndLabel = t('ui.ai.chat.scrollToEnd')
    this.scrollEnd.hidden = true
    this.scrollEndBtn.type = 'button'
    this.scrollEndBtn.dataset.scrollToEnd = 'true'
    this.scrollEndBtn.setAttribute('aria-label', scrollEndLabel)
    const scrollEndIco = el('span', '', 'batch-scroll-end-ico')
    renderIcon(scrollEndIco, 'lucide:chevron-down', 'chevron-down', 'sm')
    this.scrollEndBtn.append(scrollEndIco, el('span', scrollEndLabel, 'batch-scroll-end-text'))
    this.scrollEndBtn.addEventListener('click', () => this.scrollToEnd())
    this.scrollEnd.append(this.scrollEndBtn)
    this.chatWrap.append(this.body, this.minimap, this.minimapPreview, this.scrollEnd)
    this.minimapRail.addEventListener('pointerdown', this.onMinimapPointerDown)
    this.minimapRail.addEventListener('pointerup', this.onMinimapPointerUp)
    this.minimapRail.addEventListener('pointercancel', this.onMinimapPointerCancel)
    this.minimapRail.addEventListener('mousedown', this.onMinimapMouseDown)
    this.minimapRail.addEventListener('click', this.onMinimapClick)
    this.minimapRail.addEventListener('keydown', this.onMinimapKeyDown)
    this.minimapRail.addEventListener('focus', this.onMinimapFocus)
    this.minimapRail.addEventListener('blur', this.onMinimapBlur)
    this.minimap.addEventListener('pointermove', this.onMinimapPointerMove)
    this.minimap.addEventListener('pointerleave', this.onMinimapPointerLeave)
    this.minimap.addEventListener('wheel', this.onMinimapWheel, { passive: false })
    this.body.addEventListener('scroll', this.onMinimapScroll, { passive: true })
    this.body.addEventListener('scroll', this.onChatScroll, { passive: true })
    if (typeof ResizeObserver === 'function') {
      this.minimapResizeObserver = new ResizeObserver(() => {
        if (this.root.hidden) return
        if (this.scrollEndShown) this.syncScrollEndButton()
        else if (this.state === 'input' || this.state === 'generating') this.scrollBottom()
        if (this.minimap.hidden) return
        this.refreshMinimapLayout()
        this.syncMinimapCurrentIndex()
      })
      this.minimapResizeObserver.observe(this.chatWrap)
      this.minimapResizeObserver.observe(this.body)
    }
  }

  private prefersReducedMotion(): boolean {
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }

  private resetMinimap(): void {
    this.cancelMinimapJump()
    this.minimapPointerId = null
    this.minimapDragging = false
    this.setMinimapZone('none')
    stopAssistantMinimapWheel(this.body)
    this.clearMinimapPreview()
    if (this.minimapRaf !== null) {
      cancelAnimationFrame(this.minimapRaf)
      this.minimapRaf = null
    }
    this.minimapItems = []
    this.minimapMarkCount = 0
    this.minimapMarksKey = ''
    this.minimapVisibleItems = new Set()
    this.minimapAtEnd = false
    this.minimapTrack.replaceChildren()
    this.minimap.hidden = true
    this.minimapCurrentIndex = null
    this.minimapSessionId = null
  }

  /** 从历史与待答问题派生刻度；流式更新不会调用，只有轮次/会话/布局变化才重建。 */
  private refreshMinimap(options: { reset?: boolean } = {}): void {
    let reset = options.reset === true
    const sessionId = this.controls?.sessions().activeId ?? null
    if (this.minimapSessionId !== sessionId) {
      this.minimapSessionId = sessionId
      reset = true
    }
    if (reset) {
      this.cancelMinimapJump()
      this.clearMinimapPreview()
      this.minimapCurrentIndex = null
      this.minimapAtEnd = false
      this.minimapVisibleItems = new Set()
    }
    const pending = this.state === 'generating' ? this.pendingQuestion : ''
    this.minimapItems = deriveAssistantMinimapItems(this.history, pending)
    if (this.root.hidden) {
      // 停靠时仍清掉旧刻度/预览文本，避免切会话或新消息在隐藏实例里残留旧会话数据
      this.clearMinimapPreview()
      this.minimapTrack.replaceChildren()
      this.minimapMarksKey = ''
      this.minimapMarkCount = 0
      this.minimapCurrentIndex = null
      this.minimapAtEnd = false
      this.minimapVisibleItems = new Set()
      this.minimap.hidden = true
      this.setMinimapZone('none')
      this.refreshMinimapNav()
      return
    }
    const show = this.minimapItems.length >= ASSISTANT_MINIMAP_MIN_ITEMS
    this.minimap.hidden = !show
    if (!show) {
      this.clearMinimapPreview()
      this.minimapTrack.replaceChildren()
      this.minimapMarksKey = ''
      this.minimapMarkCount = 0
      this.minimapCurrentIndex = null
      this.minimapAtEnd = false
      this.minimapVisibleItems = new Set()
      this.setMinimapZone('none')
      this.refreshMinimapNav()
      return
    }
    this.refreshMinimapLayout()
    this.syncMinimapCurrentIndex()
    if (this.minimapPreviewIndex !== null) this.showMinimapPreview(this.minimapPreviewIndex)
  }

  private syncMinimapBounds(): void {
    const chatRect = this.chatWrap.getBoundingClientRect()
    const bodyRect = this.body.getBoundingClientRect()
    const top = Math.max(0, Math.round(bodyRect.top - chatRect.top))
    const bottom = Math.max(0, Math.round(chatRect.bottom - bodyRect.bottom))
    const topCss = CSS.px(top).toString()
    const bottomCss = CSS.px(bottom).toString()
    if (this.minimap.style.top !== topCss) this.minimap.style.top = topCss
    if (this.minimap.style.bottom !== bottomCss) this.minimap.style.bottom = bottomCss
  }

  private setMinimapCssVar(name: string, value: number): void {
    const css = CSS.px(value).toString()
    if (this.minimap.style.getPropertyValue(name) !== css) this.minimap.style.setProperty(name, css)
  }

  /** 左侧沟只决定几何（窄沟整体内缩、热区贴合可用沟宽），不再控制刻度显隐。 */
  private syncMinimapGeometry(): void {
    const chatRect = this.chatWrap.getBoundingClientRect()
    const bodyRect = this.body.getBoundingClientRect()
    const paddingLeft = Number.parseFloat(getComputedStyle(this.body).paddingLeft) || 0
    const sideGutter = Math.max(0, bodyRect.left + paddingLeft - chatRect.left)
    const geometry = resolveAssistantMinimapGeometry(sideGutter)
    this.minimapPreviewLeft = geometry.previewLeft
    this.setMinimapCssVar('--ui-minimap-rail-left', geometry.railLeft)
    this.setMinimapCssVar('--ui-minimap-strip-width', geometry.stripWidth)
    this.setMinimapCssVar('--ui-minimap-hit-offset-left', geometry.hotOffsetLeft)
    this.setMinimapCssVar('--ui-minimap-hit-width', geometry.hotWidth)
    this.setMinimapCssVar('--ui-minimap-nav-left', geometry.navOffsetLeft)
  }

  private refreshMinimapLayout(): void {
    if (this.root.hidden || this.minimap.hidden) return
    const count = this.minimapItems.length
    if (count < ASSISTANT_MINIMAP_MIN_ITEMS) return
    this.syncMinimapBounds()
    this.syncMinimapGeometry()
    this.setMinimapCssVar('--ui-minimap-rail-natural', resolveAssistantMinimapNaturalHeight(count))
    const trackHeight = this.minimapTrack.getBoundingClientRect().height
    if (trackHeight <= 0) {
      this.refreshMinimapNav()
      return
    }
    const markCount = resolveAssistantMinimapMarkCount(count, trackHeight)
    this.minimapMarkCount = markCount
    const key = `${count}:${markCount}`
    if (key !== this.minimapMarksKey) {
      this.minimapMarksKey = key
      const fragment = document.createDocumentFragment()
      for (const group of groupAssistantMinimapMarks(count, markCount)) {
        const mark = document.createElement('span')
        mark.className = 'batch-minimap-mark'
        mark.dataset.markIndex = String(group.markIndex)
        mark.style.top = `${group.topPercent}%`
        fragment.append(mark)
      }
      this.minimapTrack.replaceChildren(fragment)
    }
    this.applyMinimapEmphasis()
    this.refreshMinimapNav()
  }

  private applyMinimapEmphasis(): void {
    const count = this.minimapItems.length
    const markCount = this.minimapMarkCount
    const activeMark = this.minimapPreviewIndex === null || markCount <= 0
      ? null
      : resolveAssistantMinimapMarkIndex(this.minimapPreviewIndex, count, markCount)
    const currentMark = this.minimapCurrentIndex === null || markCount <= 0
      ? null
      : resolveAssistantMinimapMarkIndex(this.minimapCurrentIndex, count, markCount)
    const visibleMarks = new Set<number>()
    if (markCount > 0) {
      for (const itemIndex of this.minimapVisibleItems) {
        visibleMarks.add(resolveAssistantMinimapMarkIndex(itemIndex, count, markCount))
      }
    }
    for (const child of Array.from(this.minimapTrack.children)) {
      const mark = child as HTMLElement
      const markIndex = Number(mark.dataset.markIndex)
      if (markIndex === currentMark) mark.dataset.current = '1'
      else delete mark.dataset.current
      if (visibleMarks.has(markIndex)) mark.dataset.inView = '1'
      else delete mark.dataset.inView
      if (activeMark === null) {
        delete mark.dataset.emphasis
        continue
      }
      const distance = Math.abs(markIndex - activeMark)
      if (distance <= 2) mark.dataset.emphasis = String(distance)
      else delete mark.dataset.emphasis
    }
  }

  private syncMinimapCurrentIndex(): void {
    if (this.minimapItems.length === 0) {
      this.minimapVisibleItems = new Set()
      this.minimapAtEnd = false
      this.setMinimapCurrentIndex(null)
      return
    }
    const bodyRect = this.body.getBoundingClientRect()
    const elements = new Map<string, HTMLElement>()
    for (const el of Array.from(this.body.querySelectorAll<HTMLElement>('.batch-msg-user[data-turn-index]'))) {
      const key = el.dataset.turnIndex
      if (key !== undefined && !elements.has(key)) elements.set(key, el)
    }
    const itemTops = this.minimapItems.map(item => {
      const el = elements.get(String(item.turnIndex))
      return el ? el.getBoundingClientRect().top : bodyRect.bottom + 100000
    })
    const visible = new Set<number>()
    for (let index = 0; index < itemTops.length; index += 1) {
      const startTop = itemTops[index] ?? bodyRect.bottom + 100000
      const nextTop = itemTops[index + 1] ?? bodyRect.bottom + 100000
      // 一轮从用户消息到下一轮用户消息，视区内露出任意一段就算在视区。
      if (startTop < bodyRect.bottom && nextTop > bodyRect.top) visible.add(index)
    }
    this.minimapVisibleItems = visible
    const atEnd = this.body.scrollHeight - this.body.scrollTop - this.body.clientHeight <= 1
    this.minimapAtEnd = atEnd
    this.setMinimapCurrentIndex(resolveAssistantMinimapCurrentIndex({
      itemTops,
      viewportCenter: bodyRect.top + this.body.clientHeight / 2,
      atEnd,
    }))
  }

  private setMinimapCurrentIndex(index: number | null): void {
    const next = index !== null && index >= 0 && index < this.minimapItems.length ? index : null
    this.minimapCurrentIndex = next
    this.applyMinimapEmphasis()
    this.refreshMinimapNav()
  }

  private refreshMinimapNav(): void {
    const count = this.minimapItems.length
    const current = this.minimapCurrentIndex
    const prevIndex = current === null ? null : current - 1
    const nextIndex = current === null || this.minimapAtEnd ? null : current + 1
    const prevDisabled = prevIndex === null || prevIndex < 0 || prevIndex >= count
    const nextDisabled = nextIndex === null || nextIndex < 0 || nextIndex >= count
    this.minimapPrev.disabled = prevDisabled
    this.minimapNext.disabled = nextDisabled
    this.setMinimapCssVar(
      '--ui-minimap-hit-extend-top',
      prevDisabled ? ASSISTANT_MINIMAP_HIT_TOLERANCE : ASSISTANT_MINIMAP_NAV_REACH,
    )
    this.setMinimapCssVar(
      '--ui-minimap-hit-extend-bottom',
      nextDisabled ? ASSISTANT_MINIMAP_HIT_TOLERANCE : ASSISTANT_MINIMAP_NAV_REACH,
    )
    const zone = this.minimap.dataset.zone
    if ((prevDisabled && zone === 'prev') || (nextDisabled && zone === 'next')) {
      this.setMinimapZone('none')
    }
  }

  private stepMinimap(direction: -1 | 1): void {
    const count = this.minimapItems.length
    if (count < ASSISTANT_MINIMAP_MIN_ITEMS) return
    const current = this.minimapCurrentIndex
    if (current === null) return
    if (direction > 0 && this.minimapAtEnd) return
    const next = current + direction
    if (next < 0 || next >= count) return
    this.jumpToMinimapIndex(next)
  }

  private showMinimapPreview(index: number): void {
    const item = this.minimapItems[index]
    if (!item || this.minimap.hidden) {
      this.clearMinimapPreview()
      return
    }
    this.minimapPreviewIndex = index
    const title = item.userText || t('ui.ai.minimap.userMessage')
    this.minimapPreviewQuestion.textContent = title
    this.minimapPreviewAnswer.textContent = item.assistantText ?? ''
    this.minimapPreviewAnswer.hidden = !item.assistantText
    this.minimapPreview.hidden = false
    this.minimapRail.setAttribute('aria-label', t('ui.ai.minimap.jumpTo', {
      text: truncateAssistantPlainText(title, 60),
    }))
    const trackRect = this.minimapTrack.getBoundingClientRect()
    const chatRect = this.chatWrap.getBoundingClientRect()
    const bodyRect = this.body.getBoundingClientRect()
    const left = this.minimapPreviewLeft
    const maxWidth = resolveAssistantMinimapPreviewMaxWidth(chatRect.width, left)
    this.minimapPreview.style.left = CSS.px(Math.round(left)).toString()
    this.minimapPreview.style.maxWidth = CSS.px(Math.round(maxWidth)).toString()
    const boundsTop = Math.max(bodyRect.top, 0)
    const boundsBottom = Math.min(bodyRect.bottom, window.innerHeight)
    const maxHeight = Math.max(0, boundsBottom - boundsTop - ASSISTANT_MINIMAP_PREVIEW_INSET * 2)
    this.minimapPreview.style.maxHeight = CSS.px(Math.round(maxHeight)).toString()
    const anchorY = trackRect.top
      + (resolveAssistantMinimapTopPercent(index, this.minimapItems.length) / 100) * trackRect.height
    const previewHeight = this.minimapPreview.offsetHeight
    const top = resolveAssistantMinimapPreviewTop({
      anchorY,
      previewHeight,
      boundsTop,
      boundsBottom,
    })
    this.minimapPreview.style.top = CSS.px(Math.round(top - chatRect.top)).toString()
    this.applyMinimapEmphasis()
  }

  private clearMinimapPreview(): void {
    this.minimapPreviewIndex = null
    if (!this.minimapPreview.hidden) this.minimapPreview.hidden = true
    this.minimapPreviewQuestion.textContent = ''
    this.minimapPreviewAnswer.textContent = ''
    this.minimapPreviewAnswer.hidden = true
    if (this.minimapRail.getAttribute('aria-label') !== t('ui.ai.minimap.label')) {
      this.minimapRail.setAttribute('aria-label', t('ui.ai.minimap.label'))
    }
    this.applyMinimapEmphasis()
  }

  private minimapIndexFromClientY(clientY: number): number | null {
    const rect = this.minimapTrack.getBoundingClientRect()
    return resolveAssistantMinimapIndexFromPointer({
      itemCount: this.minimapItems.length,
      railTop: rect.top,
      railHeight: rect.height,
      pointerY: clientY,
    })
  }

  private jumpToMinimapIndex(index: number, options: { instant?: boolean } = {}): void {
    const item = this.minimapItems[index]
    if (!item) return
    const target = this.body.querySelector<HTMLElement>(`.batch-msg-user[data-turn-index="${item.turnIndex}"]`)
    if (!target) return
    const bodyRect = this.body.getBoundingClientRect()
    const targetRect = target.getBoundingClientRect()
    const top = resolveAssistantMinimapScrollTop({
      elementTop: targetRect.top - bodyRect.top + this.body.scrollTop,
      elementHeight: targetRect.height,
      viewportHeight: this.body.clientHeight,
      scrollHeight: this.body.scrollHeight,
    })
    this.body.scrollTo({
      top,
      behavior: options.instant || this.prefersReducedMotion() ? 'auto' : 'smooth',
    })
    this.setMinimapCurrentIndex(index)
    this.highlightMinimapJump(target)
  }

  private highlightMinimapJump(target: HTMLElement): void {
    this.cancelMinimapJump()
    this.minimapJumpTarget = target
    target.dataset.jumped = '1'
    this.minimapJumpTimer = window.setTimeout(() => {
      this.minimapJumpTimer = null
      const current = this.minimapJumpTarget
      this.minimapJumpTarget = null
      if (current?.isConnected && current.dataset.jumped === '1') delete current.dataset.jumped
    }, 1500)
  }

  private cancelMinimapJump(): void {
    if (this.minimapJumpTimer !== null) {
      window.clearTimeout(this.minimapJumpTimer)
      this.minimapJumpTimer = null
    }
    const current = this.minimapJumpTarget
    this.minimapJumpTarget = null
    if (current?.isConnected && current.dataset.jumped === '1') delete current.dataset.jumped
  }

  private scheduleMinimapLayoutRefresh(): void {
    if (this.root.hidden || this.minimap.hidden || this.minimapLayoutRaf !== null) return
    const run = () => {
      this.minimapLayoutRaf = null
      if (this.root.hidden || this.minimap.hidden) return
      this.refreshMinimapLayout()
      this.syncMinimapCurrentIndex()
      if (this.minimapPreviewIndex !== null) this.showMinimapPreview(this.minimapPreviewIndex)
    }
    if (typeof requestAnimationFrame === 'function') this.minimapLayoutRaf = requestAnimationFrame(run)
    else run()
  }

  private minimapZoneFromClientY(clientY: number): 'track' | 'prev' | 'next' | 'none' {
    const rect = this.minimapTrack.getBoundingClientRect()
    if (rect.height <= 0) return 'none'
    if (clientY >= rect.top - ASSISTANT_MINIMAP_HIT_TOLERANCE && clientY <= rect.bottom + ASSISTANT_MINIMAP_HIT_TOLERANCE) {
      return 'track'
    }
    if (clientY < rect.top - ASSISTANT_MINIMAP_HIT_TOLERANCE) {
      return this.minimapPrev.disabled ? 'none' : 'prev'
    }
    return this.minimapNext.disabled ? 'none' : 'next'
  }

  private setMinimapZone(zone: 'track' | 'prev' | 'next' | 'none'): void {
    if (this.minimap.dataset.zone !== zone) this.minimap.dataset.zone = zone
  }

  private updateMinimapHover(clientY: number): void {
    const zone = this.minimapZoneFromClientY(clientY)
    this.setMinimapZone(zone)
    if (zone === 'track') {
      const index = this.minimapIndexFromClientY(clientY)
      if (index === null) this.clearMinimapPreview()
      else this.showMinimapPreview(index)
    } else if (this.minimapPreviewIndex !== null) {
      this.clearMinimapPreview()
    }
  }

  private readonly onMinimapPointerDown = (event: PointerEvent): void => {
    if (this.minimapItems.length < ASSISTANT_MINIMAP_MIN_ITEMS) return
    if (event.button !== 0) return
    const zone = this.minimapZoneFromClientY(event.clientY)
    if (zone !== 'track') {
      event.preventDefault()
      return
    }
    event.preventDefault()
    this.setMinimapZone('track')
    this.minimapPointerId = event.pointerId
    this.minimapPointerStartY = event.clientY
    this.minimapDragging = false
    try {
      this.minimapRail.setPointerCapture(event.pointerId)
    } catch {
      // 老环境不支持指针捕获时仍可点击，拖动仅在轨道内生效
    }
    const index = this.minimapIndexFromClientY(event.clientY)
    if (index !== null) this.showMinimapPreview(index)
  }

  private readonly onMinimapPointerMove = (event: PointerEvent): void => {
    if (this.minimapItems.length < ASSISTANT_MINIMAP_MIN_ITEMS) return
    if (this.minimapPointerId === event.pointerId) {
      if (!this.minimapDragging && Math.abs(event.clientY - this.minimapPointerStartY) >= 2) {
        this.minimapDragging = true
      }
      if (this.minimapDragging) {
        this.setMinimapZone('track')
        const index = this.minimapIndexFromClientY(event.clientY)
        if (index === null) return
        this.showMinimapPreview(index)
        this.jumpToMinimapIndex(index, { instant: true })
      }
      return
    }
    if (event.buttons !== 0) return
    this.updateMinimapHover(event.clientY)
  }

  private readonly onMinimapPointerUp = (event: PointerEvent): void => {
    if (this.minimapPointerId !== event.pointerId) return
    const dragging = this.minimapDragging
    this.minimapPointerId = null
    this.minimapDragging = false
    try {
      if (this.minimapRail.hasPointerCapture(event.pointerId)) {
        this.minimapRail.releasePointerCapture(event.pointerId)
      }
    } catch {
      // 指针捕获可能已由浏览器释放
    }
    if (this.minimapItems.length < ASSISTANT_MINIMAP_MIN_ITEMS) return
    const index = this.minimapIndexFromClientY(event.clientY)
    if (index === null) return
    this.showMinimapPreview(index)
    this.jumpToMinimapIndex(index, { instant: dragging })
    if (this.minimapZoneFromClientY(event.clientY) !== 'track') {
      this.setMinimapZone('none')
      this.clearMinimapPreview()
    } else {
      this.setMinimapZone('track')
    }
  }

  private readonly onMinimapPointerCancel = (event: PointerEvent): void => {
    if (this.minimapPointerId !== event.pointerId) return
    this.minimapPointerId = null
    this.minimapDragging = false
    try {
      if (this.minimapRail.hasPointerCapture(event.pointerId)) {
        this.minimapRail.releasePointerCapture(event.pointerId)
      }
    } catch {
      // 指针捕获可能已由浏览器释放
    }
    this.setMinimapZone('none')
    this.clearMinimapPreview()
  }

  private readonly onMinimapPointerLeave = (): void => {
    if (this.minimapPointerId !== null) return
    this.setMinimapZone('none')
    if (this.minimapPreviewIndex !== null) this.clearMinimapPreview()
  }

  private readonly onMinimapMouseDown = (event: MouseEvent): void => {
    event.preventDefault()
  }

  private readonly onMinimapClick = (event: MouseEvent): void => {
    if (this.minimapItems.length < ASSISTANT_MINIMAP_MIN_ITEMS) return
    // 指针点击由 pointerup 处理，保证点击、拖动与悬停预览使用同一轨道解析；这里只接键盘/辅助技术触发的 click。
    if (event.detail !== 0) return
    const index = this.minimapPreviewIndex ?? this.minimapCurrentIndex ?? 0
    this.jumpToMinimapIndex(index)
  }

  private readonly onMinimapFocus = (): void => {
    if (this.minimapItems.length < ASSISTANT_MINIMAP_MIN_ITEMS) return
    if (this.minimapPreviewIndex === null) this.showMinimapPreview(this.minimapCurrentIndex ?? 0)
  }

  private readonly onMinimapBlur = (): void => {
    if (this.minimapPreviewIndex !== null) this.clearMinimapPreview()
  }

  private readonly onMinimapKeyDown = (event: KeyboardEvent): void => {
    const count = this.minimapItems.length
    if (count < ASSISTANT_MINIMAP_MIN_ITEMS) return
    if (event.key === 'Escape') {
      if (this.minimapPreviewIndex === null) return
      event.preventDefault()
      event.stopPropagation()
      this.clearMinimapPreview()
      return
    }
    let next: number | null = null
    if (event.key === 'ArrowDown') {
      next = stepAssistantMinimapIndex(this.minimapPreviewIndex ?? this.minimapCurrentIndex, 1, count)
    } else if (event.key === 'ArrowUp') {
      next = stepAssistantMinimapIndex(this.minimapPreviewIndex ?? this.minimapCurrentIndex, -1, count)
    } else if (event.key === 'Home') {
      next = 0
    } else if (event.key === 'End') {
      next = count - 1
    }
    if (next === null) return
    event.preventDefault()
    event.stopPropagation()
    this.showMinimapPreview(next)
  }

  private readonly onMinimapWheel = (event: WheelEvent): void => {
    if (this.minimapItems.length < ASSISTANT_MINIMAP_MIN_ITEMS) return
    forwardAssistantMinimapWheel(event, this.body)
  }

  private readonly onChatScroll = (): void => {
    this.hideSourcePreview()
    this.syncScrollEndButton()
  }

  private readonly onMinimapScroll = (): void => {
    if (this.root.hidden || this.minimap.hidden || this.minimapRaf !== null) return
    const run = () => {
      this.minimapRaf = null
      if (this.root.hidden || this.minimap.hidden) return
      this.syncMinimapCurrentIndex()
    }
    if (typeof requestAnimationFrame === 'function') this.minimapRaf = requestAnimationFrame(run)
    else run()
  }

  private resetQueueView(): void {
    this.queueKey = ''
    this.queueEditingId = null
    this.queueEditingValue = ''
    this.queueShowAll = false
    this.queueSessionId = undefined
    this.queueBox.hidden = true
    this.queueBox.replaceChildren()
  }

  showNoSessions(): void {
    this.selectionToolbar?.dismiss()
    this.quoteEditor?.close()
    this.quotaPopover?.close(false)
    dismissAssistantCompletion()
    this.pendingQuotes = []
    this.pendingSteers = []
    this.resetStreamState()
    this.resetQueueView()
    this.state = 'empty'
    this.stopFn = undefined
    this.currentSubmit = undefined
    this.currentRecipient = undefined
    this.recipientText = ''
    this.currentConfigure = undefined
    this.pendingQuestion = ''
    this.lastActiveSessionId = null
    this.knownSessionIds = new Set()
    this.readingPositions.clear()
    this.renderedSessionId = null
    this.lastHistoryCount = 0
    this.resetMinimap()
    this.root.dataset.state = 'empty'
    this.footer.hidden = true
    this.footer.replaceChildren()
    this.composer.hidden = true
    this.body.replaceChildren()
    const empty = el('div', '', 'batch-empty batch-no-sessions')
    const mark = el('span', '', 'batch-welcome-mark')
    renderIcon(mark, 'lucide:sparkles', 'sparkles', 'sm')
    empty.append(mark, el('div', t('ui.ai.sessions.emptyTitle'), 'batch-empty-title'))
    empty.append(el('div', t('ui.ai.sessions.emptyHint'), 'batch-no-sessions-hint'))
    const create = button(t('ui.ai.assistant.newChat'), () => {
      this.setSessionsPanelOpen(false)
      this.controls?.newSession()
    }, true)
    create.classList.add('batch-empty-action')
    empty.append(create)
    this.body.append(empty)
    this.subagentPanelOpen = false
    this.root.dataset.subagents = 'closed'
    this.stoppingTaskKey = null
    this.delegatedTasks = []
    this.subagentsView?.resetDetail()
    this.stopSubagentTimer()
    this.setStatus('')
    this.refreshHeaderTitle()
    this.refreshControls()
    this.refreshSubagentPanel()
    this.renderSessionsPanel()
    this.body.scrollTop = 0
    this.syncScrollEndButton()
  }

  private showPlace(view: 'dock' | 'tab') {
    dismissAssistantCompletion()
    this.hideSourcePreview()
    const wasHidden = this.root.hidden
    if (wasHidden || this.root.dataset.view !== view) this.quoteEditor?.close()
    this.root.hidden = false
    this.root.dataset.view = view
    this.exitBtn.hidden = view !== 'dock'
    const expanded = view === 'tab'
    const label = t(expanded ? 'ui.ai.assistant.backToSidebar' : 'ui.ai.assistant.expand')
    this.expandBtn.setAttribute('aria-label', label)
    this.expandBtn.dataset.tip = label
    this.expandBtn.setAttribute('aria-expanded', String(expanded))
    const icon: IconName = expanded ? 'minimize-2' : 'maximize-2'
    renderIcon(this.expandBtn, `lucide:${icon}`, icon, 'sm')
    this.refreshModels()
    this.refreshRecipient()
    this.refreshHeaderTitle()
    this.refreshControls()
    this.refreshQueue()
    this.autoGrow()
    if (wasHidden) {
      this.restoreReadingPosition()
      if (this.state === 'generating' && this.streamSnapshot?.active) this.startWorkTimer()
    }
    if (!this.root.hidden) {
      this.syncSubagentLayout()
      this.refreshSubagentPanel()
      this.refreshMinimap()
      this.scheduleMinimapLayoutRefresh()
      this.syncScrollEndButton()
    }
  }

  focusView() {
    if (this.root.hidden) return
    if (this.state === 'input' || this.state === 'generating') this.question.focus()
    else if (this.state === 'empty') this.body.querySelector<HTMLElement>('.batch-empty-action')?.focus()
    else this.footer.querySelector<HTMLElement>('button')?.focus()
  }

  private buildComposer() {
    this.questionPanelHost.hidden = true
    this.questionPanelView = new QuestionPanelView({
      onSelectOption: (index, checked) => this.selectQuestionOption(index, checked),
      onToggleCollapse: () => this.toggleQuestionCollapsed(),
      onCancel: () => this.cancelActiveQuestion(),
    })
    this.questionPanelHost.append(this.questionPanelView.root)
    this.materials.setAttribute('role', 'group')
    this.materials.setAttribute('aria-label', t('ui.ai.batch.material', { n: 0 }))
    this.replyRow.setAttribute('role', 'group')
    this.replyRow.setAttribute('aria-label', t('ui.ai.quotes.replyingTo'))
    this.replyRow.hidden = true
    this.quoteRow.setAttribute('role', 'group')
    this.quoteRow.setAttribute('aria-label', t('ui.ai.quotes.label'))
    this.quoteRow.hidden = true

    this.question.rows = 2
    this.question.placeholder = t('ui.ai.assistant.placeholder')
    this.question.setAttribute('aria-label', t('ui.ai.batch.prompt'))
    this.questionMirror.setAttribute('aria-hidden', 'true')
    this.questionWrap.append(this.questionMirror, this.question)
    this.question.addEventListener('input', e => {
      if (document.activeElement === this.question) this.captureSelection()
      const previousTokens = this.presentTokens
      const inputType = typeof (e as InputEvent).inputType === 'string' ? (e as InputEvent).inputType : ''
      this.autoGrow()
      if (this.isAnsweringQuestion()) {
        this.clearQuestionAdvanceTimer()
        const state = this.activeQuestionAnswerState()
        if (state) state.custom[state.questionIndex] = this.question.value
        this.refreshQuestionHighlight()
        this.refreshQuestionPanelView()
        this.refreshControls()
        return
      }
      this.refreshQuestionHighlight()
      this.controls?.invalidateAttachmentSend()
      this.controls?.draftChanged(this.question.value)
      this.refreshRecipient()
      // Deleting/backspacing a token drops its chip; replacing the whole question text keeps material.
      const deleting = inputType === '' || inputType.startsWith('delete')
      if (this.textSyncDepth === 0 && deleting) this.pruneRemovedTokens(previousTokens)
      this.refreshControls()
    })
    const capture = (): void => this.captureSelection()
    for (const type of ['select', 'keyup', 'mouseup', 'click', 'blur', 'touchend']) {
      this.question.addEventListener(type, capture)
    }
    this.question.addEventListener('scroll', () => {
      this.syncQuestionMirror()
    })
    this.question.addEventListener('click', e => {
      if (e.button !== 0) return
      const token = this.mentionTokenAtPoint(e.clientX, e.clientY)
      if (!token || this.question.selectionStart !== this.question.selectionEnd) return
      e.preventDefault()
      this.hideSourcePreview()
      dismissAssistantCompletion()
      this.locate(token.id)
    })
    this.question.addEventListener('mousemove', e => {
      const next = this.mentionTokenAtPoint(e.clientX, e.clientY) ? 'pointer' : ''
      if (this.question.style.cursor !== next) this.question.style.cursor = next
    })
    this.question.addEventListener('mouseleave', () => {
      this.question.style.cursor = ''
    })
    this.question.addEventListener('focus', () => {
      this.captureSelection()
      this.refreshRecipient()
      this.refreshControls()
    })
    this.question.addEventListener('keydown', e => {
      if (this.isAnsweringQuestion() && this.handleQuestionInputKey(e)) return
      const action = assistantComposerKeyAction({
        key: e.key,
        busy: this.state === 'generating',
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        isComposing: e.isComposing,
        keyCode: e.keyCode,
        repeat: e.repeat,
      })
      if (action === 'pass') return
      if (action === 'ignore') {
        if (e.key === 'Enter' && !e.shiftKey) e.preventDefault()
        return
      }
      e.preventDefault()
      if (action === 'send') {
        if (this.state === 'input' && !this.isLocked()) this.submitQuestion()
      } else if (action === 'steer') {
        if (this.state === 'generating') this.requestSteer()
      } else if (action === 'queue') {
        if (this.state === 'generating') this.requestQueue()
      }
    })
    this.question.addEventListener(ASSISTANT_ADD_EVENT, e => {
      const detail = (e as CustomEvent<unknown>).detail
      const inline = Boolean(detail && typeof detail === 'object' && (detail as { inline?: unknown }).inline === true)
      const selection = this.selectionForInsert()
      const before = new Set(this.materialChips.map(chip => chip.kind + '\0' + chip.id))
      const accepted = forwardAssistantAdd(e as CustomEvent<unknown>, d => this.controls?.addMaterial?.(d) === true)
      if (!accepted || !inline) return
      const requested = detail && typeof detail === 'object' && Array.isArray((detail as { ids?: unknown }).ids)
        ? new Set((detail as { ids: unknown[] }).ids.filter((id): id is string => typeof id === 'string'))
        : new Set<string>()
      let targets = this.materialChips.filter(chip => !before.has(chip.kind + '\0' + chip.id))
      if (targets.length === 0) targets = this.materialChips.filter(chip => requested.has(chip.id))
      const tokens = targets.map(chip => assistantMentionPlaceholder(chip.name)).filter(token => token !== '')
      if (!tokens.length || this.state !== 'input' || this.isLocked()) return
      const next = insertAssistantInlinePlaceholders(
        this.question.value,
        this.clampSelection(selection),
        tokens,
      )
      if (next.inserted) this.replaceQuestionText(next.value, next.caret)
    })
    this.question.addEventListener('paste', e => {
      this.handleQuestionPaste(e)
    })

    this.modelBtn = el('button', '', 'batch-model')
    this.modelBtn.type = 'button'
    this.modelBtn.setAttribute('aria-haspopup', 'dialog')
    this.modelBtn.setAttribute('aria-expanded', 'false')
    this.modelBtn.setAttribute('aria-controls', this.modelMenuId)
    this.modelBtn.setAttribute('aria-label', t('ui.ai.assistant.model'))
    const modelChev = el('span', '', 'batch-model-chev')
    renderIcon(modelChev, 'lucide:chevron-down', 'chevron-down', 'sm')
    const modelText = el('span', '', 'batch-model-text')
    modelText.append(this.modelName, this.modelEffort)
    this.modelBtn.append(this.modelBadge, modelText, modelChev)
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
    this.modelPickerView = mountAssistantModelPicker({
      id: this.modelMenuId,
      callbacks: {
        state: () => ({
          models: this.modelChoices,
          selected: this.modelSelected,
          reasoning: this.controls?.reasoning() ?? null,
          favorites: this.controls?.favoriteModels() ?? [],
          recent: this.controls?.recentModels() ?? [],
          agent: this.controls?.agents() ?? null,
          locked: this.state !== 'input' || !this.controls,
        }),
        chooseModel: value => this.chooseModel(value),
        chooseReasoning: value => this.chooseReasoning(value),
        chooseMode: value => this.chooseMode(value),
        toggleFavorite: value => this.toggleFavorite(value),
        close: returnFocus => this.closeModelMenu(returnFocus),
      },
    })
    this.modelPicker.append(this.modelBtn, this.modelPickerView.element)
    this.modelPickerView.element.append(this.modelPermissionFooter)

    this.quotaBtn = iconButton('gauge', t('ui.ai.assistant.quota.open'), () => {
      if (this.quotaPopover?.isOpen()) this.quotaPopover.close(true)
      else this.openQuotaPopover()
    }, 'batch-icon-btn batch-quota-btn')
    this.quotaBtn.hidden = true
    this.quotaBtn.setAttribute('aria-haspopup', 'dialog')
    this.quotaBtn.setAttribute('aria-expanded', 'false')
    this.quotaBtn.setAttribute('aria-controls', this.quotaPopoverId)
    this.quotaPopover = new AssistantQuotaPopover({
      trigger: () => this.quotaBtn,
      targets: () => this.controls?.quotaTargets?.() ?? [],
      currentConfigId: () => this.quotaCurrentConfigId(),
      readQuota: configId => this.controls?.readQuota?.(configId),
      usage: {
        libraryId: () => this.controls?.tokenUsage?.libraryId() ?? '',
        sessionId: () => this.controls?.tokenUsage?.sessionId() ?? null,
        listUsage: lib => this.controls?.tokenUsage?.listUsage(lib) ?? Promise.resolve([]),
        clearUsage: lib => this.controls?.tokenUsage?.clearUsage?.(lib) ?? Promise.resolve(),
      },
      onClose: returnFocus => {
        this.quotaBtn.setAttribute('aria-expanded', 'false')
        delete this.quotaBtn.dataset.open
        if (returnFocus && !this.quotaBtn.hidden && !this.root.hidden && this.quotaBtn.isConnected) {
          this.quotaBtn.focus({ preventScroll: true })
        }
      },
    })
    this.quotaPopover.element.id = this.quotaPopoverId

    this.modelConfigBtn = textIconButton('settings', t('ui.ai.batch.config'), () => {
      if (!this.isLocked()) this.openConfigure()
    }, 'batch-config-btn')
    this.modelConfigBtn.querySelector('span')?.classList.add('ui-ellipsis')
    this.sendBtn = el('button', '', 'batch-send')
    this.sendBtn.type = 'button'
    this.sendBtn.onclick = () => {
      if (this.isAnsweringQuestion()) {
        this.advanceOrSubmitQuestion()
        return
      }
      if (this.state === 'generating') {
        this.requestSteer()
        return
      }
      if (this.state === 'input' && !this.isLocked()) this.submitQuestion()
    }
    this.stopBtn = el('button', '', 'batch-send batch-stop')
    this.stopBtn.type = 'button'
    this.stopBtn.hidden = true
    this.stopBtn.setAttribute('aria-label', t('ui.ai.batch.stop'))
    this.stopBtn.dataset.tip = t('ui.ai.batch.stop')
    renderIcon(this.stopBtn, 'lucide:square', 'square', 'sm')
    this.stopBtn.onclick = () => {
      if (this.state === 'generating') this.stopFn?.()
    }
    this.queueBtn = el('button', '', 'batch-send batch-queue-send')
    this.queueBtn.type = 'button'
    this.queueBtn.hidden = true
    this.queueBtn.setAttribute('aria-label', t('ui.ai.batch.queueSend'))
    this.queueBtn.dataset.tip = t('ui.ai.batch.queueSendTip')
    renderIcon(this.queueBtn, 'lucide:list-plus', 'list-plus', 'sm')
    this.queueBtn.onclick = () => {
      if (this.state === 'generating') this.requestQueue()
    }
    this.composerHint.hidden = true
    this.composerHint.setAttribute('aria-hidden', 'true')
    this.composerHint.textContent = t('ui.ai.batch.steerHint')

    this.setupSlot(this.attachmentSlot, 'attachment')
    this.setupSlot(this.reasoningSlot, 'reasoning')
    this.setupSlot(this.permissionSlot, 'permission')
    this.modelPermissionFooter.append(this.permissionSlot)
    this.permissionSlot.hidden = false
    const toolsLeft = el('div', '', 'batch-tools-left')
    toolsLeft.append(this.attachmentSlot, this.quotaBtn)
    const toolsRight = el('div', '', 'batch-tools-right')
    toolsRight.append(this.modelPicker, this.modelConfigBtn, this.reasoningSlot, this.queueBtn, this.stopBtn, this.sendBtn)
    const bottom = el('div', '', 'batch-composer-bottom')
    bottom.append(toolsLeft, toolsRight)
    this.queueBox.hidden = true
    this.queueBox.setAttribute('role', 'region')
    this.modelWarning.hidden = true
    this.modelWarning.setAttribute('role', 'status')
    this.composer.append(this.queueBox, this.replyRow, this.quoteRow, this.materials, this.questionWrap, this.composerHint, this.modelWarning, bottom)
    this.setSendButton('send')
  }

  private clearQuestionAdvanceTimer(): void {
    if (this.questionAdvanceTimer === null) return
    window.clearTimeout(this.questionAdvanceTimer)
    this.questionAdvanceTimer = null
  }

  private activePendingQuestionCard(): AiQuestionCard | null {
    return this.liveQuestionCards.find(card => card.status === 'pending') ?? null
  }

  private ensureQuestionAnswerState(card: AiQuestionCard): {
    questionIndex: number
    selected: Set<string>[]
    custom: string[]
    collapsed: boolean
    submitting: boolean
  } {
    let state = this.questionAnswerStates.get(card.id)
    if (!state || state.selected.length !== card.questions.length) {
      state = {
        questionIndex: 0,
        selected: card.questions.map(() => new Set<string>()),
        custom: card.questions.map(() => ''),
        collapsed: false,
        submitting: false,
      }
      this.questionAnswerStates.set(card.id, state)
    }
    return state
  }

  private activeQuestionAnswerState() {
    const card = this.activePendingQuestionCard()
    return card ? this.ensureQuestionAnswerState(card) : null
  }

  private isAnsweringQuestion(): boolean {
    return this.activeQuestionCardId !== null && this.activePendingQuestionCard() !== null
  }

  private setAnswerComposerValue(value: string): void {
    dismissAssistantCompletion(true)
    this.question.value = value
    const end = value.length
    this.lastSelection = { start: end, end }
    this.selectionKnown = true
    this.question.setSelectionRange(end, end)
    this.autoGrow()
    this.refreshQuestionHighlight()
  }

  private syncAnswerComposerMode(card: AiQuestionCard, state: {
    questionIndex: number
    selected: Set<string>[]
    custom: string[]
  }): void {
    const question = card.questions[state.questionIndex]
    if (!question) return
    const hasOptions = question.options.length > 0
    const customAllowed = question.custom !== false
    this.question.readOnly = hasOptions && !customAllowed
    this.question.placeholder = hasOptions && !customAllowed
      ? t('ui.ai.question.choosePlaceholder')
      : hasOptions
        ? t('ui.ai.question.answerPlaceholder')
        : t('ui.ai.question.customPlaceholder')
    this.question.setAttribute('aria-label', `${question.question} · ${t('ui.ai.question.customPlaceholder')}`)
  }

  private renderActiveQuestionPanel(card: AiQuestionCard, state: {
    questionIndex: number
    selected: Set<string>[]
    custom: string[]
    collapsed: boolean
    submitting: boolean
  }): void {
    const question = card.questions[state.questionIndex]
    if (!question || !this.questionPanelView) return
    this.questionPanelView.render({
      card,
      questionIndex: state.questionIndex,
      selected: state.selected[state.questionIndex] ?? new Set<string>(),
      custom: state.custom[state.questionIndex] ?? '',
      collapsed: state.collapsed,
      submitting: state.submitting,
    })
  }

  private refreshQuestionPanelView(): void {
    const card = this.activePendingQuestionCard()
    if (!card) return
    this.renderActiveQuestionPanel(card, this.ensureQuestionAnswerState(card))
  }

  /** 流式快照同步：有待答提问就切到输入框上方作答，全部结束后还原草稿与焦点。 */
  private syncQuestionPanel(cards: readonly AiQuestionCard[] | undefined): void {
    this.liveQuestionCards = cards ?? []
    const next = this.liveQuestionCards.find(card => card.status === 'pending') ?? null
    const previousId = this.activeQuestionCardId
    if ((next?.id ?? null) !== previousId) {
      this.clearQuestionAdvanceTimer()
      if (next) {
        const state = this.ensureQuestionAnswerState(next)
        const active = document.activeElement
        const focusInComposer = active === this.question
        if (previousId === null) {
          this.answerSavedDraft = this.controls?.draft() ?? this.question.value
          if (focusInComposer) this.captureSelection()
          const length = this.question.value.length
          this.answerSavedSelection = this.selectionKnown
            ? this.clampSelection(this.lastSelection)
            : { start: length, end: length }
        }
        this.activeQuestionCardId = next.id
        this.questionPanelHost.hidden = false
        this.setAnswerComposerValue(state.custom[state.questionIndex] ?? '')
        this.syncAnswerComposerMode(next, state)
        this.renderActiveQuestionPanel(next, state)
        if (focusInComposer && !this.root.hidden) this.question.focus({ preventScroll: true })
        this.refreshControls()
      } else if (previousId !== null) {
        this.exitQuestionAnswerMode()
      }
    } else if (next) {
      const state = this.ensureQuestionAnswerState(next)
      if (state.questionIndex >= next.questions.length) state.questionIndex = Math.max(0, next.questions.length - 1)
      this.questionPanelHost.hidden = false
      this.syncAnswerComposerMode(next, state)
      this.renderActiveQuestionPanel(next, state)
    } else {
      this.questionPanelHost.hidden = true
      if (this.questionPanelView) this.questionPanelView.root.dataset.status = 'idle'
    }
    const keep = new Set(this.liveQuestionCards.filter(card => card.status === 'pending').map(card => card.id))
    for (const id of [...this.questionAnswerStates.keys()]) {
      if (!keep.has(id)) this.questionAnswerStates.delete(id)
    }
  }

  private exitQuestionAnswerMode(): void {
    const restore = this.answerSavedDraft ?? this.controls?.draft() ?? ''
    const savedSelection = this.answerSavedSelection
    const active = document.activeElement
    const focusOwned = active === this.question
      || (active instanceof Node && this.questionPanelHost.contains(active))
    this.clearQuestionAdvanceTimer()
    this.activeQuestionCardId = null
    this.answerSavedDraft = null
    this.questionPanelHost.hidden = true
    if (this.questionPanelView) this.questionPanelView.root.dataset.status = 'idle'
    this.question.readOnly = false
    this.question.placeholder = t('ui.ai.assistant.placeholder')
    this.question.setAttribute('aria-label', t('ui.ai.batch.prompt'))
    dismissAssistantCompletion(true)
    this.question.value = restore
    const maxLength = restore.length
    const start = Math.max(0, Math.min(savedSelection.start, maxLength))
    const end = Math.max(start, Math.min(savedSelection.end, maxLength))
    this.lastSelection = { start, end }
    this.selectionKnown = true
    this.autoGrow()
    this.refreshQuestionHighlight()
    this.refreshRecipient()
    this.refreshControls()
    if (!this.root.hidden && (this.state === 'input' || this.state === 'generating')
      && (focusOwned || document.activeElement === document.body || document.activeElement === null)) {
      this.question.focus({ preventScroll: true })
      this.question.setSelectionRange(start, end)
    }
  }

  private selectQuestionOption(index: number, checked: boolean): void {
    const card = this.activePendingQuestionCard()
    if (!card) return
    const state = this.ensureQuestionAnswerState(card)
    if (state.submitting) return
    const qi = state.questionIndex
    const question = card.questions[qi]
    const option = question?.options[index]
    if (!question || !option) return
    this.clearQuestionAdvanceTimer()
    const selected = state.selected[qi] ?? new Set<string>()
    if (question.multiple) {
      if (checked) selected.add(option.label)
      else selected.delete(option.label)
    } else {
      selected.clear()
      selected.add(option.label)
    }
    state.selected[qi] = selected
    this.renderActiveQuestionPanel(card, state)
    this.refreshControls()
    if (!question.multiple) this.scheduleQuestionAdvance(card.id, qi)
  }

  private scheduleQuestionAdvance(cardId: string, qi: number): void {
    this.clearQuestionAdvanceTimer()
    this.questionAdvanceTimer = window.setTimeout(() => {
      this.questionAdvanceTimer = null
      const card = this.activePendingQuestionCard()
      if (!card || card.id !== cardId) return
      const state = this.ensureQuestionAnswerState(card)
      if (state.submitting || state.questionIndex !== qi) return
      const question = card.questions[qi]
      if (!question || question.multiple || !this.questionAnsweredAt(card, state, qi)) return
      if (qi >= card.questions.length - 1) {
        if (this.allQuestionsAnswered(card, state)) this.submitQuestionAnswers()
      } else {
        this.moveToQuestion(card, state, qi + 1)
      }
    }, 200)
  }

  private toggleQuestionCollapsed(): void {
    const card = this.activePendingQuestionCard()
    if (!card) return
    const state = this.ensureQuestionAnswerState(card)
    state.collapsed = !state.collapsed
    this.clearQuestionAdvanceTimer()
    this.renderActiveQuestionPanel(card, state)
  }

  private cancelActiveQuestion(): void {
    const card = this.activePendingQuestionCard()
    if (!card) return
    const state = this.ensureQuestionAnswerState(card)
    if (state.submitting) return
    this.clearQuestionAdvanceTimer()
    this.controls?.cancelQuestion?.(card.id)
  }

  private questionAnsweredAt(card: AiQuestionCard, state: {
    selected: Set<string>[]
    custom: string[]
  }, qi: number): boolean {
    const question = card.questions[qi]
    if (!question) return false
    return (state.selected[qi]?.size ?? 0) > 0 || (state.custom[qi] ?? '').trim() !== ''
  }

  private allQuestionsAnswered(card: AiQuestionCard, state: {
    selected: Set<string>[]
    custom: string[]
  }): boolean {
    return card.questions.every((_, qi) => this.questionAnsweredAt(card, state, qi))
  }

  private moveToQuestion(card: AiQuestionCard, state: {
    questionIndex: number
    selected: Set<string>[]
    custom: string[]
    collapsed: boolean
    submitting: boolean
  }, nextIndex: number): void {
    const active = document.activeElement
    const focusInComposer = active === this.question
    const focusInPanel = active instanceof Node && this.questionPanelHost.contains(active)
    state.questionIndex = Math.max(0, Math.min(nextIndex, card.questions.length - 1))
    this.clearQuestionAdvanceTimer()
    this.setAnswerComposerValue(state.custom[state.questionIndex] ?? '')
    this.syncAnswerComposerMode(card, state)
    this.renderActiveQuestionPanel(card, state)
    this.refreshControls()
    if (focusInComposer) this.question.focus({ preventScroll: true })
    else if (focusInPanel && !this.root.hidden) {
      const question = card.questions[state.questionIndex]
      if (question && question.options.length > 0) this.questionPanelView?.focusOption()
      else this.question.focus({ preventScroll: true })
    }
  }

  private handleQuestionInputKey(event: KeyboardEvent): boolean {
    if (event.isComposing || event.keyCode === 229) return false
    if (event.key !== 'Enter' || event.shiftKey || event.altKey) return false
    event.preventDefault()
    if (event.repeat) return true
    this.advanceOrSubmitQuestion()
    return true
  }

  private handleQuestionShortcutKey(event: KeyboardEvent): boolean {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return false
    const card = this.activePendingQuestionCard()
    if (!card) return false
    const state = this.ensureQuestionAnswerState(card)
    if (state.submitting || state.collapsed) return false
    const question = card.questions[state.questionIndex]
    if (!question || question.options.length === 0) return false
    const target = event.target
    if (target instanceof HTMLElement && target.closest('[role="dialog"], [aria-modal="true"], [role="menu"], [role="combobox"], [data-slot$="popup"]')) return false
    const input = target instanceof HTMLInputElement ? target : null
    const editable = target instanceof HTMLElement && (
      target.isContentEditable
      || target.tagName === 'TEXTAREA'
      || (input !== null && input.type !== 'radio' && input.type !== 'checkbox')
    )
    let digit = Number.NaN
    if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
      const match = /^Digit([1-9])$/.exec(event.code ?? '')
      if (match) digit = Number(match[1])
      else if (/^[1-9]$/.test(event.key)) digit = Number(event.key)
    } else if (!event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && !editable) {
      if (/^[1-9]$/.test(event.key)) digit = Number(event.key)
    }
    if (!Number.isInteger(digit) || digit < 1 || digit > question.options.length) return false
    event.preventDefault()
    event.stopPropagation()
    const option = question.options[digit - 1]!
    const current = state.selected[state.questionIndex] ?? new Set<string>()
    const checked = question.multiple ? !current.has(option.label) : true
    this.selectQuestionOption(digit - 1, checked)
    return true
  }

  private advanceOrSubmitQuestion(): void {
    const card = this.activePendingQuestionCard()
    if (!card) return
    const state = this.ensureQuestionAnswerState(card)
    if (state.submitting) return
    if (!this.questionAnsweredAt(card, state, state.questionIndex)) return
    if (state.questionIndex < card.questions.length - 1) {
      this.moveToQuestion(card, state, state.questionIndex + 1)
      return
    }
    if (!this.allQuestionsAnswered(card, state)) {
      const firstUnanswered = card.questions.findIndex((_, qi) => !this.questionAnsweredAt(card, state, qi))
      if (firstUnanswered >= 0) this.moveToQuestion(card, state, firstUnanswered)
      return
    }
    this.submitQuestionAnswers()
  }

  private submitQuestionAnswers(): boolean {
    const card = this.activePendingQuestionCard()
    if (!card) return false
    const state = this.ensureQuestionAnswerState(card)
    if (state.submitting || !this.allQuestionsAnswered(card, state)) return false
    const answers: AiQuestionAnswer[] = card.questions.map((question, index) => {
      const selectedLabels = state.selected[index] ?? new Set<string>()
      return {
        index,
        selected: question.options.map(option => option.label).filter(label => selectedLabels.has(label)),
        custom: (state.custom[index] ?? '').trim(),
      }
    })
    state.submitting = true
    this.clearQuestionAdvanceTimer()
    this.renderActiveQuestionPanel(card, state)
    this.refreshControls()
    const accepted = this.controls?.answerQuestion(card.id, answers) ?? false
    if (accepted) return true
    if (this.questionAnswerStates.get(card.id) === state) {
      state.submitting = false
      this.renderActiveQuestionPanel(card, state)
      this.refreshControls()
    }
    return false
  }

  private clampSelection(selection: { start: number; end: number }): { start: number; end: number } {
    const length = this.question.value.length
    const clamp = (value: number): number => Math.max(0, Math.min(length, Number.isFinite(value) ? Math.floor(value) : length))
    const start = clamp(selection.start)
    const end = Math.max(start, clamp(selection.end))
    return { start, end }
  }

  private captureSelection(): void {
    const length = this.question.value.length
    const start = this.question.selectionStart ?? length
    const end = this.question.selectionEnd ?? start
    this.lastSelection = this.clampSelection({ start, end })
    this.selectionKnown = true
  }

  /** Focused textarea uses its live selection; otherwise reuse the last recorded caret. */
  private selectionForInsert(): { start: number; end: number } {
    if (document.activeElement === this.question) {
      this.captureSelection()
      return { ...this.lastSelection }
    }
    if (!this.selectionKnown) {
      const end = this.question.value.length
      return { start: end, end }
    }
    return this.clampSelection(this.lastSelection)
  }

  private replaceQuestionText(value: string, caret: number): void {
    const position = Math.max(0, Math.min(value.length, Number.isFinite(caret) ? Math.floor(caret) : value.length))
    this.question.value = value
    this.question.setSelectionRange(position, position)
    this.lastSelection = { start: position, end: position }
    this.selectionKnown = true
    this.textSyncDepth += 1
    try {
      this.question.dispatchEvent(new Event('input', { bubbles: true }))
    } finally {
      this.textSyncDepth -= 1
    }
    if (!this.root.hidden && this.state === 'input') this.question.focus({ preventScroll: true })
  }

  /** Editing away a rendered token removes its material/attachment chip as well. */
  private pruneRemovedTokens(previous: AssistantInlineTokenPresence): void {
    const missing = removedAssistantInlineTokens(previous, this.presentTokens)
    if (!missing.mentions.length && !missing.attachments.length) return
    for (const id of missing.mentions) {
      if (!this.materialChips.some(chip => chip.id === id)) continue
      this.controls?.removeMaterial(id)
    }
    for (const id of missing.attachments) {
      if (!this.attachmentItems.some(item => item.id === id)) continue
      this.controls?.removeAttachment(id)
    }
  }

  private insertAttachmentTokens(items: readonly AssistantAttachmentSummary[], selection: { start: number; end: number }): void {
    if (!items.length || this.state !== 'input' || this.isLocked()) return
    const next = insertAssistantInlinePlaceholders(
      this.question.value,
      this.clampSelection(selection),
      items.map(item => item.placeholder),
    )
    if (!next.inserted) return
    this.replaceQuestionText(next.value, next.caret)
  }

  private importAttachmentFiles(files: readonly AssistantAttachmentRawFile[]): void {
    if (!this.controls) return
    const selection = this.selectionForInsert()
    const controls = this.controls
    const added = controls.importAttachments(files)
    if (this.controls === controls) this.insertAttachmentTokens(added, selection)
  }

  private removeAttachment(attachmentId: string): void {
    const controls = this.controls
    if (!controls || this.state !== 'input' || this.isLocked()) return
    const item = controls.attachments().items.find(entry => entry.id === attachmentId)
    const selection = this.selectionForInsert()
    const previous = this.question.value
    const next = item?.placeholder
      ? removeAssistantInlinePlaceholder(previous, item.placeholder, selection.start)
      : { value: previous, caret: selection.start, removed: 0 }
    controls.removeAttachment(attachmentId)
    if (next.value !== this.question.value) this.replaceQuestionText(next.value, next.caret)
  }

  private handleQuestionPaste(e: ClipboardEvent): void {
    if (this.state !== 'input' || this.isLocked() || !this.controls) return
    const data = e.clipboardData
    if (!data) return
    const selection = this.selectionForInsert()
    const files: File[] = []
    for (const file of Array.from(data.files ?? [])) files.push(file)
    if (!files.length && data.items) {
      for (const item of Array.from(data.items)) {
        if (item.kind !== 'file') continue
        const file = item.getAsFile()
        if (file) files.push(file)
      }
    }
    if (files.length) {
      e.preventDefault()
      const controls = this.controls
      void readAssistantAttachmentFiles(files).then(raw => {
        if (this.controls !== controls) return
        const added = controls.importAttachments(raw)
        this.insertAttachmentTokens(added, selection)
      })
      return
    }
    const text = data.getData('text/plain')
    const paths = assistantLocalPathsFromPaste(text)
    if (paths && paths.length) {
      e.preventDefault()
      const controls = this.controls
      void controls.importLocalPaths(paths).then(added => {
        if (this.controls === controls) this.insertAttachmentTokens(added, selection)
      }, () => {})
    }
  }

  private setupSlot(slot: HTMLDivElement, name: 'attachment' | 'reasoning' | 'permission' | 'agent') {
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
    const state = this.controls?.reasoning() ?? null
    const word = state ? reasoningShortLabel(state) : ''
    this.modelEffort.textContent = word
    this.modelEffort.hidden = word === ''
    this.updateModelAriaLabel()
    if (this.modelMenuOpen) this.modelPickerView?.refresh()
  }

  private modelIssueText(): string {
    const agent = this.controls?.agents()
    if (!agent) return ''
    return agent.error || (agent.mode.visible ? agent.mode.error : '')
  }

  private updateModelAriaLabel() {
    if (!this.modelBtn) return
    const item = this.modelChoices.find(entry => entry.value === this.modelSelected)
    const modelText = item && this.modelBtn.dataset.placeholder !== '1' ? item.label : this.modelName.textContent ?? ''
    const effort = this.modelEffort.hidden ? '' : this.modelEffort.textContent ?? ''
    const issue = this.modelIssueText()
    const parts = [t('ui.ai.assistant.model'), modelText, effort, issue].filter(part => part !== '')
    const label = parts.join(' · ')
    this.modelBtn.setAttribute('aria-label', label)
    this.modelBtn.title = label
    this.modelBtn.dataset.tip = label
  }

  private mountAttachments() {
    if (this.attachmentsView) return
    const slot = this.root.querySelector<HTMLElement>('[data-assistant-slot="attachment"]')
    if (!slot) return
    this.attachmentsView = mountAssistantAttachments(this.composer, slot, {
      state: () => this.controls?.attachments() ?? EMPTY_ASSISTANT_ATTACHMENTS_VIEW,
      importFiles: files => this.importAttachmentFiles(files),
      remove: id => this.removeAttachment(id),
      confirm: () => {
        this.controls?.confirmAttachmentSend()
        this.focusComposerEditable()
      },
      cancel: () => this.controls?.cancelAttachmentSend(),
    })
  }

  private refreshAttachments() {
    this.mountAttachments()
    this.attachmentsView?.refresh(this.state !== 'input' || !this.controls)
    this.attachmentItems = this.controls?.attachments().items ?? []
    this.refreshQuestionHighlight()
  }

  private canEditQuotes(): boolean {
    return (this.state === 'input' || this.state === 'generating') && Boolean(this.controls)
  }

  /** 待发引用 chip 与材料 chip 同一套视觉/删除交互；内容没变时不重建 DOM。 */
  private refreshQuotes(): void {
    const quotes = this.controls?.quotes() ?? []
    const { reply, quotes: regular } = splitAssistantQuotes(quotes)
    this.replyRow.hidden = reply === null
    const replyKey = reply ? reply.id + '\u0000' + reply.text + '\u0000' + (reply.comment ?? '') : ''
    if (replyKey !== this.replyKey) {
      this.replyKey = replyKey
      this.replyRow.replaceChildren()
      if (reply) {
        const banner = el('div', '', 'batch-reply-banner')
        banner.dataset.quoteId = reply.id
        const ico = el('span', '', 'batch-reply-ico')
        ico.setAttribute('aria-hidden', 'true')
        renderIcon(ico, 'lucide:reply', 'reply', 'sm')
        const label = el('span', t('ui.ai.quotes.replyingTo'), 'batch-reply-label')
        const preview = assistantQuotePreview(reply.text, 48)
        const summary = el('span', preview, 'batch-reply-preview ui-ellipsis')
        summary.title = reply.text
        const close = iconButton('x', t('ui.ai.quotes.reply.cancel'), () => {
          if (!this.canEditQuotes()) return
          this.controls?.removeQuote(reply.id)
        }, 'batch-icon-btn batch-reply-remove')
        banner.append(ico, label, summary, close)
        this.replyRow.append(banner)
      }
    }
    this.quoteRow.hidden = regular.length === 0
    const key = regular.map(quote =>
      quote.id + '\u0000' + quote.text + '\u0000' + (quote.comment ?? '') + '\u0000' + (quote.kind ?? ''),
    ).join('\u0001')
    if (key !== this.quoteKey) {
      this.quoteKey = key
      this.quoteRow.dataset.count = String(regular.length)
      this.quoteRow.setAttribute('aria-label', regular.length
        ? t('ui.ai.quotes.labelWithCount', { n: regular.length })
        : t('ui.ai.quotes.label'))
      this.quoteRow.replaceChildren()
      for (const quote of regular) {
        const wrap = el('span', '', 'batch-chip batch-chip-quote')
        wrap.dataset.quoteId = quote.id
        if (quote.comment) wrap.dataset.hasComment = '1'
        const ico = el('span', '', 'batch-chip-ico')
        ico.setAttribute('aria-hidden', 'true')
        renderIcon(ico, 'lucide:quote', 'quote', 'sm')
        const preview = assistantQuotePreview(quote.text)
        const name = el('button', preview, 'batch-chip-name batch-chip-quote-name ui-ellipsis')
        name.type = 'button'
        const locateLabel = t('ui.ai.quotes.locate', { text: preview })
        name.setAttribute('aria-label', locateLabel)
        name.dataset.tip = t('ui.ai.quotes.locateTip')
        name.title = quote.comment ? `${quote.text}\n\n${quote.comment}` : quote.text
        name.onclick = () => this.locateQuoteSource(quote.text)
        wrap.append(ico, name)
        if (quote.comment) {
          const comment = el('span', assistantQuotePreview(quote.comment, 18), 'batch-chip-comment ui-ellipsis')
          comment.title = quote.comment
          wrap.append(comment)
        }
        const edit = iconButton('pencil', quote.comment
          ? t('ui.ai.quotes.comment.edit')
          : t('ui.ai.quotes.comment.add'), () => {
          if (!this.canEditQuotes()) return
          if (this.quoteEditor?.isOpen() && this.quoteEditor.editingId() === quote.id) {
            this.quoteEditor.close()
            return
          }
          this.openQuoteEditor(quote.id, 'edit')
        }, 'batch-icon-btn batch-chip-edit batch-quote-edit')
        edit.dataset.quoteEdit = quote.id
        const close = iconButton('x', t('ui.ai.quotes.remove', { text: preview }), () => {
          if (!this.canEditQuotes()) return
          if (this.quoteEditor?.editingId() === quote.id) this.quoteEditor?.close()
          this.controls?.removeQuote(quote.id)
        }, 'batch-icon-btn batch-chip-remove batch-quote-remove')
        wrap.append(edit, close)
        this.quoteRow.append(wrap)
      }
    }
    if (this.quoteEditor?.isOpen()) {
      const editing = this.quoteEditor.editingId()
      if (!editing || !quotes.some(quote => quote.id === editing)) this.quoteEditor.close()
      else this.quoteEditor.refresh()
    }
  }

  private openQuoteEditor(quoteId: string, kind: AssistantQuoteEditorSessionKind): boolean {
    if (!this.canEditQuotes() || !this.quoteEditor) return false
    const quote = (this.controls?.quotes() ?? []).find(item => item.id === quoteId)
    if (!quote) return false
    this.quoteEditor.open(quote, kind)
    return true
  }

  private addQuoteAndEdit(text: string): boolean {
    const result = this.controls?.addQuote(text)
    if (!result?.ok) return false
    if (this.openQuoteEditor(result.id, result.created ? 'create' : 'edit')) return true
    this.focusQuestionIfEditable()
    return true
  }

  private saveQuoteComment(quote: AssistantQuote, comment: string): boolean {
    if (!this.canEditQuotes()) return false
    return this.controls?.updateQuoteComment(quote.id, comment) === true
  }

  private cancelQuoteEdit(quote: AssistantQuote, kind: AssistantQuoteEditorSessionKind): void {
    if (kind === 'create' && this.canEditQuotes()) this.controls?.removeQuote(quote.id)
    this.focusQuestionIfEditable()
  }

  private finishQuoteEdit(action: 'save' | 'send'): void {
    this.focusQuestionIfEditable()
    if (action === 'send') this.submitQuestion()
  }

  private focusQuestionIfEditable(): void {
    if (!this.root.hidden && (this.state === 'input' || this.state === 'generating')) {
      this.question.focus({ preventScroll: true })
    }
  }

  private positionQuoteEditor(): void {
    const editor = this.quoteEditor
    if (!editor || !editor.isOpen() || this.root.hidden) return
    const root = editor.root
    const rootRect = this.root.getBoundingClientRect()
    if (rootRect.width <= 0 || rootRect.height <= 0) return
    const composerRect = this.composer.getBoundingClientRect()
    const styles = getComputedStyle(this.root)
    const gap = Number.parseFloat(styles.getPropertyValue('--ui-gap-2')) || 8
    const margin = Number.parseFloat(styles.getPropertyValue('--ui-gap-2')) || 8
    const width = root.offsetWidth
    const height = root.offsetHeight
    const editing = editor.editingId()
    let anchor: HTMLElement | null = null
    if (editing) {
      for (const child of Array.from(this.quoteRow.children)) {
        if (child instanceof HTMLElement && child.dataset.quoteId === editing) {
          anchor = child
          break
        }
      }
    }
    const anchorRect = anchor?.getBoundingClientRect()
    const rawLeft = anchorRect ? anchorRect.left - rootRect.left : composerRect.left - rootRect.left
    const maxLeft = Math.max(margin, rootRect.width - margin - width)
    const left = Math.max(margin, Math.min(maxLeft, rawLeft))
    const maxTop = Math.max(margin, rootRect.height - margin - height)
    const top = Math.max(margin, Math.min(maxTop, composerRect.top - rootRect.top - gap - height))
    root.style.left = CSS.px(Math.round(left)).toString()
    root.style.top = CSS.px(Math.round(top)).toString()
  }

  private queueStateText(view: AssistantQueueState): string {
    if (view.confirming !== undefined) return t('ui.ai.queue.paused.confirm')
    if (view.status === 'armed') return t('ui.ai.queue.auto')
    switch (view.pause) {
      case 'stopped': return t('ui.ai.queue.paused.stopped')
      case 'failed': return t('ui.ai.queue.paused.failed')
      case 'cancelled': return t('ui.ai.queue.paused.cancelled')
      case 'review': return t('ui.ai.queue.paused.review')
      default: return t('ui.ai.queue.paused.restored')
    }
  }

  /** 队列快照来自当前 runtime；docked/tab 两视图各自读同一份内存队列。 */
  private refreshQueue(): void {
    const controls = this.controls
    if (!controls) {
      if (this.queueKey !== '' || !this.queueBox.hidden) {
        this.queueKey = ''
        this.queueBox.hidden = true
        this.queueBox.replaceChildren()
      }
      return
    }
    const view = controls.queue()
    const sessionId = controls.sessions().activeId ?? null
    if (this.queueSessionId !== sessionId) {
      this.queueSessionId = sessionId
      this.queueEditingId = null
      this.queueEditingValue = ''
      this.queueShowAll = false
    }
    if (this.queueEditingId !== null && !view.items.some(item => item.id === this.queueEditingId)) {
      this.queueEditingId = null
      this.queueEditingValue = ''
    }
    if (view.items.length <= QUEUE_VISIBLE_ROWS) this.queueShowAll = false
    const attachmentCount = controls.attachments().items.length
    const key = JSON.stringify([
      this.queueEditingId ?? '',
      this.queueShowAll,
      view.status,
      view.pause ?? '',
      view.confirming ?? '',
      view.items.map(item => [item.id, item.text, item.quotes?.length ?? 0]),
      attachmentCount,
      this.state,
    ])
    if (key === this.queueKey) return
    this.queueKey = key
    const hadFocus = this.queueBox.contains(document.activeElement)
    this.renderQueue(view, attachmentCount)
    if (this.queueEditingId !== null && hadFocus) {
      const input = this.queueBox.querySelector<HTMLInputElement>('.batch-queue-edit')
      if (input) {
        input.focus({ preventScroll: true })
        input.setSelectionRange(input.value.length, input.value.length)
      }
    }
  }

  private renderQueue(view: AssistantQueueState, attachmentCount: number): void {
    const box = this.queueBox
    box.replaceChildren()
    if (view.items.length === 0) {
      box.hidden = true
      box.removeAttribute('aria-label')
      return
    }
    box.hidden = false
    box.dataset.status = view.status
    if (view.pause !== undefined) box.dataset.pause = view.pause
    else delete box.dataset.pause
    box.setAttribute('aria-label', t('ui.ai.queue.label', { n: view.items.length }))
    const head = el('div', '', 'batch-queue-head')
    head.append(el('span', t('ui.ai.queue.title', { n: view.items.length }), 'batch-queue-title'))
    head.append(el('span', this.queueStateText(view), 'batch-queue-state ui-ellipsis'))
    if (view.status === 'paused' && view.confirming === undefined) {
      const resume = iconButton('play', t('ui.ai.queue.resume'), () => {
        this.controls?.resumeQueue()
        this.refreshQueue()
        if (this.state === 'input' || this.state === 'generating') this.focusView()
      }, 'batch-icon-btn batch-queue-resume')
      resume.dataset.tip = t('ui.ai.queue.resumeTip')
      head.append(resume)
    }
    box.append(head)
    const list = el('div', '', 'batch-queue-list')
    list.setAttribute('role', 'list')
    const visible = this.queueShowAll ? view.items : view.items.slice(0, QUEUE_VISIBLE_ROWS)
    visible.forEach((item, index) => list.append(this.renderQueueItem(item, index, view, attachmentCount)))
    box.append(list)
    if (view.items.length > QUEUE_VISIBLE_ROWS) {
      const more = el('button', t(this.queueShowAll ? 'ui.ai.queue.collapse' : 'ui.ai.queue.showAll', {
        n: view.items.length,
      }), 'batch-queue-more')
      more.type = 'button'
      more.onclick = () => {
        this.queueShowAll = !this.queueShowAll
        this.refreshQueue()
      }
      box.append(more)
    }
  }

  private renderQueueItem(
    item: AssistantQueueItem,
    index: number,
    view: AssistantQueueState,
    attachmentCount: number,
  ): HTMLElement {
    const row = el('div', '', 'batch-queue-item')
    row.dataset.itemId = item.id
    row.setAttribute('role', 'listitem')
    const confirming = view.confirming === item.id
    if (confirming) row.dataset.confirming = '1'
    const preview = assistantQuotePreview(item.text, 48)
    row.setAttribute('aria-label', t('ui.ai.queue.item', { n: index + 1, text: preview }))
    if (this.queueEditingId === item.id) {
      const editor = el('div', '', 'batch-queue-editor')
      const input = el('input', '', 'batch-queue-edit')
      input.type = 'text'
      input.value = this.queueEditingValue
      input.setAttribute('aria-label', t('ui.ai.queue.editInput', { text: preview }))
      input.spellcheck = false
      input.autocomplete = 'off'
      const save = (): void => {
        const value = input.value.trim()
        if (!value || !this.controls) return
        if (!this.controls.updateQueueItem(item.id, value)) return
        this.queueEditingId = null
        this.queueEditingValue = ''
        this.refreshQueue()
        this.focusView()
      }
      const cancel = (): void => {
        this.queueEditingId = null
        this.queueEditingValue = ''
        this.refreshQueue()
        this.focusView()
      }
      const saveBtn = iconButton('check', t('ui.ai.queue.save'), () => save(), 'batch-icon-btn batch-queue-action')
      saveBtn.disabled = this.queueEditingValue.trim() === ''
      const cancelBtn = iconButton('x', t('ui.ai.queue.cancel'), () => cancel(), 'batch-icon-btn batch-queue-action')
      input.addEventListener('input', () => {
        this.queueEditingValue = input.value
        saveBtn.disabled = input.value.trim() === ''
      })
      input.addEventListener('keydown', e => {
        e.stopPropagation()
        if (e.isComposing || e.keyCode === 229) return
        if (e.key === 'Enter') {
          e.preventDefault()
          save()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          cancel()
        }
      })
      editor.append(input, saveBtn, cancelBtn)
      row.append(editor)
      return row
    }
    const content = el('div', '', 'batch-queue-item-head')
    content.append(el('span', String(index + 1), 'batch-queue-index'))
    const body = el('div', '', 'batch-queue-body')
    // 纯文本安全渲染：队列文本只经 textContent 写入，不解析 Markdown/HTML
    body.append(el('div', item.text, 'batch-queue-text'))
    const meta = el('div', '', 'batch-queue-meta')
    const quoteCount = item.quotes?.length ?? 0
    if (quoteCount > 0) {
      const ico = el('span', '', 'batch-queue-meta-ico')
      ico.setAttribute('aria-hidden', 'true')
      renderIcon(ico, 'lucide:quote', 'quote', 'sm')
      meta.append(ico, el('span', t('ui.ai.queue.quotes', { n: quoteCount }), 'batch-queue-meta-text'))
    }
    if (attachmentCount > 0) {
      const ico = el('span', '', 'batch-queue-meta-ico')
      ico.setAttribute('aria-hidden', 'true')
      renderIcon(ico, 'lucide:paperclip', 'paperclip', 'sm')
      meta.append(ico, el('span', t('ui.ai.queue.attachments', { n: attachmentCount }), 'batch-queue-meta-text'))
    }
    if (confirming) {
      const ico = el('span', '', 'batch-queue-meta-ico')
      ico.setAttribute('aria-hidden', 'true')
      renderIcon(ico, 'lucide:clock', 'clock', 'sm')
      meta.append(ico, el('span', t('ui.ai.queue.confirming'), 'batch-queue-meta-text'))
    }
    if (meta.childNodes.length) body.append(meta)
    const actions = el('div', '', 'batch-queue-actions')
    const editBtn = iconButton('pencil', t('ui.ai.queue.edit', { text: preview }), () => {
      this.queueEditingId = item.id
      this.queueEditingValue = item.text
      this.refreshQueue()
      const input = this.queueBox.querySelector<HTMLInputElement>('.batch-queue-edit')
      if (input) {
        input.focus({ preventScroll: true })
        input.setSelectionRange(input.value.length, input.value.length)
      }
    }, 'batch-icon-btn batch-queue-action')
    editBtn.disabled = confirming
    const nowLabel = this.state === 'generating'
      ? t('ui.ai.queue.steerNow', { text: preview })
      : t('ui.ai.queue.sendNow', { text: preview })
    const nowBtn = iconButton('corner-up-right', nowLabel, () => {
      if (!this.controls) return
      const started = this.controls.queueItemNow(item.id)
      this.refreshQueue()
      if (started && (this.state === 'input' || this.state === 'generating')) this.focusView()
    }, 'batch-icon-btn batch-queue-action batch-queue-now')
    nowBtn.dataset.tip = t(this.state === 'generating' ? 'ui.ai.queue.steerNowTip' : 'ui.ai.queue.sendNowTip')
    nowBtn.disabled = confirming
    const removeBtn = iconButton('x', t('ui.ai.queue.remove', { text: preview }), () => {
      this.controls?.removeQueueItem(item.id)
      this.refreshQueue()
    }, 'batch-icon-btn batch-queue-action batch-queue-remove')
    actions.append(editBtn, nowBtn, removeBtn)
    content.append(body, actions)
    row.append(content)
    return row
  }

  private refreshQuestionHighlight(): void {
    if (this.isAnsweringQuestion()) {
      const fragment = document.createDocumentFragment()
      fragment.append(document.createTextNode(this.question.value))
      if (this.question.value.endsWith('\n')) fragment.append(document.createTextNode('\u200b'))
      this.questionMirror.replaceChildren(fragment)
      this.syncQuestionMirror()
      return
    }
    const segments = splitAssistantInlineSegments(this.question.value, this.inlineContext())
    this.presentTokens = assistantInlineTokenPresence(segments)
    const fragment = document.createDocumentFragment()
    for (const segment of segments) {
      if (segment.type === 'text') {
        fragment.append(document.createTextNode(segment.text))
        continue
      }
      const token = document.createElement('span')
      token.className = 'batch-inline-token'
      if (segment.type === 'skill') {
        token.dataset.tokenKind = 'skill'
        if (segment.id) token.dataset.skillId = segment.id
      } else {
        token.dataset.tokenKind = segment.type === 'mention'
          ? 'mention'
          : segment.attachmentKind === 'image' ? 'image' : 'file'
        if (segment.type === 'mention') {
          token.dataset.mentionKind = segment.mentionKind
          if (segment.id) {
            token.dataset.mentionId = segment.id
            token.classList.add('batch-inline-token-link')
          }
        }
      }
      token.textContent = segment.text
      fragment.append(token)
    }
    if (this.question.value.endsWith('\n')) fragment.append(document.createTextNode('\u200b'))
    this.questionMirror.replaceChildren(fragment)
    this.syncQuestionMirror()
  }

  private inlineContext(): AssistantInlineContext {
    return {
      mentions: this.materialChips.map(chip => ({ id: chip.id, kind: chip.kind, name: chip.name })),
      attachments: this.attachmentItems.map(item => ({
        id: item.id, kind: item.kind, name: item.name, placeholder: item.placeholder,
      })),
      skills: this.controls?.skills?.() ?? [],
    }
  }

  private syncQuestionMirror(): void {
    const width = this.question.clientWidth
    if (width > 0) this.questionMirror.style.width = CSS.px(width).toString()
    this.questionMirror.scrollTop = this.question.scrollTop
    this.questionMirror.scrollLeft = this.question.scrollLeft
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
    })
  }

  private refreshPermission() {
    const disabled = !this.controls || this.state === 'submitting'
    this.mountPermission()
    this.permissionView?.refresh(disabled)
  }

  private positionModelMenu() {
    this.modelPickerView?.positionNear(this.modelBtn, {
      maxWidth: 460,
      maxHeight: 420,
      prefer: 'above',
      align: 'end',
      gap: 8,
    })
  }

  private modelMenuAllowed(): boolean {
    return this.state === 'input' || this.state === 'generating'
  }

  private openModelMenu(initial: 'selected' | 'last') {
    if (this.modelMenuOpen || this.modelChoices.length === 0 || !this.modelMenuAllowed()) return
    if (this.quotaPopover?.isOpen()) this.quotaPopover.close(false)
    this.permissionView?.close()
    this.modelMenuOpen = true
    this.modelPicker.dataset.open = '1'
    this.modelBtn.setAttribute('aria-expanded', 'true')
    this.modelPickerView?.open(initial)
    this.refreshPermission()
    this.positionModelMenu()
    document.addEventListener('pointerdown', this.onModelOutside, true)
    document.addEventListener('mousedown', this.onModelOutside, true)
    document.addEventListener('focusin', this.onModelFocusIn, true)
  }

  private closeModelMenu(returnFocus = false) {
    if (!this.modelMenuOpen) return
    this.permissionView?.close()
    this.modelMenuOpen = false
    this.modelPickerView?.close()
    delete this.modelPicker.dataset.open
    this.modelBtn.setAttribute('aria-expanded', 'false')
    this.refreshPermission()
    document.removeEventListener('pointerdown', this.onModelOutside, true)
    document.removeEventListener('mousedown', this.onModelOutside, true)
    document.removeEventListener('focusin', this.onModelFocusIn, true)
    if (returnFocus && !this.modelBtn.disabled && !this.modelPicker.hidden && !this.root.hidden) {
      this.modelBtn.focus({ preventScroll: true })
    }
  }

  private chooseModel(value: string) {
    if (!this.controls || this.state !== 'input' || this.isLocked()) return
    if (!value) return
    this.controls.select(value)
    this.refreshModels()
    this.refreshRecipient()
    this.refreshControls()
  }

  private chooseReasoning(value: string) {
    if (!this.controls || this.state !== 'input' || this.isLocked()) return
    this.controls.selectReasoning(value)
    this.refreshReasoning()
    this.refreshControls()
  }

  private chooseMode(value: string) {
    if (!this.controls || this.state !== 'input' || this.isLocked()) return
    this.controls.selectAgentMode(value)
    this.refreshModels()
    this.refreshRecipient()
    this.refreshControls()
  }

  private toggleFavorite(value: string) {
    if (!this.controls || !value) return
    this.controls.toggleFavorite(value)
    this.refreshModels()
  }

  private isLocked() {
    return this.state !== 'input' && this.state !== 'result'
  }

  private canConfigure() {
    return Boolean(this.controls?.configure || this.currentConfigure)
  }

  private openConfigure() {
    if (this.isLocked()) return
    if (this.controls) this.controls.configure(this.root.dataset.view === 'tab' ? 'tab' : 'dock')
    else this.currentConfigure?.()
  }

  private autoGrow() {
    this.question.style.height = 'auto'
    const max = Math.min(180, Math.max(72, Math.floor(window.innerHeight * 0.32)))
    const next = Math.min(this.question.scrollHeight, max)
    this.question.style.height = CSS.px(next).toString()
    this.syncQuestionMirror()
  }

  private rememberReadingPosition(): void {
    const id = this.renderedSessionId
    if (!id || !this.body.clientHeight || (this.state !== 'input' && this.state !== 'generating')) return
    if (!this.awayFromEnd()) {
      this.readingPositions.delete(id)
      return
    }
    const top = this.body.getBoundingClientRect().top
    const rows = this.body.querySelectorAll<HTMLElement>('.batch-msg[data-turn-index]')
    const index = Array.from(rows).findIndex(row => row.getBoundingClientRect().bottom > top)
    const row = rows[index]
    if (row) this.readingPositions.set(id, { index, offset: row.getBoundingClientRect().top - top })
  }

  private restoreReadingPosition(): void {
    const position = this.renderedSessionId && this.readingPositions.get(this.renderedSessionId)
    const row = position && this.body.querySelectorAll<HTMLElement>('.batch-msg[data-turn-index]')[position.index]
    if (position && row) {
      this.body.scrollTop += row.getBoundingClientRect().top - this.body.getBoundingClientRect().top - position.offset
      this.syncScrollEndButton()
    } else this.scrollBottom()
  }

  private awayFromEnd(): boolean {
    return this.body.scrollHeight - this.body.scrollTop - this.body.clientHeight > 48
  }

  private scrollBottom() {
    this.body.scrollTop = this.body.scrollHeight
    this.syncScrollEndButton()
  }

  private scrollToEnd(): void {
    const top = Math.max(0, this.body.scrollHeight - this.body.clientHeight)
    const reduced = this.prefersReducedMotion()
    this.body.scrollTo({ top, behavior: reduced ? 'auto' : 'smooth' })
    if (reduced) this.syncScrollEndButton()
  }

  private syncScrollEndButton(): void {
    const show = !this.root.hidden && this.state !== 'empty' && this.awayFromEnd()
    if (this.scrollEndShown === show) return
    this.scrollEndShown = show
    this.scrollEnd.hidden = !show
    this.scheduleMinimapLayoutRefresh()
  }

  private workOpenKey(index: number): string {
    return `${this.controls?.sessions().activeId ?? ''}#${index}`
  }

  private isWorkOpenAt(index: number, fallback: boolean): boolean {
    const value = this.workOpen.get(this.workOpenKey(index))
    return value === undefined ? fallback : value
  }

  private setWorkOpenAt(index: number, open: boolean): void {
    this.workOpen.set(this.workOpenKey(index), open)
  }

  private tickWorkTimer(): void {
    if (this.state !== 'generating') {
      this.stopWorkTimer()
      return
    }
    const snapshot = this.streamSnapshot
    if (!snapshot?.active || !this.streamWorkView) return
    this.streamWorkView.update(snapshot, {
      now: Date.now(),
      open: this.isWorkOpenAt(this.history.length, true),
    })
  }

  private stopWorkTimer(): void {
    if (this.workTimer === null) return
    window.clearInterval(this.workTimer)
    this.workTimer = null
  }

  private startWorkTimer(): void {
    this.stopWorkTimer()
    this.tickWorkTimer()
    this.workTimer = window.setInterval(() => {
      this.tickWorkTimer()
    }, 1000)
  }

  private removeStreamRoot(): void {
    this.streamRoot?.remove()
    this.streamRoot = null
    this.streamWorkHost = null
    this.streamWorkView = null
    this.streamQuestionAnswersHost?.remove()
    this.streamQuestionAnswersHost = null
    this.streamQuestionAnswersKey = ''
    this.streamMarkdown = null
    this.streamTextRendered = ''
  }

  private resetStreamState(): void {
    this.streamSnapshot = null
    this.subagentLiveDirty = false
    this.syncQuestionPanel(undefined)
    this.removeStreamRoot()
    this.stopWorkTimer()
    if (this.controls) this.refreshSubagentPanel()
  }

  private hasStreamData(snapshot: AssistantWorkSnapshot): boolean {
    return snapshot.reasoning.trim() !== '' || snapshot.tools.length > 0
      || (snapshot.subagents?.length ?? 0) > 0
      || snapshot.text !== '' || Boolean(snapshot.approvalTool)
      || snapshot.notice === 'reconnecting'
      || (snapshot.questionCards?.length ?? 0) > 0
  }

  private ensureStreamRoot(): HTMLElement {
    if (this.streamRoot && this.streamRoot.isConnected) return this.streamRoot
    const root = el('div', '', 'batch-msg batch-msg-answer batch-msg-streaming')
    root.dataset.role = 'assistant'
    const workHost = el('div', '', 'batch-stream-work')
    const answer = el('div', '', 'batch-answer-text batch-markdown')
    answer.dataset.streaming = '1'
    root.append(workHost, answer)
    let list = this.body.querySelector<HTMLElement>('.batch-messages')
    if (!list) {
      list = el('div', '', 'batch-messages')
      this.body.append(list)
    }
    list.append(root)
    this.streamRoot = root
    this.streamWorkHost = workHost
    this.streamWorkView = null
    this.streamMarkdown = createMarkdownStreamRenderer(answer)
    this.streamTextRendered = ''
    return root
  }

  private scheduleStreamPaint(): void {
    if (this.streamPaintQueued) return
    this.streamPaintQueued = true
    const run = () => {
      this.streamPaintQueued = false
      this.paintStreamNow()
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run)
    else window.setTimeout(run, 16)
  }

  /** 运行中增量快照：rAF 合并后更新同一个流式气泡与内联工作块，不整块重建。 */
  stream(snapshot: AssistantWorkSnapshot | null): void {
    const previous = this.streamSnapshot
    const liveChanged = (previous?.active ?? false) !== (snapshot?.active ?? false)
      || previous?.startedAt !== snapshot?.startedAt
      || previous?.tools !== snapshot?.tools
      || previous?.subagents !== snapshot?.subagents
    this.streamSnapshot = snapshot
    this.syncQuestionPanel(snapshot?.questionCards)
    if (snapshot && this.state === 'generating') this.paintLiveQuestionAnswers(snapshot.questionCards ?? [])
    if (liveChanged) {
      if (!snapshot) {
        this.subagentLiveDirty = false
        this.refreshSubagentPanel()
      } else {
        this.subagentLiveDirty = true
      }
    }
    if (!snapshot) {
      this.removeStreamRoot()
      this.stopWorkTimer()
      this.syncScrollEndButton()
      return
    }
    if (snapshot.active) {
      if (this.workTimer === null && !this.root.hidden) this.startWorkTimer()
    } else {
      this.stopWorkTimer()
    }
    if (!snapshot.active && !this.hasStreamData(snapshot)) {
      this.removeStreamRoot()
      if (this.subagentLiveDirty) {
        this.subagentLiveDirty = false
        this.refreshSubagentPanel()
      }
      this.syncScrollEndButton()
      return
    }
    this.scheduleStreamPaint()
  }

  private paintStreamNow(): void {
    const snapshot = this.streamSnapshot
    if (!snapshot || this.state !== 'generating' || (!snapshot.active && !this.hasStreamData(snapshot))) {
      this.removeStreamRoot()
      if (this.subagentLiveDirty) {
        this.subagentLiveDirty = false
        this.refreshSubagentPanel()
      }
      return
    }
    const now = Date.now()
    const nearBottom = !this.awayFromEnd()
    this.ensureStreamRoot()
    const workHost = this.streamWorkHost!
    const open = this.isWorkOpenAt(this.history.length, snapshot.active)
    if (!this.streamWorkView) {
      const view = createAssistantWorkView(snapshot, {
        now,
        open,
        onToggle: next => this.setWorkOpenAt(this.history.length, next),
        onOpenSubagent: item => this.openSubagentWorkItem(item),
      })
      workHost.append(view.element)
      this.streamWorkView = view
    }
    this.streamWorkView.update(snapshot, { now, open })
    this.paintLiveQuestionAnswers(snapshot.questionCards ?? [])
    const pendingQuestion = (snapshot.questionCards ?? []).some(card => card.status === 'pending')
    if (snapshot.text !== this.streamTextRendered) {
      this.streamMarkdown?.update(snapshot.text)
      this.streamTextRendered = snapshot.text
    }
    if (pendingQuestion) this.setStatus(t('ui.ai.question.waiting'))
    else if (snapshot.notice === 'reconnecting') this.setStatus(t('ui.ai.work.reconnecting'))
    else this.setStatus('')
    if (nearBottom && this.state === 'generating') this.scrollBottom()
    else this.syncScrollEndButton()
    if (this.subagentLiveDirty) {
      this.subagentLiveDirty = false
      this.refreshSubagentPanel(now)
    }
  }

  private setSendButton(mode: 'send' | 'steer' | 'answer') {
    const modeChanged = this.sendMode !== mode
    this.sendMode = mode
    this.sendBtn.dataset.mode = mode
    if (mode === 'steer') {
      this.sendBtn.setAttribute('aria-label', t('ui.ai.batch.steer'))
      this.sendBtn.dataset.tip = t('ui.ai.batch.steerTip')
    } else if (mode === 'answer') {
      const card = this.activePendingQuestionCard()
      const state = card ? this.ensureQuestionAnswerState(card) : null
      const last = !card || !state || state.questionIndex >= card.questions.length - 1
      const label = last ? t('ui.ai.question.submit') : t('ui.ai.question.next')
      this.sendBtn.setAttribute('aria-label', label)
      this.sendBtn.dataset.tip = label
    } else {
      const label = this.batchPreviewActive() ? t('ui.ai.batch.send') : t('ui.ai.assistant.send')
      this.sendBtn.setAttribute('aria-label', label)
      this.sendBtn.dataset.tip = label
    }
    if (modeChanged || this.sendBtn.childElementCount === 0) renderIcon(this.sendBtn, 'lucide:arrow-up', 'arrow-up', 'sm')
  }

  private canSendComposerDraft(): boolean {
    return this.modelCount > 0 && this.recipientText !== '' && this.question.value.trim() !== ''
  }

  /** 引导/入队后草稿立即清空并保持焦点与光标归位，用户可继续输入连续发送。 */
  private afterConsumeDraft(): void {
    if (this.root.hidden) return
    if (this.question.value !== '') {
      this.question.value = ''
      this.refreshQuestionHighlight()
    }
    this.lastSelection = { start: 0, end: 0 }
    this.selectionKnown = true
    this.question.focus({ preventScroll: true })
    this.question.setSelectionRange(0, 0)
    this.autoGrow()
    this.refreshRecipient()
    this.refreshControls()
  }

  private requestSteer(): void {
    if (this.isAnsweringQuestion()) return
    if (this.state !== 'generating' || !this.controls || !this.canSendComposerDraft()) return
    if (!this.controls.steerDraft()) return
    this.afterConsumeDraft()
  }

  private requestQueue(): void {
    if (this.isAnsweringQuestion()) return
    if (this.state !== 'generating' || !this.controls || !this.canSendComposerDraft()) return
    if (!this.controls.enqueueDraft()) return
    this.afterConsumeDraft()
  }

  /** 当前选中的是 CLI Agent：编辑请求走 MCP 工具执行，不再用本地批改预览口径。 */
  private usesToolAgent(): boolean {
    return this.modelChoices.some(choice => choice.value === this.modelSelected && choice.agent !== undefined)
  }

  private batchPreviewActive(): boolean {
    return assistantIntent(this.question.value) === 'batch' && !this.usesToolAgent()
  }

  private refreshModels() {
    const controls = this.controls
    const models = controls ? controls.models() : []
    const selected = controls ? controls.selected() : ''
    const matched = models.some(item => item.value === selected)
    this.modelCount = models.length
    this.modelChoices = models.map(item => ({ ...item }))
    this.modelSelected = selected
    this.modelGroups = assistantModelGroups(this.modelChoices)
    this.agentsByModel.clear()
    for (const { modelName, agent } of models) {
      if (!modelName) continue
      const ambiguous = this.agentsByModel.has(modelName) && this.agentsByModel.get(modelName) !== agent
      this.agentsByModel.set(modelName, ambiguous ? undefined : agent)
    }
    if (this.modelMenuOpen && (models.length === 0 || (this.state !== 'input' && this.state !== 'generating'))) this.closeModelMenu()
    this.modelPicker.hidden = models.length === 0
    this.modelConfigBtn.hidden = models.length !== 0
    this.modelBtn.dataset.placeholder = matched ? '0' : '1'
    const item = models.find(entry => entry.value === selected)
    if (matched && item) {
      const parts = splitModelLabel(item.label)
      this.modelName.textContent = item.modelName ?? parts.model
      const entry = this.modelChoices.find(choice => choice.value === selected)
      const groupIndex = this.modelGroups.findIndex(group => group.items.some(row => row.value === selected))
      const group = groupIndex >= 0 ? this.modelGroups[groupIndex] : undefined
      const agent = entry?.agent ?? group?.agent
      this.modelBadge.replaceChildren()
      if (agent !== undefined) {
        this.modelBadge.dataset.agent = agent
        delete this.modelBadge.dataset.tone
        delete this.modelBadge.dataset.placeholder
        renderAgentMark(this.modelBadge, agent)
      } else if (group) {
        delete this.modelBadge.dataset.agent
        this.modelBadge.dataset.tone = String(assistantProviderTone(groupIndex))
        delete this.modelBadge.dataset.placeholder
        this.modelBadge.textContent = assistantProviderInitials(group.name)
      } else {
        delete this.modelBadge.dataset.agent
        delete this.modelBadge.dataset.tone
        this.modelBadge.dataset.placeholder = '1'
        renderIcon(this.modelBadge, 'lucide:sparkles', 'sparkles', 'sm')
      }
    } else {
      const placeholder = selected ? t('ui.ai.assistant.modelUnavailable') : t('ui.ai.assistant.modelPlaceholder')
      this.modelName.textContent = placeholder
      delete this.modelBadge.dataset.agent
      delete this.modelBadge.dataset.tone
      this.modelBadge.dataset.placeholder = '1'
      this.modelBadge.replaceChildren()
      renderIcon(this.modelBadge, 'lucide:sparkles', 'sparkles', 'sm')
    }
    const issue = this.modelIssueText()
    this.modelBtn.dataset.invalid = issue !== '' ? '1' : '0'
    this.modelWarning.hidden = issue === ''
    this.modelWarning.textContent = issue
    this.modelWarning.title = issue
    this.updateModelAriaLabel()
    if (this.modelMenuOpen) this.modelPickerView?.refresh()
    this.syncQuotaContext()
  }

  private quotaCurrentConfigId(): string | null {
    const controls = this.controls
    if (!controls) return null
    const parsed = parseAssistantModelValue(controls.selected())
    return parsed?.configId ?? null
  }

  private syncQuotaContext(): void {
    if (!this.quotaBtn) return
    this.quotaBtn.hidden = !this.controls
    this.quotaPopover?.syncSources()
  }

  private openQuotaPopover(): void {
    if (!this.quotaPopover) return
    this.closeModelMenu(false)
    this.quotaBtn.setAttribute('aria-expanded', 'true')
    this.quotaBtn.dataset.open = '1'
    this.quotaPopover.open()
  }

  private refreshRecipient() {
    if (this.isAnsweringQuestion()) return
    const text = this.currentRecipient ? this.currentRecipient(this.question.value) : ''
    this.recipientText = text
  }

  private refreshControls() {
    const locked = this.isLocked()
    this.sessionsToggleBtn.disabled = !this.controls
    this.newChatBtn.disabled = !this.controls
    const settingsBlocked = (locked && this.state !== 'empty') || !this.canConfigure()
    this.modelConfigBtn.disabled = settingsBlocked
    const editable = this.state === 'input'
    const composerEditable = editable || this.state === 'generating'
    this.refreshReasoning()
    this.refreshAttachments()
    this.refreshQuotes()
    this.refreshPermission()
    if (!editable && this.state !== 'generating' && this.modelMenuOpen) this.closeModelMenu()
    this.modelBtn.disabled = !editable && this.state !== 'generating'
    this.question.disabled = !composerEditable
    for (const control of this.materials.querySelectorAll<HTMLButtonElement>('button')) control.disabled = !editable
    for (const box of [this.replyRow, this.quoteRow]) {
      for (const control of box.querySelectorAll<HTMLButtonElement>('button')) control.disabled = !composerEditable
    }
    this.exitBtn.disabled = false
    this.quoteEditor?.refresh()
    this.refreshMessageActions()
    if (this.state === 'generating') {
      if (this.isAnsweringQuestion()) {
        this.setSendButton('answer')
        const card = this.activePendingQuestionCard()
        const state = card ? this.ensureQuestionAnswerState(card) : null
        const answered = card && state ? this.questionAnsweredAt(card, state, state.questionIndex) : false
        this.sendBtn.disabled = !answered || state?.submitting === true
        this.queueBtn.hidden = true
        this.queueBtn.disabled = true
        this.stopBtn.hidden = false
        this.stopBtn.disabled = !this.stopFn
        this.composerHint.hidden = true
        this.renderSessionsPanel()
        return
      }
      if (this.sendMode !== 'steer') this.setSendButton('steer')
      const canAct = this.canSendComposerDraft()
      this.sendBtn.disabled = !canAct
      this.queueBtn.hidden = false
      this.queueBtn.disabled = !canAct
      this.stopBtn.hidden = false
      this.stopBtn.disabled = !this.stopFn
      this.composerHint.hidden = false
      this.renderSessionsPanel()
      return
    }
    this.queueBtn.hidden = true
    this.queueBtn.disabled = true
    this.stopBtn.hidden = true
    this.stopBtn.disabled = true
    this.composerHint.hidden = true
    if (this.sendMode !== 'send') this.setSendButton('send')
    const label = this.batchPreviewActive() ? t('ui.ai.batch.send') : t('ui.ai.assistant.send')
    if (this.sendBtn.getAttribute('aria-label') !== label) {
      this.sendBtn.setAttribute('aria-label', label)
      this.sendBtn.dataset.tip = label
    }
    this.sendBtn.disabled = !this.canSubmitNow()
    this.renderSessionsPanel()
  }

  private quoteActionsLocked(): boolean {
    return this.state !== 'input' || this.isLocked()
  }

  private canSubmitNow(): boolean {
    return !this.quoteActionsLocked() && this.modelCount > 0 && this.recipientText !== '' &&
      Boolean(this.question.value.trim()) && Boolean(this.currentSubmit)
  }

  private submitQuestion() {
    const q = this.question.value.trim()
    if (this.state !== 'input' || !q || this.modelCount <= 0 || this.recipientText === '' || !this.currentSubmit || this.isLocked()) return
    this.currentSubmit(q)
    this.focusComposerEditable()
  }

  /** 发送/确认附件后把焦点还给可编辑 composer，便于继续输入连续发送。 */
  private focusComposerEditable(): void {
    const state: CardState = this.state
    if (this.root.hidden || (state !== 'input' && state !== 'generating')) return
    this.question.focus({ preventScroll: true })
    if (state === 'generating') this.question.setSelectionRange(0, 0)
  }

  private get history(): readonly AssistantTurn[] {
    return this.controls?.history() ?? []
  }

  private renderMessageAttachment(snapshot: AssistantSessionMessageAttachment): HTMLElement {
    const card = el('span', '', 'batch-msg-inline-attachment')
    card.dataset.kind = snapshot.kind === 'image' ? 'image' : 'file'
    card.dataset.attachmentId = snapshot.id
    card.dataset.placeholder = snapshot.placeholder
    card.dataset.attachmentKind = snapshot.kind
    const meta = assistantAttachmentMeta(snapshot.kind, snapshot.size)
    card.dataset.tip = snapshot.placeholder + ' · ' + snapshot.name + ' · ' + meta
    const info = el('span', '', 'batch-msg-attachment-info')
    if (snapshot.kind === 'image') {
      card.classList.add('batch-msg-inline-image')
      if (snapshot.dataUrl) {
        const thumb = document.createElement('img')
        thumb.className = 'batch-msg-attachment-thumb'
        thumb.src = snapshot.dataUrl
        thumb.alt = snapshot.name
        thumb.draggable = false
        card.append(thumb)
      } else {
        const icon = el('span', '', 'batch-msg-attachment-ico')
        icon.setAttribute('aria-hidden', 'true')
        renderIcon(icon, 'lucide:image', 'image', 'sm')
        card.append(icon)
      }
      info.append(
        el('span', snapshot.name, 'batch-msg-attachment-name ui-ellipsis'),
        el('span', meta, 'batch-msg-attachment-meta'),
      )
      card.append(info)
      return card
    }
    card.classList.add('batch-msg-inline-file')
    const iconName = assistantAttachmentIcon(snapshot.kind)
    const icon = el('span', '', 'batch-msg-attachment-ico')
    icon.setAttribute('aria-hidden', 'true')
    renderIcon(icon, `lucide:${iconName}`, iconName, 'sm')
    info.append(el('span', snapshot.name, 'batch-msg-attachment-name ui-ellipsis'))
    if (snapshot.preview) {
      info.append(el('span', snapshot.preview, 'batch-msg-attachment-preview ui-ellipsis'))
    }
    info.append(el('span', meta, 'batch-msg-attachment-meta'))
    card.append(icon, info)
    return card
  }

  private renderUserQuoteBlocks(quotes: readonly AssistantQuote[] | undefined): HTMLElement | null {
    const list = quotes ?? []
    if (!list.length) return null
    const wrap = el('div', '', 'batch-msg-quotes')
    wrap.setAttribute('aria-label', t('ui.ai.quotes.context'))
    for (const quote of list) {
      const reply = quote.kind === 'reply'
      const block = el('blockquote', '', reply ? 'batch-msg-quote batch-msg-quote-reply' : 'batch-msg-quote')
      block.dataset.quoteId = quote.id
      if (reply) block.dataset.kind = 'reply'
      const card = el('button', '', 'batch-msg-quote-card')
      card.type = 'button'
      const preview = assistantQuotePreview(quote.text, 48)
      card.setAttribute('aria-label', t('ui.ai.quotes.locate', { text: preview }))
      card.dataset.tip = t('ui.ai.quotes.locateTip')
      const ico = el('span', '', 'batch-msg-quote-ico')
      ico.setAttribute('aria-hidden', 'true')
      renderIcon(ico, `lucide:${reply ? 'reply' : 'quote'}`, reply ? 'reply' : 'quote', 'sm')
      const body = el('span', '', 'batch-msg-quote-body')
      if (reply) body.append(el('span', t('ui.ai.quotes.replyContext'), 'batch-msg-quote-kind'))
      const text = el(reply ? 'span' : 'mark', quote.text, 'batch-msg-quote-text')
      if (reply) text.title = quote.text
      body.append(text)
      card.append(ico, body)
      card.onclick = () => this.locateQuoteSource(quote.text)
      block.append(card)
      if (quote.comment) block.append(el('span', quote.comment, 'batch-msg-quote-comment'))
      wrap.append(block)
    }
    return wrap
  }

  /** 归一空白与小写后找引用原文；返回首尾文本节点与偏移。 */
  private findQuoteSourceRange(text: string): Range | null {
    const needle = normalizeAssistantQuoteText(text).replace(/\s+/g, ' ').trim().toLowerCase()
    if (needle === '') return null
    const containers = Array.from(this.body.querySelectorAll<HTMLElement>('.batch-msg-answer .batch-answer-text'))
    for (let ci = containers.length - 1; ci >= 0; ci -= 1) {
      const container = containers[ci]!
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
      const map: { node: Text; offset: number }[] = []
      let flat = ''
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const data = node.textContent ?? ''
        for (let i = 0; i < data.length; i += 1) {
          const ch = data[i]!
          if (/\s/.test(ch)) {
            if (flat === '' || flat.endsWith(' ')) continue
            flat += ' '
            map.push({ node: node as Text, offset: i })
          } else {
            flat += ch.toLowerCase()
            map.push({ node: node as Text, offset: i })
          }
        }
      }
      const normalized = flat.trimEnd()
      const startIndex = normalized.indexOf(needle)
      if (startIndex < 0) continue
      const start = map[startIndex]
      const end = map[startIndex + needle.length - 1]
      if (!start || !end) continue
      const range = document.createRange()
      range.setStart(start.node, start.offset)
      range.setEnd(end.node, end.offset + 1)
      return range
    }
    return null
  }

  private clearQuoteSourceHighlight(): void {
    if (this.quoteHighlightTimer !== null) {
      window.clearTimeout(this.quoteHighlightTimer)
      this.quoteHighlightTimer = null
    }
    const registry = (globalThis as unknown as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights
    registry?.delete?.('qua-quote-source')
    for (const el of Array.from(this.body.querySelectorAll<HTMLElement>('[data-quote-source="1"]'))) {
      delete el.dataset.quoteSource
    }
  }

  /** 点击引用/回复上下文：滚到被引用的回答并把对应原文高亮一段时间（类似 T3 citation 定位）。 */
  private locateQuoteSource(text: string): void {
    this.clearQuoteSourceHighlight()
    const range = this.findQuoteSourceRange(text)
    if (!range) return
    const startEl = range.startContainer.parentElement
    const target = startEl?.closest<HTMLElement>('.batch-msg-answer') ?? startEl
    target?.scrollIntoView({
      block: 'center',
      behavior: this.prefersReducedMotion() ? 'auto' : 'smooth',
    })
    if (target) target.dataset.quoteSource = '1'
    const registry = (globalThis as unknown as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights
    const HighlightCtor = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
    if (registry && typeof HighlightCtor === 'function') {
      try {
        registry.set('qua-quote-source', new HighlightCtor(range))
      } catch {
        /* 亮色高亮不可用时有目标消息描边兜底 */
      }
    }
    this.quoteHighlightTimer = window.setTimeout(() => {
      this.quoteHighlightTimer = null
      this.clearQuoteSourceHighlight()
    }, 2400)
  }

  private ensureSourcePreviewElement(): HTMLElement {
    if (this.sourcePreviewEl) return this.sourcePreviewEl
    const box = el('div', '', 'batch-source-preview')
    box.id = `batch-source-preview-${++sourcePreviewSeq}`
    box.setAttribute('role', 'tooltip')
    box.hidden = true
    document.body.append(box)
    this.sourcePreviewEl = box
    return box
  }

  private hideSourcePreview(anchor?: HTMLElement): void {
    if (anchor && this.sourcePreviewAnchor !== anchor) return
    if (this.sourcePreviewAnchor) this.sourcePreviewAnchor.removeAttribute('aria-describedby')
    this.sourcePreviewAnchor = null
    if (!this.sourcePreviewEl) return
    this.sourcePreviewEl.hidden = true
    this.sourcePreviewEl.replaceChildren()
  }

  /** 悬停/聚焦出处小块时的紧凑预览；只展示会话里已校验并持久化的引用，不另取笔记内容。 */
  private showSourcePreview(anchor: HTMLElement, source: AssistantTurn['sources'][number], number: number): void {
    if (this.root.hidden) return
    const box = this.ensureSourcePreviewElement()
    if (this.sourcePreviewAnchor === anchor && !box.hidden) return
    if (this.sourcePreviewAnchor && this.sourcePreviewAnchor !== anchor) {
      this.sourcePreviewAnchor.removeAttribute('aria-describedby')
    }
    box.replaceChildren()
    const head = el('div', '', 'batch-source-preview-head')
    const ico = el('span', '', 'batch-source-preview-ico')
    ico.setAttribute('aria-hidden', 'true')
    renderIcon(ico, 'lucide:link', 'link', 'sm')
    const label = source.name
      ? `${t('ui.ai.assistant.sourceTag')} ${number} · ${source.name}`
      : `${t('ui.ai.assistant.sourceTag')} ${number}`
    head.append(ico, el('span', label, 'batch-source-preview-tag ui-ellipsis'))
    const text = source.text.replace(/\r\n?/g, '\n').trim() || source.id
    box.append(
      head,
      el('div', text, 'batch-source-preview-text'),
      el('div', t('ui.ai.assistant.sourceJump'), 'batch-source-preview-hint'),
    )
    box.hidden = false
    box.style.left = CSS.px(0).toString()
    box.style.top = CSS.px(0).toString()
    const measured = box.getBoundingClientRect()
    const rect = anchor.getBoundingClientRect()
    const placed = placeNear({
      boxW: measured.width,
      boxH: measured.height,
      vw: window.innerWidth,
      vh: window.innerHeight,
      anchor: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
      side: 'above',
      align: 'left',
      gap: 8,
      pad: 8,
    })
    box.style.left = CSS.px(Math.round(placed.left)).toString()
    box.style.top = CSS.px(Math.round(placed.top)).toString()
    box.dataset.placement = placed.flipped ? 'below' : 'above'
    this.sourcePreviewAnchor = anchor
    anchor.setAttribute('aria-describedby', box.id)
  }

  private turnLocateAllowed(turn: AssistantTurn): boolean {
    return assistantLocateAllowed(turn.libraryId, this.controls?.libraryId?.())
  }

  private mentionTokenAtPoint(clientX: number, clientY: number): { id: string; name: string } | null {
    if (this.root.hidden) return null
    const tokens = this.questionMirror.querySelectorAll<HTMLElement>('.batch-inline-token[data-mention-id]')
    for (const token of Array.from(tokens)) {
      const id = token.dataset.mentionId ?? ''
      if (!id) continue
      const rects = token.getClientRects()
      for (let index = 0; index < rects.length; index += 1) {
        const rect = rects.item(index)
        if (!rect) continue
        if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
          return { id, name: token.textContent ?? '' }
        }
      }
    }
    return null
  }

  private turnSwitchNoticeElement(turn: AssistantTurn): HTMLElement | null {
    const handoff = turn.contextHandoff
    if (handoff) {
      const row = el('div', '', 'batch-msg-switch batch-msg-handoff')
      row.dataset.role = 'system'
      row.dataset.notice = 'context-handoff'
      const ico = el('span', '', 'batch-msg-switch-ico')
      ico.setAttribute('aria-hidden', 'true')
      renderIcon(ico, 'lucide:arrow-right-left', 'arrow-right-left', 'sm')
      const from = assistantEndpointNoticeLabel(handoff.from, true)
      const to = assistantEndpointNoticeLabel(handoff.to, true)
      row.append(ico, el('span', t('ui.ai.turn.contextHandoff', { from, to }), 'batch-msg-switch-label'))
      return row
    }
    const modelSwitch = turn.modelSwitch
    if (modelSwitch) {
      const includeProvider = assistantEndpointIdentityChanged(modelSwitch.from, modelSwitch.to)
      const from = assistantEndpointNoticeLabel(modelSwitch.from, includeProvider)
      const to = assistantEndpointNoticeLabel(modelSwitch.to, includeProvider)
      const row = el('div', t('ui.ai.turn.modelSwitch', { from, to }), 'batch-msg-switch batch-msg-model-switch')
      row.dataset.role = 'system'
      row.dataset.notice = 'model-switch'
      return row
    }
    return null
  }

  private renderUserMessageBubble(turn: AssistantTurn, fresh: boolean, pending: boolean, index: number): HTMLElement {
    const bubble = el('div', '', 'batch-msg batch-msg-user')
    bubble.dataset.role = 'user'
    bubble.dataset.turnIndex = String(index)
    if (fresh) bubble.dataset.fresh = '1'
    if (pending) bubble.classList.add('batch-msg-pending')
    const notice = this.turnSwitchNoticeElement(turn)
    if (notice) bubble.append(notice)
    const quoteBlocks = this.renderUserQuoteBlocks(turn.quotes)
    if (quoteBlocks) bubble.append(quoteBlocks)
    const copyText = assistantQuotedMessageText(turn.question, turn.quotes)
    const content = el('div', '', 'batch-user-bubble batch-msg-user-content')
    const context: AssistantInlineContext = {
      mentions: (turn.mentions ?? []).map(item => ({ id: item.id, kind: item.kind, name: item.name })),
      attachments: (turn.attachments ?? []).map(item => ({
        id: item.id, kind: item.kind, name: item.name, placeholder: item.placeholder,
      })),
      skills: this.controls?.skills?.() ?? [],
    }
    const segments = splitAssistantInlineSegments(turn.question, context)
    const hasInlineTokens = segments.some(segment => segment.type !== 'text')
    const snapshots = turn.attachments ?? []
    const usedAttachments = new Set<string>()
    const usedMentions = new Set<string>()
    const canLocateTurn = this.turnLocateAllowed(turn)
    if (!hasInlineTokens) {
      content.classList.add('batch-markdown')
      renderMarkdownInto(content, turn.question)
    } else {
      const byPlaceholder = new Map(snapshots.map(item => [item.placeholder, item]))
      for (const segment of segments) {
        if (segment.type === 'text') {
          content.append(document.createTextNode(segment.text))
          continue
        }
        if (segment.type === 'mention') {
          const id = segment.id
          if (id) usedMentions.add(id)
          if (id && canLocateTurn) {
            const jumpLabel = t('ui.ai.mention.jump', { name: segment.text })
            const token = el('button', segment.text, 'batch-msg-inline-token batch-msg-inline-token-mention batch-msg-mention-link')
            token.type = 'button'
            token.dataset.mentionId = id
            token.dataset.kind = segment.mentionKind
            token.setAttribute('aria-label', jumpLabel)
            token.title = jumpLabel
            token.dataset.tip = jumpLabel
            token.addEventListener('click', event => {
              if (this.turnLocateAllowed(turn)) return
              event.preventDefault()
              event.stopImmediatePropagation()
            })
            token.addEventListener('click', () => {
              this.locate(id)
            })
            content.append(token)
          } else {
            const token = el('span', segment.text, 'batch-msg-inline-token batch-msg-inline-token-mention')
            token.dataset.kind = segment.mentionKind
            content.append(token)
            if (id) {
              const reason = t('ui.ai.mention.otherLibrary')
              token.dataset.mentionId = id
              token.dataset.tip = reason
              token.setAttribute('aria-label', reason)
              token.classList.add('batch-msg-mention-disabled')
            }
          }
          continue
        }
        if (segment.type === 'skill') {
          const token = el('span', segment.text, 'batch-msg-inline-token batch-msg-inline-token-skill')
          token.dataset.kind = 'skill'
          if (segment.id) token.dataset.skillId = segment.id
          content.append(token)
          continue
        }
        const snapshot = byPlaceholder.get(segment.placeholder)
        if (!snapshot) {
          content.append(el('span', segment.text, 'batch-msg-inline-token batch-msg-inline-token-attachment'))
          continue
        }
        usedAttachments.add(snapshot.id)
        content.append(this.renderMessageAttachment(snapshot))
      }
    }
    const leftovers = snapshots.filter(item => !usedAttachments.has(item.id))
    const missingMentions = (turn.mentions ?? []).filter(item => item.id !== '' && !usedMentions.has(item.id))
    if (!leftovers.length && !missingMentions.length) {
      bubble.append(content, this.messageActions(copyText, {
        from: 'user',
        ...(turn.askedAt !== undefined ? { time: turn.askedAt } : {}),
      }))
      return bubble
    }
    bubble.append(content)
    if (leftovers.length) {
      const row = el('div', '', 'batch-msg-user-attachments')
      for (const snapshot of leftovers) row.append(this.renderMessageAttachment(snapshot))
      bubble.append(row)
    }
    if (missingMentions.length) {
      const row = el('div', '', 'batch-msg-user-refs')
      row.setAttribute('aria-label', t('ui.ai.batch.material', { n: missingMentions.length }))
      for (const item of missingMentions) row.append(this.renderMessageMentionChip(item, turn))
      bubble.append(row)
    }
    bubble.append(this.messageActions(copyText, {
      from: 'user',
      ...(turn.askedAt !== undefined ? { time: turn.askedAt } : {}),
    }))
    return bubble
  }

  private renderMessageMentionChip(item: AssistantSessionMention, turn: AssistantTurn): HTMLElement {
    const kind = item.kind === 'page' ? 'page' : 'block'
    const icon = kind === 'page' ? 'file' : 'list-tree'
    if (!this.turnLocateAllowed(turn)) {
      const chip = el('span', '', 'batch-msg-ref batch-msg-ref-disabled')
      chip.dataset.kind = kind
      chip.dataset.mentionId = item.id
      const reason = t('ui.ai.mention.otherLibrary')
      chip.setAttribute('aria-label', reason)
      chip.dataset.tip = reason
      const ico = el('span', '', 'batch-msg-ref-ico')
      ico.setAttribute('aria-hidden', 'true')
      renderIcon(ico, `lucide:${icon}`, icon, 'sm')
      chip.append(ico, el('span', item.name, 'batch-msg-ref-name ui-ellipsis'))
      return chip
    }
    const chip = el('button', '', 'batch-msg-ref batch-msg-ref-link')
    chip.type = 'button'
    chip.dataset.kind = kind
    chip.dataset.mentionId = item.id
    const label = t('ui.ai.mention.jump', { name: item.name })
    chip.setAttribute('aria-label', label)
    chip.dataset.tip = label
    const ico = el('span', '', 'batch-msg-ref-ico')
    ico.setAttribute('aria-hidden', 'true')
    renderIcon(ico, `lucide:${icon}`, icon, 'sm')
    chip.append(ico, el('span', item.name, 'batch-msg-ref-name ui-ellipsis'))
    chip.addEventListener('click', () => {
      if (!this.turnLocateAllowed(turn)) return
      this.locate(item.id)
    })
    return chip
  }

  private copyMessage(btn: HTMLButtonElement, text: string): void {
    const writing = navigator.clipboard?.writeText(text)
    if (!writing) return
    void writing.then(() => {
      btn.dataset.copied = '1'
      btn.setAttribute('aria-label', t('ui.ai.assistant.copied'))
      btn.dataset.tip = t('ui.ai.assistant.copied')
      window.setTimeout(() => {
        if (!btn.isConnected) return
        delete btn.dataset.copied
        btn.setAttribute('aria-label', t('ui.ai.assistant.copy'))
        btn.dataset.tip = t('ui.ai.assistant.copy')
      }, 1200)
    }).catch(() => {})
  }

  private applyMessageActionState(btn: HTMLButtonElement): void {
    const locked = this.quoteActionsLocked()
    const reason = t('ui.ai.assistant.actionLocked')
    const label = btn.dataset.actionLabel ?? btn.getAttribute('aria-label') ?? ''
    const tip = btn.dataset.actionTip ?? label
    btn.disabled = locked
    btn.dataset.tip = locked ? reason : tip
    btn.setAttribute('aria-label', locked ? `${label} — ${reason}` : label)
  }

  private refreshMessageActions(): void {
    for (const btn of this.body.querySelectorAll<HTMLButtonElement>('[data-msg-lockable="1"]')) {
      this.applyMessageActionState(btn)
    }
  }

  private quoteAssistantResponse(answer: string): void {
    if (this.quoteActionsLocked()) return
    const result = this.controls?.addQuote(assistantResponseQuoteText(answer))
    if (!result?.ok) return
    if (!this.openQuoteEditor(result.id, result.created ? 'create' : 'edit')) this.focusQuestionIfEditable()
  }

  private replyToAssistantResponse(answer: string): void {
    if (this.quoteActionsLocked()) return
    const result = this.controls?.setReply(assistantResponseQuoteText(answer))
    if (!result?.ok) return
    this.focusQuestionIfEditable()
  }

  private messageActions(text: string, options: {
    from: 'user' | 'assistant'
    answerText?: string
    time?: number
    speed?: AiOutputSpeed
  }): HTMLElement {
    const assistant = options.from === 'assistant'
    const actions = el('div', '', assistant ? 'batch-msg-actions batch-msg-actions-assistant' : 'batch-msg-actions batch-msg-actions-user')
    const copy = iconButton('copy', t('ui.ai.assistant.copy'), () => this.copyMessage(copy, text), 'batch-icon-btn batch-msg-action')
    copy.dataset.msgAction = 'copy'
    actions.append(copy)
    const answer = options.answerText ?? text
    if (assistant && answer.trim() !== '') {
      const quote = iconButton('quote', t('ui.ai.assistant.quoteResponse'), () => this.quoteAssistantResponse(answer), 'batch-icon-btn batch-msg-action')
      quote.dataset.msgAction = 'quote'
      quote.dataset.msgLockable = '1'
      quote.dataset.actionLabel = t('ui.ai.assistant.quoteResponse')
      quote.dataset.actionTip = t('ui.ai.assistant.quoteResponseTip')
      const reply = iconButton('reply', t('ui.ai.assistant.replyResponse'), () => this.replyToAssistantResponse(answer), 'batch-icon-btn batch-msg-action')
      reply.dataset.msgAction = 'reply'
      reply.dataset.msgLockable = '1'
      reply.dataset.actionLabel = t('ui.ai.assistant.replyResponse')
      reply.dataset.actionTip = t('ui.ai.assistant.replyResponse')
      actions.append(quote, reply)
      for (const btn of [quote, reply]) this.applyMessageActionState(btn)
    }
    if (options.time !== undefined) actions.append(this.messageTimeElement(options.time))
    if (assistant && options.speed) actions.append(this.outputSpeedElement(options.speed))
    return actions
  }

  private userMessageElement(
    text: string, fresh: boolean, pending: boolean, index: number, quotes: readonly AssistantQuote[] = [],
    askedAt?: number,
  ): HTMLElement {
    const row = el('div', '', 'batch-msg batch-msg-user')
    row.dataset.role = 'user'
    row.dataset.turnIndex = String(index)
    if (fresh) row.dataset.fresh = '1'
    if (pending) row.classList.add('batch-msg-pending')
    const quoteBlocks = this.renderUserQuoteBlocks(quotes)
    if (quoteBlocks) row.append(quoteBlocks)
    row.append(
      el('div', text, 'batch-user-bubble batch-msg-user-content'),
      this.messageActions(assistantQuotedMessageText(text, quotes), {
        from: 'user',
        ...(askedAt !== undefined ? { time: askedAt } : {}),
      }),
    )
    return row
  }

  private messageTimeElement(timestamp: number): HTMLElement {
    const lang = document.documentElement.lang || undefined
    const clock = assistantMessageClock(timestamp, lang)
    const full = assistantMessageDateTime(timestamp, lang)
    const item = el('span', clock, 'batch-msg-meta batch-msg-time ui-ellipsis')
    item.dataset.messageTime = String(timestamp)
    item.dataset.tip = full
    item.setAttribute('aria-label', full)
    return item
  }

  private outputSpeedElement(speed: AiOutputSpeed): HTMLElement {
    const detail = assistantOutputSpeedText(speed)
    const item = el('span', assistantOutputSpeedLabel(speed), 'batch-msg-meta batch-msg-speed ui-ellipsis')
    item.setAttribute('aria-label', detail)
    item.dataset.tip = detail
    item.dataset.outputTokens = String(speed.outputTokens)
    item.dataset.durationMs = String(speed.durationMs)
    item.dataset.source = speed.source
    item.dataset.window = 'first-output-to-finish'
    return item
  }

  private assistantMessageElement(turn: AssistantTurn, fresh: boolean, index: number): HTMLElement | null {
    const answer = el('div', '', 'batch-msg batch-msg-answer')
    answer.dataset.role = 'assistant'
    answer.dataset.turnIndex = String(index)
    if (fresh) answer.dataset.fresh = '1'
    if (turn.interrupted === true) {
      answer.dataset.interrupted = '1'
      answer.append(el('div', t('ui.ai.turn.interrupted'), 'batch-msg-interrupted'))
      return answer
    }
    const snapshot: AssistantWorkSnapshot = {
      text: turn.text,
      reasoning: turn.reasoning ?? '',
      tools: turn.tools ?? [],
      ...(turn.subagents?.length ? { subagents: turn.subagents } : {}),
      active: false,
      ...(turn.workMs !== undefined ? { workMs: turn.workMs } : {}),
    }
    const hasWorkContent = snapshot.reasoning.trim() !== '' || snapshot.tools.length > 0
      || (snapshot.subagents?.length ?? 0) > 0
    let hasContent = false
    if (hasWorkContent) {
      const view = createAssistantWorkView(snapshot, {
        open: this.isWorkOpenAt(index, false),
        onToggle: next => this.setWorkOpenAt(index, next),
        onOpenSubagent: item => this.openSubagentWorkItem(item),
      })
      answer.append(view.element)
      hasContent = true
    } else if ((snapshot.workMs ?? 0) >= 1000 && assistantWorkSummary(snapshot) !== '') {
      const view = createAssistantWorkView(snapshot, { interactive: false })
      answer.append(view.element)
      hasContent = true
    }
    // 只有工具/子代理活动、尚无正文的父轮：只显示真实工作记录，不画空白回答气泡/操作栏，也不伪装完成。
    if (turn.text.trim() !== '') {
      answer.append(renderAssistantMarkdownElement(turn.text))
      hasContent = true
      if (turn.sources.length) {
        const cites = el('div', '', 'batch-sources')
        let sourceNumber = 0
        for (const source of turn.sources) {
          const rawId = typeof source.id === 'string' ? source.id.trim() : ''
          const rawText = typeof source.text === 'string' ? source.text : ''
          if (rawId === '' || rawText.trim() === '') continue
          const text = sourceText(source)
          if (isAttachmentSourceId(source.id)) {
            const name = source.name || t('ui.ai.attachments.unnamed')
            const label = t('ui.ai.attachments.source', { name, text })
            const cite = el('span', '', 'batch-cite batch-cite-attachment')
            cite.setAttribute('aria-label', label)
            cite.dataset.tip = label
            cite.dataset.attachmentName = name
            const main = el('span', '', 'batch-cite-main')
            const head = el('span', '', 'batch-cite-head')
            const citeIco = el('span', '', 'batch-cite-ico')
            citeIco.setAttribute('aria-hidden', 'true')
            const kind = attachmentKindOf(name) ?? 'text'
            const iconName = assistantAttachmentIcon(kind)
            renderIcon(citeIco, `lucide:${iconName}`, iconName, 'sm')
            head.append(citeIco, el('span', name, 'batch-cite-tag ui-ellipsis'))
            main.append(head, el('span', text, 'batch-cite-label'))
            cite.append(main)
            cites.append(cite)
            continue
          }
          sourceNumber += 1
          const sourceLabel = typeof source.name === 'string' ? source.name.trim() : ''
          const tagText = sourceLabel
            ? `${t('ui.ai.assistant.sourceTag')} · ${sourceLabel}`
            : t('ui.ai.assistant.sourceTag')
          const canLocate = assistantCitationLocatable(source, turn.libraryId, this.controls?.libraryId?.())
          let cite: HTMLElement
          if (canLocate) {
            const button = el('button', '', 'batch-cite')
            button.type = 'button'
            button.setAttribute('aria-label', t('ui.ai.assistant.source', { text }))
            button.dataset.citeNumber = String(sourceNumber)
            button.addEventListener('pointerenter', () => this.showSourcePreview(button, source, sourceNumber))
            button.addEventListener('pointerleave', () => {
              if (document.activeElement !== button) this.hideSourcePreview(button)
            })
            button.addEventListener('focus', () => this.showSourcePreview(button, source, sourceNumber))
            button.addEventListener('blur', () => this.hideSourcePreview(button))
            button.onclick = () => {
              if (!assistantCitationLocatable(source, turn.libraryId, this.controls?.libraryId?.())) return
              this.hideSourcePreview()
              this.locate(source.id)
            }
            cite = button
          } else {
            const blocked = el('span', '', 'batch-cite batch-cite-disabled')
            const reason = t('ui.ai.assistant.sourceOtherLibrary')
            blocked.setAttribute('aria-disabled', 'true')
            blocked.setAttribute('aria-label', reason)
            blocked.dataset.tip = reason
            cite = blocked
          }
          const main = el('span', '', 'batch-cite-main')
          const head = el('span', '', 'batch-cite-head')
          const citeIco = el('span', '', 'batch-cite-ico')
          citeIco.setAttribute('aria-hidden', 'true')
          renderIcon(citeIco, 'lucide:link', 'link', 'sm')
          head.append(citeIco, el('span', tagText, 'batch-cite-tag ui-ellipsis'))
          main.append(head, el('span', text, 'batch-cite-label'))
          const dot = el('span', String(sourceNumber), 'batch-cite-dot')
          dot.setAttribute('aria-hidden', 'true')
          cite.append(main, dot)
          cites.append(cite)
        }
        if (cites.childNodes.length) answer.append(cites)
      }
      answer.append(this.messageActions(turn.text, {
        from: 'assistant', answerText: turn.text,
        ...(turn.answeredAt !== undefined ? { time: turn.answeredAt } : {}),
        ...(turn.outputSpeed ? { speed: turn.outputSpeed } : {}),
      }))
    }
    return hasContent ? answer : null
  }

  private steerInterruptedElement(steer: AssistantSteerRecord): HTMLElement | null {
    const hasPartial = (steer.partial ?? '') !== ''
    const hasTools = (steer.tools?.length ?? 0) > 0
    const hasQuestions = (steer.questions?.length ?? 0) > 0
    if (!hasPartial && !hasTools && !hasQuestions) return null
    const wrap = el('details', '', 'batch-msg batch-steer-interrupted')
    wrap.dataset.role = 'interrupted'
    wrap.append(el('summary', t('ui.ai.steer.interrupted'), 'batch-steer-interrupted-summary'))
    if (hasTools) {
      const view = createAssistantWorkView({
        text: '', reasoning: '', tools: steer.tools ?? [], active: false,
      }, { interactive: false })
      wrap.append(view.element)
    }
    if (hasQuestions) {
      const cards = renderQuestionCards(steer.questions ?? [])
      if (cards) wrap.append(cards)
    }
    if (hasPartial) {
      const partial = el('div', '', 'batch-steer-partial batch-markdown')
      renderMarkdownInto(partial, steer.partial ?? '')
      wrap.append(partial)
    }
    return wrap
  }

  /** 引导用户气泡沿用现有用户样式，前面挂被中断尝试的折叠记录（部分输出/工具/已取消提问卡）。 */
  private appendSteerMessage(list: HTMLElement, steer: AssistantSteerRecord, index: number, pending: boolean): void {
    const interrupted = this.steerInterruptedElement(steer)
    if (interrupted) list.append(interrupted)
    const bubble = this.userMessageElement(steer.text, false, pending, index, steer.quotes, steer.askedAt)
    bubble.dataset.steer = '1'
    bubble.classList.add('batch-msg-steer')
    list.append(bubble)
  }

  /** 已提交/取消/过期的提问以纯文本用户气泡留在会话里（不复用交互卡片）。 */
  private questionAnswerMessage(card: AiQuestionCard, fresh = false): HTMLElement | null {
    const text = formatQuestionCardPlainText(card)
    if (text === '') return null
    const row = el('div', '', 'batch-msg batch-msg-user batch-msg-question-answer')
    row.dataset.role = 'user'
    row.dataset.questionCardId = card.id
    if (fresh) row.dataset.fresh = '1'
    const content = el('div', text, 'batch-user-bubble batch-msg-user-content batch-question-plain')
    row.append(content, this.messageActions(text, {
      from: 'user',
      ...(card.askedAt !== undefined ? { time: card.askedAt } : {}),
    }))
    return row
  }

  /** 流式中已结束的提问卡以纯文本气泡插在流式回答前；待答卡片在上方作答面板里。 */
  private paintLiveQuestionAnswers(cards: readonly AiQuestionCard[]): void {
    const settled = cards.filter(card => card.status !== 'pending')
    const list = this.body.querySelector<HTMLElement>('.batch-messages')
    if (!list || settled.length === 0) {
      this.streamQuestionAnswersHost?.remove()
      this.streamQuestionAnswersHost = null
      this.streamQuestionAnswersKey = ''
      return
    }
    if (!this.streamQuestionAnswersHost || !this.streamQuestionAnswersHost.isConnected) {
      this.streamQuestionAnswersHost = el('div', '', 'batch-live-question-answers')
      if (this.streamRoot && this.streamRoot.parentNode === list) list.insertBefore(this.streamQuestionAnswersHost, this.streamRoot)
      else list.append(this.streamQuestionAnswersHost)
    }
    const key = settled.map(card => [
      card.id,
      card.status,
      card.reason ?? '',
      card.answers ? JSON.stringify(card.answers) : '',
    ].join('\u0000')).join('\u0001')
    if (key === this.streamQuestionAnswersKey) return
    this.streamQuestionAnswersKey = key
    const fragment = document.createDocumentFragment()
    for (const card of settled) {
      const node = this.questionAnswerMessage(card)
      if (node) fragment.append(node)
    }
    this.streamQuestionAnswersHost.replaceChildren(fragment)
  }

  private renderMessages(): void {
    this.hideSourcePreview()
    const history = this.history
    const activeId = this.controls?.sessions().activeId ?? null
    if (this.renderedSessionId !== activeId) {
      this.renderedSessionId = activeId
      this.lastHistoryCount = history.length
    }
    const freshLast = this.state === 'input' && this.lastHistoryCount >= 0 && history.length > this.lastHistoryCount
    const list = el('div', '', 'batch-messages')
    const child = this.controls?.activeChildThread?.() ?? null
    if (child) list.append(this.renderChildSeedCard(child))
    history.forEach((turn, index) => {
      const fresh = freshLast && index === history.length - 1
      list.append(this.renderUserMessageBubble(turn, fresh, false, index))
      for (const steer of turn.steers ?? []) this.appendSteerMessage(list, steer, index, false)
      for (const card of turn.questions ?? []) {
        if (card.status === 'pending') continue
        const bubble = this.questionAnswerMessage(card, fresh)
        if (bubble) list.append(bubble)
      }
      const answer = this.assistantMessageElement(turn, fresh, index)
      if (answer) list.append(answer)
    })
    const pending = this.pendingQuestion.trim()
    if (this.state === 'generating' && pending !== '') {
      list.append(this.userMessageElement(pending, true, true, history.length, this.pendingQuotes))
      for (const steer of this.pendingSteers) this.appendSteerMessage(list, steer, history.length, true)
    }
    this.lastHistoryCount = history.length
    if (list.childNodes.length > 0) this.body.append(list)
  }

  private renderEmpty(materials: readonly AssistantMaterialChip[]): void {
    const empty = el('div', '', 'batch-empty')
    const title = document.createElement('h1')
    title.className = 'batch-empty-title'
    title.textContent = t('ui.ai.assistant.emptyTitle')
    empty.append(title)
    const names = materials.map(chip => chip.name).filter(name => name.trim() !== '')
    if (names.length > 0) {
      const context = el('div', '', 'batch-empty-context')
      context.append(
        el('span', t('ui.ai.batch.material', { n: materials.length }), 'batch-empty-context-label'),
        el('span', names.slice(0, 2).join(' · ') + (names.length > 2 ? '…' : ''), 'batch-empty-context-names ui-ellipsis'),
      )
      empty.append(context)
    }
    empty.append(el('p', t('ui.ai.assistant.emptyHint'), 'batch-empty-hint'))
    const suggestions = el('div', '', 'batch-suggestions')
    for (const text of [
      t('ui.ai.assistant.example1'),
      t('ui.ai.assistant.example2'),
      t('ui.ai.assistant.example3'),
    ]) {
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

  private renderInputBody(materials: readonly AssistantMaterialChip[] = []): void {
    this.hideSourcePreview()
    this.body.replaceChildren()
    this.renderMessages()
    const hasPending = this.state === 'generating'
      && (this.pendingQuestion.trim() !== '' || this.pendingSteers.length > 0)
    const isChild = Boolean(this.controls?.activeChildThread?.())
    if (!this.history.length && !hasPending && !isChild && this.state === 'input') this.renderEmpty(materials)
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
    this.refreshHeaderTitle()
    this.refreshControls()
    this.refreshQueue()
    this.refreshDelegatedTasks(controls.delegatedTasks?.() ?? [])
    this.refreshChildBar()
    this.syncSubagentLayout()
    this.refreshSubagentPanel()
    this.renderSessionsPanel()
  }

  /** 父对话里的委派任务摘要：直接读任务记录视图，不复制子会话历史。 */
  refreshDelegatedTasks(tasks: readonly DelegatedTaskStatusView[]): void {
    this.delegatedTasks = tasks
    this.refreshChildBar()
    const isChild = Boolean(this.controls?.activeChildThread?.())
    const shown = isChild ? [] : tasks.slice(0, 8)
    const key = JSON.stringify(shown.map(task => [
      task.taskId, task.status, task.title, task.summary, task.error, task.startedAt, task.completedAt,
    ]))
    this.delegatedBox.hidden = shown.length === 0
    if (key === this.delegatedKey) {
      this.refreshSubagentPanel()
      return
    }
    this.delegatedKey = key
    this.delegatedBox.replaceChildren()
    if (shown.length === 0) {
      this.refreshSubagentPanel()
      return
    }
    const head = el('div', '', 'batch-delegated-head')
    head.append(el('span', t('ui.ai.delegation.panelTitle'), 'batch-delegated-title ui-ellipsis'))
    const count = el('span', shown.length < tasks.length ? `${shown.length}/${tasks.length}` : String(shown.length), 'batch-delegated-count')
    count.dataset.tip = t('ui.ai.delegation.title')
    head.append(count)
    this.delegatedBox.append(head)
    for (const task of shown) {
      const item = el('details', '', 'batch-delegated-item')
      item.dataset.taskId = task.taskId
      item.dataset.status = task.status
      const summary = el('summary', '', 'batch-delegated-summary')
      const avatar = el('span', '', 'batch-delegated-avatar')
      avatar.dataset.status = task.status
      renderIcon(avatar, 'lucide:bot', 'bot', 'sm')
      const main = el('span', '', 'batch-delegated-main')
      const top = el('span', '', 'batch-delegated-top')
      const name = el('span', task.title || task.taskId, 'batch-delegated-name ui-ellipsis')
      const trailing = el('span', '', 'batch-delegated-trailing')
      const elapsed = delegatedElapsedText(task)
      const active = task.status === 'running'
      const failed = task.status === 'failed' || task.status === 'interrupted'
      const showStatus = active || failed || task.status === 'cancelled' || elapsed === ''
      if (showStatus) {
        const status = el('span', delegatedStatusLabel(task.status), 'batch-delegated-status')
        status.dataset.status = task.status
        trailing.append(status)
      }
      if (elapsed !== '') {
        if (showStatus) trailing.append(el('span', '·', 'batch-delegated-sep'))
        const time = el('span', elapsed, 'batch-delegated-elapsed')
        time.dataset.tip = elapsed
        trailing.append(time)
      }
      top.append(name, trailing)
      const meta = el('span', '', 'batch-delegated-meta')
      const previewText = delegatedPreviewText(task)
      if (previewText !== '') {
        const preview = el('span', previewText, 'batch-delegated-preview ui-ellipsis')
        preview.dataset.tone = (task.error ?? '').trim() !== '' ? 'error' : 'text'
        preview.dataset.tip = previewText
        meta.append(preview)
      } else {
        meta.hidden = true
      }
      main.append(top, meta)
      const chev = el('span', '', 'batch-delegated-chev')
      renderIcon(chev, 'lucide:chevron-right', 'chevron-right', 'sm')
      summary.append(avatar, main, chev)
      item.append(summary)
      const error = (task.error ?? '').trim()
      const detail = (task.summary ?? '').trim()
      const terminal = task.status !== 'running'
      const hasBody = error !== '' || detail !== '' || terminal
      item.dataset.static = hasBody ? '0' : '1'
      chev.hidden = !hasBody
      if (!hasBody) {
        summary.addEventListener('click', event => {
          event.preventDefault()
          event.stopPropagation()
        })
      } else {
        const body = el('div', '', 'batch-delegated-result')
        if (error !== '') body.append(el('div', error, 'batch-delegated-error'))
        if (detail !== '') body.append(el('div', detail, 'batch-delegated-detail'))
        if (error === '' && detail === '' && terminal) {
          body.append(el('div', t('ui.ai.delegation.emptyResult'), 'batch-delegated-empty'))
        }
        item.append(body)
      }
      this.delegatedBox.append(item)
    }
    this.refreshSubagentPanel()
  }

  remove(focusEditor = true) {
    this.hideSourcePreview()
    this.sourcePreviewEl?.remove()
    this.sourcePreviewEl = null
    this.selectionToolbar?.destroy()
    this.selectionToolbar = undefined
    this.quoteEditor?.destroy()
    this.quoteEditor = undefined
    dismissAssistantCompletion()
    this.stopWorkTimer()
    this.resetStreamState()
    this.clearQuestionAdvanceTimer()
    this.activeQuestionCardId = null
    this.answerSavedDraft = null
    this.questionAnswerStates.clear()
    this.questionPanelView = undefined
    this.workOpen.clear()
    this.cancelMinimapJump()
    this.minimapResizeObserver?.disconnect()
    this.minimapResizeObserver = null
    if (this.minimapRaf !== null) {
      cancelAnimationFrame(this.minimapRaf)
      this.minimapRaf = null
    }
    if (this.minimapLayoutRaf !== null) {
      cancelAnimationFrame(this.minimapLayoutRaf)
      this.minimapLayoutRaf = null
    }
    this.closeModelMenu()
    this.closeTitleMenu(false)
    this.cancelHeaderTitleRename()
    this.quotaPopover?.dispose()
    this.quotaPopover = null
    this.modelPickerView?.destroy()
    this.modelPickerView = undefined
    this.reasoningView?.destroy()
    this.reasoningView = undefined
    this.attachmentsView?.destroy()
    this.attachmentsView = undefined
    this.permissionView?.destroy()
    this.permissionView = undefined
    for (const observer of this.slotObservers) observer.disconnect()
    this.slotObservers.length = 0
    if (this.sessionEnterTimer !== null) {
      window.clearTimeout(this.sessionEnterTimer)
      this.sessionEnterTimer = null
    }
    if (this.sessionsPanelOpen) {
      document.removeEventListener('pointerdown', this.onSessionsOutside, true)
      this.sessionsPanelOpen = false
      this.sessionsPanel.hidden = true
      this.sessionsToggleBtn.setAttribute('aria-expanded', 'false')
    }
    window.removeEventListener('resize', this.onViewportResize)
    document.removeEventListener('selectionchange', this.onDocumentSelectionChange)
    this.composerResize.disconnect()
    this.headerResize.disconnect()
    this.subagentResize.disconnect()
    this.subagentsView?.destroy()
    this.root.remove()
    if (focusEditor) this.focusEditor()
  }

  private renderMaterials(chips: AssistantMaterialChip[], sourceCount: number, remove: (id: string) => boolean) {
    const box = this.materials
    this.materialChips = chips.map(chip => ({ ...chip }))
    box.replaceChildren()
    box.hidden = chips.length === 0
    box.setAttribute('aria-label', t('ui.ai.batch.material', { n: sourceCount }))
    for (const chip of chips) {
      const wrap = el('span', '', 'batch-chip')
      wrap.dataset.kind = chip.kind
      const name = el('button', chip.name, 'batch-chip-name ui-ellipsis')
      name.type = 'button'
      if (chip.tip) name.dataset.tip = chip.tip
      name.onclick = () => this.locate(chip.id)
      const close = iconButton('x', t('ui.ai.batch.remove', { text: chip.name }), () => {
        if (this.state !== 'input' || this.isLocked()) return
        this.removeMaterialChip(chip, remove)
      }, 'batch-icon-btn batch-chip-remove batch-remove')
      wrap.append(name, close)
      box.append(wrap)
    }
  }

  private removeMaterialChip(chip: AssistantMaterialChip, remove: (id: string) => boolean): void {
    const selection = this.selectionForInsert()
    const token = assistantMentionPlaceholder(chip.name)
    const previous = this.question.value
    const next = token
      ? removeAssistantInlinePlaceholder(previous, token, selection.start)
      : { value: previous, caret: selection.start, removed: 0 }
    const removed = remove(chip.id)
    if (!removed) return
    if (next.value !== this.question.value) this.replaceQuestionText(next.value, next.caret)
  }

  /** 把当前会话的规范草稿同步到本视图（另一视图输入/回答清空时用） */
  syncDraft(value: string) {
    if (this.isAnsweringQuestion()) {
      this.answerSavedDraft = value
      return
    }
    if (this.question.value === value) return
    dismissAssistantCompletion(true)
    this.question.value = value
    this.selectionKnown = false
    if (value === '' && document.activeElement === this.question) {
      this.lastSelection = { start: 0, end: 0 }
      this.selectionKnown = true
      this.question.setSelectionRange(0, 0)
    }
    this.autoGrow()
    this.refreshQuestionHighlight()
    this.refreshRecipient()
    this.refreshControls()
  }

  /** 模型/权限/思考等会话字段在别处变化后刷新本视图（不重画消息与草稿） */
  refreshFromControls() {
    this.refreshModels()
    this.refreshRecipient()
    this.refreshHeaderTitle()
    this.refreshControls()
    this.refreshQueue()
    this.refreshChildBar()
    this.refreshDelegatedTasks(this.controls?.delegatedTasks?.() ?? [])
    this.refreshSubagentPanel()
    this.autoGrow()
    this.refreshQuestionHighlight()
    this.renderSessionsPanel()
  }

  /** 切换/新建会话的一次进入动效：只写 body 的透明度与少量位移，尊重 reduced-motion。 */
  private playSessionEnter(kind: 'new' | 'switch'): void {
    if (this.sessionEnterTimer !== null) {
      window.clearTimeout(this.sessionEnterTimer)
      this.sessionEnterTimer = null
    }
    delete this.body.dataset.sessionEnter
    void this.body.offsetWidth
    this.body.dataset.sessionEnter = kind
    this.sessionEnterTimer = window.setTimeout(() => {
      this.sessionEnterTimer = null
      if (this.body.dataset.sessionEnter === kind) delete this.body.dataset.sessionEnter
    }, 240)
  }

  private noteSessionChange(previousState: string): 'new' | 'switch' | null {
    const view = this.controls?.sessions()
    if (!view) return null
    const currentIds = new Set(view.items.map(item => item.id))
    const activeId = view.activeId
    let kind: 'new' | 'switch' | null = null
    if (activeId !== null && activeId !== this.lastActiveSessionId) {
      if (this.lastActiveSessionId !== null) {
        kind = this.knownSessionIds.has(activeId) ? 'switch' : 'new'
      } else if (previousState === 'empty') {
        kind = 'new'
      }
    }
    this.lastActiveSessionId = activeId
    for (const id of this.readingPositions.keys()) {
      if (!currentIds.has(id)) this.readingPositions.delete(id)
    }
    this.knownSessionIds = currentIds
    return kind
  }

  compose(chips: AssistantMaterialChip[], sourceCount: number, recipient: (question: string) => string, submit: (q: string) => void,
    configure: () => void, remove: (id: string) => boolean, error = '', _totalSources = sourceCount) {
    this.selectionToolbar?.dismiss()
    this.quoteEditor?.close()
    dismissAssistantCompletion()
    this.pendingQuotes = []
    this.pendingSteers = []
    this.rememberReadingPosition()
    this.resetStreamState()
    const previousState = this.root.dataset.state ?? ''
    this.pendingQuestion = ''
    this.state = 'input'
    this.stopFn = undefined
    this.currentRecipient = recipient
    this.currentSubmit = submit
    this.currentConfigure = configure
    this.root.dataset.state = 'input'
    this.footer.hidden = true
    this.footer.replaceChildren()
    this.composer.hidden = false
    const draft = this.controls?.draft()
    if (draft !== undefined && this.question.value !== draft) {
      dismissAssistantCompletion(true)
      this.question.value = draft
      this.selectionKnown = false
    }
    this.materials.hidden = chips.length === 0
    this.refreshModels()
    this.refreshRecipient()
    const sessionChange = this.noteSessionChange(previousState)
    if (sessionChange) dismissAssistantCompletion(true)
    this.renderInputBody(chips)
    this.setStatus(error, error ? 'error' : 'normal')
    this.renderMaterials(chips, sourceCount, remove)
    this.autoGrow()
    this.refreshQuestionHighlight()
    this.setSendButton('send')
    this.refreshHeaderTitle()
    this.refreshControls()
    this.refreshQueue()
    this.refreshChildBar()
    this.refreshDelegatedTasks(this.controls?.delegatedTasks?.() ?? [])
    if (sessionChange) this.playSessionEnter(sessionChange)
    const active = document.activeElement
    // 模型菜单/权限 footer 展开时不要把焦点抢回输入框：那会触发外点关闭把刚操作的菜单关掉
    if (!this.root.hidden && !this.modelMenuOpen && (active === null || active === document.body || this.root.contains(active))) {
      this.question.focus()
    }
    if (this.history.length) this.restoreReadingPosition()
    else this.body.scrollTop = 0
    this.refreshMinimap({ reset: sessionChange !== null })
    this.syncScrollEndButton()
  }

  generating(_n: number, stop: () => void, _attachmentCount = 0, question = '', quotes: readonly AssistantQuote[] = [], steers: readonly AssistantSteerRecord[] = []) {
    this.rememberReadingPosition()
    const switching = this.renderedSessionId !== this.controls?.sessions().activeId
    this.selectionToolbar?.dismiss()
    this.quoteEditor?.close()
    this.resetStreamState()
    // 新的一轮重新默认展开工作块：思考过程应在生成中直接流式可见（不被上一轮折叠状态沿用）
    this.workOpen.delete(this.workOpenKey(this.history.length))
    this.state = 'generating'
    this.pendingQuestion = question
    this.pendingQuotes = quotes.map(quote => ({ ...quote }))
    this.pendingSteers = cloneAssistantSteers(steers)
    this.stopFn = stop
    this.currentSubmit = undefined
    this.root.dataset.state = 'generating'
    this.footer.hidden = true
    this.footer.replaceChildren()
    this.composer.hidden = false
    this.renderInputBody()
    // 工作过程与真实计时由内联工作块展示，普通“正在思考…”不再重复占一行。
    this.setStatus('')
    this.setSendButton('steer')
    this.refreshControls()
    this.refreshQueue()
    this.refreshSubagentPanel()
    if (switching) this.restoreReadingPosition()
    else this.scrollBottom()
    this.refreshMinimap()
    this.syncScrollEndButton()
  }

  review(review: BatchReview, excluded: Set<string>, changes: string[], apply: () => void,
    refresh: (() => void) | null, back: () => void, close: () => void) {
    this.quoteEditor?.close()
    this.quotaPopover?.close(false)
    this.resetStreamState()
    const { input, rows } = review
    const conflict = changes.length > 0
    this.state = conflict ? 'conflict' : 'review'
    this.pendingQuestion = ''
    this.pendingSteers = []
    this.stopFn = undefined
    this.currentSubmit = undefined
    this.root.dataset.state = this.state
    this.composer.hidden = true
    this.footer.hidden = false
    const submit = button(t('ui.ai.batch.refresh'), conflict ? refresh ?? close : apply, true)
    submit.dataset.batchApply = ''
    const actions = refresh ? [submit, button(t('ui.ai.batch.back'), back)] : []
    if (this.controls?.permission().mode !== 'read') {
      const retract = button(t('ui.ai.permission.retract'), () => {
        if ((this.state !== 'review' && this.state !== 'conflict') || this.controls?.permission().mode === 'read') return
        this.controls?.selectPermission('read')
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
    this.refreshMinimap({ reset: true })
    this.refreshControls()
    if (this.history.length) content.scrollIntoView({ block: 'start' })
    if (this.root.contains(document.activeElement) || document.activeElement === document.body) details.querySelector('summary')?.focus()
    this.syncScrollEndButton()
  }

  proposal(review: ProposalReview, conflict: boolean, apply: () => void, discard: () => void) {
    this.quoteEditor?.close()
    this.resetStreamState()
    this.state = 'proposal'
    this.pendingQuestion = ''
    this.pendingSteers = []
    this.stopFn = undefined
    this.currentSubmit = undefined
    this.root.dataset.state = 'proposal'
    this.composer.hidden = true
    this.footer.hidden = false
    this.body.replaceChildren()
    this.renderMessages()
    const content = el('div', '', 'batch-review batch-proposal')
    content.append(el('strong', t('ui.ai.proposal.title')))
    content.append(el('p', t('ui.ai.proposal.summary', { n: review.rows.length })))
    if (conflict) content.append(el('small', t('ui.ai.proposal.conflict')))
    for (const row of review.rows) {
      const line = el('section', 'batch-proposal-row')
      const head = el('header')
      const kindLabel = row.kind === 'create' ? t('ui.ai.proposal.kind.create')
        : row.kind === 'update' ? t('ui.ai.proposal.kind.update')
          : row.kind === 'delete' ? t('ui.ai.proposal.kind.delete')
            : t('ui.ai.proposal.kind.move')
      const kind = el('span', kindLabel, 'batch-proposal-kind')
      kind.dataset.kind = row.kind
      if (row.kind === 'create') {
        head.append(kind, el('span', row.label, 'batch-proposal-label'))
      } else {
        const source = button(row.label, () => this.locate(row.id))
        source.className = 'batch-source'
        head.append(kind, source)
      }
      line.append(head)
      if ((row.kind === 'create' || row.kind === 'delete') && row.beforeText !== row.afterText) {
        const text = row.kind === 'create' ? row.afterText : row.beforeText
        if (text !== '') line.append(el('small', text))
      } else if (row.beforeText !== row.afterText) {
        const diff = el('div', '', 'batch-proposal-diff')
        diff.append(
          el('span', row.beforeText !== '' ? row.beforeText : '—', 'batch-proposal-before'),
          el('span', '→', 'batch-proposal-arrow'),
          el('span', row.afterText !== '' ? row.afterText : '—', 'batch-proposal-after'),
        )
        line.append(diff)
      } else if (row.beforeText !== '') {
        line.append(el('small', row.beforeText))
      }
      if (row.fields.length > 0) line.append(el('small', t('ui.ai.proposal.fields', { fields: row.fields.join(' · ') })))
      if (row.moveFrom !== undefined && row.moveTo !== undefined) {
        line.append(el('small', t('ui.ai.proposal.move', { from: row.moveFrom, to: row.moveTo })))
      }
      content.append(line)
    }
    this.body.append(content)
    const applyBtn = button(t('ui.ai.proposal.apply', { n: review.rows.length }), apply, true)
    applyBtn.dataset.proposalApply = ''
    applyBtn.disabled = conflict
    const discardBtn = button(t('ui.ai.proposal.discard'), discard)
    discardBtn.dataset.proposalDiscard = ''
    this.footer.replaceChildren(applyBtn, discardBtn)
    this.refreshMinimap({ reset: true })
    this.refreshControls()
    if (this.history.length > 0) content.scrollIntoView({ block: 'start' })
    if (this.root.contains(document.activeElement) || document.activeElement === document.body) {
      (conflict ? discardBtn : applyBtn).focus({ preventScroll: true })
    }
    this.syncScrollEndButton()
  }

  submitting() {
    this.quoteEditor?.close()
    this.quotaPopover?.close(false)
    this.resetStreamState()
    this.state = 'submitting'
    this.pendingQuestion = ''
    this.pendingSteers = []
    this.stopFn = undefined
    this.currentSubmit = undefined
    this.root.dataset.state = 'submitting'
    this.composer.hidden = true
    this.footer.hidden = true
    this.footer.replaceChildren()
    this.body.replaceChildren()
    this.renderMessages()
    this.setStatus(t('ui.ai.batch.submitting'))
    this.refreshMinimap()
    this.refreshControls()
    this.syncScrollEndButton()
  }

  finish(message: string, close: () => void, id?: string, undo?: () => void) {
    this.quoteEditor?.close()
    this.quotaPopover?.close(false)
    this.resetStreamState()
    this.state = 'result'
    this.pendingQuestion = ''
    this.pendingSteers = []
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
    this.refreshMinimap({ reset: true })
    this.refreshControls()
    if (document.activeElement === document.body) actions[0]?.focus()
    this.syncScrollEndButton()
  }
}
