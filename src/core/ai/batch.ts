import { sameValue } from '../infra/same-value.ts'
import { authoredTextOf, hasList, isDeleted, type Block } from '../model/model.ts'
import { displayNameOf } from '../identity/alias.ts'
import { hasTag } from '../identity/tags.ts'
import { embedTargetId } from '../views/embed.ts'
import type { KbClient } from '../kb/types.ts'
import type { AutomationStep } from '../automation/automation.ts'
import {
  canTagUseDef, cardinalityOf, choicesForDef, declaredFieldIds, formatOf, isFieldHidden, isPropDef,
  propKindOf, propLabel, propValueShapeOk, ROLLUP_PROP, UNIT_PROP, textFormatOk,
} from '../props/props.ts'
import { FORMULA_PROP } from '../props/formula.ts'
import { rowsOfBlock } from '../storage/db-rows.ts'
import { batchBudget, renderBatchPrompt } from './recipe.ts'
import { normalizeAssistantQuotes, type AssistantQuote } from './assistant-quotes.ts'
import { readBlockTree, renderReadText, type ReadLimits, type ReadNode, type ReadResult } from '../read/index.ts'
import { MAX_SKILLS_PROMPT_CHARS, buildAgentSkillsPrompt, type AgentSkill } from './skills.ts'
import { selectedSlashSkills } from './skill-slash.ts'

type Reader = Pick<KbClient, 'get' | 'parentOf' | 'resolveAlias'>
  & Partial<Pick<KbClient, 'fieldsOf' | 'childrenKnown' | 'isLoaded' | 'partial' | 'backrefBlocksOf' | 'refsSettled' | 'pathOf'>>
type Snapshot = ReturnType<typeof rowsOfBlock>
const BATCH_READ_LIMITS: ReadLimits = { maxNodes: 60, maxChildren: 20, maxDepth: 6, maxChars: batchBudget.maxChars, maxValues: 20 }
export type BatchScope = { id: string; via: string[] }[]
export type BatchInput = {
  scope: BatchScope
  tag: Block
  defs: Block[]
  targets: Block[]
  before: Map<string, Snapshot>
  /** 目标块按统一读取投影（含子树/标签/属性/显式截断）得到的文本与节点 */
  readTexts: Map<string, string>
  readNodes: Map<string, ReadNode>
  prompt: { system: string; user: string; context?: string }
}
export type Cell = { def: Block } & (
  | { kind: 'keep'; value: unknown }
  | { kind: 'skip' }
  | { kind: 'fill'; value: unknown; evidence: string; edited?: true }
)
export type BatchRow = { id: string; text: string; match: boolean; add: boolean; quote: string; cells: Cell[] }
export type BatchReview = { input: BatchInput; rows: BatchRow[]; missing: string[] }
export type BatchError = 'scope' | 'limit' | 'tag' | 'invalid' | 'changed'
export class BatchIssue extends Error {
  code: BatchError
  constructor(code: BatchError) {
    super(code)
    this.code = code
  }
}

export function batchScope(kb: Pick<Reader, 'get'>, ids: readonly string[]): BatchScope {
  const sources = new Map<string, string[]>()
  for (const id of new Set(ids)) {
    const host = kb.get(id)
    const sourceId = embedTargetId(host) ?? id
    const source = kb.get(sourceId)
    if (!host || !source || embedTargetId(source) || isPropDef(source) || hasList(source, 'tag')) throw new BatchIssue('scope')
    const via = sources.get(sourceId) ?? []
    if (sourceId !== id) via.push(id)
    sources.set(sourceId, via)
  }
  if (!sources.size) throw new BatchIssue('scope')
  return [...sources].map(([id, via]) => ({ id, via }))
}

