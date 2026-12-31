import type { AutomationStep } from '../automation/automation.ts'
import { runStepsInTx, stepContextOf } from '../automation/run.ts'
import { hasTag } from '../identity/tags.ts'
import { t, tEvery } from '../infra/msg.ts'
import { ensureTodoCheckInTx } from '../kb/ensure-todo-check.ts'
import type { KbClient, Tx } from '../kb/types.ts'
import { authoredTextOf, blockTypeOf, DEFAULT_BLOCK_TYPE, hasIdentity, isDeleted, type Block } from '../model/model.ts'
import {
  cardinalityOf, declaredFieldIds, hasValue, isChecklistBlock, ownPropIds, propKindOf, propLabel,
  setChecklistState, TASK_STATUS_PROP_ID,
} from '../props/props.ts'
import { embedTargetId } from '../views/embed.ts'
import { parseApplySteps } from './apply-steps.ts'
import { supportedBatchValue, writableBatchField } from './batch.ts'
import { extractTodosRecipe, renderAiRecipePrompt } from './recipe.ts'

function taskFields(kb: KbClient, tag: Block): Block[] {
  const owners = tEvery('ui.ai.todos.owner')
  const dates = [...tEvery('ui.ai.todos.date'), ...tEvery('ui.ai.todos.due')]
  const fields = declaredFieldIds(tag).flatMap(id => {
    const def = kb.get(id)
    if (!def || !writableBatchField(def, tag) || cardinalityOf(def) !== 'one') return []
    const kind = propKindOf(def)
    const label = propLabel(def)
    if ((kind === 'text' && owners.includes(label)) || (kind === 'date' && dates.includes(label))) {
      return [structuredClone({ ...def, children: [] })]
    }
    return []
  })
  return fields.filter(def => fields.filter(d => propKindOf(d) === propKindOf(def)).length === 1)
}

function completionFor(tag?: Block): 'status' | 'checkbox' {
  return tag && declaredFieldIds(tag).includes(TASK_STATUS_PROP_ID) ? 'status' : 'checkbox'
}

export function todoSource(kb: KbClient, host: Block) {
  const names = tEvery('ui.ai.todos.tag')
  const tags = names.flatMap(name => {
    const tag = kb.findTag(name)
    return tag ? [{ name, id: tag.id, tag }] : []
  })
  const task = tags[0]
  const defs = task ? taskFields(kb, task.tag) : []
  const recipe = extractTodosRecipe()
  const { maxBlocks, maxChars } = recipe.budget
  const records = []
  let total = 0
  for (const b of kb.children(host.id)) {
    if (isDeleted(b) || hasIdentity(b) || embedTargetId(b) || blockTypeOf(b) !== DEFAULT_BLOCK_TYPE) continue
    if (isChecklistBlock(b) || hasValue(b, TASK_STATUS_PROP_ID) || ownPropIds(b).includes(TASK_STATUS_PROP_ID)
      || tags.some(tag => hasTag(b, tag.id))) continue
    const text = authoredTextOf(b)
    if (!text.trim()) continue
    total++
    if (records.length < maxBlocks - 1) {
      records.push({ id: b.id, text: text.slice(0, maxChars), modified: b.modified, occupied: defs.filter(d => hasValue(b, d.id)).map(d => d.id) })
    }
  }
  return {
    host: { id: host.id, text: authoredTextOf(host).slice(0, maxChars), modified: host.modified },
    tag: { name: task?.name ?? t('ui.ai.todos.tag'), id: task?.id, completion: completionFor(task?.tag) },
    records, total, defs, recipe,
  }
}

export type TodoSource = ReturnType<typeof todoSource>

// 普通「按名打标」允许同名页面兼任标签，审阅只授权了复用原标签或创建新标签。
export function taskTagAvailable(kb: KbClient, tag: TodoSource['tag']): boolean {
  const owner = kb.aliasClaimState?.(tag.name) ?? kb.aliasState(tag.name)
  if (!tag.id) return owner.kind === 'absent'
  const current = kb.findTag(tag.name)
  return owner.kind === 'owned' && owner.id === tag.id && current?.id === tag.id && completionFor(current) === tag.completion
}

export function todoRequest(input: TodoSource, selected: ReadonlySet<string>) {
  const { recipe, host, tag, defs } = input
  const records = input.records.filter(r => selected.has(r.id))
  const tags = [{ id: tag.id ?? tag.name, name: tag.name }]
  const properties = defs.map(d => ({ id: d.id, label: propLabel(d), kind: propKindOf(d), choices: [] }))
  const prompt = renderAiRecipePrompt(recipe, { blocks: [host, ...records], candidates: { tags, properties } })
  return { records, tags, properties, prompt }
}

export function todoSuggestions(input: TodoSource, request: ReturnType<typeof todoRequest>, text: string) {
  const { records, tags, properties } = request
  const { steps } = parseApplySteps(text, records.map(r => r.id), {
    tags, blockTags: [], propDefs: properties, iconCatalog: { has: () => false, search: () => [] },
  }, input.recipe.allow)
  return records.flatMap(record => {
    const own = steps.filter(s => s.args.blockId === record.id)
    if (!own.some(s => s.cmd === 'core.tags/add')) return []
    const fields = input.defs.flatMap(def => {
      if (record.occupied.includes(def.id)) return []
      const values = new Set(own.filter(s => s.cmd === 'core.props/set-value' && s.args.propId === def.id).map(s => s.args.value))
      const [value] = values
      if (values.size !== 1 || typeof value !== 'string' || !supportedBatchValue(def, value, value, record.text)) return []
      return [{ propId: def.id, label: propLabel(def), value }]
    })
    return [{ id: record.id, text: record.text, fields }]
  })
}

export type TodoSuggestion = ReturnType<typeof todoSuggestions>[number]

export function applyTodos(kb: KbClient, tx: Tx, input: TodoSource, picked: readonly TodoSuggestion[]): void {
  if (!picked.length) return
  if (!taskTagAvailable(kb, input.tag)) throw new Error('Task tag ownership changed')
  const checkbox = input.tag.completion === 'checkbox'
  if (checkbox && !ensureTodoCheckInTx(kb.roots(), tx)) throw new Error('Checkbox definition is in trash')
  const steps: AutomationStep[] = []
  for (const { id: blockId, fields } of picked) {
    // 缺标签时只认本地约定的名称，不能把模型返回的候选键当成库里的块 id。
    const tag: AutomationStep['args'] = input.tag.id ? { tagId: input.tag.id } : { name: input.tag.name }
    steps.push({ cmd: 'core.tags/add', args: { blockId, ...tag } })
    for (const { propId, value } of fields) steps.push({ cmd: 'core.props/set-value', args: { blockId, propId, value } })
    if (checkbox) tx.patch(blockId, block => setChecklistState(block, false))
  }
  runStepsInTx(kb, tx, input.host.id, steps, stepContextOf(kb, input.host.id, Date.now()), kb)
}
