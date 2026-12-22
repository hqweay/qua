import type { AssistantAttachmentKind } from './assistant-attachments.ts'
import { skillSlashEntries, type SlashSkillInput } from './skill-slash.ts'

/**
 * Readable inline tokens shared by the composer highlight mirror and sent user messages.
 * Pure text in, segments out: the textarea/draft remains the single persisted source.
 */
export type AssistantInlineMentionKind = 'page' | 'block' | 'tag' | 'mention'

export interface AssistantInlineMention {
  id?: string
  kind?: AssistantInlineMentionKind
  name: string
}

export interface AssistantInlineAttachment {
  id?: string
  kind: AssistantAttachmentKind
  name?: string
  placeholder?: string
}

export interface AssistantInlineSkill extends SlashSkillInput {
  id?: string
  name: string
}

export interface AssistantInlineContext {
  mentions?: readonly AssistantInlineMention[]
  attachments?: readonly AssistantInlineAttachment[]
  skills?: readonly AssistantInlineSkill[]
}

export type AssistantInlineSegment =
  | { type: 'text'; text: string }
  | {
      type: 'mention'
      text: string
      name: string
      mentionKind: AssistantInlineMentionKind
      id?: string
    }
  | {
      type: 'attachment'
      text: string
      placeholder: string
      attachmentKind: AssistantAttachmentKind
      id?: string
      name?: string
    }
  | {
      type: 'skill'
      text: string
      name: string
      id?: string
    }

