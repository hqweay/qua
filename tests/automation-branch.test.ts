/**
 * **多分支派发**：一条自动化 = 有序分支；第一条条件命中的分支执行，末条无 `when` 的
 * 分支是兜底；没命中就什么也不写；命中分支的步骤失败即停，绝不静默落到兜底。
 *
 * 手动、事件、批量三条路共用同一份分支选择（`firstMatchingBranch`）——事件与批量
 * 都在触发后按**当前状态**现选分支，不是按触发器写死。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  firstMatchingBranch,
  isAutomationDef,
  mkAutomationBlock,
  mkBlock,
  mkPropDef,
  type AutomationBranch,
  type AutomationDef,
  type AutomationStep,
  type Block,
  type QueryNode,
} from '../src/core/index.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { createAutomationEngine } from '../src/core/automation/engine.ts'
import { automationCommands } from '../src/app/commands/automation.ts'

type ArgValue = string | number | boolean | null

const setNum = (propId: string, value: ArgValue): AutomationStep => ({
  cmd: 'core.props/set-value',
  args: { propId, value },
})

const insertNote = (): AutomationStep => ({ cmd: 'core.tree/insert-template', args: { text: '跑过' } })

function branchRule(opts: {
  name: string
  enabled?: boolean
  branches: AutomationBranch[]
}): Block {
  return mkAutomationBlock({
    name: opts.name,
    def: {
      enabled: opts.enabled ?? true,
      triggers: ['manual'],
      branches: opts.branches,
    },
  })
}

function harness(blocks: Block[], opts: { now?: () => number } = {}) {
  const store = new BlockStore(blocks)
  const kb = new MemoryKb(store, { now: opts.now ?? (() => 1000) })
  const toasts: { text: string; kind?: string }[] = []
  const proposed: { recipeId: string; ids: readonly string[] }[] = []
  const cmd = automationCommands({
    kb,
    tx: (fn) => kb.tx(fn),
    runGroup: (fn) => fn(),
    repaintBlocks: () => {},
    openBlock: () => {},
    toast: (text, kind) => void toasts.push({ text, kind }),
    proposeAiRecipe: (recipeId, ids) => void proposed.push({ recipeId, ids }),
  })
  return { kb, cmd, toasts, proposed }
}

function engineFixture(blocks: Block[]) {
  const store = new BlockStore(blocks)
  const kb = new MemoryKb(store, { now: () => 1000 })
  const engine = createAutomationEngine({ kb, lookup: kb })
  kb.setReactor((ctx) => engine.react(ctx))
  return { kb }
}

/* ------------------------------------------------------------ 形状闸 */

test('isAutomationDef：兜底分支只能在最后；非末分支必须带 when', () => {
  const def = (branches: AutomationBranch[]): AutomationDef => ({ enabled: true, triggers: ['manual'], branches })
  const step = setNum('p1', 1)

  assert.equal(
    isAutomationDef(def([{ steps: [step] }, { steps: [step] }])),
    false,
    '前面的分支省 when 会把后面所有条件吞掉——拒',
  )
  assert.equal(
    isAutomationDef(def([{ when: { is: 'b1' }, steps: [step] }, { steps: [step] }])),
    true,
    '末条无 when ＝ 兜底，合法',
  )
  assert.equal(
    isAutomationDef(def([{ when: { is: 'b1' }, steps: [step] }, { when: { is: 'b2' }, steps: [step] }])),
    true,
    '全带 when 也合法（没有兜底）',
  )
  assert.equal(isAutomationDef(def([])), false, '没有分支不成定义')
  assert.equal(isAutomationDef({ enabled: true, triggers: ['manual'], when: { is: 'b1' }, steps: [step] }), false, '旧扁平形状非法')
  assert.equal(
    isAutomationDef({ enabled: true, triggers: ['manual'], steps: [step], shortcut: { slot: 'status', priority: 100 } }),
    false,
    '快捷键槽形状非法',
  )
})

/* ------------------------------------------------------------ 选择器 */

