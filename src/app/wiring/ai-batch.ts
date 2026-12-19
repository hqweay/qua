import { batchInput, batchScope, BatchIssue, changedInputs, pageBatchScope, parseBatch, refreshBatch, type BatchReview, type BatchScope } from '../../core/ai/batch.ts'
import {
  assistantInput, assistantKind, assistantMaterialKey, assistantModelChoices, assistantPreviousRound,
  assistantRefs, assistantResolveTarget, assistantSelectedValue, assistantSourceIssue, assistantTargetKey,
  parseAssistant, type AssistantPrompt, type AssistantRound,
} from '../../core/ai/assistant.ts'
import type { AiPrefs } from '../../core/ai/config.ts'
import { displayNameOf } from '../../core/identity/alias.ts'
import { uuidv7Hex } from '../../core/model/ids.ts'
import { authoredTextOf } from '../../core/model/model.ts'
import { batchBudget } from '../../core/ai/recipe.ts'
import { t } from '../../core/infra/msg.ts'
import { BatchCard } from '../../ui/overlay/ai-batch.ts'
import { applyBatch, type BatchWriter } from './ai-batch-write.ts'

interface Deps extends Omit<BatchWriter, 'send'> {
  send?: BatchWriter['send']
  libraryId: string
  currentPage: () => string | undefined
  selectionIds: () => readonly string[]
  ai: () => AiPrefs
  ask: (target: NonNullable<ReturnType<typeof assistantResolveTarget>>, system: string, user: string, runId: string) => Promise<{ ok?: boolean; text?: string; reason?: string } | null>
  cancel: (runId: string) => void
  failure: (reason?: string) => string
  configure: () => void
  locate: (id: string) => void
  focus: () => void
  warn: (message: string) => void
  writable: () => boolean
}

type Phase = { kind: 'input' | 'generating' | 'submitting' | 'result' | 'closed' }
  | { kind: 'review' | 'conflict'; review: BatchReview }

interface Active {
  card: BatchCard
  contextKey: string
  canReplace: () => boolean
  fold: (collapsed: boolean) => void
  close: () => void
}

