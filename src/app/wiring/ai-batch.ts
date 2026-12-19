import { batchInput, BatchIssue, changedInputs, pageBatchScope, parseBatch, refreshBatch, type BatchReview, type BatchScope } from '../../core/ai/batch.ts'
import { addAssistantMaterials, type AssistantMaterialInput } from '../../core/ai/assistant-material.ts'
import {
  assistantAttachmentSourceId, attachmentConsentKey, attachmentSummaries, buildAttachmentSendSnapshot,
  cancelAttachmentConsent, confirmAttachmentConsent, formatAttachmentBytes, IDLE_ATTACHMENT_CONSENT,
  importAssistantAttachments, invalidateAttachmentConsent, requestAttachmentConsent,
  type AssistantAttachment, type AssistantAttachmentConsentState, type AssistantAttachmentImportError,
  type AssistantAttachmentRawFile, type AssistantAttachmentSendSnapshot,
} from '../../core/ai/assistant-attachments.ts'
import {
  assistantInput, assistantKind, assistantMaterialKey, assistantModelChoices, assistantPreviousRound,
  assistantRefs, assistantResolveTarget, assistantSelectedValue, assistantSourceIssue, assistantTargetKey,
  parseAssistant, type AssistantPrompt, type AssistantRound,
} from '../../core/ai/assistant.ts'
import {
  assistantPermissionAllows, assistantPermissionGrant, assistantPermissionGrantValid,
  assistantPermissionRevision, assistantPermissionRevisionCurrent, assistantPermissionSwitch,
  defaultAssistantPermission, type AssistantPermissionMode, type AssistantPermissionState,
} from '../../core/ai/assistant-permission.ts'
import type { AiPrefs } from '../../core/ai/config.ts'
import {
  reasoningCapability, reasoningSession, selectReasoningOption, type ReasoningSessionState,
} from '../../core/ai/reasoning.ts'
import { displayNameOf, displayTextOf } from '../../core/identity/alias.ts'
import { uuidv7Hex } from '../../core/model/ids.ts'
import { authoredTextOf } from '../../core/model/model.ts'
import { batchBudget } from '../../core/ai/recipe.ts'
import { t } from '../../core/infra/msg.ts'
import {
  assistantPlaceAfterTabUnmount, assistantToggleAction, type AssistantPlace,
} from '../../core/ai/assistant-place.ts'
import { BatchCard, type AssistantMaterialChip } from '../../ui/overlay/ai-batch.ts'
import type { AssistantReasoningState } from '../../ui/overlay/assistant-reasoning.ts'
import { applyBatch, type BatchWriter } from './ai-batch-write.ts'

/** 右槽共享面板与中心标签页的装配接口；会话与视图状态只住本模块。 */
export interface AssistantPlacement {
  dockOpen: () => boolean
  openDock: () => void
  dockHost: () => HTMLElement | null
  /** 打开或激活中心的助手表面 tab；由中心表面回挂 `mountTab` 才真正搬视图 */
  openTab: () => boolean
  closeTab: () => void
  tabExists: () => boolean
  tabActive: () => boolean
}

interface Deps extends Omit<BatchWriter, 'send'> {
  send?: BatchWriter['send']
  libraryId: string
  currentPage: () => string | undefined
  ai: () => AiPrefs
  ask: (target: NonNullable<ReturnType<typeof assistantResolveTarget>>, system: string, user: string, runId: string, reasoning?: string) => Promise<{ ok?: boolean; text?: string; reason?: string } | null>
  cancel: (runId: string) => void
  failure: (reason?: string) => string
  configure: () => void
  locate: (id: string) => void
  focus: () => void
  warn: (message: string) => void
  writable: () => boolean
  placement: AssistantPlacement
}

type Phase = { kind: 'input' | 'generating' | 'submitting' | 'result' | 'closed' }
  | { kind: 'review' | 'conflict'; review: BatchReview }

interface Active {
  card: BatchCard
  close: (opts?: { keepTab?: boolean }) => void
}

type Materials =
  | { kind: 'page'; pageId: string; name: string; scope: BatchScope }
  | { kind: 'explicit'; scope: BatchScope }

