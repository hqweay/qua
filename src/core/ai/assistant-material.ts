import { batchScope, pageBatchScope, BatchIssue, type BatchScope } from './batch.ts'
import { assistantSourceIssue } from './assistant.ts'
import { batchBudget } from './recipe.ts'
import { authoredTextOf, hasList, isDeleted } from '../model/model.ts'
import { isPropDef } from '../props/props.ts'
import { embedTargetId } from '../views/embed.ts'
import { tagMemberIds } from '../identity/tags.ts'
import type { KbClient } from '../kb/types.ts'

export const ASSISTANT_ADD_EVENT = 'qua-assistant-add'

export type AssistantAddKind = 'blocks' | 'page' | 'tag'

export type AssistantAddDetail = {
  kind: AssistantAddKind
  ids: string[]
}

export type AssistantMaterialInput =
  | { kind: 'page' }
  | { kind: 'explicit'; scope: BatchScope }

export type AssistantMaterialError = 'invalid' | 'scope' | 'empty' | 'limit'

export type AssistantMaterialAddResult =
  | { ok: true; scope: BatchScope }
  | { ok: false; error: AssistantMaterialError }

type Kb = Pick<KbClient, 'get' | 'parentOf' | 'childrenKnown' | 'roots'>

/** Validate the external add-event detail before touching any material state. */
export function parseAssistantAdd(detail: unknown): AssistantAddDetail | null {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null
  const record = detail as Record<string, unknown>
  if (record.kind !== 'blocks' && record.kind !== 'page' && record.kind !== 'tag') return null
  if (!Array.isArray(record.ids)) return null
  const ids: string[] = []
  const seen = new Set<string>()
  for (const raw of record.ids) {
    if (typeof raw !== 'string' || raw.trim() === '') return null
    if (seen.has(raw)) continue
    seen.add(raw)
    ids.push(raw)
  }
  if (!ids.length) return null
  return { kind: record.kind, ids }
}

/** Merge source scopes by source id while preserving order and unioning mirror hosts. */
export function mergeBatchScopes(base: BatchScope, extra: BatchScope): BatchScope {
  const out = base.map(source => ({ id: source.id, via: [...source.via] }))
  const at = new Map(out.map((source, index) => [source.id, index]))
  for (const source of extra) {
    const index = at.get(source.id)
    if (index === undefined) {
      at.set(source.id, out.length)
      out.push({ id: source.id, via: [...source.via] })
      continue
    }
    const current = out[index]!
    for (const host of source.via) if (!current.via.includes(host)) current.via.push(host)
  }
  return out
}

function checkedScope(kb: Kb, ids: readonly string[]): BatchScope {
  const scope = batchScope(kb, ids)
  if (scope.some(source => assistantSourceIssue(kb, source) !== null)) throw new BatchIssue('scope')
  return scope
}

function pageScope(kb: Kb, id: string): BatchScope {
  const page = kb.get(id)
  if (!page || isDeleted(page) || embedTargetId(page) || isPropDef(page) || hasList(page, 'tag')) {
    throw new BatchIssue('scope')
  }
  if (!kb.childrenKnown(page.id)) throw new BatchIssue('scope')
  return pageBatchScope(page)
}

function tagScope(kb: Kb, id: string): BatchScope {
  const tag = kb.get(id)
  if (!tag || isDeleted(tag) || !hasList(tag, 'tag')) throw new BatchIssue('scope')
  let out: BatchScope = []
  for (const memberId of tagMemberIds(id, kb.roots())) {
    // A stray identity/def member must not make the whole tag unusable.
    let scope: BatchScope
    try {
      scope = checkedScope(kb, [memberId])
    } catch {
      continue
    }
    out = mergeBatchScopes(out, scope)
  }
  return out
}

/**
 * Resolve one add request against the current material state.
 * The first explicit add replaces the default page; later adds append and deduplicate.
 * On any error the caller keeps the previous material untouched.
 */
export function addAssistantMaterials(
  kb: Kb,
  current: AssistantMaterialInput,
  detail: unknown,
): AssistantMaterialAddResult {
  const request = parseAssistantAdd(detail)
  if (!request) return { ok: false, error: 'invalid' }
  let incoming: BatchScope = []
  try {
    if (request.kind === 'blocks') {
      incoming = checkedScope(kb, request.ids)
    } else if (request.kind === 'page') {
      for (const id of request.ids) incoming = mergeBatchScopes(incoming, pageScope(kb, id))
    } else {
      for (const id of request.ids) incoming = mergeBatchScopes(incoming, tagScope(kb, id))
    }
  } catch (e) {
    if (!(e instanceof BatchIssue)) throw e
    return { ok: false, error: e.code === 'limit' ? 'limit' : 'scope' }
  }
  if (!incoming.length) return { ok: false, error: 'empty' }
  const base = current.kind === 'explicit' ? current.scope : []
  const scope = mergeBatchScopes(base, incoming)
  if (scope.length > batchBudget.maxBlocks) return { ok: false, error: 'limit' }
  if (scope.some(source => assistantSourceIssue(kb, source) !== null)) return { ok: false, error: 'scope' }
  for (const source of scope) {
    const block = kb.get(source.id)
    if (!block) return { ok: false, error: 'scope' }
    if (authoredTextOf(block).length > batchBudget.maxChars) return { ok: false, error: 'limit' }
  }
  return { ok: true, scope }
}