export function pageBatchScope(page: Block): BatchScope {
  if (embedTargetId(page) || isPropDef(page)) throw new BatchIssue('scope')
  // 编辑器会给页面留可写空行；上限按可纳入的正文块算，空白占位/子页/标签等不算源块
  const sources = page.children.filter(b => !isDeleted(b) && !embedTargetId(b) && !isPropDef(b)
    && !hasList(b, 'page') && !hasList(b, 'tag') && authoredTextOf(b).trim() !== '')
  if (sources.length > batchBudget.maxBlocks) throw new BatchIssue('limit')
  return sources.map(b => ({ id: b.id, via: [] }))
}

export function batchSnapshot(kb: Reader, block: Block): Snapshot {
  return rowsOfBlock(block, { parent: kb.parentOf(block.id)?.id ?? null, ord: block.ord ?? block.id })
}

function copy(block: Block): Block {
  return structuredClone({ ...block, children: [] })
}

export function batchReadSource(kb: Reader, id: string): ReadResult<ReadNode[]> {
  return readBlockTree(kb, [id], BATCH_READ_LIMITS)
}

function readTextOf(kb: Reader, id: string): { text: string; node?: ReadNode } {
  const result = batchReadSource(kb, id)
  const node = result.value[0]
  return {
    text: renderReadText(result.value, { meta: false, bullets: false }),
    ...(node ? { node } : {}),
  }
}

export function writableBatchField(def: Block, tag: Block): boolean {
  return isPropDef(def) && canTagUseDef(def, tag.id) && !isFieldHidden(tag, def.id)
    && !def.id.startsWith('_') && def.props?.[FORMULA_PROP] === undefined && def.props?.[ROLLUP_PROP] === undefined
    && def.props?._fetch === undefined && !['asset', 'ref'].includes(propKindOf(def))
}