function attachmentImportErrorText(error: AssistantAttachmentImportError): string {
  switch (error.code) {
    case 'empty-selection': return t('ui.ai.attachments.err.emptySelection')
    case 'too-many': return t('ui.ai.attachments.err.tooMany', { count: error.count, max: error.max })
    case 'unreadable': return t('ui.ai.attachments.err.unreadable', { name: error.name })
    case 'unsupported': return t('ui.ai.attachments.err.unsupported', { name: error.name })
    case 'empty-file': return t('ui.ai.attachments.err.emptyFile', { name: error.name })
    case 'too-large':
      return t('ui.ai.attachments.err.tooLarge', {
        name: error.name,
        size: formatAttachmentBytes(error.size),
        max: formatAttachmentBytes(error.maxBytes),
      })
    case 'not-utf8': return t('ui.ai.attachments.err.notUtf8', { name: error.name })
    case 'binary': return t('ui.ai.attachments.err.binary', { name: error.name })
    case 'invalid-json': return t('ui.ai.attachments.err.invalidJson', { name: error.name })
    case 'too-long':
      return t('ui.ai.attachments.err.tooLong', {
        name: error.name, chars: error.chars, max: error.maxChars,
      })
    case 'total-too-long':
      return t('ui.ai.attachments.err.totalTooLong', { chars: error.chars, max: error.maxChars })
  }
}

export interface AssistantViewState {
  present: boolean
  open: boolean
  expanded: boolean
  place: AssistantPlace
}

export interface AssistantEntry {
  (): void
  /** 助手按钮/命令：可见（右槽共享面板或激活的助手 tab）时收起，否则显示/激活同一会话。 */
  toggle: () => void
  /** 以中心标签页打开（同一会话；无会话时先按当前页建会话）。 */
  openInTab: () => void
  /** 中心表面挂载回调：把同一实例搬进宿主，返回卸载（切走/关闭）清理。 */
  mountTab: (host: HTMLElement) => () => void
  /** 槽开关/标签页集合变化后重算可见状态，并收拢已失效的 tab 落点。 */
  refresh: () => void
  state: () => AssistantViewState
  subscribe: (listener: (state: AssistantViewState) => void) => () => void
}

