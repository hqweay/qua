/**
 * **助手斜杠技能命令**：`/技能名` 的解析、过滤、选择与按需正文加载（纯字符串/无 DOM）。
 *
 * 只有「行首或空白之后」的 `/` 算命令；`1/2`、`https://…`、`a/b` 与路径 `/usr/bin` 都不触发。
 * 是否弹出菜单由调用方看过滤结果：`/usr` 没有命中任何已启用技能时不弹，保持普通正文输入。
 * 同名跨来源保留独立条目：菜单与 prompt 都带来源标签，斜杠命令在同名冲突时用
 * `<source>:<技能名>` 区分，避免选中一家却串到另一家。
 * 来源标签住在 `AGENT_SKILL_SOURCE_MSG_IDS`，菜单与设置页共用同一套分组名。
 */
import { ACP_COMMAND_PREFIX } from './acp-commands.ts'
import type { AgentSkill, AgentSkillSource, SkillBodyResult } from './skills.ts'

const TOKEN_BOUNDARY_AFTER = /[\s，,。.;；:：!?！？、)）\]】}」』"'“”‘’]/

/** 技能名清洗成可读的斜杠命令名（单行、折叠空白） */
export function cleanSkillSlashName(name: string): string {
  return String(name ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim()
}

/** 插入正文的 skill 命令 token：`/技能名 `（空名返回空串） */
export function assistantSkillSlashToken(name: string): string {
  const clean = cleanSkillSlashName(name)
  return clean === '' ? '' : `/${clean} `
}

function boundaryBefore(text: string, index: number): boolean {
  return index === 0 || /\s/.test(text[index - 1]!)
}

function boundaryAfter(text: string, index: number): boolean {
  return index >= text.length || TOKEN_BOUNDARY_AFTER.test(text[index]!)
}

export interface SlashSkillInput {
  id?: string
  name: string
  description?: string
  enabled?: boolean
  source?: AgentSkill['source']
  kind?: AgentSkill['kind']
}

export interface SlashSkillEntry<T> {
  skill: T
  name: string
  command: string
  /** 带来源前缀的限定命令（名称唯一时也可被显式 `/source:name` 选中） */
  qualified: string
}

function slashSourceOf(skill: SlashSkillInput): string {
  if (skill.source) return skill.source
  if (skill.kind === 'builtin') return 'builtin'
  if (skill.kind === 'block') return 'block'
  const fromId = typeof skill.id === 'string' && skill.id.includes(':') ? skill.id.slice(0, skill.id.indexOf(':')) : ''
  return cleanSkillSlashName(fromId) || 'skill'
}

/**
 * 已启用技能的可调用斜杠命令表。名称唯一时命令就是技能名；同名跨来源时
 * 前面加来源（`codex:review` / `block:review` …），仍冲突再加 `#2` 序号。
 * 短名与别的条目的来源限定名撞名时也用完整来源限定名（例如 Claude 插件
 * `codex:review` 撞上 Codex 的 `review` 限定名，前者落成 `claude:codex:review`），
 * 菜单插入与正文解析共用这一份命令分配。
 */
export function skillSlashEntries<T extends SlashSkillInput>(skills: readonly T[]): SlashSkillEntry<T>[] {
  const enabled = skills.filter((skill) => skill.enabled !== false)
  const entries = enabled
    .map((skill) => ({ skill, name: cleanSkillSlashName(skill.name) }))
    .filter((entry) => entry.name !== '')
  const counts = new Map<string, number>()
  for (const entry of entries) {
    const key = entry.name.toLowerCase()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const qualifiedBases = entries.map((entry) => `${slashSourceOf(entry.skill)}:${entry.name}`)
  const qualifiedOwners = new Map<string, number[]>()
  qualifiedBases.forEach((qualified, index) => {
    const key = qualified.toLowerCase()
    const owners = qualifiedOwners.get(key)
    if (owners) owners.push(index)
    else qualifiedOwners.set(key, [index])
  })
  const needsFull = entries.map((entry, index) => {
    const nameKey = entry.name.toLowerCase()
    return (counts.get(nameKey) ?? 0) > 1
      || (qualifiedOwners.get(nameKey) ?? []).some((owner) => owner !== index)
  })
  const preferred = entries.map((entry, index) => (needsFull[index] ? qualifiedBases[index]! : entry.name))
  const stableOrder = entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const ka = `${a.entry.skill.id ?? ''}\u0000${slashSourceOf(a.entry.skill)}\u0000${a.entry.name}\u0000${a.index}`
      const kb = `${b.entry.skill.id ?? ''}\u0000${slashSourceOf(b.entry.skill)}\u0000${b.entry.name}\u0000${b.index}`
      return ka < kb ? -1 : ka > kb ? 1 : 0
    })
  const used = new Set<string>()
  const commands = entries.map(() => '')
  for (const { index } of stableOrder) {
    const base = preferred[index]!
    let command = base
    let suffix = 2
    while (used.has(command.toLowerCase())) {
      command = `${base}#${suffix}`
      suffix += 1
    }
    used.add(command.toLowerCase())
    commands[index] = command
  }
  return entries.map((entry, index) => {
    const command = commands[index]!
    return {
      ...entry,
      command,
      qualified: needsFull[index] ? command : qualifiedBases[index]!,
    }
  })
}

