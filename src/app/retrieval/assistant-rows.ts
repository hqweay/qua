import { aliasLeaf, displayNameOf, normalizeAlias, primaryAliasOf } from '../../core/identity/alias.ts'
import { hasList, type Block } from '../../core/model/model.ts'
import { walkForest } from '../../core/model/walk.ts'
import { markNameParts } from '../../core/search/query.ts'
import { AGENT_SKILL_SOURCE_MSG_IDS, agentSkillSource, type AgentSkill } from '../../core/ai/skills.ts'
import { cleanSkillSlashName, filterSlashSkills, skillSlashEntries } from '../../core/ai/skill-slash.ts'
import { ACP_COMMAND_PREFIX, type AcpCommand } from '../../core/ai/acp-commands.ts'
import { t } from '../../core/infra/msg.ts'
import type { Row } from '../../ui/overlay/layers.ts'
import { mentionRows } from './mention-rows.ts'
import { createNameChoice } from './name-choice.ts'

export interface AssistantCandidateDeps {
  /** Current forest, read on each query (same source as the editor triggers). */
  forest: () => readonly Block[]
  recentIds?: () => readonly string[]
  refCount?: (blockId: string) => number
  /** 已启用技能（斜杠 `/` 菜单数据源；缺省无技能） */
  skills?: () => readonly AgentSkill[]
}

function leafKey(leaf: string): string {
  return normalizeAlias(leaf) || leaf.toLowerCase()
}

/**
 * Pages can share a display leaf (`A/笔记`, `B/笔记`) while their full
 * addresses stay unique. Candidate rows always carry the full path as a hint
 * when one exists; duplicate leaves promote the label to the full path so two
 * rows never look like the same page.
 */
function labelPagePaths(rows: readonly Row[], forest: readonly Block[], query: string): Row[] {
  const byId = new Map<string, Block>()
  const leafCount = new Map<string, number>()
  walkForest(forest, (b) => {
    byId.set(b.id, b)
    if (!hasList(b, 'page')) return
    const raw = (primaryAliasOf(b) || displayNameOf(b)).trim()
    const leaf = aliasLeaf(raw) || displayNameOf(b).trim()
    const key = leafKey(leaf)
    leafCount.set(key, (leafCount.get(key) ?? 0) + 1)
  })
  const marked = query.trim()
  return rows.map((row) => {
    const pick = row.pick
    if (pick?.kind !== 'page' && pick?.kind !== 'block') return row
    const block = byId.get(pick.id)
    if (!block) return row
    // Empty-query mentions can surface a page through the generic block path;
    // the page identity still decides the add payload (direct children, not a block).
    const isPage = pick.kind === 'page' || hasList(block, 'page')
    if (!isPage) return row
    const raw = (primaryAliasOf(block) || displayNameOf(block)).trim()
    const leaf = aliasLeaf(raw) || displayNameOf(block).trim()
    const full = raw.includes('/') ? raw : leaf
    const duplicate = (leafCount.get(leafKey(leaf)) ?? 0) > 1
    let next: Row = pick.kind === 'page' ? row : {
      ...row,
      pick: { kind: 'page', id: pick.id, name: pick.name || displayNameOf(block) },
    }
    if (duplicate && next.label !== full && !next.label.toLowerCase().includes(full.toLowerCase())) {
      const label = next.label === leaf ? full : full + ' · ' + next.label
      next = { ...next, label, parts: markNameParts(label, marked) }
    }
    if (full !== leaf) {
      const hint = next.hint ?? ''
      if (!hint.toLowerCase().includes(full.toLowerCase())) {
        next = { ...next, hint: hint ? full + ' · ' + hint : full }
      }
    }
    return next
  })
}

function mentionCandidates(query: string, forest: readonly Block[], deps: AssistantCandidateDeps): Row[] {
  const rows = mentionRows(query, {
    forest: () => forest,
    selfBlockId: () => null,
    refCount: deps.refCount ?? (() => 0),
    newPageAltHint: '',
    recentIds: deps.recentIds ?? (() => []),
  }).filter((row) => {
    const pick = row.pick
    return (pick?.kind === 'page' || pick?.kind === 'block') && pick.id !== ''
  })
  return labelPagePaths(rows, forest, query)
}

function tagCandidates(query: string, forest: readonly Block[]): Row[] {
  const choice = createNameChoice(forest, {
    kind: 'tag',
    allowCreate: false,
    idPrefix: 'assistant/tag',
    tagGroup: 'retrieval/2-tag',
  })
  return choice.rows(query).filter((row) => row.pick?.kind === 'tag' && row.pick.id !== '')
}

const SKILL_SOURCE_ICON: Record<string, string> = {
  builtin: 'lucide:book-open',
  block: 'lucide:file-text',
  codex: 'lucide:terminal',
  opencode: 'lucide:sparkles',
  claude: 'lucide:bot',
}

function slashSkillCandidates(query: string, deps: AssistantCandidateDeps): Row[] {
  const skills = deps.skills?.() ?? []
  const commands = new Map(skillSlashEntries(skills).map((entry) => [entry.skill.id, entry.command]))
  return filterSlashSkills(skills, query).map((skill) => {
    const source = agentSkillSource(skill)
    const name = cleanSkillSlashName(skill.name) || skill.name
    const slash = commands.get(skill.id) ?? name
    return {
      id: `assistant/skill/${skill.id}`,
      label: name,
      slash,
      description: skill.description,
      badge: t(AGENT_SKILL_SOURCE_MSG_IDS[source]),
      icon: SKILL_SOURCE_ICON[source] ?? 'lucide:book-open',
      search: `${slash} ${skill.name} ${skill.description}`,
    } satisfies Row
  })
}

function slashAcpCommandCandidates(query: string, commands: readonly AcpCommand[]): Row[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return commands.flatMap((command) => {
    const name = command.name
    const description = command.description
    const hint = command.hint ?? ''
    const nativeToken = `${ACP_COMMAND_PREFIX}${name}`
    const search = `/${name} ${nativeToken} ${description} ${hint}`
    if (!tokens.every((token) => search.toLowerCase().includes(token))) return []
    return [{
      id: `assistant/acp-command/${name}`,
      label: `/${name}`,
      slash: `${ACP_COMMAND_PREFIX.slice(1)}${name}`,
      description,
      ...(hint !== '' ? { hint } : {}),
      badge: t('ui.ai.acp.commands.badge'),
      icon: 'lucide:terminal',
      search,
    }]
  })
}

/** Candidate rows for assistant composer completion (`@` blocks/pages, `#` tags, `/` enabled skills). */
export function assistantCandidateRows(
  ch: '@' | '#' | '/',
  query: string,
  deps: AssistantCandidateDeps,
  acpCommands: readonly AcpCommand[] = [],
): Row[] {
  if (ch === '/') {
    const skills = slashSkillCandidates(query, deps)
    const native = slashAcpCommandCandidates(query, acpCommands)
    if (!native.length) return skills
    const needle = query.trim().toLowerCase()
    const rank = (row: Row): number => {
      if (!needle) return row.id.startsWith('assistant/skill/builtin/') ? 0 : row.id.startsWith('assistant/acp-command/') ? 1 : 2
      const alias = row.slash?.toLowerCase()
      const name = row.label.toLowerCase().replace(/^\//, '')
      if (name === needle || alias === needle) return 0
      return name.startsWith(needle) || alias?.startsWith(needle) ? 1 : 2
    }
    return [...skills, ...native].sort((a, b) => rank(a) - rank(b))
  }
  const forest = deps.forest()
  return ch === '@' ? mentionCandidates(query, forest, deps) : tagCandidates(query, forest)
}