export function batchEntry(d: Deps): AssistantEntry {
  let current: Active | undefined
  let place: AssistantPlace = 'hidden'
  let tabHost: HTMLElement | null = null
  let mountSeq = 0
  let observer: MutationObserver | undefined
  const listeners = new Set<(state: AssistantViewState) => void>()
  const setAssistantDom = (mode: 'dock' | 'tab' | null): void => {
    const host = d.placement.dockHost()
    if (host) {
      if (mode === 'dock') host.dataset.assistant = '1'
      else delete host.dataset.assistant
    }
    if (mode) document.body.dataset.assistant = mode
    else delete document.body.dataset.assistant
  }
  const ensureDockOpen = (): void => {
    if (!d.placement.dockOpen()) d.placement.openDock()
  }
  const stateOf = (): AssistantViewState => {
    const shown = current !== undefined && current.card.placed !== 'hidden'
    const activeTab = place === 'tab' && d.placement.tabActive()
    const open = shown && (place === 'dock' ? d.placement.dockOpen() : activeTab)
    return {
      present: current !== undefined,
      open,
      expanded: open && activeTab,
      place,
    }
  }
  const publish = () => {
    if (!listeners.size) return
    const next = stateOf()
    for (const listener of [...listeners]) listener(next)
  }
  const observe = (root: HTMLElement) => {
    observer?.disconnect()
    observer = new MutationObserver(publish)
    observer.observe(root, { attributes: true, attributeFilter: ['hidden', 'data-view'] })
  }

  function hideView(focus = true): void {
    const session = current
    if (!session || place === 'hidden') return
    const was = place
    place = 'hidden'
    setAssistantDom(null)
    if (was === 'tab') {
      mountSeq++
      tabHost = null
      session.card.parkHidden()
      d.placement.closeTab()
    } else {
      session.card.parkHidden()
    }
    if (focus) d.focus()
    publish()
  }

  function showDock(): void {
    const session = current
    if (!session) return
    const host = d.placement.dockHost()
    if (!host) return
    ensureDockOpen()
    const wasTab = place === 'tab'
    place = 'dock'
    if (wasTab) mountSeq++
    tabHost = null
    setAssistantDom('dock')
    session.card.mountIn(host, 'dock')
    session.card.focusView()
    if (wasTab) d.placement.closeTab()
    publish()
  }

  function mountTab(host: HTMLElement): () => void {
    const session = current
    if (!session) return () => {}
    const token = ++mountSeq
    tabHost = host
    place = 'tab'
    setAssistantDom('tab')
    session.card.mountIn(host, 'tab')
    session.card.focusView()
    publish()
    return () => {
      if (token !== mountSeq) return
      tabHost = null
      setAssistantDom(null)
      if (place !== 'tab' || current !== session) return
      place = assistantPlaceAfterTabUnmount(place, d.placement.tabExists())
      session.card.parkHidden()
      if (place === 'hidden') d.focus()
      publish()
    }
  }

  function openInTab(): void {
    if (!current) {
      start('tab')
      return
    }
    if (tabHost && tabHost.isConnected && d.placement.tabActive()) {
      if (place !== 'tab' || current.card.placed !== 'tab') {
        setAssistantDom('tab')
        place = 'tab'
        mountSeq++
        current.card.mountIn(tabHost, 'tab')
        current.card.focusView()
        publish()
      } else {
        current.card.focusView()
      }
      return
    }
    if (!d.placement.openTab() && place !== 'dock') showDock()
  }

  function start(target: 'dock' | 'tab'): void {
    const send = d.send
    if (!send || !d.writable() || !d.libraryId) return d.warn(t('ui.ai.batch.changed'))
    const pageId = d.currentPage()
    const page = pageId ? d.blocks.find(pageId) : undefined
    let materials: Materials
    let error = ''
    if (!page) {
      materials = { kind: 'explicit', scope: [] }
      error = t('ui.ai.batch.scope')
    } else {
      const name = displayTextOf(page) || page.id
      let scope: BatchScope = []
      if (!d.kb.childrenKnown(page.id)) {
        error = t('ui.ai.batch.scope')
      } else {
        try {
          scope = pageBatchScope(page)
        } catch (e) {
          error = t(e instanceof BatchIssue && e.code === 'limit' ? 'ui.ai.batch.pageLimit' : 'ui.ai.batch.scope')
        }
        if (!error && !scope.length) error = t('ui.ai.batch.empty')
      }
      materials = { kind: 'page', pageId: page.id, name, scope }
    }
    open(materials, error, target)
  }

  const entry = () => {
    if (current) {
      if (place === 'tab') {
        if (!d.placement.tabExists()) showDock()
        else if (!d.placement.tabActive()) openInTab()
        else current.card.focusView()
        publish()
        return
      }
      showDock()
      return
    }
    start('dock')
  }

  function open(initial: Materials, initialError: string, target: 'dock' | 'tab') {
    const send = d.send!
    let materials = initial
    const card = new BatchCard(initial.scope.length, d.focus, d.locate)
    const generation = d.blocks.swapCount
    const excluded = new Set<string>()
    let phase: Phase = { kind: 'input' }
    let round: AssistantRound | undefined
    let closed = false
    let permission: AssistantPermissionState = defaultAssistantPermission()
    let cancelGenerating: (() => void) | undefined
    let selectedModel: string | undefined
    let selectedReasoning: ReasoningSessionState = { target: '', selected: '' }
    let displayedTarget: string
    let attachments: AssistantAttachment[] = []
    let attachmentError = ''
    let consent: AssistantAttachmentConsentState = IDLE_ATTACHMENT_CONSENT

    const aiNow = () => d.ai()
    const targetNow = () => assistantResolveTarget(aiNow(), selectedModel)
    const reasoningNow = (): AssistantReasoningState | null => {
      const target = targetNow()
      if (!target) {
        selectedReasoning = reasoningSession(selectedReasoning, '', null)
        return null
      }
      const capability = reasoningCapability(target.config.baseUrl, target.model)
      selectedReasoning = reasoningSession(selectedReasoning, assistantTargetKey(target), capability)
      return { capability, selected: selectedReasoning.selected }
    }
    const selectReasoning = (value: string) => {
      const current = reasoningNow()
      if (current) selectedReasoning = selectReasoningOption(selectedReasoning, value, current.capability)
    }

    const close = (opts?: { keepTab?: boolean }) => {
      if (phase.kind === 'submitting' || current !== session) return
      closed = true
      cancelGenerating = undefined
      phase = { kind: 'closed' }
      const keepTab = opts?.keepTab === true && place === 'tab' && tabHost !== null
      if (place === 'tab') {
        if (keepTab) {
          current = undefined
          observer?.disconnect()
          observer = undefined
          card.remove(false)
        } else {
          place = 'hidden'
          mountSeq++
          tabHost = null
          setAssistantDom(null)
          current = undefined
          observer?.disconnect()
          observer = undefined
          card.remove(true)
          d.placement.closeTab()
        }
      } else {
        if (place === 'dock') setAssistantDom(null)
        place = 'hidden'
        current = undefined
        observer?.disconnect()
        observer = undefined
        card.remove(!keepTab)
      }
      publish()
    }
    const valid = () => !closed && current === session && d.writable() && generation === d.blocks.swapCount

    const recipient = (question: string) => {
      const target = targetNow()
      if (!target) {
        displayedTarget = ''
        return ''
      }
      displayedTarget = JSON.stringify(target)
      let host: string
      try {
        host = new URL(target.config.baseUrl).origin
      } catch {
        host = target.config.baseUrl
      }
      return t(assistantKind(question) === 'batch' ? 'ui.ai.batch.recipient' : 'ui.ai.assistant.recipient', { model: target.model, host })
    }

    const realText = (id: string) => {
      const block = d.blocks.find(id)
      return block ? authoredTextOf(block) : undefined
    }
    const materialText = (id: string) => {
      const text = realText(id)
      if (text === undefined) return undefined
      return text.length > batchBudget.maxChars ? t('ui.ai.batch.limit') : text
    }

    const sourceName = (id: string) => {
      const block = d.kb.get(id) ?? d.blocks.find(id)
      if (!block) return id
      const name = displayNameOf(block).replace(/\s+/g, ' ').trim()
      if (name) return name
      const text = authoredTextOf(block).replace(/\s+/g, ' ').trim()
      return text || id
    }
    const chipsNow = (): AssistantMaterialChip[] => materials.kind === 'page'
      ? [{
          id: materials.pageId,
          kind: 'page',
          name: t('ui.ai.batch.currentPage', { name: materials.name }),
          tip: t('ui.ai.batch.page', { name: materials.name }),
        }]
      : materials.scope.map(({ id }) => {
          const name = sourceName(id)
          return { id, kind: 'block', name, tip: name }
        })
    const currentPageId = () => materials.kind === 'page' ? materials.pageId : undefined

    const attachmentRecipient = (target: NonNullable<ReturnType<typeof targetNow>>) => {
      let host: string
      try {
        host = new URL(target.config.baseUrl).origin
      } catch {
        host = target.config.baseUrl
      }
      return { model: target.model, host }
    }
    const noteKeyNow = () => JSON.stringify({
      page: currentPageId(),
      sources: materials.scope.map(({ id }) => [id, realText(id) ?? '']),
    })
    const makeAttachmentSnapshot = (question: string): AssistantAttachmentSendSnapshot | null => {
      const target = targetNow()
      if (!target) return null
      return buildAttachmentSendSnapshot({
        targetKey: assistantTargetKey(target),
        recipient: attachmentRecipient(target),
        question,
        noteKey: noteKeyNow(),
        noteCount: materials.scope.length,
        attachments,
      })
    }

    function removeMaterial(id: string): boolean {
      if (closed) return false
      if (phase.kind !== 'input') {
        d.warn(t('ui.ai.batch.locked'))
        return false
      }
      if (!valid()) {
        d.warn(t('ui.ai.batch.changed'))
        return false
      }
      if (materials.kind === 'page') {
        if (id !== materials.pageId) return false
        materials = { kind: 'explicit', scope: [] }
      } else {
        const next = materials.scope.filter(source => source.id !== id)
        if (next.length === materials.scope.length) return false
        materials = { kind: 'explicit', scope: next }
      }
      consent = invalidateAttachmentConsent(consent)
      round = undefined
      excluded.clear()
      compose()
      return true
    }

    function addMaterial(detail: unknown): boolean {
      if (closed) return false
      if (phase.kind !== 'input') {
        d.warn(t('ui.ai.batch.locked'))
        return false
      }
      if (!valid()) {
        d.warn(t('ui.ai.batch.changed'))
        return false
      }
      const current: AssistantMaterialInput = materials.kind === 'page' ? { kind: 'page' } : materials
      let result: ReturnType<typeof addAssistantMaterials>
      try {
        result = addAssistantMaterials(d.kb, current, detail)
      } catch {
        compose(t('ui.ai.batch.addInvalid'))
        return false
      }
      if (!result.ok) {
        const key = result.error === 'limit' ? 'ui.ai.batch.materialLimit'
          : result.error === 'empty' ? 'ui.ai.batch.addEmpty'
            : result.error === 'scope' ? 'ui.ai.batch.scope' : 'ui.ai.batch.addInvalid'
        compose(t(key))
        return false
      }
      materials = { kind: 'explicit', scope: result.scope }
      consent = invalidateAttachmentConsent(consent)
      round = undefined
      excluded.clear()
      compose()
      return true
    }

    const assistantError = (e: unknown) => {
      if (e instanceof BatchIssue) {
        if (e.code === 'limit') {
          return attachments.length > 0 ? t('ui.ai.attachments.sendLimit') : t('ui.ai.batch.limit')
        }
        if (e.code === 'scope') return t('ui.ai.batch.scope')
        if (e.code === 'tag') return t('ui.ai.batch.tag')
        if (e.code === 'changed') return t('ui.ai.batch.changed')
      }
      return t('ui.ai.assistant.invalid')
    }

    const compose = (error = '', retry?: { question: string; review: BatchReview }) => {
      if (closed) return
      cancelGenerating = undefined
      phase = { kind: 'input' }
      const snapshot = materials.scope.map(({ id }) => ({ id, text: materialText(id) ?? '' }))
      const totalSources = materials.scope.length + attachments.length
      card.compose(chipsNow(), materials.scope.length, recipient, q => {
        if (snapshot.some(m => m.text !== materialText(m.id))) {
          consent = invalidateAttachmentConsent(consent)
          return compose(t('ui.ai.batch.materialChanged'))
        }
        if (attachments.length > 0) {
          if (assistantKind(q) === 'batch') {
            consent = invalidateAttachmentConsent(consent)
            return compose(t('ui.ai.attachments.readOnly'))
          }
          const request = makeAttachmentSnapshot(q)
          if (!request) return compose(t('ui.ai.batch.changed'))
          consent = requestAttachmentConsent(request)
          compose()
          return
        }
        if (assistantKind(q) === 'batch') {
          void preview(q, { kind: 'send', previous: retry?.question === q ? retry.review : undefined })
        } else {
          void askQuestion(q)
        }
      }, () => { hideView(); d.configure() }, removeMaterial, error, totalSources)
    }

    function selectPermission(mode: AssistantPermissionMode): void {
      if (mode !== 'read' && mode !== 'collab') return
      if (mode === permission.mode) return
      // 提交中不切换权限：在途提交不能被假取消，已提交回执与撤销继续用同一授权。
      if (closed || phase.kind === 'submitting' || phase.kind === 'closed') return
      permission = assistantPermissionSwitch(permission, mode)
      consent = invalidateAttachmentConsent(consent)
      if (phase.kind === 'review' || phase.kind === 'conflict') {
        excluded.clear()
        round = undefined
        compose(t('ui.ai.permission.invalidated'))
        return
      }
      if (phase.kind === 'generating') {
        const cancel = cancelGenerating
        cancelGenerating = undefined
        compose(t('ui.ai.permission.invalidated'))
        cancel?.()
        return
      }
      if (phase.kind === 'input') compose()
    }

    function importAttachments(files: readonly AssistantAttachmentRawFile[]): void {
      if (closed) return
      if (phase.kind !== 'input') {
        d.warn(t('ui.ai.batch.locked'))
        return
      }
      if (!valid()) {
        d.warn(t('ui.ai.batch.changed'))
        return
      }
      consent = invalidateAttachmentConsent(consent)
      const result = importAssistantAttachments(attachments, files)
      if (!result.ok) {
        attachmentError = attachmentImportErrorText(result.error)
        compose()
        return
      }
      attachments = result.attachments
      attachmentError = ''
      round = undefined
      excluded.clear()
      compose()
    }

    function removeAttachment(id: string): void {
      if (closed) return
      if (phase.kind !== 'input') {
        d.warn(t('ui.ai.batch.locked'))
        return
      }
      if (!valid()) {
        d.warn(t('ui.ai.batch.changed'))
        return
      }
      const next = attachments.filter(item => item.id !== id)
      if (next.length === attachments.length) return
      attachments = next
      attachmentError = ''
      consent = invalidateAttachmentConsent(consent)
      round = undefined
      excluded.clear()
      compose()
    }

    function confirmAttachmentSend(): void {
      if (closed || phase.kind !== 'input' || consent.status !== 'pending') return
      const snapshot = consent.snapshot
      const current = makeAttachmentSnapshot(snapshot.question)
      const result = confirmAttachmentConsent(consent, current ? attachmentConsentKey(current) : '')
      consent = result.state
      if (!result.allowed || !valid()) {
        if (!closed) compose(t('ui.ai.attachments.confirmInvalid'))
        return
      }
      void askQuestion(snapshot.question)
    }

    function cancelAttachmentSend(): void {
      if (consent.status === 'idle') return
      consent = cancelAttachmentConsent(consent)
      if (!closed) compose()
    }

    function invalidateAttachmentSend(): void {
      consent = invalidateAttachmentConsent(consent)
    }

    const preview = async (question: string, action: { kind: 'send'; previous: BatchReview | undefined }
      | { kind: 'refresh'; previous: BatchReview }) => {
      if (action.kind === 'send' ? phase.kind !== 'input' : phase.kind !== 'conflict' || phase.review !== action.previous) return
      const grant = assistantPermissionGrant(permission)
      if (!assistantPermissionAllows(permission, 'batch') || grant === null) {
        return compose(t('ui.ai.permission.readOnlyBlocked'))
      }
      if (attachments.length > 0) {
        consent = invalidateAttachmentConsent(consent)
        return compose(t('ui.ai.attachments.readOnly'))
      }
      const { previous } = action
      const target = targetNow()
      if (!target || !valid()) return compose(t('ui.ai.batch.changed'))
      const model = JSON.stringify(target)
      if (displayedTarget !== model) return compose(t('ui.ai.batch.changed'))
      const authorized = () => valid() && assistantPermissionGrantValid(permission, grant)
        && JSON.stringify(targetNow()) === model
      const frozenReasoning = action.kind === 'send' ? reasoningNow()?.selected ?? '' : ''
      const run = phase = { kind: 'generating' }
      try {
        const included = assistantRefs(materials.scope)
        if (!included.length) return compose(t('ui.ai.batch.scope'))
        if (included.some(source => assistantSourceIssue(d.kb, source, currentPageId()))) {
          return compose(t('ui.ai.batch.scope'))
        }
        round = undefined
        const input = batchInput(d.kb, included, question, previous?.input.tag.id)
        let review: BatchReview
        if (action.kind === 'refresh') {
          const refreshed = refreshBatch(input, action.previous)
          if (!refreshed) return compose(t('ui.ai.batch.reanalyze'), { question, review: action.previous })
          review = refreshed
        } else {
          const runId = uuidv7Hex()
          cancelGenerating = () => d.cancel(runId)
          card.generating(included.length, () => {
            if (phase !== run) return
            cancelGenerating = undefined
            compose()
            d.cancel(runId)
          })
          const reply = await d.ask(target, input.prompt.system, input.prompt.user, runId, frozenReasoning || undefined)
          if (phase !== run) return
          cancelGenerating = undefined
          if (!authorized()) return compose(t('ui.ai.batch.changed'))
          if (!reply?.ok || typeof reply.text !== 'string') return compose(d.failure(reply?.reason))
          review = parseBatch(input, reply.text)
          if (previous) {
            const changed = new Set(changedInputs(d.kb, previous.input))
            if (!changed.has(input.tag.id) && input.defs.every(def => !changed.has(def.id))) {
              review.rows = review.rows.map(row => changed.has(row.id) ? row :
                previous.rows.find(old => old.id === row.id) ?? row)
            }
          }
        }
        const present = (conflicts: string[], stale = false) => {
          phase = { kind: conflicts.length ? 'conflict' : 'review', review }
          card.review(review, excluded, conflicts, () => void submit(),
            stale ? null : () => void preview(question, { kind: 'refresh', previous: review }), () => compose(), close)
        }
        const submit = async () => {
          if (phase.kind !== 'review' || phase.review !== review) return
          if (!authorized()) return compose(t('ui.ai.batch.changed'))
          phase = { kind: 'submitting' }
          card.submitting()
          const result = await applyBatch({ ...d, send }, structuredClone(review), new Set(excluded),
            d.libraryId, uuidv7Hex(), authorized).catch(() => ({ status: 'unknown' as const }))
          if (result.status === 'conflict') {
            if (!authorized()) return compose(t('ui.ai.batch.changed'))
            const local = changedInputs(d.kb, input, result.ids)
            return present(result.ids, local.length !== result.ids.length)
          }
          phase = { kind: 'result' }
          if (result.status !== 'applied') {
            card.finish(t(result.status === 'failed' ? 'ui.ai.batch.failed' : 'ui.ai.batch.unknown'), close, review.rows[0]?.id)
            return
          }
          card.finish(t('ui.ai.batch.applied', { n: result.ids.length }), close, result.ids[0], async () => {
            if (phase.kind !== 'result') return
            phase = { kind: 'submitting' }
            card.submitting()
            const ok = await result.undo().catch(() => false)
            phase = { kind: 'result' }
            card.finish(t(ok ? 'ui.ai.batch.undone' : 'ui.ai.batch.undoUnavailable'), close, result.ids[0])
          })
        }
        present(changedInputs(d.kb, input))
      } catch (e) {
        if (phase === run) compose(t(e instanceof BatchIssue ? `ui.ai.batch.${e.code}` : 'ui.ai.batch.invalid'))
      }
    }

    const askQuestion = async (question: string) => {
      if (phase.kind !== 'input') return
      const target = targetNow()
      if (!target || !valid()) return compose(t('ui.ai.batch.changed'))
      const model = JSON.stringify(target)
      if (displayedTarget !== model) return compose(t('ui.ai.batch.changed'))
      const revision = assistantPermissionRevision(permission)
      const authorized = () => valid() && assistantPermissionRevisionCurrent(permission, revision)
        && JSON.stringify(targetNow()) === model

      const included = assistantRefs(materials.scope)
      const pageId = currentPageId()
      let input: AssistantPrompt
      try {
        if (!included.length && !attachments.length) return compose(t('ui.ai.batch.scope'))
        if (included.some(source => assistantSourceIssue(d.kb, source, pageId))) {
          return compose(t('ui.ai.batch.scope'))
        }
        const real = included.map(({ ref, id }) => ({ ref, id, text: realText(id) }))
        if (real.some(source => source.text === undefined)) return compose(t('ui.ai.batch.changed'))
        const noteSources = real.map(({ ref, id, text }) => ({ ref, id, text: text! }))
        const attachmentSources = attachments.map((attachment, index) => ({
          ref: String(noteSources.length + index + 1),
          id: assistantAttachmentSourceId(attachment.id),
          text: attachment.text,
          name: attachment.name,
          attachment: true as const,
        }))
        const sources = [...noteSources, ...attachmentSources]
        const material = sources.map(({ id, text }) => ({ id, text }))
        const previous = assistantPreviousRound(round, target, material)
        if (round && !previous) round = undefined
        input = assistantInput(sources, question, previous)
      } catch (e) {
        return compose(assistantError(e))
      }

      const material = input.sources.map(({ id, text }) => ({ id, text }))
      const frozenReasoning = reasoningNow()?.selected ?? ''
      const run = phase = { kind: 'generating' }
      const runId = uuidv7Hex()
      cancelGenerating = () => d.cancel(runId)
      card.generating(input.sources.length, () => {
        if (phase !== run) return
        cancelGenerating = undefined
        compose()
        d.cancel(runId)
      }, input.sources.filter(source => source.attachment === true).length)
      try {
        const reply = await d.ask(target, input.prompt.system, input.prompt.user, runId, frozenReasoning || undefined)
        if (phase !== run) return
        cancelGenerating = undefined
        if (!authorized()) return compose(t('ui.ai.batch.changed'))
        if (!reply?.ok || typeof reply.text !== 'string') return compose(d.failure(reply?.reason))
        const stale = input.sources.some(source => {
          if (source.attachment === true) {
            const currentAttachment = attachments.find(item => assistantAttachmentSourceId(item.id) === source.id)
            return !currentAttachment || currentAttachment.name !== source.name || currentAttachment.text !== source.text
          }
          const from = included.find(entry => entry.id === source.id)
          return !from || assistantSourceIssue(d.kb, from, pageId) !== null || realText(source.id) !== source.text
        })
        if (stale) return compose(t('ui.ai.batch.changed'))
        const parsed = parseAssistant(input, reply.text)
        const answer = parsed.found ? parsed.answer : t('ui.ai.assistant.notFound')
        round = {
          question: input.question,
          answer,
          target: assistantTargetKey(target),
          material: assistantMaterialKey(material),
        }
        card.answer(input.question, answer, parsed.sources)
        compose()
      } catch (e) {
        if (phase === run) compose(assistantError(e))
      }
    }

    const session: Active = {
      card,
      close: opts => close(opts),
    }
    current = session
    observe(card.rootEl)
    card.bindAssistant({
      restart: () => {
        if (phase.kind !== 'input' && phase.kind !== 'result') return
        const keep = place === 'tab' && tabHost !== null
        close({ keepTab: keep })
        start(keep ? 'tab' : 'dock')
      },
      configure: () => { hideView(); d.configure() },
      expand: () => openInTab(),
      backToDock: () => showDock(),
      collapse: () => hideView(),
      models: () => assistantModelChoices(aiNow()).map(({ value, label }) => ({ value, label })),
      selected: () => assistantSelectedValue(aiNow(), selectedModel),
      select: value => {
        selectedModel = value || undefined
        consent = invalidateAttachmentConsent(consent)
      },
      addMaterial,
      reasoning: reasoningNow,
      selectReasoning,
      permission: () => permission,
      selectPermission,
      attachments: () => ({
        items: attachmentSummaries(attachments),
        error: attachmentError,
        consent,
      }),
      importAttachments,
      removeAttachment,
      confirmAttachmentSend,
      cancelAttachmentSend,
      invalidateAttachmentSend,
    })
    compose(initialError)
    if (target === 'tab') {
      if (tabHost && tabHost.isConnected) {
        setAssistantDom('tab')
        place = 'tab'
        card.mountIn(tabHost, 'tab')
        card.focusView()
        publish()
      } else if (!d.placement.openTab()) {
        showDock()
      } else if (place !== 'tab') {
        showDock()
      }
    } else {
      showDock()
    }
  }

  const toggle = () => {
    const action = assistantToggleAction({
      session: current !== undefined,
      place,
      dockOpen: d.placement.dockOpen(),
      tabExists: d.placement.tabExists(),
      tabActive: d.placement.tabActive(),
    })
    switch (action) {
      case 'create':
        start('dock')
        return
      case 'collapse':
        hideView()
        return
      case 'show-dock':
        showDock()
        return
      case 'activate-tab':
        openInTab()
        return
    }
  }

  const refresh = () => {
    if (current && place === 'tab' && !d.placement.tabExists()) {
      mountSeq++
      tabHost = null
      place = 'hidden'
      current.card.parkHidden()
    }
    publish()
  }

  return Object.assign(entry, {
    toggle,
    openInTab,
    mountTab,
    refresh,
    state: stateOf,
    subscribe: (listener: (state: AssistantViewState) => void) => {
      listeners.add(listener)
      listener(stateOf())
      return () => { listeners.delete(listener) }
    },
  })
}
