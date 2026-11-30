/**
 * **任务状态规则**：它只是一条普通自动化（手动、启用、单分支无 `when`、cycle 任务状态），
 * 种子库与空白库各带这一条，规则住在库里、可改可删。造块时把生成的 id 交给装配层
 * 写库态 ⌘↵ 覆盖——走的是与用户自己绑键同一条数据路径。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { taskStatusRule, taskStatusRuleDef, taskRuleKeyId } from '../src/core/fixtures/task-status-rule.ts'
import { readAutomation } from '../src/core/automation/automation.ts'
import { seedWorkspace } from '../src/core/fixtures/seed.ts'
import { blankWorkspace } from '../src/core/fixtures/states.ts'
import { automationCommands } from '../src/app/commands/automation.ts'
import {
  TASK_STATUS_DOING_ID,
  TASK_STATUS_PROP_ID,
  TASK_STATUS_TODO_ID,
  mkBlock,
  type Block,
} from '../src/core/index.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'

const statusRules = (blocks: readonly Block[]): Block[] =>
  blocks.filter((b) => {
    const def = readAutomation(b)
    return (
      def !== null &&
      def.branches.length === 1 &&
      def.branches[0]!.steps.some((s) => s.cmd === 'core.props/cycle' && s.args.propId === TASK_STATUS_PROP_ID)
    )
  })

test('种子与空白库各带一条普通规则：造块时交出 id 供库态键位覆盖', () => {
  for (const make of [seedWorkspace, blankWorkspace]) {
    const seen: string[] = []
    const ws = make((id) => seen.push(id))
    const rules = statusRules(ws.blocks)
    assert.equal(rules.length, 1)
    assert.deepEqual(seen, [rules[0]!.id], '造规则那一刻交出的 id 就是库里那条规则的 id')
    const def = readAutomation(rules[0]!)!
    assert.equal(def.enabled, true)
    assert.deepEqual(def.triggers, ['manual'])
    assert.equal(def.branches.length, 1)
    assert.equal(def.branches[0]!.when, undefined, '无 when ＝ 兜底分支')
    assert.deepEqual(def.branches[0]!.steps, [{ cmd: 'core.props/cycle', args: { propId: TASK_STATUS_PROP_ID } }])
    assert.equal('shortcut' in def, false, '普通规则，没有快捷键槽字段')
    assert.equal('slot' in def, false, '普通规则，没有槽字段')
    assert.equal('when' in def, false, '步骤挂在分支上，旧扁平 when 不落定义')
    assert.equal('steps' in def, false, '步骤挂在分支上，旧扁平 steps 不落定义')
  }
})

test('键位身份与用户在设置里绑键同形：core.automation/run|{automationId}', () => {
  const id = 'seed-task-rule'
  assert.equal(taskRuleKeyId(id), `core.automation/run|${JSON.stringify({ automationId: id })}`)
})

test('规则构造器只产普通分支定义：没有槽、没有旧扁平字段', () => {
  const def = taskStatusRuleDef()
  assert.deepEqual(def, {
    enabled: true,
    triggers: ['manual'],
    branches: [{ steps: [{ cmd: 'core.props/cycle', args: { propId: TASK_STATUS_PROP_ID } }] }],
  })
  assert.equal('shortcut' in def, false)
  assert.equal('slot' in def, false)

  const block = taskStatusRule('切换任务状态')
  assert.deepEqual(readAutomation(block), def, '块里的定义与构造器一致')
})

function harness(blocks: Block[]) {
  const store = new BlockStore(blocks)
  const kb = new MemoryKb(store)
  const cmd = automationCommands({
    kb,
    tx: (fn) => kb.tx(fn),
    runGroup: (fn) => fn(),
    repaintBlocks: () => {},
    openBlock: () => {},
    toast: () => {},
  })
  return { kb, cmd }
}

test('普通规则把块的任务状态循环起来', () => {
  const ws = seedWorkspace()
  const target = mkBlock('普通块')
  ws.blocks.push(target)
  const { kb, cmd } = harness(ws.blocks)
  const rule = statusRules(ws.blocks)[0]!

  assert.equal(target.props?.[TASK_STATUS_PROP_ID], undefined, '前置：普通块没有任务状态')
  assert.equal(cmd.runAutomation(rule.id, target.id), true)
  assert.equal(target.props?.[TASK_STATUS_PROP_ID], TASK_STATUS_TODO_ID, '第一次循环落「待办」')
  assert.equal(cmd.runAutomation(rule.id, target.id), true)
  assert.equal(target.props?.[TASK_STATUS_PROP_ID], TASK_STATUS_DOING_ID, '第二次循环到「进行中」')
  assert.equal(kb.get(target.id)?.props?.[TASK_STATUS_PROP_ID], TASK_STATUS_DOING_ID)
})
