import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  assistantSkillSlashToken,
  cleanSkillSlashName,
  filterSlashSkills,
  hydrateSelectedAgentSkills,
  matchSlashSkillTokens,
  selectedSlashSkills,
  skillSlashEntries,
} from '../src/core/ai/skill-slash.ts'
import {
  AGENT_SKILL_SOURCE_MSG_IDS,
  AGENT_SKILL_SOURCE_ORDER,
  BUILTIN_SKILL_PLAN_ID,
  agentSkillSource,
  resolveAgentSkills,
  type AgentSkill,
} from '../src/core/ai/skills.ts'
import { assistantCandidateRows } from '../src/app/retrieval/assistant-rows.ts'

const skills: AgentSkill[] = [
  { id: 'builtin/agent-skill-author', kind: 'builtin', source: 'builtin', name: '编写 Agent Skill', description: '按 Qua 约定创建技能', body: 'b', enabled: true, declaredEnabled: true },
  { id: 'block:1', kind: 'block', source: 'block', name: '整理会议纪要', description: '把会议记录整理成结论与待办', body: 'm', enabled: true, declaredEnabled: true, blockId: '0192a0b1c2d3e4f50617283940a5b605' },
  { id: 'codex:review', kind: 'file', source: 'codex', name: 'review', description: 'Code review and testing checklist', body: 'r', enabled: true, declaredEnabled: true },
  { id: 'codex:review-code', kind: 'file', source: 'codex', name: 'review-code', description: 'Longer review flow', body: 'rc', enabled: true, declaredEnabled: true },
  { id: 'opencode:anime-lookup', kind: 'file', source: 'opencode', name: 'anime-lookup', description: '查询番剧详细信息', body: 'a', enabled: true, declaredEnabled: true },
  { id: 'claude:off', kind: 'file', source: 'claude', name: 'off-skill', description: '被停用的技能', body: 'o', enabled: false, declaredEnabled: true },
]

test('斜杠命令名与 token：清洗空白/控制字符，空名不产生命令', () => {
  assert.equal(cleanSkillSlashName('  review \u0000 code  '), 'review code')
  assert.equal(assistantSkillSlashToken('ego-browser'), '/ego-browser ')
  assert.equal(assistantSkillSlashToken('  多词   技能 '), '/多词 技能 ')
  assert.equal(assistantSkillSlashToken('  '), '')
})

test('过滤已启用技能：名称/描述多词收窄、名称前缀优先、停用项不出现、空查询返回全部启用', () => {
  assert.deepEqual(filterSlashSkills(skills, '').map((s) => s.id), [
    'builtin/agent-skill-author', 'block:1', 'codex:review', 'codex:review-code', 'opencode:anime-lookup',
  ])
  assert.deepEqual(filterSlashSkills(skills, 'review').map((s) => s.id), [
    'codex:review', 'codex:review-code',
  ])
  assert.deepEqual(filterSlashSkills(skills, 'review flow').map((s) => s.id), ['codex:review-code'])
  assert.deepEqual(filterSlashSkills(skills, '会议 待办').map((s) => s.id), ['block:1'])
  assert.deepEqual(filterSlashSkills(skills, '番剧').map((s) => s.id), ['opencode:anime-lookup'])
  assert.deepEqual(filterSlashSkills(skills, 'off-skill'), [], '停用技能不参与菜单过滤')
  assert.deepEqual(filterSlashSkills(skills, 'usr'), [], '无命中时返回空（菜单不弹）')
  assert.deepEqual(filterSlashSkills(skills, 'REVIEW FLOW').map((s) => s.id), ['codex:review-code'])
})

test('/token 边界：行首/空白后命中、最长名优先、URL/分数/路径不误判、标点可收尾', () => {
  const names = skills.map((s) => ({ id: s.id, name: s.name }))
  const matches = matchSlashSkillTokens('/review-code 和 /review，再看 /anime-lookup', names)
  assert.deepEqual(matches.map((m) => [m.from, m.to, m.name, m.skill.id]), [
    [0, 12, 'review-code', 'codex:review-code'],
    [15, 22, 'review', 'codex:review'],
    [26, 39, 'anime-lookup', 'opencode:anime-lookup'],
  ])
  assert.deepEqual(matchSlashSkillTokens('1/review https://x.test/review a/review', names), [])
  assert.deepEqual(matchSlashSkillTokens('/usr /usr/bin', names), [])
  assert.deepEqual(matchSlashSkillTokens('前面/review', names), [], '斜杠前不是空白不算命令')
  assert.deepEqual(matchSlashSkillTokens('前文\n/review', names).map((m) => m.name), ['review'])
})

