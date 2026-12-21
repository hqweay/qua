import { assistantKind } from '../../core/ai/assistant.ts'
import type { AssistantAddDetail } from '../../core/ai/assistant-material.ts'
import { assistantMentionToken } from '../../core/ai/assistant-tokens.ts'
import { assistantSkillSlashToken } from '../../core/ai/skill-slash.ts'
import { detectTrigger } from '../../core/infra/trigger.ts'
import type { Row } from './layers.ts'

export type AssistantTriggerChar = '@' | '#' | '/'

export interface AssistantTrigger {
  ch: AssistantTriggerChar
  /** Trigger start (inclusive) in the textarea value. */
  from: number
  /** Caret position (exclusive) when the trigger was captured. */
  to: number
  query: string
  /** `#` is completing an explicit tagging instruction rather than adding material. */
  tagAction: boolean
}

export interface AssistantTriggerOptions {
  composing?: boolean
}

/**
 * Trigger detection for the assistant textarea. The generic rule stays in
 * `core/infra/trigger.ts`; this wrapper only narrows to `@`/`#`, keeps detection
 * on the current line, and classifies explicit `#标签` batch instructions with
 * the same `assistantKind` used before sending.
 */
export function assistantTriggerAt(
  value: string,
  caret: number,
  opts: AssistantTriggerOptions = {},
): AssistantTrigger | null {
  if (opts.composing) return null
  if (!Number.isInteger(caret) || caret < 0 || caret > value.length) return null
  const before = value.slice(0, caret)
  const lineStart = before.lastIndexOf('\n') + 1
  const hit = detectTrigger(before.slice(lineStart), { composing: false })
  if (!hit || hit.instanceOnly || (hit.ch !== '@' && hit.ch !== '#' && hit.ch !== '/')) return null
  const from = lineStart + hit.from
  if (hit.ch === '/') {
    // `/技能名` 命令：行首或空白后、查询词内无空白与斜杠；是否弹菜单由调用方看过滤结果
    return { ch: '/', from, to: caret, query: hit.query, tagAction: false }
  }
  let tagAction = false
  if (hit.ch === '#') {
    // Put a placeholder tag name in place of what is being typed while keeping
    // any text after the tag token (e.g. `#镜头 补时长`) so an empty `挂 #`
    // and an after-the-tag action verb both classify like the final prompt.
    const afterHash = value.slice(from + 1, caret)
    const whitespace = afterHash.search(/\s/)
    const tailStart = whitespace >= 0 ? from + 1 + whitespace : caret
    const hypothetical = value.slice(0, from) + '#x' + value.slice(tailStart)
    tagAction = assistantKind(hypothetical) === 'batch'
    // In a batch instruction the tag name ends at whitespace (the batch parser
    // shares that rule), so a space closes completion instead of searching
    // the rest of the instruction as if it were part of the tag name.
    if (tagAction && whitespace >= 0) return null
  }
  return { ch: hit.ch, from, to: caret, query: hit.query, tagAction }
}

export type AssistantPickAction =
  | { kind: 'complete-tag'; replacement: string }
  | { kind: 'complete-skill'; replacement: string }
  | { kind: 'add'; detail: AssistantAddDetail; replacement: string }

/**
 * What selecting a candidate means. `#` rows in an explicit tagging
 * instruction only complete the tag name in place; `/` rows insert a readable
 * `/skill ` command token; material rows add blocks/pages/tags.
 */
export function assistantPickAction(trigger: AssistantTrigger, row: Row): AssistantPickAction | null {
  if (trigger.ch === '/') {
    const replacement = assistantSkillSlashToken(row.slash ?? row.label)
    return replacement === '' ? null : { kind: 'complete-skill', replacement }
  }
  const pick = row.pick
  if (!pick) return null
  const mention = (name: string) => assistantMentionToken(name)
  if (trigger.ch === '#') {
    if (pick.kind !== 'tag') return null
    if (trigger.tagAction) {
      const name = pick.name.trim()
      return name ? { kind: 'complete-tag', replacement: '#' + name } : null
    }
    return pick.id !== ''
      ? { kind: 'add', detail: { kind: 'tag', ids: [pick.id] }, replacement: mention(row.label || pick.name) }
      : null
  }
  if (pick.kind === 'page' && pick.id !== '') {
    return { kind: 'add', detail: { kind: 'page', ids: [pick.id] }, replacement: mention(row.label || pick.name) }
  }
  if (pick.kind === 'block' && pick.id !== '') {
    return { kind: 'add', detail: { kind: 'blocks', ids: [pick.id] }, replacement: mention(row.label || pick.name) }
  }
  return null
}

export function assistantReplaceRange(
  value: string,
  from: number,
  to: number,
  replacement: string,
): { value: string; caret: number } | null {
  if (!Number.isInteger(from) || !Number.isInteger(to)) return null
  if (from < 0 || to < from || to > value.length) return null
  return {
    value: value.slice(0, from) + replacement + value.slice(to),
    caret: from + replacement.length,
  }
}

/**
 * Pure selection result for tests and call sites that already know whether an
 * external add event was accepted. Material adds require `accepted`; explicit
 * tag-name completion is local text editing and needs no event.
 */
export function assistantCommit(
  value: string,
  trigger: AssistantTrigger,
  row: Row,
  accepted: boolean,
): { value: string; caret: number } | null {
  const action = assistantPickAction(trigger, row)
  if (!action) return null
  if (action.kind === 'complete-tag' || action.kind === 'complete-skill') {
    return assistantReplaceRange(value, trigger.from, trigger.to, action.replacement)
  }
  if (!accepted) return null
  return assistantReplaceRange(value, trigger.from, trigger.to, action.replacement)
}

export type AssistantCompletionKey =
  | 'ignore'
  | 'up'
  | 'down'
  | 'pick'
  | 'close'
  | 'tab-prev'
  | 'tab-next'
  | 'pass'

export interface AssistantKeyInput {
  key: string
  isComposing?: boolean
  keyCode?: number
  shiftKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
}

/**
 * Candidate key routing for the assistant textarea. IME composition owns every
 * key; Shift+Enter remains a newline; Enter/Tab/arrows/Escape only drive the
 * candidate list and are consumed before the textarea's send handler.
 * Ctrl/Meta+Enter while the list is open still picks the active candidate
 * (never queues an unfinished @/# trigger); the user can press it again after
 * the list closes to queue.
 */
export function assistantCompletionKey(e: AssistantKeyInput): AssistantCompletionKey {
  if (e.isComposing || e.keyCode === 229) return 'ignore'
  if (e.key === 'Enter' && e.shiftKey) return 'pass'
  switch (e.key) {
    case 'ArrowDown':
      return 'down'
    case 'ArrowUp':
      return 'up'
    case 'Enter':
      return 'pick'
    case 'Escape':
      return 'close'
    case 'Tab':
      return e.shiftKey ? 'tab-prev' : 'tab-next'
    default:
      return 'pass'
  }
}
