import { batchInput, batchScope, BatchIssue, changedInputs, parseBatch, type BatchReview } from '../../core/ai/batch.ts'
import { uuidv7Hex } from '../../core/model/ids.ts'
import { authoredTextOf } from '../../core/model/model.ts'
import { batchBudget } from '../../core/ai/recipe.ts'
import type { AiTarget } from '../../core/ai/config.ts'
import { t } from '../../core/infra/msg.ts'
import { BatchCard } from '../../ui/overlay/ai-batch.ts'
import { applyBatch, type BatchWriter } from './ai-batch-write.ts'

interface Deps extends Omit<BatchWriter, 'send'> {
  send?: BatchWriter['send']
  libraryId: string
  target: () => AiTarget | null
  ask: (target: AiTarget, system: string, user: string, runId: string) => Promise<{ ok?: boolean; text?: string; reason?: string } | null>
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

export function batchEntry(d: Deps) {
  let current: BatchCard | undefined
  return (ids: readonly string[]) => {
    if (current) {
      current.fold(false)
      return
    }
    const send = d.send
    if (!send || !d.writable() || !d.libraryId) return d.warn(t('ui.ai.batch.changed'))
    let scope
    try {
      scope = batchScope(d.kb, ids)
    } catch {
      return d.warn(t('ui.ai.batch.scope'))
    }
    const sources = scope
    if (sources.length > batchBudget.maxBlocks) return d.warn(t('ui.ai.batch.limit'))
    const card = new BatchCard(scope.length, d.focus, d.locate)
    current = card
    const generation = d.blocks.swapCount
    const excluded = new Set<string>()
    let phase: Phase = { kind: 'input' }
    const close = () => {
      if (phase.kind === 'submitting' || current !== card) return
      phase = { kind: 'closed' }
      current = undefined
      card.remove()
    }
    const valid = () => current === card && d.writable() && generation === d.blocks.swapCount
    let displayedTarget: string
    const recipient = () => {
      const target = d.target()
      displayedTarget = JSON.stringify(target)
      return target ? t('ui.ai.batch.recipient', { model: target.model, host: new URL(target.config.baseUrl).origin }) : ''
    }
    const compose = (error = '') => {
      phase = { kind: 'input' }
      const material = sources.map(({ id }) => {
        const b = d.kb.get(id)
        const text = b ? authoredTextOf(b) : ''
        return { id, text: text.length > batchBudget.maxChars ? t('ui.ai.batch.limit') : text }
      })
      card.compose(material, recipient, q => void ask(q), () => { card.fold(true); d.configure() }, close, error)
    }
    const ask = async (question: string, previous?: BatchReview) => {
      if (phase.kind !== 'input' && phase.kind !== 'conflict') return
      const target = d.target()
      if (!target || !valid()) return compose(t('ui.ai.batch.changed'))
      const model = JSON.stringify(target)
      if (displayedTarget !== model) return compose(t('ui.ai.batch.changed'))
      const authorized = () => valid() && JSON.stringify(d.target()) === model
      const run = phase = { kind: 'generating' }
      try {
        const input = batchInput(d.kb, sources, question, previous?.input.tag.id)
        const runId = uuidv7Hex()
        card.generating(sources.length, () => {
          if (phase !== run) return
          compose()
          d.cancel(runId)
        })
        const reply = await d.ask(target, input.prompt.system, input.prompt.user, runId)
        if (phase !== run) return
        if (!authorized()) return compose(t('ui.ai.batch.changed'))
        if (!reply?.ok || typeof reply.text !== 'string') return compose(d.failure(reply?.reason))
        const review = parseBatch(input, reply.text)
        if (previous) {
          const changed = new Set(changedInputs(d.kb, previous.input))
          if (!changed.has(input.tag.id) && input.defs.every(def => !changed.has(def.id))) {
            review.rows = review.rows.map(row => changed.has(row.id) ? row :
              previous.rows.find(old => old.id === row.id) ?? row)
          }
        }
        const present = (conflicts: string[], stale = false) => {
          phase = { kind: conflicts.length ? 'conflict' : 'review', review }
          card.review(review, excluded, conflicts, () => void submit(),
            stale ? null : () => void ask(question, review), () => compose(), close)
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
    compose()
  }
}