test('firstMatchingBranch：按书写顺序第一条命中即停；末条无 when 是兜底', () => {
  const first: AutomationBranch = { when: { is: 'b1' }, steps: [setNum('p', 1)] }
  const second: AutomationBranch = { when: { is: 'b2' }, steps: [setNum('p', 2)] }
  const fallback: AutomationBranch = { steps: [setNum('p', 9)] }
  const matches = (when: QueryNode): boolean => 'is' in when && when.is === 'b2'

  assert.equal(firstMatchingBranch([first, second, fallback], matches), second, '第一条命中即停，不继续找更后面的')
  assert.equal(firstMatchingBranch([first, fallback], () => false), fallback, '全不命中落兜底')
  assert.equal(firstMatchingBranch([first, second], () => false), undefined, '没有兜底 ⇒ 没选中')
  assert.equal(firstMatchingBranch([fallback, second], matches), second, '前面非法缺省位跳过，末条兜底仍在')
})

/* ------------------------------------------------------------ 手动派发 */

test('手动运行：第一条命中的分支执行；前面不命中才轮到后面的', () => {
  const num = mkPropDef('数量', 'number')
  const extra = mkPropDef('附记', 'number')
  const target = mkBlock('目标块')
  const other = mkBlock('别的块')
  const rule = branchRule({
    name: '顺序分支',
    branches: [
      { when: { is: other.id }, steps: [setNum(num.id, 1), setNum(extra.id, 11)] },
      { when: { is: target.id }, steps: [setNum(num.id, 2), setNum(extra.id, 22)] },
      { steps: [setNum(num.id, 9), setNum(extra.id, 99)] },
    ],
  })
  const { kb, cmd } = harness([num, extra, target, other, rule])

  assert.equal(cmd.runAutomation(rule.id, target.id), true)
  assert.equal(kb.get(target.id)?.props?.[num.id], 2, '第二条命中')
  assert.equal(kb.get(target.id)?.props?.[extra.id], 22, '命中分支的两步都跑了')
})

test('手动运行：末条无 when 是兜底（条件分支都不命中时执行）', () => {
  const num = mkPropDef('数量', 'number')
  const target = mkBlock('目标块')
  const other = mkBlock('别的块')
  const rule = branchRule({
    name: '条件＋兜底',
    branches: [
      { when: { is: other.id }, steps: [setNum(num.id, 1)] },
      { steps: [setNum(num.id, 9)] },
    ],
  })
  const { kb, cmd } = harness([num, target, other, rule])

  assert.equal(cmd.runAutomation(rule.id, target.id), true)
  assert.equal(kb.get(target.id)?.props?.[num.id], 9, '兜底被执行')
})

test('手动运行：全不命中且无兜底 ⇒ 不写库并说清拦下的原因', () => {
  const num = mkPropDef('数量', 'number')
  const target = mkBlock('目标块')
  const other = mkBlock('别的块')
  const rule = branchRule({
    name: '只有条件分支',
    branches: [{ when: { is: other.id }, steps: [setNum(num.id, 1)] }],
  })
  const { kb, cmd, toasts } = harness([num, target, other, rule])

  assert.equal(cmd.runAutomation(rule.id, target.id), false)
  assert.equal(kb.get(target.id)?.props?.[num.id], undefined, '没有分支命中就不写')
  assert.ok(toasts.some((t) => t.kind === 'warn'), '拦下要说清，不静默')
})

test('手动运行：命中分支的步骤失败即停，兜底不被静默执行', () => {
  const num = mkPropDef('数量', 'number')
  const target = mkBlock('目标块')
  const rule = branchRule({
    name: '坏分支＋兜底',
    branches: [
      { when: { is: target.id }, steps: [setNum(num.id, '不是数字')] },
      { steps: [setNum(num.id, 9)] },
    ],
  })
  const { kb, cmd, toasts } = harness([num, target, rule])

  assert.equal(cmd.runAutomation(rule.id, target.id), false, '失败返回 false')
  assert.equal(kb.get(target.id)?.props?.[num.id], undefined, '整笔回滚，兜底没有被吞掉')
  assert.ok(toasts.some((t) => t.kind === 'warn' || t.text.includes('不是数字')), '失败要报错')
})

test('手动运行：停用的规则一个分支都不跑', () => {
  const num = mkPropDef('数量', 'number')
  const target = mkBlock('目标块')
  const rule = branchRule({
    name: '停用',
    enabled: false,
    branches: [{ when: { is: target.id }, steps: [setNum(num.id, 1)] }, { steps: [setNum(num.id, 9)] }],
  })
  const { kb, cmd } = harness([num, target, rule])

  assert.equal(cmd.runAutomation(rule.id, target.id), false)
  assert.equal(kb.get(target.id)?.props?.[num.id], undefined)
})

