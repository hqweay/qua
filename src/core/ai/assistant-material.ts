import { batchScope, pageBatchScope, BatchIssue, type BatchScope } from './batch.ts'
import { assistantSourceIssue } from './assistant.ts'
import { batchBudget } from './recipe.ts'
import { authoredTextOf, hasList, isDeleted, type Block } from '../model/model.ts'
import { blockLabel } from '../relations/ref.ts'
import { isPropDef } from '../props/props.ts'
import { embedTargetId } from '../views/embed.ts'
import { tagMemberIds } from '../identity/tags.ts'
import type { KbClient } from '../kb/types.ts'

export const ASSISTANT_ADD_EVENT = 'qua-assistant-add'

export type AssistantAddKind = 'blocks' | 'page' | 'tag'

export type AssistantAddDetail = {
  kind: AssistantAddKind
  ids: string[]
  /** Dropped blocks also insert a readable inline `@name` token at the saved cursor. */
  inline?: boolean
}

/** One readable material reference (a @page / @block or an expanded drop/tag member). */
export type AssistantMaterialRef = {
  id: string
  kind: 'page' | 'block'
  name: string
  /** Writable blocks contributed to batch/context scope; empty for an empty page. */
  scope: BatchScope
}

export type AssistantMaterialInput =
  | { kind: 'page'; pageId?: string; name?: string; refs?: readonly AssistantMaterialRef[] }
  | { kind: 'explicit'; scope: BatchScope; refs?: readonly AssistantMaterialRef[] }

export type AssistantMaterialError = 'invalid' | 'scope' | 'empty' | 'limit'

export type AssistantMaterialAddResult =
  | { ok: true; scope: BatchScope; refs: AssistantMaterialRef[] }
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

function cloneRef(ref: AssistantMaterialRef): AssistantMaterialRef {
  return {
    id: ref.id,
    kind: ref.kind,
    name: ref.name,
    scope: ref.scope.map(source => ({ id: source.id, via: [...source.via] })),
  }
}

function refKey(ref: Pick<AssistantMaterialRef, 'kind' | 'id'>): string {
  return ref.kind + '\0' + ref.id
}

export function materialRefsOf(input: AssistantMaterialInput): readonly AssistantMaterialRef[] {
  return input.refs ?? []
}

/** Union all ref scopes in order; the result is the actual batch/text scope. */
export function materialScopeOf(refs: readonly AssistantMaterialRef[]): BatchScope {
  let scope: BatchScope = []
  for (const ref of refs) scope = mergeBatchScopes(scope, ref.scope)
  return scope
}

/** Merge two ref lists by kind+id while preserving order and unioning overlapping scopes. */
export function mergeMaterialRefs(
  base: readonly AssistantMaterialRef[],
  extra: readonly AssistantMaterialRef[],
): AssistantMaterialRef[] {
  const out = base.map(cloneRef)
  const at = new Map(out.map((ref, index) => [refKey(ref), index]))
  for (const ref of extra) {
    const key = refKey(ref)
    const index = at.get(key)
    if (index === undefined) {
      at.set(key, out.length)
      out.push(cloneRef(ref))
      continue
    }
    const current = out[index]!
    if (!current.name && ref.name) current.name = ref.name
    current.scope = mergeBatchScopes(current.scope, ref.scope)
  }
  return out
}

