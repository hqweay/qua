/**
 * **显式目标集（多选）**：调用方按 `selectedRootIds()` 去重父子后点名一组块，
 * 逐块按目标现选分支，`when` 只选分支不 gate 目标；整批共用一个撤销组。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkBlock,
  mkPropDef,
  setChoices,
  TASK_STATUS_PROP_ID,
  TASK_STATUS_TODO_ID,
  type AutomationDef,
  type Block,
} from '../src/core/index.ts'
import { explicitTargetsGuards, matchesAutomationWhen } from '../src/core/automation/run.ts'
import { automationCommands } from '../src/app/commands/automation.ts'
import { AUTOMATION_HANDLERS } from '../src/app/handlers/automation.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { taskStatusVocabulary } from '../src/core/fixtures/task-vocabulary.ts'

const rule = (enabled = true): Block =>
  mkBlock('多选规则', {
    props: {
      _automation: {
        enabled,
        triggers: ['manual'],
        branches: [{ steps: [{ cmd: 'core.props/cycle', args: { propId: TASK_STATUS_PROP_ID } }] }],
      } satisfies AutomationDef,
    },
  })

function harness(blocks: Block[]) {
  const store = new BlockStore([taskStatusVocabulary(), ...blocks])
  const kb = new MemoryKb(store)
  const toasts: { text: string; kind?: string }[] = []
  let groups = 0
  const cmd = automationCommands({
    kb,
    tx: (fn) => kb.tx(fn),
    runGroup: (fn) => {
      groups++
      return fn()
    },
    repaintBlocks: () => {},
    openBlock: () => {},
    toast: (text, kind) => void toasts.push({ text, kind }),
    proposeAiRecipe: () => {},
  })
  return { kb, cmd, toasts, groups: () => groups }
}

test('显式目标守卫：空集／自指／停用都不给跑；有兜底分支就能跑', () => {
  const auto = rule()
  const target = mkBlock('目标')
  const def = auto.props!._automation as AutomationDef
  const g = (ids: readonly string[]) =>
    explicitTargetsGuards(def, auto.id, ids, (id) => [auto, target].find((b) => b.id === id), (when, b) =>
      matchesAutomationWhen(new MemoryKb(new BlockStore([auto, target])), when, b),
    )
  assert.equal(g([]).reason, 'noTarget')
  assert.equal(g([auto.id]).reason, 'noTarget', '规则自指不算目标')
  assert.equal(g([target.id]).ok, true, '兜底分支 ⇒ 任何显式目标都能跑')
  const disabled = { ...def, enabled: false }
  assert.equal(
    explicitTargetsGuards(disabled, auto.id, [target.id], (id) => (id === target.id ? target : undefined), () => false).reason,
    'disabled',
  )
})

test('显式目标守卫：多选里有 AI 分支 ⇒ 拒整批跑，要求逐块审阅', () => {
  const aiAuto = mkBlock('AI 多选规则', {
    props: {
      _automation: {
        enabled: true,
        triggers: ['manual'],
        branches: [{ steps: [], recipeId: 'builtin/organize' }],
      } satisfies AutomationDef,
    },
  })
  const target = mkBlock('目标')
  const def = aiAuto.props!._automation as AutomationDef
  const kb = new MemoryKb(new BlockStore([aiAuto, target]))
  assert.equal(
    explicitTargetsGuards(def, aiAuto.id, [target.id], (id) => [aiAuto, target].find((b) => b.id === id), (when, b) =>
      matchesAutomationWhen(kb, when, b),
    ).reason,
    'aiNeedsReview',
  )
})

test('多选两块一起跑：每块各走一次 cycle，整批只开一个撤销组', () => {
  const auto = rule()
  const a = mkBlock('A')
  const b = mkBlock('B')
  const { kb, cmd, groups } = harness([auto, a, b])
  const r = cmd.runAutomationTargets(auto.id, [a.id, b.id])
  assert.deepEqual(r, { ok: 2, failed: 0 })
  assert.equal(groups(), 1, '整批一步撤销')
  assert.equal(kb.get(a.id)?.props?.[TASK_STATUS_PROP_ID], TASK_STATUS_TODO_ID)
  assert.equal(kb.get(b.id)?.props?.[TASK_STATUS_PROP_ID], TASK_STATUS_TODO_ID)
})

test('重复 id 只跑一次（父/子同选去重由 selectedRootIds 负责，这里不重复计）', () => {
  const auto = rule()
  const a = mkBlock('A')
  const { cmd } = harness([auto, a])
  const r = cmd.runAutomationTargets(auto.id, [a.id, a.id, a.id])
  assert.deepEqual(r, { ok: 1, failed: 0 })
})

test('when 只选分支不 gate：条件分支圈不到目标时，兜底仍作用', () => {
  const auto = rule()
  const other = mkPropDef('其他', 'select')
  setChoices(other, [{ id: 'x1', label: '一' }])
  const target = mkBlock('目标')
  const { kb, cmd } = harness([auto, other, target])
  assert.deepEqual(cmd.runAutomationTargets(auto.id, [target.id]), { ok: 1, failed: 0 })
  assert.equal(kb.get(target.id)?.props?.[TASK_STATUS_PROP_ID], TASK_STATUS_TODO_ID)
})

test('键位路径：无 blockId 时按块选区走 targets，单选/无选区仍走当前块', () => {
  const calls: { kind: string; ids?: readonly string[] }[] = []
  let selected = ['a', 'b']
  let covered: string[] = []
  const app = {
    runAutomation: (_id: string, target?: string) => {
      calls.push({ kind: 'single', ids: target ? [target] : [] })
      return true
    },
    runAutomationAtCaret: (_id: string, target?: string) => {
      calls.push({ kind: 'single', ids: target ? [target] : [] })
      return true
    },
    runAutomationTargets: (_id: string, ids: readonly string[]) => {
      calls.push({ kind: 'targets', ids })
      return { ok: ids.length, failed: 0 }
    },
    ed: {
      bsel: {
        hasBlockSelection: () => selected.length > 0,
        inBlockSelection: (id: string) => selected.includes(id),
        selectedRootIds: () => selected,
        textCoverageIds: () => covered,
      },
      caretBlock: () => 'root',
      focusBlockId: () => 'root',
      rows: () => [{ block: { id: 'root' } }],
    },
  }
  const run = AUTOMATION_HANDLERS['core.automation/run']
  assert.equal(run({ automationId: 'rule' }, app as never), true)
  assert.deepEqual(calls, [{ kind: 'targets', ids: ['a', 'b'] }], '多选 ⇒ 整批，不是当前块')

  calls.length = 0
  selected = []
  assert.equal(run({ automationId: 'rule' }, app as never), true)
  assert.deepEqual(calls, [{ kind: 'single', ids: ['root'] }], '无选区 ⇒ 当前块')

  calls.length = 0
  selected = ['a', 'b']
  assert.equal(run({ automationId: 'rule', blockId: 'explicit' }, app as never), true)
  assert.deepEqual(calls, [{ kind: 'single', ids: ['explicit'] }], '显式 blockId 在选区外 ⇒ 只作用那一块')

  // 块菜单在多选态会把被右键那一块灌进 blockId；它命中的是选区 ⇒ 整批
  calls.length = 0
  assert.equal(run({ automationId: 'rule', blockId: 'b' }, app as never), true)
  assert.deepEqual(calls, [{ kind: 'targets', ids: ['a', 'b'] }], 'blockId 在选区里 ⇒ 仍按整组')

  // 跨块文字选区覆盖的块也进同一档
  calls.length = 0
  selected = []
  covered = ['x', 'y']
  assert.equal(run({ automationId: 'rule' }, app as never), true)
  assert.deepEqual(calls, [{ kind: 'targets', ids: ['x', 'y'] }], '跨块文字选区 ⇒ 覆盖块整批')
})
