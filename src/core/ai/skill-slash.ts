/**
 * **助手斜杠技能命令**：`/技能名` 的解析、过滤与选择（纯字符串，零 DOM）。
 *
 * 只有「行首或空白之后」的 `/` 算命令；`1/2`、`https://…`、`a/b` 与路径 `/usr/bin` 都不触发。
 * 是否弹出菜单由调用方看过滤结果：`/usr` 没有命中任何已启用技能时不弹，保持普通正文输入。
 * 来源标签住在 `AGENT_SKILL_SOURCE_MSG_IDS`，菜单与设置页共用同一套分组名。
 */
import type { AgentSkill } from './skills.ts'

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

/** 按查询词过滤已启用技能（名称/描述，多词收窄）；名称前缀命中优先，其余保持来源顺序 */
export function filterSlashSkills<T extends Pick<AgentSkill, 'name' | 'description'> & { enabled?: boolean }>(
  skills: readonly T[],
  query: string,
): T[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const enabled = skills.filter((skill) => skill.enabled !== false)
  if (tokens.length === 0) return enabled
  const q = tokens.join(' ')
  const ranked: { skill: T; rank: number; index: number }[] = []
  enabled.forEach((skill, index) => {
    const name = cleanSkillSlashName(skill.name).toLowerCase()
    const hay = `${name} ${skill.description.toLowerCase()}`
    if (!tokens.every((token) => hay.includes(token))) return
    const rank = name.startsWith(q) ? 0 : name.includes(q) ? 1 : 2
    ranked.push({ skill, rank, index })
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

/** 找出正文里所有形如 `/技能名` 的命令 token（只认已给出的技能名，最长名优先） */
export function matchSlashSkillTokens<T extends { name: string }>(
  text: string,
  skills: readonly T[],
): SlashSkillMatch<T>[] {
  const candidates = skills
    .map((skill) => ({ skill, name: cleanSkillSlashName(skill.name) }))
    .filter((item) => item.name !== '')
    .sort((a, b) => b.name.length - a.name.length)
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
      out.push({ from: index, to: end, name: candidate.name, skill: candidate.skill })
      index = end
      matched = true
      break
    }
    if (!matched) index += 1
  }
  return out
}

/** 本轮问题里被 `/技能名` 显式选中的已启用技能（按出现顺序去重） */
export function selectedSlashSkills<T extends { id: string; name: string; enabled?: boolean }>(
  question: string,
  skills: readonly T[],
): T[] {
  const enabled = skills.filter((skill) => skill.enabled !== false)
  const matches = matchSlashSkillTokens(question, enabled)
  const seen = new Set<string>()
  const out: T[] = []
  for (const match of matches) {
    if (seen.has(match.skill.id)) continue
    seen.add(match.skill.id)
    out.push(match.skill)
  }
  return out
}