/** 所有可解析 token → 唯一技能；同一 token 命中多个技能标记为歧义（不自动加载，不靠顺序）。 */
function slashTokenCandidates<T extends SlashSkillInput>(skills: readonly T[]): { name: string; skill: T | null }[] {
  const owners = new Map<string, { name: string; skills: T[] }>()
  const claim = (name: string, skill: T): void => {
    const key = name.toLowerCase()
    const found = owners.get(key)
    if (!found) owners.set(key, { name, skills: [skill] })
    else if (!found.skills.includes(skill)) found.skills.push(skill)
  }
  for (const entry of skillSlashEntries(skills)) {
    claim(entry.command, entry.skill)
    if (entry.qualified !== entry.command) claim(entry.qualified, entry.skill)
  }
  return [...owners.values()]
    .map((item) => ({ name: item.name, skill: item.skills.length === 1 ? item.skills[0]! : null }))
    .sort((a, b) => b.name.length - a.name.length)
}

/** 取单个技能的规范斜杠命令（无命中/空名返回空串） */
export function skillSlashCommand<T extends SlashSkillInput>(skills: readonly T[], skill: T): string {
  return skillSlashEntries(skills).find((entry) => entry.skill === skill || (entry.skill.id !== undefined && entry.skill.id === skill.id))?.command ?? ''
}

/** 按查询词过滤已启用技能（命令/名称/描述，多词收窄）；命令前缀命中优先，其余保持来源顺序 */
export function filterSlashSkills<T extends Pick<AgentSkill, 'name' | 'description'> & SlashSkillInput>(
  skills: readonly T[],
  query: string,
): T[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const entries = skillSlashEntries(skills)
  if (tokens.length === 0) return entries.map((entry) => entry.skill)
  const q = tokens.join(' ')
  const ranked: { skill: T; rank: number; index: number }[] = []
  entries.forEach((entry, index) => {
    const command = entry.command.toLowerCase()
    const qualified = entry.qualified.toLowerCase()
    const name = entry.name.toLowerCase()
    const description = String(entry.skill.description ?? '').toLowerCase()
    const hay = `${command} ${qualified} ${name} ${description}`
    if (!tokens.every((token) => hay.includes(token))) return
    const rank = command.startsWith(q) ? 0 : name.startsWith(q) ? 1 : command.includes(q) || qualified.includes(q) || name.includes(q) ? 2 : 3
    ranked.push({ skill: entry.skill, rank, index })
  })
  ranked.sort((a, b) => a.rank - b.rank || a.index - b.index)
  return ranked.map((item) => item.skill)
}

export interface SlashSkillMatch<T> {
  from: number
  to: number
  name: string
  skill: T
}

/** 找出正文里所有形如 `/技能名` 的命令 token（只认已给出的技能命令，最长命令优先） */
export function matchSlashSkillTokens<T extends SlashSkillInput>(
  text: string,
  skills: readonly T[],
): SlashSkillMatch<T>[] {
  if (text.trimStart().startsWith(ACP_COMMAND_PREFIX)) return []
  const candidates = slashTokenCandidates(skills)
  if (candidates.length === 0) return []
  const out: SlashSkillMatch<T>[] = []
  let index = 0
  while (index < text.length) {
    if (text[index] !== '/' || !boundaryBefore(text, index)) {
      index += 1
      continue
    }
    let matched = false
    for (const candidate of candidates) {
      const end = index + 1 + candidate.name.length
      if (!text.startsWith(candidate.name, index + 1)) continue
      if (!boundaryAfter(text, end)) continue
      // 同一 token 仍有歧义：消费这一段但不选中任何技能（不靠列表顺序取第一项）
      if (candidate.skill !== null) out.push({ from: index, to: end, name: candidate.name, skill: candidate.skill })
      index = end
      matched = true
      break
    }
    if (!matched) index += 1
  }
  return out
}

/** 本轮问题里被 `/技能名` 显式选中的已启用技能（按出现顺序去重） */
export function selectedSlashSkills<T extends Pick<AgentSkill, 'id' | 'name' | 'enabled'> & SlashSkillInput>(
  question: string,
  skills: readonly T[],
): T[] {
  const enabled = skills.filter((skill) => skill.enabled !== false)
  const matches = matchSlashSkillTokens(question, enabled)
  const seen = new Set<string>()
  const out: T[] = []
  for (const match of matches) {
    const key = match.skill.id ?? `${match.skill.name}\0${match.name}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(match.skill)
  }
  return out
}

/**
 * 只为本轮 `/技能名` 显式选中的技能按需取正文，再把正文合并回目录项；
 * 未选中的技能不触发任何读取，读取失败/空正文不伪造成功。
 */
export async function hydrateSelectedAgentSkills(
  question: string,
  skills: readonly AgentSkill[],
  loadBody: (skill: AgentSkill) => Promise<SkillBodyResult | null | undefined> | SkillBodyResult | null | undefined,
): Promise<AgentSkill[]> {
  const selected = selectedSlashSkills(question, skills)
  if (selected.length === 0) return [...skills]
  const loaded = new Map<string, SkillBodyResult>()
  await Promise.all(selected.map(async (skill) => {
    try {
      const result = await loadBody(skill)
      if (result && typeof result.body === 'string' && result.body.trim() !== '') loaded.set(skill.id, result)
    } catch {
      /* 读取失败保持目录条目，不把异常当正文 */
    }
  }))
  if (loaded.size === 0) return [...skills]
  return skills.map((skill) => {
    const body = loaded.get(skill.id)
    if (!body) return skill
    return {
      ...skill,
      body: body.body,
      ...(body.truncated === true ? { truncated: true } : {}),
      ...(body.totalChars !== undefined ? { totalChars: body.totalChars } : {}),
    }
  })
}

export type { AgentSkillSource }
