/**
 * **外部运行提案**：`planRunProposal` 只读判定，把目标、选中分支与步骤副本冻结成
 * 审阅快照。拒绝要指名原因、整份拒绝（不做半提案），且不改任何块。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, type AutomationDef, type Block } from '../src/core/index.ts'
import { planRunProposal } from '../src/core/automation/proposal.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'

function rule(branches: AutomationDef['branches'], over: Partial<AutomationDef> = {}): Block {
  return mkBlock('整理规则', {
    props: {
      _automation: { enabled: true, triggers: ['manual'], branches, ...over } satisfies AutomationDef,
    },
  })
}

test('正常提案：按目标各自命中分支冻结步骤；重复目标去重；零写入；改定义不影响已冻结副本', () => {
  const a = mkBlock('A')
  const b = mkBlock('B')
  const r = rule([
    { when: { is: a.id }, steps: [{ cmd: 'core.props/set-value', args: { propId: 'def-p', value: 'A' } }] },
    { when: { is: b.id }, steps: [{ cmd: 'core.props/set-value', args: { propId: 'def-p', value: 'B' } }] },
  ])
  const kb = new MemoryKb(new BlockStore([r, a, b]))
  const before = JSON.stringify(kb.roots())

  const out = planRunProposal(kb, r.id, [a.id, b.id, a.id])
  assert.equal(out.ok, true)
  if (!out.ok) return
  assert.equal(out.proposal.automationId, r.id)
  assert.equal(out.proposal.name, '整理规则')
  assert.deepEqual(
    out.proposal.items.map((i) => [i.targetId, i.branchIndex, i.steps[0]!.args.value]),
    [
      [a.id, 0, 'A'],
      [b.id, 1, 'B'],
    ],
  )
  assert.deepEqual(JSON.parse(JSON.stringify(kb.roots())), JSON.parse(before), '提案不写库')

  // 冻结副本：再改定义，提案里的步骤不动
  const live = (kb.get(r.id)!.props!._automation as AutomationDef).branches[0]!.steps[0]!
  live.args = { ...live.args, value: '改掉了' }
  assert.equal(out.proposal.items[0]!.steps[0]!.args.value, 'A')
})

test('兜底分支：没有 when 的最后一条可命中；条目保持调用方顺序', () => {
  const a = mkBlock('A')
  const b = mkBlock('B')
  const r = rule([
    { when: { is: a.id }, steps: [{ cmd: 'core.props/set-value', args: { propId: 'def-p', value: 'A' } }] },
    { steps: [{ cmd: 'core.props/set-value', args: { propId: 'def-p', value: '兜底' } }] },
  ])
  const kb = new MemoryKb(new BlockStore([r, a, b]))
  const out = planRunProposal(kb, r.id, [b.id, a.id])
  assert.equal(out.ok, true)
  if (!out.ok) return
  assert.deepEqual(
    out.proposal.items.map((i) => [i.targetId, i.branchIndex]),
    [
      [b.id, 1],
      [a.id, 0],
    ],
  )
})

test('拒绝矩阵：未知规则／坏定义／停用／无手动触发', () => {
  const target = mkBlock('目标')
  const plain = mkBlock('不是规则')
  const broken = mkBlock('坏规则', {
    props: { _automation: { enabled: true, triggers: ['manual'], branches: [] } },
  })
  const disabled = rule([{ steps: [{ cmd: 'core.props/set-value', args: { propId: 'def-p', value: 'x' } }] }], { enabled: false })
  const eventOnly = rule(
    [{ steps: [{ cmd: 'core.props/set-value', args: { propId: 'def-p', value: 'x' } }] }],
    { triggers: [{ on: 'entered', query: { is: target.id } }] },
  )
  const kb = new MemoryKb(new BlockStore([plain, broken, disabled, eventOnly, target]))
  assert.deepEqual(planRunProposal(kb, 'missing', [target.id]), { ok: false, reason: 'unknown-automation' })
  assert.deepEqual(planRunProposal(kb, plain.id, [target.id]), { ok: false, reason: 'unknown-automation' })
  assert.deepEqual(planRunProposal(kb, broken.id, [target.id]), { ok: false, reason: 'broken' })
  assert.deepEqual(planRunProposal(kb, disabled.id, [target.id]), { ok: false, reason: 'disabled' })
  assert.deepEqual(planRunProposal(kb, eventOnly.id, [target.id]), { ok: false, reason: 'noManual' })
})

test('拒绝矩阵：目标问题整份拒（空／缺／自指），不做半提案', () => {
  const a = mkBlock('A')
  const r = rule([{ steps: [{ cmd: 'core.props/set-value', args: { propId: 'def-p', value: 'x' } }] }])
  const kb = new MemoryKb(new BlockStore([r, a]))
  assert.deepEqual(planRunProposal(kb, r.id, []), { ok: false, reason: 'noTarget' })
  assert.deepEqual(planRunProposal(kb, r.id, ['missing']), { ok: false, reason: 'noTarget' })
  assert.deepEqual(planRunProposal(kb, r.id, [a.id, 'missing']), { ok: false, reason: 'noTarget' })
  assert.deepEqual(planRunProposal(kb, r.id, [r.id]), { ok: false, reason: 'selfTarget' })
  assert.deepEqual(planRunProposal(kb, r.id, [a.id, r.id]), { ok: false, reason: 'selfTarget' })
})

test('拒绝矩阵：无分支命中／空步骤／AI 分支／光标步骤', () => {
  const a = mkBlock('A')
  const b = mkBlock('B')
  const noMatch = rule([{ when: { is: a.id }, steps: [{ cmd: 'core.props/set-value', args: { propId: 'def-p', value: 'x' } }] }])
  const noSteps = rule([{ steps: [] }])
  const ai = rule([{ steps: [], recipeId: 'builtin/organize' }])
  const caret = rule([{ steps: [{ cmd: 'core.editor/insert-text', args: { text: 'x' } }] }])
  const kb = new MemoryKb(new BlockStore([noMatch, noSteps, ai, caret, a, b]))
  assert.deepEqual(planRunProposal(kb, noMatch.id, [b.id]), { ok: false, reason: 'whenFailed' })
  assert.deepEqual(planRunProposal(kb, noSteps.id, [a.id]), { ok: false, reason: 'noSteps' })
  assert.deepEqual(planRunProposal(kb, ai.id, [a.id]), { ok: false, reason: 'aiNeedsReview' })
  assert.deepEqual(planRunProposal(kb, caret.id, [a.id]), { ok: false, reason: 'needsCaret' })
})
