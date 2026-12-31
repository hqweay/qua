import { assistantDefaultTarget, assistantTargetLabel } from '../../core/ai/assistant.ts'
import type { AiTarget } from '../../core/ai/config.ts'
import { applyTodos, taskTagAvailable, todoRequest, todoSource, todoSuggestions } from '../../core/ai/extract-todos.ts'
import { EXTRACT_TODOS_RECIPE_ID } from '../../core/ai/recipe.ts'
import { tagActionsForBlock, type TagAction } from '../../core/automation/tag-actions.ts'
import { t, tEvery } from '../../core/infra/msg.ts'
import type { App } from '../../core/infra/ports.ts'
import { sameValue } from '../../core/infra/same-value.ts'
import type { KbClient } from '../../core/kb/types.ts'
import { declaredFieldIds } from '../../core/props/props.ts'
import type { Prefs } from '../../core/storage/prefs.ts'
import type { AiReviewPending } from '../../ui/overlay/ai-review.ts'
import type { TodoSelection } from '../../ui/overlay/ai-todos.ts'
import type { TxRun } from '../commands/types.ts'

interface Deps {
  kb: KbClient
  prefs: () => Prefs
  run: TxRun
  repaint: (id: string) => void
  toast: App['toast']
  available: () => boolean
  choose: (id: string, selection: TodoSelection, model: string, context: string) => void
  review: (id: string, model: string, count: number, chars: number, cancel: () => void) => AiReviewPending<TodoSelection>
  ask: (target: AiTarget, system: string, user: string, signal: AbortSignal) =>
    Promise<{ ok?: boolean; text?: string; reason?: string } | null>
  failure: (reason: string) => string
}

async function prepare(kb: KbClient, id: string): Promise<void> {
  if (!kb.childrenKnown(id)) await new Promise<void>(done => kb.ensureLoaded([id], done))
  const names = tEvery('ui.ai.todos.tag')
  await kb.prepareAlias(names)
  const missing = names.flatMap(name => {
    const state = kb.aliasState(name)
    return state.kind === 'owned' && !state.loaded ? [state.id] : []
  })
  if (missing.length) await new Promise<void>(done => kb.ensureBlockLoaded(missing, done))
  const fields = names.flatMap(name => {
    const tag = kb.findTag(name)
    return tag ? declaredFieldIds(tag).filter(id => !kb.isLoaded(id)) : []
  })
  if (fields.length) await new Promise<void>(done => kb.ensureBlockLoaded(fields, done))
}

type Binding = Pick<TagAction, 'tagId' | 'recipeId' | 'automationId'>

export function createTodoAction(d: Deps) {
  const { kb, toast } = d
  const stale = () => toast(t('ui.ai.todos.stale'), 'warn')
  const unavailable = () => toast(t('ui.ai.todos.unavailable'), 'warn')
  return function open(ids: readonly string[], binding?: Binding): void {
    const id = ids[0]
    if (!id || ids.length !== 1) return toast(t('ui.ai.todos.single'), 'warn')
    const model = () => d.available() && assistantDefaultTarget(d.prefs().ai, EXTRACT_TODOS_RECIPE_ID)
    const target = structuredClone(model())
    if (!target) return toast(t('ui.ai.noConfig'), 'warn')
    const source = () => {
      const host = kb.get(id)
      if (!host || !kb.childrenKnown(id)) return null
      if (binding && !tagActionsForBlock(kb, d.prefs(), host).some(action =>
        action.tagId === binding.tagId && action.recipeId === binding.recipeId && action.automationId === binding.automationId,
      )) return null
      return todoSource(kb, host)
    }
    void prepare(kb, id).then(() => {
      const input = source()
      if (!input) return stale()
      if (!input.records.length) return toast(t('ui.ai.todos.empty'), 'info')
      if (!taskTagAvailable(kb, input.tag)) return unavailable()
      const current = () => taskTagAvailable(kb, input.tag) && sameValue(input, source()) && sameValue(target, model())
      const label = assistantTargetLabel(d.prefs().ai, target)
      const retry = () => open(ids, binding)
      const send = async (selected: Set<string>): Promise<void> => {
        if (!current()) return stale()
        const request = todoRequest(input, selected)
        if (!request.records.length) return
        const { system, user } = request.prompt
        const controller = new AbortController()
        const pending = d.review(id, label, request.records.length + 1, system.length + user.length, () => controller.abort())
        const result = await d.ask(target, system, user, controller.signal).catch(() => null)
        if (controller.signal.aborted) return
        if (!current()) {
          pending.fail(t('ui.ai.todos.stale'), retry)
          return
        }
        if (result?.ok !== true || typeof result.text !== 'string') {
          pending.fail(d.failure(result?.reason ?? 'bad-response'), retry)
          return
        }
        const suggestions = todoSuggestions(input, request, result.text)
        if (!suggestions.length) {
          pending.fail(t('ui.ai.todos.none'), retry)
          return
        }
        pending.fill({
          rows: suggestions.map(row => ({
            id: row.id,
            text: [row.text, ...row.fields.map(field => field.label + ' · ' + field.value)].join('\n'),
          })),
          hint: t(input.tag.completion === 'status' ? 'ui.ai.todos.previewStatus' : 'ui.ai.todos.preview', { tag: input.tag.name }),
          onPick: chosen => {
            if (!current()) return stale()
            const picked = suggestions.filter(s => chosen.has(s.id))
            if (!picked.length) return
            try {
              d.run(tx => applyTodos(kb, tx, input, picked))
            } catch {
              return unavailable()
            }
            for (const row of picked) d.repaint(row.id)
            toast(t('ui.ai.todos.done', { n: String(picked.length) }), 'ok')
          },
        })
      }
      d.choose(id, {
        rows: input.records,
        hint: t('ui.ai.todos.scope', {
          tag: input.tag.name, shown: String(input.records.length), total: String(input.total), limit: String(input.recipe.budget.maxChars),
        }),
        onPick: selected => { void send(selected).catch(unavailable) },
      }, label, input.host.text)
    }).catch(unavailable)
  }
}