test('本轮选中技能：按出现顺序去重、只含已启用、不误选 /usr', () => {
  assert.deepEqual(selectedSlashSkills('/review 看下 /review-code 和 /review', skills).map((s) => s.id), [
    'codex:review', 'codex:review-code',
  ])
  assert.deepEqual(selectedSlashSkills('/off-skill 试试', skills), [])
  assert.deepEqual(selectedSlashSkills('/usr/bin 看看', skills), [])
  assert.deepEqual(selectedSlashSkills('普通问题', skills), [])
  assert.deepEqual(selectedSlashSkills('/整理会议纪要，给结论', skills).map((s) => s.id), ['block:1'])
})

test('来源分组与菜单行：设置与斜杠菜单共用来源名，每行带描述与来源标签', () => {
  for (const source of AGENT_SKILL_SOURCE_ORDER) {
    assert.ok(AGENT_SKILL_SOURCE_MSG_IDS[source].startsWith('ui.ai.skills.'), source)
  }
  assert.equal(agentSkillSource({ kind: 'file', source: 'codex' }), 'codex')
  assert.equal(agentSkillSource({ kind: 'builtin' }), 'builtin')
  assert.equal(agentSkillSource({ kind: 'block' }), 'block')

  const deps = { forest: () => [], skills: () => skills }
  const rows = assistantCandidateRows('/', 'review', deps)
  assert.equal(rows.length, 2)
  assert.equal(rows[0]!.label, 'review')
  assert.equal(rows[0]!.description, 'Code review and testing checklist')
  assert.equal(rows[0]!.badge, 'Codex')
  assert.equal(rows[0]!.id, 'assistant/skill/codex:review')
  assert.equal(rows[0]!.pick, undefined)
  assert.deepEqual(assistantCandidateRows('/', 'usr', deps), [])
  const builtin = assistantCandidateRows('/', 'Agent Skill', deps)
  assert.equal(builtin[0]!.badge, '内置')
  const anime = assistantCandidateRows('/', '番剧', deps)
  assert.equal(anime[0]!.badge, 'OpenCode')
  assert.equal(assistantCandidateRows('/', '会议', deps)[0]!.badge, '笔记块')
  const all = assistantCandidateRows('/', '', deps)
  assert.equal(all.length, 5, '空查询（单独敲 /）列出所有已启用技能')
  assert.equal(all[0]!.slash, '编写 Agent Skill')
})

test('同名跨来源保留可区分：菜单行、斜杠命令与选中结果不串源', async () => {
  const dup: AgentSkill[] = [
    { id: 'codex:review', kind: 'file', source: 'codex', name: 'review', description: 'Codex 审查', enabled: true, declaredEnabled: true },
    { id: 'claude:review', kind: 'file', source: 'claude', name: 'review', description: 'Claude 审查', enabled: true, declaredEnabled: true },
  ]
  const entries = skillSlashEntries(dup)
  assert.deepEqual(entries.map((e) => [e.skill.id, e.command]), [
    ['codex:review', 'codex:review'],
    ['claude:review', 'claude:review'],
  ])
  assert.deepEqual(filterSlashSkills(dup, '').map((s) => s.id), ['codex:review', 'claude:review'])
  assert.deepEqual(filterSlashSkills(dup, 'claude').map((s) => s.id), ['claude:review'])
  assert.deepEqual(selectedSlashSkills('/review 看看', dup), [], '同名裸命令有歧义，不串选两家')
  assert.deepEqual(selectedSlashSkills('/codex:review 看看', dup).map((s) => s.id), ['codex:review'])
  assert.deepEqual(selectedSlashSkills('/claude:review 看看', dup).map((s) => s.id), ['claude:review'])
  const rows = assistantCandidateRows('/', 'review', { forest: () => [], skills: () => dup })
  assert.deepEqual(rows.map((r) => [r.badge, r.slash]), [['Codex', 'codex:review'], ['Claude', 'claude:review']])

  const calls: string[] = []
  const hydrated = await hydrateSelectedAgentSkills('/codex:review 看看', dup, async (skill) => {
    calls.push(skill.id)
    return { body: `BODY ${skill.id}` }
  })
  assert.deepEqual(calls, ['codex:review'], '只加载被选中的技能正文')
  assert.equal(hydrated.find((s) => s.id === 'codex:review')!.body, 'BODY codex:review')
  assert.equal(hydrated.find((s) => s.id === 'claude:review')!.body, undefined)

  const noSelectionCalls: string[] = []
  const unselected = await hydrateSelectedAgentSkills('普通问题', dup, async (skill) => {
    noSelectionCalls.push(skill.id)
    return { body: 'x' }
  })
  assert.deepEqual(noSelectionCalls, [])
  assert.equal(unselected.every((s) => s.body === undefined), true)
})

