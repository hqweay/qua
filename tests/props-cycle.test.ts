/**
 * **`core.props/cycle`：命令与自动化步骤共用同一份纯判据。**
 *
 * 钉住四件事：
 *   · checkbox 翻布尔（未填按 false）；
 *   · select 单值按 `_choices` 数组序循环全部活选项、末项回绕；
 *   · 未填／悬空／已删／别的属性的当前值都从第一项开始；
 *   · 多值与非 select/checkbox 拒绝。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  cycleRefusal,
  mkBlock,
  mkPropDef,
  nextCycleValue,
  setChoices,
  TASK_STATUS_PROP_ID,
  TASK_STATUS_TODO_ID,
  type AutomationDef,
  type Block,
} from '../src/core/index.ts'
import { runAutomationSteps } from '../src/core/automation/run.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { propsCommands } from '../src/app/commands/props.ts'
import type { PropsDeps } from '../src/app/commands/types.ts'

const selectDef = (ids: string[]): Block => {
  const def = mkPropDef('状态', 'select')
  setChoices(
    def,
    ids.map((id) => ({ id, label: id })),
  )
  return def
}

const checkboxDef = (): Block => mkPropDef('完成', 'checkbox')

/* ------------------------------------------------------------ 纯判据 */

test('checkbox：翻布尔；未填按 false（再按一次成 true）', () => {
  const def = checkboxDef()
  assert.deepEqual(nextCycleValue(def, undefined), { ok: true, value: true })
  assert.deepEqual(nextCycleValue(def, false), { ok: true, value: true })
  assert.deepEqual(nextCycleValue(def, true), { ok: true, value: false })
})

test('select 三项：未填从第一项开始，按数组序循环，末项回绕', () => {
  const def = selectDef(['c1', 'c2', 'c3'])
  assert.deepEqual(nextCycleValue(def, undefined), { ok: true, value: 'c1' }, '未填 ⇒ 第一项')
  assert.deepEqual(nextCycleValue(def, 'c1'), { ok: true, value: 'c2' })
  assert.deepEqual(nextCycleValue(def, 'c2'), { ok: true, value: 'c3' })
  assert.deepEqual(nextCycleValue(def, 'c3'), { ok: true, value: 'c1' }, '末项回绕')
})

test('select：悬空／已删／别的属性的当前值 ⇒ 从第一项开始', () => {
  const def = mkPropDef('状态', 'select')
  setChoices(def, [
    { id: 'live1', label: '一' },
    { id: 'gone', label: '已删', deleted: true },
    { id: 'live2', label: '二' },
  ])
  assert.deepEqual(nextCycleValue(def, 'gone'), { ok: true, value: 'live1' }, '墓碑不参与循环')
  assert.deepEqual(nextCycleValue(def, 'not-in-this-prop'), { ok: true, value: 'live1' })
  assert.deepEqual(nextCycleValue(def, 42), { ok: true, value: 'live1' }, '非字符串值不猜')
  assert.deepEqual(nextCycleValue(def, ['live1', 'live2']), { ok: true, value: 'live1' }, '坏形状按未填')
})


test('白名单：按定义序过滤活选项；乱序 id、别属性 id 都忽略，删选项让子集静默收缩', () => {
  const def = selectDef(['c1', 'c2', 'c3', 'c4'])
  // 白名单书写顺序无关：循环仍按 _choices 的定义顺序
  assert.deepEqual(nextCycleValue(def, undefined, ['c4', 'c2', 'not-here']), { ok: true, value: 'c2' })
  assert.deepEqual(nextCycleValue(def, 'c2', ['c4', 'c2']), { ok: true, value: 'c4' })
  assert.deepEqual(nextCycleValue(def, 'c4', ['c4', 'c2']), { ok: true, value: 'c2' }, '子集末项回绕')
  assert.deepEqual(nextCycleValue(def, 'c1', ['c4', 'c2']), { ok: true, value: 'c2' }, '当前值不在子集 ⇒ 从子集第一项开始')

  // 删掉 c2 后，白名单里那条静默失效（不报错、不补位），子集只剩 c4
  const afterDelete = selectDef(['c1', 'c3', 'c4'])
  assert.deepEqual(nextCycleValue(afterDelete, 'c2', ['c4', 'c2']), { ok: true, value: 'c4' })
  // 整个子集都删光 ⇒ no-choices 拒跑
  assert.deepEqual(nextCycleValue(afterDelete, undefined, ['c2', 'gone']), { ok: false, reason: 'no-choices' })
})

test('拒绝：多值 select、非 select/checkbox、没有活选项', () => {
  const many = selectDef(['c1', 'c2'])
  many.props = { ...many.props, _cardinality: 'many' }
  assert.equal(cycleRefusal(many), 'multi-value')
  assert.deepEqual(nextCycleValue(many, 'c1'), { ok: false, reason: 'multi-value' })

  const text = mkPropDef('备注', 'text')
  assert.equal(cycleRefusal(text), 'unsupported-kind')
  assert.deepEqual(nextCycleValue(text, 'x'), { ok: false, reason: 'unsupported-kind' })

  const empty = selectDef([])
  assert.equal(cycleRefusal(empty), null, '空选项是运行期拒绝，不是形状问题')
  assert.deepEqual(nextCycleValue(empty, undefined), { ok: false, reason: 'no-choices' })
})

/* ------------------------------------------------------------ 命令面 */