export function batchInput(
  kb: Reader,
  scope: BatchScope,
  instruction: string,
  previousTag?: string,
  quotes?: readonly AssistantQuote[],
  skills?: readonly AgentSkill[],
): BatchInput {
  const names = [...instruction.matchAll(/[#＃]([^\s#＃,，。;；、!！?？:：「」]+)/gu)]
  const tag = names.length === 1 ? kb.resolveAlias(names[0]![1]!) : undefined
  if (!tag || !hasList(tag, 'tag') || (previousTag && previousTag !== tag.id)) throw new BatchIssue('tag')
  if (!scope.length || scope.length > batchBudget.maxBlocks || instruction.length > 500) throw new BatchIssue('limit')
  const before = new Map<string, Snapshot>()
  const remember = (block: Block) => {
    before.set(block.id, batchSnapshot(kb, block))
    return copy(block)
  }
  const targets = scope.map(({ id, via }) => {
    const b = kb.get(id)
    if (!b || embedTargetId(b) || hasList(b, 'tag') || isPropDef(b)) throw new BatchIssue('scope')
    for (const host of via) {
      const h = kb.get(host)
      if (!h || embedTargetId(h) !== id) throw new BatchIssue('scope')
      remember(h)
    }
    return remember(b)
  })
  const readTexts = new Map<string, string>()
  const readNodes = new Map<string, ReadNode>()
  const blocks = targets.map((b) => {
    const original = kb.get(b.id) ?? b
    if (authoredTextOf(original).length > batchBudget.maxChars) throw new BatchIssue('limit')
    const read = readTextOf(kb, b.id)
    readTexts.set(b.id, read.text)
    if (read.node) readNodes.set(b.id, read.node)
    return { id: b.id, text: read.text, ...(read.node ? { read: read.node } : {}) }
  })
  const defs: Block[] = []
  for (const id of declaredFieldIds(tag)) {
    const def = kb.get(id)
    if (!def) throw new BatchIssue('scope')
    if (writableBatchField(def, tag)) defs.push(remember(def))
  }
  const candidates = {
    tag: { id: tag.id, name: displayNameOf(tag) },
    fields: defs.map(d => ({
      id: d.id, label: propLabel(d), kind: propKindOf(d), many: cardinalityOf(d) === 'many',
      unit: d.props?.[UNIT_PROP], format: formatOf(d),
      choices: choicesForDef(d).map(({ id, label }) => ({ id, label })),
    })),
    filled: targets.map(b => ({ id: b.id, fields: defs.filter(d => Object.hasOwn(b.props ?? {}, d.id)).map(d => d.id) })),
  }
  let prompt = renderBatchPrompt(instruction, { blocks, candidates }, normalizeAssistantQuotes(quotes))
  const tagCopy = remember(tag)
  const encoder = new TextEncoder()
  if (before.size > 512 || encoder.encode(prompt.user + prompt.system).length > 65536) throw new BatchIssue('limit')
  if (skills && skills.length > 0) {
    const remaining = 65536 - encoder.encode(prompt.user + prompt.system).length - 2
    const budget = remaining > 200 ? Math.min(MAX_SKILLS_PROMPT_CHARS, Math.floor((remaining - 1) / 4)) : 0
    const selectedIds = selectedSlashSkills(instruction, skills).map((skill) => skill.id)
    const block = budget > 0 ? buildAgentSkillsPrompt(skills, budget, selectedIds) : ''
    if (block !== '') prompt = { ...prompt, system: `${prompt.system} ${block}` }
  }
  return { scope, tag: tagCopy, defs, targets, before, readTexts, readNodes, prompt }
}

export function changedInputs(kb: Reader, input: BatchInput, ids: Iterable<string> = input.before.keys()): string[] {
  const targets = new Set(input.targets.map(b => b.id))
  return [...ids].filter(id => {
    const block = kb.get(id)
    if (!block || !sameValue(batchSnapshot(kb, block), input.before.get(id))) return true
    if (targets.has(id)) return readTextOf(kb, id).text !== input.readTexts.get(id)
    return false
  })
}

function dateOk(v: unknown): boolean {
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(v)) return false
  const time = Date.parse(v)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === v
}

export function validBatchValue(def: Block, value: unknown): value is string | number | boolean | string[] {
  const kind = propKindOf(def)
  if (kind === 'number' && Array.isArray(value)) return false
  if (Array.isArray(value) !== (cardinalityOf(def) === 'many') || !propValueShapeOk(def, value)) return false
  const list = Array.isArray(value) ? value : [value]
  if (!list.length || new Set(list).size !== list.length) return false
  return list.every(v => {
    if (kind === 'select') return choicesForDef(def).some(c => c.id === v)
    if (kind === 'date') return dateOk(v) && formatOf(def) !== 'datetime'
    if (kind === 'text') return typeof v === 'string' && !!v.trim() && textFormatOk(formatOf(def), v)
    return kind === 'number' || kind === 'checkbox'
  })
}

// 证据可以只截取值本身，否定和不确定性必须回到原句判定。
function uncertain(text: string, start: number, end: number): boolean {
  const before = text.slice(0, start).split(/[，,。！？!?；;\n]/u).at(-1) ?? ''
  const after = text.slice(end).trimStart()
  return /(?:无法|不能|未能|尚未|并未|未曾|没有|并非|不是|取消|暂定|待定|可能|不确定|大概|大约|或许|预计范围|\b(?:not|maybe|tentative)\b)/iu.test(before)
    || /(?:未|无|不|没|否|非|能否|是否)\s*$/u.test(before)
    || /^(?:[（(【[]\s*)?(?:[?？]|暂定|待定|待确认|不确定|存疑|左右|上下|前后|以内|以上|以下)/u.test(after)
}

function numberEvidence(text: string, evidence: string, def: Block, value: number): boolean {
  const unit = String(def.props?.[UNIT_PROP] ?? '').trim()
  const timeUnit = /^(?:毫秒|秒|分钟|分|小时|ms|min|s|h)(?![a-z])/i
  const duration = timeUnit.exec(unit)?.[0] === unit
  if (/时长|耗时|duration/i.test(propLabel(def)) && !duration) return false
  const numbers = [...text.matchAll(/(?<![\d.+-])[-+]?\d+(?:\.\d+)?/g)]
  const hits = numbers.filter(m => {
    const suffix = text.slice(m.index + m[0].length).trimStart()
    if (duration) return timeUnit.test(suffix)
    return !unit || suffix.startsWith(unit)
  })
  const m = hits[0]
  if (!m || hits.length !== 1 || Number(m[0]) !== value || (duration && value < 0)) return false
  const prefix = text.slice(0, m.index)
  const suffix = text.slice(m.index + m[0].length)
  if (/(?:\d\s*[-–—~～至到或、/,]|约|将近|接近|超过|超出|多于|不足|大于|小于|少于|至多|至少|最多|最少|不到|[<>≈≤≥~～])\s*$/u.test(prefix)) return false
  const space = suffix.length - suffix.trimStart().length
  const end = m.index + m[0].length + (unit ? space + unit.length : 0)
  if (duration && timeUnit.exec(suffix.trimStart())?.[0] !== unit) return false
  if (!unit && /^[\p{L}%％]/u.test(suffix.trimStart())) return false
  if (uncertain(text, m.index, end) || /^(?:[-–—~～至到或、/]\s*\d|多|半|[%％])/u.test(text.slice(end).trimStart())) return false
  const at = text.indexOf(evidence, Math.max(0, end - evidence.length))
  return at >= 0 && at <= m.index && at + evidence.length >= end
}

function literal(text: string, value: string): boolean {
  if (!value || !text.includes(value)) return false
  for (let pos = text.indexOf(value); pos >= 0; pos = text.indexOf(value, pos + value.length)) {
    if (uncertain(text, pos, pos + value.length)) return false
  }
  return true
}

export function supportedBatchValue(def: Block, value: unknown, evidence: string, text: string): boolean {
  if (!evidence.trim() || !text.includes(evidence) || !validBatchValue(def, value)) return false
  const kind = propKindOf(def)
  const list = Array.isArray(value) ? value : [value]
  if (kind === 'select') {
    const choices = choicesForDef(def)
    const hits = choices.filter(c => text.includes(c.label))
    return hits.length === list.length && hits.every(c =>
      list.includes(c.id) && literal(text, c.label) && evidence.includes(c.label))
  }
  return list.every(v => {
    if (kind === 'number') return typeof v === 'number' && numberEvidence(text, evidence, def, v)
    if (kind === 'checkbox') return evidence.includes(propLabel(def)) && /\b(?:true|false)\b/.exec(evidence)?.[0] === String(v)
      && (text.match(/\b(?:true|false)\b/g) ?? []).length === 1 && literal(text, String(v))
    if (kind === 'date' && (text.match(/\d{4}-\d\d-\d\d/g) ?? []).length !== 1) return false
    return literal(text, String(v)) && evidence.includes(String(v))
  })
}

function record(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new BatchIssue('invalid')
  return v as Record<string, unknown>
}

export function parseBatch(input: BatchInput, text: string): BatchReview {
  let result
  try {
    result = record(JSON.parse(text))
  } catch {
    throw new BatchIssue('invalid')
  }
  const { rows, fields, missing } = result
  if (!Array.isArray(rows) || rows.length !== input.targets.length || !Array.isArray(fields)
    || new Set(fields).size !== fields.length || !Array.isArray(missing)
    || !missing.every(x => typeof x === 'string' && x.length <= 100)) throw new BatchIssue('invalid')
  const defs = fields.map(id => {
    const def = input.defs.find(d => d.id === id)
    if (!def) throw new BatchIssue('invalid')
    return def
  })
  const byId = new Map(rows.map(raw => [record(raw).id, record(raw)]))
  const reviewed = input.targets.map((b): BatchRow => {
    const row = byId.get(b.id)
    const source = input.readTexts.get(b.id) ?? authoredTextOf(b)
    if (!row || typeof row.match !== 'boolean' || typeof row.quote !== 'string' || !Array.isArray(row.values)
      || (!row.match && row.values.length) || (row.match && (!row.quote.trim() || !source.includes(row.quote)))) {
      throw new BatchIssue('invalid')
    }
    const values = new Map<string, { value: unknown; evidence: string }>()
    for (const raw of row.values) {
      const { propId, value, evidence } = record(raw)
      if (typeof propId !== 'string' || !fields.includes(propId) || values.has(propId)
        || typeof evidence !== 'string' || value === undefined) throw new BatchIssue('invalid')
      values.set(propId, { value, evidence })
    }
    const cells = !row.match ? [] : defs.map((def): Cell => {
      if (Object.hasOwn(b.props ?? {}, def.id)) return { def, kind: 'keep', value: b.props![def.id] }
      const v = values.get(def.id)
      if (!v || !supportedBatchValue(def, v.value, v.evidence, source)) return { def, kind: 'skip' }
      return { def, kind: 'fill', ...v }
    })
    return { id: b.id, text: source, match: row.match, quote: row.quote, add: row.match && !hasTag(b, input.tag.id), cells }
  })
  return { input, rows: reviewed, missing }
}

export function refreshBatch(input: BatchInput, previous: BatchReview): BatchReview | null {
  const old = previous.input
  if (input.tag.id !== old.tag.id || input.defs.length !== old.defs.length
    || input.targets.length !== old.targets.length) return null
  for (const b of [input.tag, ...input.defs]) {
    if (!sameValue(input.before.get(b.id), old.before.get(b.id))) return null
  }
  const rows: BatchRow[] = []
  for (const b of input.targets) {
    const row = previous.rows.find(r => r.id === b.id)
    if (!row || row.text !== (input.readTexts.get(b.id) ?? authoredTextOf(b))) return null
    const cells = row.cells.map((cell): Cell => {
      const { def } = cell
      if (Object.hasOwn(b.props ?? {}, def.id)) return { kind: 'keep', def, value: b.props![def.id] }
      // 已填字段没有经过模型提取，清空后不能把旧值当作建议。
      return cell.kind === 'keep' ? { kind: 'skip', def } : cell
    })
    rows.push({ ...row, add: row.match && !hasTag(b, input.tag.id), cells })
  }
  return { input, rows, missing: previous.missing }
}

export function batchPlan(review: BatchReview, excluded: ReadonlySet<string>) {
  const steps: AutomationStep[] = []
  const ids = new Set<string>()
  const fills = new Map<string, number>()
  let added = 0, kept = 0, skipped = 0
  const seen = new Set<string>()
  for (const row of review.rows) {
    if (!row.match || excluded.has(row.id)) continue
    const blockId = row.id
    const target = review.input.targets.find(b => b.id === blockId)
    if (!target || seen.has(blockId) || row.add === hasTag(target, review.input.tag.id)) throw new BatchIssue('invalid')
    seen.add(blockId)
    const filled = new Set<string>()
    if (row.add) {
      added++
      ids.add(blockId)
      steps.push({ cmd: 'core.tags/add', args: { blockId, tagId: review.input.tag.id } })
    }
    for (const cell of row.cells) {
      if (cell.kind === 'keep') { kept++; continue }
      if (cell.kind === 'skip') { skipped++; continue }
      const propId = cell.def.id
      const def = review.input.defs.find(d => d.id === propId)
      if (!def || filled.has(propId) || Object.hasOwn(target.props ?? {}, propId)
        || !validBatchValue(def, cell.value)) throw new BatchIssue('invalid')
      filled.add(propId)
      ids.add(blockId)
      fills.set(propId, (fills.get(propId) ?? 0) + 1)
      steps.push({ cmd: 'core.props/set-value', args: { blockId, propId, value: cell.value } })
    }
  }
  return { ids, steps, fills, added, kept, skipped }
}