test('新增内置技能与同名用户技能仍按原来源限定冲突规则解析', () => {
  const builtin = resolveAgentSkills({ tagFound: false, skills: [], issues: [] }, undefined)
    .find((skill) => skill.id === BUILTIN_SKILL_PLAN_ID)!
  const userSkill: AgentSkill = {
    id: 'block:plan', kind: 'block', source: 'block', name: 'plan', description: '用户自己的计划技能',
    enabled: true, declaredEnabled: true, blockId: 'plan-block',
  }
  const pair = [builtin, userSkill]
  assert.deepEqual(skillSlashEntries(pair).map((entry) => [entry.skill.id, entry.command]), [
    [BUILTIN_SKILL_PLAN_ID, 'builtin:plan'],
    ['block:plan', 'block:plan'],
  ])
  assert.deepEqual(selectedSlashSkills('/plan 看一下', pair), [], '冲突时裸命令不靠顺序选中')
  assert.deepEqual(selectedSlashSkills('/builtin:plan 看一下', pair).map((skill) => skill.id), [BUILTIN_SKILL_PLAN_ID])
  assert.deepEqual(selectedSlashSkills('/block:plan 看一下', pair).map((skill) => skill.id), ['block:plan'])
  assert.deepEqual(assistantCandidateRows('/', 'plan', { forest: () => [], skills: () => pair })
    .map((row) => [row.id, row.slash]), [
    [`assistant/skill/${BUILTIN_SKILL_PLAN_ID}`, 'builtin:plan'],
    ['assistant/skill/block:plan', 'block:plan'],
  ])
})

test('插件前缀含冒号：短名撞他人限定名时用完整来源限定名，正反顺序菜单点选到加载不串源', async () => {
  const codexReview: AgentSkill = {
    id: 'codex:review', kind: 'file', source: 'codex', name: 'review',
    description: 'Codex 审查', enabled: true, declaredEnabled: true,
  }
  const claudePlugin: AgentSkill = {
    id: 'claude:plugins/codex/skills/review', kind: 'file', source: 'claude', name: 'codex:review',
    description: 'Claude 插件审查', enabled: true, declaredEnabled: true,
  }
  for (const pair of [[codexReview, claudePlugin], [claudePlugin, codexReview]] as const) {
    const entries = skillSlashEntries(pair)
    const byId = new Map(entries.map((entry) => [entry.skill.id, entry]))
    assert.equal(byId.get('codex:review')?.command, 'review')
    assert.equal(byId.get('claude:plugins/codex/skills/review')?.command, 'claude:codex:review')
    assert.equal(byId.get('claude:plugins/codex/skills/review')?.qualified, 'claude:codex:review')
    assert.deepEqual(selectedSlashSkills('/codex:review 看看', pair).map((s) => s.id), ['codex:review'], '合法来源限定仍命中 codex')
    assert.deepEqual(selectedSlashSkills('/claude:codex:review 看看', pair).map((s) => s.id), ['claude:plugins/codex/skills/review'])

    const rows = assistantCandidateRows('/', '', { forest: () => [], skills: () => pair })
    const codexRow = rows.find((r) => r.id === 'assistant/skill/codex:review')
    const pluginRow = rows.find((r) => r.id === 'assistant/skill/claude:plugins/codex/skills/review')
    assert.ok(codexRow && pluginRow)
    assert.equal(codexRow.slash, 'review')
    assert.equal(pluginRow.slash, 'claude:codex:review')
    for (const [row, id] of [[codexRow, 'codex:review'], [pluginRow, 'claude:plugins/codex/skills/review']] as const) {
      const token = assistantSkillSlashToken(row.slash ?? row.label).trim()
      assert.deepEqual(selectedSlashSkills(`${token} 看看`, pair).map((s) => s.id), [id])
      const calls: string[] = []
      const hydrated = await hydrateSelectedAgentSkills(`${token} 看看`, pair, async (skill) => {
        calls.push(skill.id)
        return { body: `BODY ${skill.id}` }
      })
      assert.deepEqual(calls, [id], '点选后只加载对应来源的技能正文')
      assert.equal(hydrated.find((s) => s.id === id)?.body, `BODY ${id}`)
      assert.equal(hydrated.find((s) => s.id !== id)?.body, undefined)
    }
  }
})

test('仍有歧义不自动加载且不靠顺序：同名跨来源裸命令正反排序都不选中', async () => {
  const codex: AgentSkill = {
    id: 'codex:review', kind: 'file', source: 'codex', name: 'review',
    description: 'Codex 审查', enabled: true, declaredEnabled: true,
  }
  const claude: AgentSkill = {
    id: 'claude:review', kind: 'file', source: 'claude', name: 'review',
    description: 'Claude 审查', enabled: true, declaredEnabled: true,
  }
  for (const pair of [[codex, claude], [claude, codex]] as const) {
    assert.deepEqual(selectedSlashSkills('/review 看看', pair), [])
    const calls: string[] = []
    const hydrated = await hydrateSelectedAgentSkills('/review 看看', pair, async (skill) => {
      calls.push(skill.id)
      return { body: 'x' }
    })
    assert.deepEqual(calls, [])
    assert.equal(hydrated.every((s) => s.body === undefined), true)
  }
})