function refOfBlock(kb: Kb, kind: 'page' | 'block', block: Block, scope: BatchScope): AssistantMaterialRef {
  const name = blockLabel(block, id => kb.get(id)).trim()
  return { id: block.id, kind, name, scope }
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

function legacyRefsFromScope(kb: Kb, scope: BatchScope): AssistantMaterialRef[] {
  const refs: AssistantMaterialRef[] = []
  for (const source of scope) {
    const block = kb.get(source.id)
    if (!block) continue
    refs.push(refOfBlock(kb, 'block', block, [source]))
  }
  return refs
}

function baseRefs(kb: Kb, current: AssistantMaterialInput): AssistantMaterialRef[] {
  if (current.refs) return current.refs.map(cloneRef)
  if (current.kind === 'explicit') return legacyRefsFromScope(kb, current.scope)
  return []
}

/**
 * Resolve one add request against the current material state.
 * Empty pages are valid readable references with an empty writable scope; empty blocks
 * remain writable block refs. Failures leave the previous material untouched.
 */
export function addAssistantMaterials(
  kb: Kb,
  current: AssistantMaterialInput,
  detail: unknown,
): AssistantMaterialAddResult {
  const request = parseAssistantAdd(detail)
  if (!request) return { ok: false, error: 'invalid' }
  const incoming: AssistantMaterialRef[] = []
  try {
    if (request.kind === 'blocks') {
      const scope = checkedScope(kb, request.ids)
      for (const source of scope) {
        const block = kb.get(source.id)
        if (!block) return { ok: false, error: 'scope' }
        incoming.push(refOfBlock(kb, 'block', block, [source]))
      }
    } else if (request.kind === 'page') {
      for (const id of request.ids) {
        const page = kb.get(id)
        if (!page) return { ok: false, error: 'scope' }
        const scope = pageScope(kb, id)
        incoming.push(refOfBlock(kb, 'page', page, scope))
      }
    } else {
      const scope = tagScope(kb, request.ids[0]!)
      if (!scope.length) return { ok: false, error: 'empty' }
      // A tag expands to its members as block refs; additional ids are validated too.
      let merged: BatchScope = scope
      for (const id of request.ids.slice(1)) merged = mergeBatchScopes(merged, tagScope(kb, id))
      if (!merged.length) return { ok: false, error: 'empty' }
      for (const source of merged) {
        const block = kb.get(source.id)
        if (!block) return { ok: false, error: 'scope' }
        incoming.push(refOfBlock(kb, 'block', block, [source]))
      }
    }
  } catch (e) {
    if (!(e instanceof BatchIssue)) throw e
    return { ok: false, error: e.code === 'limit' ? 'limit' : 'scope' }
  }
  const base = baseRefs(kb, current)
  const refs = mergeMaterialRefs(base, incoming)
  if (refs.length > batchBudget.maxBlocks) return { ok: false, error: 'limit' }
  const scope = materialScopeOf(refs)
  if (scope.length > batchBudget.maxBlocks) return { ok: false, error: 'limit' }
  if (scope.some(source => assistantSourceIssue(kb, source) !== null)) return { ok: false, error: 'scope' }
  for (const source of scope) {
    const block = kb.get(source.id)
    if (!block) return { ok: false, error: 'scope' }
    if (authoredTextOf(block).length > batchBudget.maxChars) return { ok: false, error: 'limit' }
  }
  return { ok: true, scope, refs }
}

export type AssistantMaterialRemoveResult = {
  scope: BatchScope
  refs?: AssistantMaterialRef[]
}

/** Remove one readable reference (or legacy scope item) and recompute its writable scope. */
export function removeAssistantMaterial(
  current: AssistantMaterialInput,
  id: string,
): AssistantMaterialRemoveResult | null {
  if (current.kind === 'page' && !current.refs) {
    return current.pageId === id ? { scope: [] } : null
  }
  if (current.refs) {
    const refs = current.refs.filter(ref => ref.id !== id).map(cloneRef)
    if (refs.length === current.refs.length) return null
    return { scope: materialScopeOf(refs), refs }
  }
  if (current.kind !== 'explicit') return null
  const scope = current.scope.filter(source => source.id !== id)
  if (scope.length === current.scope.length) return null
  return { scope }
}

export type AssistantMaterialPrune = {
  scope: BatchScope
  refs?: AssistantMaterialRef[]
  removed: AssistantMaterialRef[]
}

/**
 * Drop material refs whose source block was deleted or became an invalid target,
 * and drop stale writable scope sources that no longer resolve.
 */
export function pruneAssistantMaterials(
  kb: Kb,
  current: AssistantMaterialInput,
): AssistantMaterialPrune | null {
  if (!current.refs?.length) return null
  const removed: AssistantMaterialRef[] = []
  const refs: AssistantMaterialRef[] = []
  let changed = false
  for (const ref of current.refs) {
    const block = kb.get(ref.id)
    const usable = block !== undefined && !isDeleted(block) && !embedTargetId(block) && !isPropDef(block)
      && (ref.kind === 'page' ? hasList(block, 'page') : !hasList(block, 'tag'))
    if (!usable) {
      removed.push(cloneRef(ref))
      changed = true
      continue
    }
    const scope = ref.scope.filter(source => {
      const sourceBlock = kb.get(source.id)
      return sourceBlock !== undefined && !isDeleted(sourceBlock) && !embedTargetId(sourceBlock)
        && !isPropDef(sourceBlock) && !hasList(sourceBlock, 'tag')
        && assistantSourceIssue(kb, source) === null
    })
    if (scope.length !== ref.scope.length) changed = true
    refs.push({ ...cloneRef(ref), scope })
  }
  if (!changed) return null
  return { scope: materialScopeOf(refs), refs, removed }
}