test('手动运行：AI 分支出提案，不跑残留步骤、不落到「已运行 X 步」', () => {
  const target = mkBlock('目标块')
  const rule = branchRule({
    name: 'AI 分支',
    branches: [{ steps: [insertNote()], recipeId: 'builtin/organize' }],
  })
  const { kb, cmd, toasts, proposed } = harness([target, rule])

  assert.equal(cmd.runAutomation(rule.id, target.id), true)
  assert.deepEqual(proposed, [{ recipeId: 'builtin/organize', ids: [target.id] }], '分支交给 AI 现场出步骤')
  assert.equal((kb.get(target.id)?.children ?? []).length, 0, 'recipeId 在场时 steps 不执行')
  assert.ok(!toasts.some((t) => t.text.includes('已运行')), '不能报一个没发生的步骤运行')
})

test('保存闸：步骤缺参数袋或分支、步骤为空值时拒绝，原规则不动', () => {
  const auto = branchRule({ name: '规则', branches: [{ steps: [insertNote()] }] })
  const { kb, cmd } = harness([auto])
  const before = structuredClone(auto.props?._automation)
  for (const branches of [
    [{ steps: [{ cmd: 'core.editor/insert-text' }] }],
    [{ steps: [{ cmd: 'core.props/set-value' }] }],
    [null],
    [{ steps: [null] }],
  ]) {
    const invalid: unknown = { enabled: true, triggers: ['manual'], branches }
    assert.equal(cmd.setAutomationDef(auto.id, invalid as AutomationDef), false)
    assert.deepEqual(kb.get(auto.id)?.props?._automation, before)
  }
  assert.equal(cmd.setAutomationDef(auto.id, {
    enabled: true, triggers: ['manual'], branches: [{ steps: [{ cmd: 'core.editor/insert-text', args: {} }] }],
  }), true, '新步骤尚未填写的空参数袋合法')
})

test('保存闸：逐个校验事件触发器，保留点击、诞生触发器和分支条件的语义', () => {
  const auto = branchRule({ name: '规则', branches: [{ steps: [] }] })
  const { kb, cmd, toasts } = harness([auto])
  const before = structuredClone(auto.props?._automation)
  const save = (event: AutomationDef['triggers'][number]) => cmd.setAutomationDef(auto.id, {
    enabled: true,
    triggers: ['manual', { on: 'click', propId: 'p' }, event],
    branches: [{ when: { text: 'x' }, steps: [insertNote()] }],
  })
  assert.equal(save({ on: 'changed', query: { text: 'x' } }), false)
  assert.equal(save({ on: 'left', query: { tag: 't' }, birth: true }), false)
  assert.deepEqual(kb.get(auto.id)?.props?._automation, before)
  assert.equal(toasts.filter((t) => t.kind === 'warn').length, 2)
  assert.equal(save({ on: 'changed', query: { prop: { id: 'p', exists: true } } }), true)
  assert.equal(save({ on: 'entered', query: { text: 'x' }, birth: true }), true)
})

test('保存闸：分支里的循环步骤指向多值属性 ⇒ 拒绝写回并提示', () => {
  const many = mkPropDef('状态', 'select')
  many.props = {
    ...many.props,
    _choices: [{ id: 'c1', label: '一' }, { id: 'c2', label: '二' }],
    _cardinality: 'many',
  }
  const auto = branchRule({ name: '循环规则', branches: [{ steps: [] }] })
  const def: AutomationDef = {
    enabled: true,
    triggers: ['manual'],
    branches: [{ steps: [{ cmd: 'core.props/cycle', args: { propId: many.id } }] }],
  }
  const { kb, cmd, toasts } = harness([many, auto])

  assert.equal(cmd.setAutomationDef(auto.id, def), false, '多值属性不能循环：写回被拒')
  assert.deepEqual(kb.get(auto.id)?.props?._automation, {
    enabled: true,
    triggers: ['manual'],
    branches: [{ steps: [] }],
  })
  assert.ok(toasts.some((t) => t.text.includes('不能循环')), '拒绝要说话')
})