export function batchEntry(d: Deps) {
  let current: Active | undefined

  const entry = (ids: readonly string[]) => {
    if (!ids.length && current) {
      current.fold(false)
      return
    }
    const send = d.send
    if (!send || !d.writable() || !d.libraryId) return d.warn(t('ui.ai.batch.changed'))

    if (ids.length) {
      let scope: BatchScope
      try {
        scope = batchScope(d.kb, ids)
      } catch (e) {
        return d.warn(t(e instanceof BatchIssue && e.code === 'limit' ? 'ui.ai.batch.limit' : 'ui.ai.batch.scope'))
      }
      const contextKey = 'sel:' + scope.map(source => source.id).join('\u0000')
      if (current) {
        if (current.contextKey === contextKey) {
          current.fold(false)
          return
        }
        if (!current.canReplace()) {
          current.fold(false)
          d.warn(t('ui.ai.batch.pendingProposal'))
          return
        }
        current.close()
      }
      if (scope.length > batchBudget.maxBlocks) {
        open([], undefined, contextKey, t('ui.ai.batch.limit'))
        return
      }
      open(scope, undefined, contextKey, '')
      return
    }

    const pageId = d.currentPage()
    const page = pageId ? d.blocks.find(pageId) : undefined
    const pageMeta = page && { id: page.id, name: displayNameOf(page) || page.id }
    const contextKey = 'page:' + (page?.id ?? '')
    if (!page || !d.blocks.childrenKnown(page.id)) {
      open([], pageMeta, contextKey, t('ui.ai.batch.scope'))
      return
    }
    let scope: BatchScope = []
    let error = ''
    try {
      scope = pageBatchScope(page)
    } catch (e) {
      error = t(e instanceof BatchIssue && e.code === 'limit' ? 'ui.ai.batch.pageLimit' : 'ui.ai.batch.scope')
    }
    if (!error && !scope.length) error = t('ui.ai.batch.empty')
    open(scope, pageMeta, contextKey, error)
  }

  function open(
    scope: BatchScope,
    pageMeta: { id: string; name: string } | undefined,
    contextKey: string,
    initialError: string,
  ) {
    const send = d.send!
    const sourceEntries = assistantRefs(scope)
    const card = new BatchCard(scope.length, d.focus, d.locate, pageMeta)
    const generation = d.blocks.swapCount
    const excluded = new Set<string>()
    const omitted = new Set<string>()
    let phase: Phase = { kind: 'input' }
    let round: AssistantRound | undefined
    let closed = false
    let selectedModel: string | undefined
    let displayedTarget: string

    const aiNow = () => d.ai()
    const targetNow = () => assistantResolveTarget(aiNow(), selectedModel)

    const close = () => {
      if (phase.kind === 'submitting' || current !== session) return
      closed = true
      phase = { kind: 'closed' }
      current = undefined
      card.remove()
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

    const assistantError = (e: unknown) => {
      if (e instanceof BatchIssue) {
        if (e.code === 'limit') return t('ui.ai.batch.limit')
        if (e.code === 'scope') return t('ui.ai.batch.scope')
        if (e.code === 'tag') return t('ui.ai.batch.tag')
        if (e.code === 'changed') return t('ui.ai.batch.changed')
      }
      return t('ui.ai.assistant.invalid')
    }

    const compose = (error = '', retry?: { question: string; review: BatchReview }) => {
      if (closed) return
      phase = { kind: 'input' }
      const material = sourceEntries.map(({ id }) => ({ id, text: materialText(id) ?? '' }))
      card.compose(material, omitted, recipient, q => {
        if (material.some(m => !omitted.has(m.id) && m.text !== materialText(m.id))) {
          return compose(t('ui.ai.batch.materialChanged'))
        }
        if (assistantKind(q) === 'batch') {
          void preview(q, { kind: 'send', previous: retry?.question === q ? retry.review : undefined })
        } else {
          void askQuestion(q)
        }
      }, () => { card.fold(true); d.configure() }, close, error)
    }

    const preview = async (question: string, action: { kind: 'send'; previous: BatchReview | undefined }
      | { kind: 'refresh'; previous: BatchReview }) => {
      if (action.kind === 'send' ? phase.kind !== 'input' : phase.kind !== 'conflict' || phase.review !== action.previous) return
      const { previous } = action
      const target = targetNow()
      if (!target || !valid()) return compose(t('ui.ai.batch.changed'))
      const model = JSON.stringify(target)
      if (displayedTarget !== model) return compose(t('ui.ai.batch.changed'))
      const authorized = () => valid() && JSON.stringify(targetNow()) === model
      const run = phase = { kind: 'generating' }
      try {
        const included = sourceEntries.filter(source => !omitted.has(source.id))
        for (const id of omitted) excluded.delete(id)
        if (!included.length) return compose(t('ui.ai.batch.scope'))
        if (included.some(source => assistantSourceIssue(d.kb, source, pageMeta?.id))) {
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
          card.generating(included.length, () => {
            if (phase !== run) return
            compose()
            d.cancel(runId)
          })
          const reply = await d.ask(target, input.prompt.system, input.prompt.user, runId)
          if (phase !== run) return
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
      const authorized = () => valid() && JSON.stringify(targetNow()) === model

      const included = sourceEntries.filter(source => !omitted.has(source.id))
      let input: AssistantPrompt
      try {
        if (!included.length) return compose(t('ui.ai.batch.scope'))
        if (included.some(source => assistantSourceIssue(d.kb, source, pageMeta?.id))) {
          return compose(t('ui.ai.batch.scope'))
        }
        const real = included.map(({ ref, id }) => ({ ref, id, text: realText(id) }))
        if (real.some(source => source.text === undefined)) return compose(t('ui.ai.batch.changed'))
        const material = real.map(({ id, text }) => ({ id, text: text! }))
        const previous = assistantPreviousRound(round, target, material)
        if (round && !previous) round = undefined
        input = assistantInput(real.map(({ ref, id, text }) => ({ ref, id, text: text! })), question, previous)
      } catch (e) {
        return compose(assistantError(e))
      }

      const material = input.sources.map(({ id, text }) => ({ id, text }))
      const run = phase = { kind: 'generating' }
      const runId = uuidv7Hex()
      card.generating(included.length, () => {
        if (phase !== run) return
        compose()
        d.cancel(runId)
      })
      try {
        const reply = await d.ask(target, input.prompt.system, input.prompt.user, runId)
        if (phase !== run) return
        if (!authorized()) return compose(t('ui.ai.batch.changed'))
        if (!reply?.ok || typeof reply.text !== 'string') return compose(d.failure(reply?.reason))
        const stale = input.sources.some(source => {
          const from = sourceEntries.find(entry => entry.id === source.id)
          return !from || assistantSourceIssue(d.kb, from, pageMeta?.id) !== null || realText(source.id) !== source.text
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
      contextKey,
      canReplace: () => phase.kind === 'input',
      fold: collapsed => card.fold(collapsed),
      close: () => close(),
    }
    current = session
    card.bindAssistant({
      restart: () => {
        if (phase.kind === 'generating' || phase.kind === 'submitting') return
        let next: readonly string[] = d.selectionIds()
        if (next.length) {
          try {
            batchScope(d.kb, next)
          } catch {
            next = []
          }
        }
        close()
        entry(next)
      },
      configure: () => { card.fold(true); d.configure() },
      models: () => assistantModelChoices(aiNow()).map(({ value, label }) => ({ value, label })),
      selected: () => assistantSelectedValue(aiNow(), selectedModel),
      select: value => { selectedModel = value || undefined },
    })
    compose(initialError)
  }

  return entry
}
