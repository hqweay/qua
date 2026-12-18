/**
 * **运行提案闭环**：`core.api/propose-run` → 待确认审阅 → 用户确认一笔事务执行；
 * 取消/拒绝/确认前规则变化都零写入。外部调用只提案，确认始终留在用户手里。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, mkPropDef, prop, type AutomationDef } from '../src/core/index.ts'
import { automationCommands } from '../src/app/commands/automation.ts'
import { apiCommands } from '../src/app/commands/api.ts'
import { createRunProposalInbox, type RunProposalReview } from '../src/app/run-proposals.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'

function harness() {
  const mark = mkPropDef('标记', 'text')
  const a = mkBlock('A')
  const b = mkBlock('B')
  const rule = mkBlock('整理规则', {
    props: {
      _automation: {
        enabled: true,
        triggers: ['manual'],
        branches: [
          { when: { is: a.id }, steps: [{ cmd: 'core.props/set-value', args: { propId: mark.id, value: 'A' } }] },
          { when: { is: b.id }, steps: [{ cmd: 'core.props/set-value', args: { propId: mark.id, value: 'B' } }] },
        ],
      } satisfies AutomationDef,
    },
  })
  const kb = new MemoryKb(new BlockStore([mark, rule, a, b]))
  const toasts: { text: string; kind?: string }[] = []
  const reviews: RunProposalReview[] = []
  let txCalls = 0
  const automation = automationCommands({
    kb,
    tx: (fn) => {
      txCalls++
      return kb.tx(fn)
    },
    runGroup: (fn) => fn(),
    repaintBlocks: () => {},
    openBlock: () => {},
    toast: (text, kind) => void toasts.push({ text, kind }),
    proposeAiRecipe: () => {},
  })
  const inbox = createRunProposalInbox({
    kb,
    today: () => '2026-12-18',
    present: (review) => void reviews.push(review),
    execute: (proposal) => automation.confirmRunProposal(proposal),
  })
  const api = apiCommands({
    kb,
    runMachine: (fn) => {
      const r = kb.tx(fn, { origin: 'machine' })
      return { ops: r.ops, result: r.result }
    },
    proposeRun: inbox.propose,
  })
  return { kb, mark, a, b, rule, toasts, reviews, inbox, api, txCalls: () => txCalls }
}

test('提案 → 审阅 → 确认：全部目标按冻结步骤执行，一笔事务；重复确认不再执行', () => {
  const { kb, mark, a, b, rule, reviews, inbox, api, txCalls } = harness()
  const r = api.apiProposeRun({ automationId: rule.id, targetIds: [b.id, a.id, b.id] })
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.equal(r.automationId, rule.id)
  assert.equal(r.name, '整理规则')
  assert.deepEqual(r.targetIds, [b.id, a.id])
  assert.equal(r.stepCount, 2)
  assert.deepEqual(inbox.pendingIds(), [r.runId])
  assert.equal(prop(kb.get(a.id)!, mark.id), undefined, '提案阶段零写入')
  assert.equal(prop(kb.get(b.id)!, mark.id), undefined)

  assert.equal(reviews.length, 1)
  reviews[0]!.confirm()
  assert.equal(prop(kb.get(a.id)!, mark.id), 'A')
  assert.equal(prop(kb.get(b.id)!, mark.id), 'B')
  assert.deepEqual(inbox.pendingIds(), [])
  assert.equal(txCalls(), 1, '多目标共用一笔事务（一次撤销）')

  reviews[0]!.confirm()
  assert.equal(txCalls(), 1, '同一份提案只执行一次')
})

test('拒绝：参数形状错／判据拒都不建 pending、不弹审阅、零写入', () => {
  const { kb, mark, a, rule, reviews, inbox, api } = harness()
  assert.deepEqual(api.apiProposeRun({ automationId: '', targetIds: [a.id] }), {
    ok: false,
    error: { code: 'bad-args', message: 'automationId must be a non-empty string' },
  })
  assert.equal(api.apiProposeRun({ automationId: rule.id, targetIds: a.id }).ok, false)
  assert.equal(api.apiProposeRun({ automationId: rule.id, targetIds: [''] }).ok, false)
  const empty = api.apiProposeRun({ automationId: rule.id, targetIds: [] })
  assert.equal(empty.ok, false)
  if (!empty.ok) assert.equal(empty.error.code, 'noTarget')
  assert.equal(api.apiProposeRun({ automationId: rule.id, targetIds: [rule.id] }).ok, false)
  assert.equal(reviews.length, 0)
  assert.deepEqual(inbox.pendingIds(), [])
  assert.equal(prop(kb.get(a.id)!, mark.id), undefined)
})

test('放弃：只摘 pending 零写入；之后 confirm 不执行；新提案顶掉旧框时旧 pending 被清掉', () => {
  const { kb, mark, a, b, rule, reviews, inbox, api, txCalls } = harness()
  const r1 = api.apiProposeRun({ automationId: rule.id, targetIds: [a.id] })
  assert.equal(r1.ok, true)
  reviews[0]!.cancel()
  assert.deepEqual(inbox.pendingIds(), [])
  reviews[0]!.confirm()
  assert.equal(prop(kb.get(a.id)!, mark.id), undefined)
  assert.equal(txCalls(), 0)

  // 第二次提案时，真实界面会先关旧框（触发旧 onCancel），这里显式模拟同样的次序
  const r2 = api.apiProposeRun({ automationId: rule.id, targetIds: [a.id] })
  const r3 = api.apiProposeRun({ automationId: rule.id, targetIds: [b.id] })
  assert.equal(r2.ok, true)
  assert.equal(r3.ok, true)
  reviews[1]!.cancel()
  assert.deepEqual(inbox.pendingIds().length, 1)
  reviews[2]!.confirm()
  assert.equal(prop(kb.get(b.id)!, mark.id), 'B')
  assert.deepEqual(inbox.pendingIds(), [])
})

test('确认前复核：停用/分支改变都拒绝，零写入；冻结步骤不被定义后改污染', () => {
  const { kb, mark, a, rule, reviews, api, toasts } = harness()
  const r = api.apiProposeRun({ automationId: rule.id, targetIds: [a.id] })
  assert.equal(r.ok, true)
  const review = reviews[0]!

  // 确认前停用规则：重算判据 ⇒ disabled
  kb.tx((tx) =>
    tx.patch(rule.id, (b) => {
      const def = b.props!._automation as AutomationDef
      b.props = { ...b.props, _automation: { ...def, enabled: false } }
    }),
  )
  assert.equal(review.proposal.items[0]!.steps[0]!.args.value, 'A')
  review.confirm()
  assert.equal(prop(kb.get(a.id)!, mark.id), undefined, '停用后拒绝，零写入')
  assert.ok(toasts.some((t) => t.kind === 'warn'))
})

test('确认前分支改变：冻结的分支下标对不上当前命中 ⇒ 拒绝、零写入', () => {
  const { kb, mark, a, rule, reviews, api, toasts } = harness()
  const r = api.apiProposeRun({ automationId: rule.id, targetIds: [a.id] })
  assert.equal(r.ok, true)
  const review = reviews[0]!

  // 把原第一条分支换到后面 ⇒ 目标 A 现在命中另一分支（下标变化）
  kb.tx((tx) =>
    tx.patch(rule.id, (b) => {
      const def = b.props!._automation as AutomationDef
      const swapped: AutomationDef = { ...def, branches: [def.branches[1]!, def.branches[0]!] }
      b.props = { ...b.props, _automation: swapped }
    }),
  )
  review.confirm()
  assert.equal(prop(kb.get(a.id)!, mark.id), undefined)
  assert.ok(toasts.some((t) => t.text.includes('确认前变了') || t.kind === 'warn'))
})

test('确认执行失败整批回滚：两块目标共用一笔事务，前一块已写也退回', () => {
  const mark = mkPropDef('标记', 'text')
  const a = mkBlock('A')
  const b = mkBlock('B')
  const rule = mkBlock('会失败的规则', {
    props: {
      _automation: {
        enabled: true,
        triggers: ['manual'],
        branches: [
          { when: { is: a.id }, steps: [{ cmd: 'core.props/set-value', args: { propId: mark.id, value: 'A' } }] },
          { when: { is: b.id }, steps: [{ cmd: 'core.props/set-value', args: { propId: 'missing-prop', value: 'B' } }] },
        ],
      } satisfies AutomationDef,
    },
  })
  const kb = new MemoryKb(new BlockStore([mark, rule, a, b]))
  const toasts: { text: string; kind?: string }[] = []
  const reviews: RunProposalReview[] = []
  let txCalls = 0
  const automation = automationCommands({
    kb,
    tx: (fn) => {
      txCalls++
      return kb.tx(fn)
    },
    runGroup: (fn) => fn(),
    repaintBlocks: () => {},
    openBlock: () => {},
    toast: (text, kind) => void toasts.push({ text, kind }),
    proposeAiRecipe: () => {},
  })
  const inbox = createRunProposalInbox({
    kb,
    today: () => '2026-12-18',
    present: (review) => void reviews.push(review),
    execute: (proposal) => automation.confirmRunProposal(proposal),
  })
  const api = apiCommands({
    kb,
    runMachine: (fn) => {
      const r = kb.tx(fn, { origin: 'machine' })
      return { ops: r.ops, result: r.result }
    },
    proposeRun: inbox.propose,
  })
  const r = api.apiProposeRun({ automationId: rule.id, targetIds: [a.id, b.id] })
  assert.equal(r.ok, true)
  reviews[0]!.confirm()
  assert.equal(prop(kb.get(a.id)!, mark.id), undefined, '第二块失败 ⇒ 第一块也不能留下')
  assert.equal(txCalls, 1, '一笔事务包住全部目标')
  assert.ok(toasts.some((t) => t.kind === 'warn'))
})

test('定义后改步骤：确认仍执行已审阅的冻结步骤（不执行后改的步骤）', () => {
  const { kb, mark, a, rule, reviews, api } = harness()
  const r = api.apiProposeRun({ automationId: rule.id, targetIds: [a.id] })
  assert.equal(r.ok, true)
  // 把第一步的赋值改掉：下标不变，但已审阅的冻结副本应仍是旧值
  kb.tx((tx) =>
    tx.patch(rule.id, (b) => {
      const def = b.props!._automation as AutomationDef
      def.branches[0]!.steps[0]!.args = { propId: mark.id, value: '改过了' }
      b.props = { ...b.props, _automation: { ...def } }
    }),
  )
  reviews[0]!.confirm()
  assert.equal(prop(kb.get(a.id)!, mark.id), 'A')
})