const MENTION_BOUNDARY_BEFORE = /[\s(（[【{「『"'“”‘’]/
const MENTION_BOUNDARY_AFTER = /[\s，,。.;；:：!?！？、)）\]】}」』"'“”‘’]/
const GENERIC_MENTION_STOP = /[\s，,。.;；:：!?！？、()（）[\]【】{}「」『』"'“”‘’@#]/

function boundaryBefore(text: string, index: number): boolean {
  return index === 0 || MENTION_BOUNDARY_BEFORE.test(text[index - 1]!)
}

function boundaryAfter(text: string, index: number): boolean {
  return index >= text.length || MENTION_BOUNDARY_AFTER.test(text[index]!)
}

/** Normalize a readable material name once for mention tokens and segment matching. */
export function assistantMentionName(name: string): string {
  return String(name).trim().replace(/^[#＃@]+/, '').replace(/\s+/g, ' ')
}

/** `@name` without trailing space, for insertion helpers that add separation themselves. */
export function assistantMentionPlaceholder(name: string): string {
  const clean = assistantMentionName(name)
  return clean ? `@${clean}` : ''
}

/** `@name ` as inserted by completion and dropped-block references. */
export function assistantMentionToken(name: string): string {
  const placeholder = assistantMentionPlaceholder(name)
  return placeholder ? `${placeholder} ` : ''
}

function fallbackPlaceholder(item: AssistantInlineAttachment): string {
  if (item.placeholder?.trim()) return item.placeholder.trim()
  const name = item.name?.trim() || item.kind
  return `[${name}]`
}

export function splitAssistantInlineSegments(
  text: string,
  context: AssistantInlineContext = {},
): AssistantInlineSegment[] {
  if (!text) return []
  const mentions = (context.mentions ?? [])
    .map(item => ({
      id: item.id,
      kind: item.kind ?? 'mention',
      name: assistantMentionName(item.name),
    }))
    .filter(item => item.name !== '')
    .sort((a, b) => b.name.length - a.name.length)
  const attachments = (context.attachments ?? [])
    .map(item => ({
      id: item.id,
      attachmentKind: item.kind,
      name: item.name,
      placeholder: fallbackPlaceholder(item),
    }))
    .sort((a, b) => b.placeholder.length - a.placeholder.length)
  const skills = skillSlashEntries(context.skills ?? [])
    .flatMap(entry => (entry.qualified !== entry.command ? [entry.command, entry.qualified] : [entry.command])
      .map(name => ({ id: entry.skill.id, name })))
    .filter(item => item.name !== '')
    .sort((a, b) => b.name.length - a.name.length)

  const out: AssistantInlineSegment[] = []
  let buffer = ''
  const flush = (): void => {
    if (!buffer) return
    out.push({ type: 'text', text: buffer })
    buffer = ''
  }
  const push = (segment: AssistantInlineSegment): void => {
    flush()
    out.push(segment)
  }

  let index = 0
  while (index < text.length) {
    let attachment: (typeof attachments)[number] | undefined
    for (const candidate of attachments) {
      if (text.startsWith(candidate.placeholder, index)) {
        attachment = candidate
        break
      }
    }
    if (attachment) {
      push({
        type: 'attachment',
        text: attachment.placeholder,
        placeholder: attachment.placeholder,
        attachmentKind: attachment.attachmentKind,
        ...(attachment.id !== undefined ? { id: attachment.id } : {}),
        ...(attachment.name !== undefined ? { name: attachment.name } : {}),
      })
      index += attachment.placeholder.length
      continue
    }
    if (text[index] === '/' && (index === 0 || /\s/.test(text[index - 1]!))) {
      let matchedSkill: (typeof skills)[number] | undefined
      for (const candidate of skills) {
        const end = index + 1 + candidate.name.length
        if (text.startsWith(candidate.name, index + 1) && boundaryAfter(text, end)) {
          matchedSkill = candidate
          break
        }
      }
      if (matchedSkill) {
        const raw = text.slice(index, index + 1 + matchedSkill.name.length)
        push({
          type: 'skill',
          text: raw,
          name: matchedSkill.name,
          ...(matchedSkill.id !== undefined ? { id: matchedSkill.id } : {}),
        })
        index += raw.length
        continue
      }
    }
    if (text[index] === '@' && boundaryBefore(text, index)) {
      let mention: (typeof mentions)[number] | undefined
      for (const candidate of mentions) {
        const end = index + 1 + candidate.name.length
        if (text.startsWith(candidate.name, index + 1) && boundaryAfter(text, end)) {
          mention = candidate
          break
        }
      }
      if (!mention) {
        let end = index + 1
        while (end < text.length && !GENERIC_MENTION_STOP.test(text[end]!)) end += 1
        if (end > index + 1) {
          push({
            type: 'mention',
            text: text.slice(index, end),
            name: text.slice(index + 1, end),
            mentionKind: 'mention',
          })
          index = end
          continue
        }
      } else {
        const raw = text.slice(index, index + 1 + mention.name.length)
        push({
          type: 'mention',
          text: raw,
          name: mention.name,
          mentionKind: mention.kind,
          ...(mention.id !== undefined ? { id: mention.id } : {}),
        })
        index += raw.length
        continue
      }
    }
    buffer += text[index]!
    index += 1
  }
  flush()
  return out
}

export function insertAssistantInlinePlaceholders(
  text: string,
  selection: { start: number; end: number },
  placeholders: readonly string[],
): { value: string; caret: number; inserted: number } {
  const tokens = placeholders.map(item => item.trim()).filter(item => item !== '')
  const length = text.length
  const clamp = (value: number): number => Math.max(0, Math.min(length, Number.isFinite(value) ? Math.floor(value) : length))
  const start = clamp(selection.start)
  const end = Math.max(start, clamp(selection.end))
  if (!tokens.length) return { value: text, caret: end, inserted: 0 }
  const consumeSpace = text[end] === ' ' ? end + 1 : end
  const leading = start > 0 && !/\s/.test(text[start - 1]!) ? ' ' : ''
  const inserted = `${leading}${tokens.join(' ')} `
  return {
    value: text.slice(0, start) + inserted + text.slice(consumeSpace),
    caret: start + inserted.length,
    inserted: tokens.length,
  }
}

export function removeAssistantInlinePlaceholder(
  text: string,
  placeholder: string,
  caret?: number,
): { value: string; caret: number; removed: number } {
  const token = placeholder.trim()
  const originalLength = text.length
  let cursor = typeof caret === 'number' && Number.isFinite(caret)
    ? Math.max(0, Math.min(originalLength, Math.floor(caret)))
    : originalLength
  if (!token) return { value: text, caret: cursor, removed: 0 }
  const mention = token.startsWith('@')
  let result = text
  let removed = 0
  let index = 0
  while (index <= result.length) {
    const found = result.indexOf(token, index)
    if (found < 0) break
    const tokenEnd = found + token.length
    // Mention tokens must not eat a longer name's prefix (`@A` inside `@AB`).
    if (mention && (!boundaryBefore(result, found) || !boundaryAfter(result, tokenEnd))) {
      index = found + 1
      continue
    }
    let start = found
    let end = tokenEnd
    if (result[end] === ' ') end += 1
    else if (start > 0 && result[start - 1] === ' ') start -= 1
    if (cursor >= end) cursor -= end - start
    else if (cursor > start) cursor = start
    result = result.slice(0, start) + result.slice(end)
    removed += 1
    index = start
  }
  if (!removed) return { value: text, caret: cursor, removed: 0 }
  const trimmed = result.trimEnd()
  cursor = Math.max(0, Math.min(trimmed.length, cursor - (result.length - trimmed.length)))
  return { value: trimmed, caret: cursor, removed }
}

export interface AssistantInlineTokenPresence {
  mentions: Set<string>
  attachments: Set<string>
}

/** Collect the ids of currently materialized mention/attachment tokens from split segments. */
export function assistantInlineTokenPresence(segments: readonly AssistantInlineSegment[]): AssistantInlineTokenPresence {
  const mentions = new Set<string>()
  const attachments = new Set<string>()
  for (const segment of segments) {
    if (segment.type === 'mention' && segment.id) mentions.add(segment.id)
    else if (segment.type === 'attachment' && segment.id) attachments.add(segment.id)
  }
  return { mentions, attachments }
}

/** Ids that were present in the previous text but are gone after an edit. */
export function removedAssistantInlineTokens(
  previous: AssistantInlineTokenPresence,
  next: AssistantInlineTokenPresence,
): { mentions: string[]; attachments: string[] } {
  return {
    mentions: [...previous.mentions].filter(id => !next.mentions.has(id)),
    attachments: [...previous.attachments].filter(id => !next.attachments.has(id)),
  }
}
