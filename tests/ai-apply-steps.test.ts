/**
 * AI 第二刀：模型回复 → 待执行步骤的收窄（纯判据，零 I/O）。
 *
 * 钉三件事：① 产物就是 `AutomationStep`，不是另一套提案形状；② 只认候选里的 id，
 * 名称/未知值一律丢掉；③ 新字段/标签只进 drafts，不进 steps，执行按钮碰不到它们。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AI_APPLY_MAX_STEPS, buildApplyStepsPrompt, parseApplySteps, stepsAsReusableRule, type AiApplyCandidates } from '../src/core/ai/apply-steps.ts'

const candidates: AiApplyCandidates = {
  tags: [
    { id: 'tag-a', name: '项目A' },
    { id: 'tag-b', name: '项目B' },
  ],
  // 摘标签的输出域：只有这块现在挂着的才能摘
  blockTags: [{ blockId: 'b1', tags: [{ id: 'tag-a', name: '项目A' }, { id: 'tag-b', name: '项目B' }] }],
  propDefs: [
    { id: 'def-state', label: '状态', kind: 'select', choices: [{ id: 'choice-done', label: '已完成' }] },
    { id: 'def-score', label: '分数', kind: 'number', choices: [] },
  ],
  iconCatalog: {
    has: (name) => name === 'rocket',
    search: (q) => (q === 'launch' ? ['rocket'] : []),
  },
}

const ids = ['b1', 'b2']

test('合法回复：四种动作都收成 AutomationStep，参数已是字面量', () => {
  const text = JSON.stringify({
    steps: [
      { id: 'b1', cmd: 'core.tags/add', tagId: 'tag-a' },
      { id: 'b1', cmd: 'core.tags/remove', tagId: 'tag-b' },
      { id: 'b1', cmd: 'core.props/set-value', propId: 'def-score', value: 7 },
      { id: 'b2', cmd: 'core.props/clear-value', propId: 'def-state' },
      { id: 'b2', cmd: 'core.block/set-icon', icon: 'lucide:rocket' },
    ],
    drafts: ['建议新建标签：复盘'],
  })
  const r = parseApplySteps(text, ids, candidates)
  assert.deepEqual(r.steps, [
    { cmd: 'core.tags/add', args: { blockId: 'b1', tagId: 'tag-a' } },
    { cmd: 'core.tags/remove', args: { blockId: 'b1', tagId: 'tag-b' } },
    { cmd: 'core.props/set-value', args: { blockId: 'b1', propId: 'def-score', value: 7 } },
    { cmd: 'core.props/clear-value', args: { blockId: 'b2', propId: 'def-state' } },
    { cmd: 'core.block/set-icon', args: { blockId: 'b2', icon: 'lucide:rocket' } },
  ])
  assert.deepEqual(r.drafts, ['建议新建标签：复盘'])
  assert.equal(r.skipped, 0)
})

test('未知 id、未知标签、非法值、坏图标：整条丢掉，不猜不建', () => {
  const text = JSON.stringify({
    steps: [
      { id: 'unknown', cmd: 'core.tags/add', tagId: 'tag-a' },
      { id: 'b1', cmd: 'core.tags/add', tagId: '项目A' },
      { id: 'b1', cmd: 'core.props/set-value', propId: 'def-state', value: '完成' },
      { id: 'b1', cmd: 'core.props/set-value', propId: 'def-score', value: '七' },
      { id: 'b2', cmd: 'core.block/set-icon', icon: 'not-a-real-icon' },
      { id: 'b2', cmd: 'core.tags/remove', tagId: 'tag-a' },
      { id: 'b1', cmd: 'core.props/clear-value', propId: 'missing' },
      { id: 'b1', cmd: 'core.tree/move', parentId: 'b2' },
      { id: 'b2', cmd: 'core.tag/create', name: '复盘' },
    ],
    drafts: ['建议新建标签：复盘'],
  })
  const r = parseApplySteps(text, ids, candidates)
  assert.deepEqual(r.steps, [])
  assert.deepEqual(r.drafts, ['建议新建标签：复盘'], '草稿只供人看，不进 steps')
  assert.equal(r.skipped, 8)
  assert.deepEqual(r.iconMisses, [{ blockId: 'b2', raw: 'not-a-real-icon' }], '坏图标名留给修复环，不当场判死')
})

test('select 只收 choice id，不收显示名', () => {
  const text = JSON.stringify({
    steps: [{ id: 'b1', cmd: 'core.props/set-value', propId: 'def-state', value: 'choice-done' }],
  })
  assert.deepEqual(parseApplySteps(text, ids, candidates).steps, [
    { cmd: 'core.props/set-value', args: { blockId: 'b1', propId: 'def-state', value: 'choice-done' } },
  ])
})

test('提示词把候选交出去，且明说不发明 id', () => {
  const p = buildApplyStepsPrompt([{ id: 'b1', text: '阶段二' }], candidates)
  assert.match(p.system, /never invent an id/)
  assert.match(p.user, /tag-a/)
  assert.match(p.user, /blockTags/)
  assert.match(p.user, /def-state/)
  assert.match(p.user, /"id":"b1"/)
  assert.match(p.system, /core\.tags\/remove/)
})

test('成本闸：steps 最多 40 条', () => {
  const many = Array.from({ length: 60 }, () => ({ id: 'b1', cmd: 'core.tags/add', tagId: 'tag-a' }))
  const r = parseApplySteps(JSON.stringify({ steps: many }), ids, candidates)
  assert.equal(r.steps.length, AI_APPLY_MAX_STEPS)
})

test('存成规则：字面量目标换成运行时目标，参数原样留着', () => {
  const steps = [
    { cmd: 'core.tags/add', args: { blockId: 'b1', tagId: 'tag-a' } },
    { cmd: 'core.props/set-value', args: { blockId: 'b2', propId: 'def-score', value: 7 } },
  ] as const
  const reused = stepsAsReusableRule(steps)
  assert.deepEqual(reused, [
    { cmd: 'core.tags/add', args: { blockId: { ref: 'target' }, tagId: 'tag-a' } },
    { cmd: 'core.props/set-value', args: { blockId: { ref: 'target' }, propId: 'def-score', value: 7 } },
  ])
  assert.deepEqual(steps[0].args.blockId, 'b1', '不改动原提案：执行仍按字面量目标走')
})

test('能力范围：范围外的命令在收窄器里直接丢掉', () => {
  const text = JSON.stringify({
    steps: [
      { id: 'b1', cmd: 'core.tags/add', tagId: 'tag-a' },
      { id: 'b2', cmd: 'core.block/set-icon', icon: 'lucide:rocket' },
    ],
  })
  const r = parseApplySteps(text, ids, candidates, ['core.block/set-icon'])
  assert.deepEqual(r.steps, [{ cmd: 'core.block/set-icon', args: { blockId: 'b2', icon: 'lucide:rocket' } }])
  assert.equal(r.skipped, 1)
  const p = buildApplyStepsPrompt([{ id: 'b1', text: 'x' }], candidates, ['core.block/set-icon'])
  assert.doesNotMatch(p.system, /core\.tags\/add/)
  assert.match(p.system, /core\.block\/set-icon/)
})