test('保存闸：cycle 白名单的 id 必须属于该属性；合法子集放行', () => {
  const prop = mkPropDef('状态', 'select')
  prop.props = {
    ...prop.props,
    _choices: [{ id: 'c1', label: '一' }, { id: 'c2', label: '二' }],
  }
  const auto = branchRule({ name: '循环规则', branches: [{ steps: [] }] })
  const { kb, cmd, toasts } = harness([prop, auto])
  const withIds = (choiceIds: unknown): AutomationDef => ({
    enabled: true,
    triggers: ['manual'],
    branches: [{ steps: [{ cmd: 'core.props/cycle', args: { propId: prop.id, choiceIds } }] }],
  })

  assert.equal(cmd.setAutomationDef(auto.id, withIds(['c1', 'other-prop-choice'])), false, '别属性的 id 进不来')
  assert.ok(toasts.some((t) => t.text.includes('不属于')), '拒绝要说话')
  assert.equal(cmd.setAutomationDef(auto.id, withIds('c1')), false, '非数组形状也拒')
  assert.equal(cmd.setAutomationDef(auto.id, withIds(['c2', 'c1'])), true, '属于该属性的子集放行')
  const automation = kb.get(auto.id)?.props?._automation as AutomationDef | undefined
  assert.ok(automation, '规则块带着自动化定义')
  assert.deepEqual(automation.branches[0]!.steps[0]!.args.choiceIds, ['c2', 'c1'])
})

/* ------------------------------------------------------------ 事件引擎 */

test('事件：触发器开火后按刚写完的状态选分支（同一条规则两种结果）', () => {
  const flag = mkPropDef('开关', 'checkbox')
  const num = mkPropDef('数量', 'number')
  const def = (): AutomationDef => ({
    enabled: true,
    triggers: [{ on: 'entered', query: { prop: { id: flag.id, exists: true } } }],
    branches: [
      { when: { prop: { id: flag.id, eq: true } }, steps: [setNum(num.id, 1)] },
      { steps: [setNum(num.id, 9)] },
    ],
  })

  const onTarget = mkBlock('开着的块')
  const on = mkAutomationBlock({ name: '开', def: def() })
  const { kb } = engineFixture([flag, num, onTarget, on])
  kb.tx((tx) => tx.setProp(onTarget.id, flag.id, true))
  assert.equal(kb.get(onTarget.id)?.props?.[num.id], 1, 'after 的开关为真 ⇒ 第一条分支')

  const offTarget = mkBlock('关着的块')
  const off = mkAutomationBlock({ name: '关', def: def() })
  const { kb: kb2 } = engineFixture([flag, num, offTarget, off])
  kb2.tx((tx) => tx.setProp(offTarget.id, flag.id, false))
  assert.equal(kb2.get(offTarget.id)?.props?.[num.id], 9, 'after 的开关为假 ⇒ 兜底分支')
})

/* ------------------------------------------------------------ 批量运行 */

test('批量运行：所有分支的 when 取并集去重；每块只跑第一条命中的分支', () => {
  const flag = mkPropDef('开关', 'checkbox')
  const num = mkPropDef('数量', 'number')
  const a = mkBlock('A')
  a.props = { [flag.id]: true }
  const b = mkBlock('B')
  const c = mkBlock('C')
  const rule = branchRule({
    name: '批量分支规则',
    branches: [
      { when: { prop: { id: flag.id, eq: true } }, steps: [setNum(num.id, 1), insertNote()] },
      { when: { any: [{ is: a.id }, { is: b.id }] }, steps: [setNum(num.id, 2), insertNote()] },
      { steps: [setNum(num.id, 9), insertNote()] },
    ],
  })
  const { kb, cmd, toasts } = harness([flag, num, a, b, c, rule])

  const r = cmd.runAutomationBatch(rule.id)
  assert.deepEqual(r, { ok: 2, failed: 0 }, 'A 命中两条分支只算一块；C 不在并集里')
  assert.equal(kb.get(a.id)?.props?.[num.id], 1, 'A 跑第一条命中的分支')
  assert.equal(kb.get(b.id)?.props?.[num.id], 2, 'B 跑第二条分支')
  assert.equal(kb.get(c.id)?.props?.[num.id], undefined, '没有分支的条件命中 C ⇒ 不跑')
  assert.equal(kb.get(a.id)?.children.length, 1, 'A 只执行一次（并集去重，不是每条 when 各跑一遍）')
  assert.equal(kb.get(b.id)?.children.length, 1, 'B 只执行一次')
  assert.ok(toasts.some((t) => t.text.includes('运行')), '汇总说清跑了这块')
})