function writeHarness(blocks: Block[]) {
  const store = new BlockStore(blocks)
  const kb = new MemoryKb(store)
  const toasts: string[] = []
  const deps: PropsDeps = {
    kb,
    write: (_blockId, mutate) => mutate(),
    run: (fn) => {
      const r = kb.tx(fn)
      return { ops: r.ops, result: r.result }
    },
    toast: (text) => void toasts.push(text),
    repaintBlocks: () => {},
  }
  return { cmds: propsCommands(deps), kb, toasts }
}

test('命令：任务状态缺定义时同笔物化；定义在回收站时拒绝写值并提示', () => {
  const host = mkBlock('任务状态目标')
  const { cmds, kb, toasts } = writeHarness([host])
  assert.equal(cmds.cyclePropValue(host.id, TASK_STATUS_PROP_ID), true)
  assert.equal(kb.get(host.id)?.props?.[TASK_STATUS_PROP_ID], TASK_STATUS_TODO_ID, '首次循环写入缺省待办')
  assert.ok(kb.propDefs().some((d) => d.id === TASK_STATUS_PROP_ID), '定义与首值同笔物化')

  kb.tx((tx) => tx.remove(TASK_STATUS_PROP_ID))
  const before = JSON.stringify(kb.get(host.id)?.props)
  const toastCount = toasts.length
  assert.equal(cmds.cyclePropValue(host.id, TASK_STATUS_PROP_ID), false)
  assert.equal(JSON.stringify(kb.get(host.id)?.props), before, '定义在回收站时不落半批值')
  assert.ok(toasts.length > toastCount && toasts[toasts.length - 1]?.includes('回收站'), '拒绝要说明原因')
})

test('命令：select 与 checkbox 都写值；多值拒绝并提示，值不动', () => {
  const def = selectDef(['c1', 'c2', 'c3'])
  const box = checkboxDef()
  const host = mkBlock('目标块')
  host.props = { [def.id]: 'c2' }
  const { cmds, kb, toasts } = writeHarness([def, box, host])

  assert.equal(cmds.cyclePropValue(host.id, def.id), true)
  assert.equal(kb.get(host.id)?.props?.[def.id], 'c3', 'c2 → c3')
  assert.equal(cmds.cyclePropValue(host.id, box.id), true)
  assert.equal(kb.get(host.id)?.props?.[box.id], true, '未填 checkbox ⇒ true')

  const many = selectDef(['m1', 'm2'])
  many.props = { ...many.props, _cardinality: 'many' }
  kb.tx((tx) => tx.insert(many, null, 0))
  assert.equal(cmds.cyclePropValue(host.id, many.id), false)
  assert.equal(kb.get(host.id)?.props?.[many.id], undefined, '拒绝时不落值')
  assert.ok(toasts.length > 0, '拒绝不静默')
})

/* ------------------------------------------------------------ 自动化步骤 */

test('自动化步骤：与命令同一份判据，select 循环写 tx（可整笔撤销）', () => {
  const def = selectDef(['c1', 'c2', 'c3'])
  const host = mkBlock('目标块')
  host.props = { [def.id]: 'c1' }
  const store = new BlockStore([def, host])
  const kb = new MemoryKb(store)
  const run: AutomationDef = {
    enabled: true,
    triggers: ['manual'],
    branches: [{ steps: [{ cmd: 'core.props/cycle', args: { propId: def.id } }] }],
  }
  const r = runAutomationSteps(kb, host.id, run.branches[0]!.steps)
  assert.deepEqual(r, { stepsRun: 1 })
  assert.equal(kb.get(host.id)?.props?.[def.id], 'c2', '步骤走同一个 nextCycleValue')

  // 文本定义不能循环：与命令同一份 `cycleRefusal`，步骤在预检就被拒
  const text = mkPropDef('备注', 'text')
  kb.tx((tx) => tx.insert(text, null, 1))
  const bad: AutomationDef = {
    enabled: true,
    triggers: ['manual'],
    branches: [{ steps: [{ cmd: 'core.props/cycle', args: { propId: text.id } }] }],
  }
  assert.throws(() => runAutomationSteps(kb, host.id, bad.branches[0]!.steps), /cannot cycle/)
})

test('自动化步骤：白名单写进 args，runner 按子集循环；子集删空则预检拒跑', () => {
  const def = selectDef(['c1', 'c2', 'c3'])
  const host = mkBlock('目标块')
  host.props = { [def.id]: 'c1' }
  const kb = new MemoryKb(new BlockStore([def, host]))
  const steps: AutomationDef['branches'][number]['steps'] = [
    { cmd: 'core.props/cycle', args: { propId: def.id, choiceIds: ['c3', 'c2'] } },
  ]
  assert.deepEqual(runAutomationSteps(kb, host.id, steps), { stepsRun: 1 })
  assert.equal(kb.get(host.id)?.props?.[def.id], 'c2', '当前值不在子集 ⇒ 从子集第一项 c2 开始（跳过 c1）')

  // 白名单全删 ⇒ 预检阶段就拒（与原 no-choices 同一条）
  const empty = selectDef(['c1'])
  kb.tx((tx) => tx.insert(empty, null, 2))
  const bad: AutomationDef['branches'][number]['steps'] = [
    { cmd: 'core.props/cycle', args: { propId: empty.id, choiceIds: ['gone'] } },
  ]
  assert.throws(() => runAutomationSteps(kb, host.id, bad), /no-choices/)
})
