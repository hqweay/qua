/**
 * **点击状态图标触发**：形状、唯一性、guards 与命令入口。
 *
 * 重点不是「多了一个触发器字段」，而是：点击是调用入口而不是事件，
 * 一个图标只能被一条启用规则认领；没有命中时回到原有取值菜单，不产生半个写入。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, mkPropDef, type Block } from '../src/core/index.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import {
  canonicalAutomation,
  clickPropOf,
  isAutomationDef,
  mkAutomationBlock,
  type AutomationDef,
  type AutomationStep,
} from '../src/core/automation/automation.ts'
import { clickRuleConflict, clickRuleFor } from '../src/core/automation/click.ts'
import { clickRunGuards } from '../src/core/automation/run.ts'
import { createAutomationEngine } from '../src/core/automation/engine.ts'
import { plainText } from '../src/core/model/runs.ts'
import { automationCommands } from '../src/app/commands/automation.ts'

function fixture(blocks: Block[] = []): { kb: MemoryKb; store: BlockStore } {
  const store = new BlockStore(blocks)
  const kb = new MemoryKb(store, { now: () => 1000 })
  return { kb, store }
}

function clickDef(propId: string, steps: AutomationStep[] = [{ cmd: 'core.tree/insert-template', args: { text: '子项' } }]): AutomationDef {
  return {
    enabled: true,
    triggers: [{ on: 'click', propId }],
    branches: [{ steps }],
  }
}

function commandFixture(blocks: Block[]) {
  const { kb } = fixture(blocks)
  const toasts: string[] = []
  const proposals: { recipeId: string; targetIds: readonly string[] }[] = []
  const cmd = automationCommands({
    kb,
    tx: (fn) => kb.tx(fn),
    runGroup: (fn) => fn(),
    repaintBlocks: () => {},
    openBlock: () => {},
    toast: (text) => toasts.push(text),
    proposeAiRecipe: (recipeId, targetIds) => proposals.push({ recipeId, targetIds }),
  })
  return { kb, cmd, toasts, proposals }
}

test('点击触发器形状：必须有 propId，一条规则最多一个点击入口，且不接受紧邻的多余字段', () => {
  const base = clickDef('prop-1')
  assert.equal(isAutomationDef(base), true)
  assert.equal(
    isAutomationDef({ ...base, triggers: [{ on: 'click', propId: '' }] }),
    false,
    '空 propId 不能认领任何状态图标',
  )
  assert.equal(isAutomationDef({ ...base, triggers: [{ on: 'click' }] }), false, '缺少 propId')
  assert.equal(
    isAutomationDef({ ...base, triggers: [{ on: 'click', propId: 'prop-1', query: { any: [] } }] }),
    false,
    '点击触发不是事件，不能夹带 query',
  )
  assert.equal(
    isAutomationDef({ ...base, triggers: [{ on: 'click', propId: 'prop-1' }, { on: 'click', propId: 'prop-2' }] }),
    false,
    '同一条规则最多一个点击入口',
  )
  assert.equal(
    isAutomationDef({ ...base, triggers: ['manual', { on: 'click', propId: 'prop-1' }] }),
    true,
    '手动入口可以和点击入口并存（同一条规则既可手动跑，也可点图标跑）',
  )
  assert.equal(
    isAutomationDef({
      ...base,
      triggers: [{ on: 'click', propId: 'prop-1' }],
      branches: [{ steps: [{ cmd: 'core.editor/insert-text', args: { text: '{{clipboard}}' } }] }],
    }),
    false,
    '点击不保证正文光标，需要光标/剪贴板的步骤不能挂点击触发',
  )
  assert.equal(clickPropOf(base), 'prop-1')
  assert.deepEqual(canonicalAutomation(base).triggers, [{ on: 'click', propId: 'prop-1' }])
})

test('点击规则解析：只看启用规则；同图标多条启用 = conflict，不猜先后', () => {
  const prop = mkPropDef('状态', 'select', { _uiPosition: 'block-left' }, 'prop-status')
  const enabled = mkAutomationBlock({ name: '启用规则', def: clickDef(prop.id) })
  const disabled = mkAutomationBlock({ name: '停用规则', def: { ...clickDef(prop.id), enabled: false } })
  const second = mkAutomationBlock({ name: '第二条', def: clickDef(prop.id) })

  assert.deepEqual(clickRuleFor([], prop.id), { kind: 'none' })
  assert.equal(clickRuleFor([disabled], prop.id).kind, 'none', '停用规则不认领图标')
  assert.equal(clickRuleFor([enabled, disabled], prop.id).kind, 'one')
  const conflict = clickRuleFor([enabled, second], prop.id)
  assert.equal(conflict.kind, 'conflict')
  if (conflict.kind === 'conflict') assert.deepEqual(conflict.ruleIds, [enabled.id, second.id])

  assert.equal(clickRuleConflict([enabled], second.id, clickDef(prop.id)), enabled.id, '启用时撞到已有规则')
  assert.equal(clickRuleConflict([enabled], enabled.id, clickDef(prop.id)), null, '不把自己算作冲突')
  assert.equal(
    clickRuleConflict([enabled], second.id, { ...clickDef(prop.id), enabled: false }),
    null,
    '停用规则不占位',
  )
})

test('clickRunGuards：与手动链共用分支判定，点击不提供光标', () => {
  const propId = 'prop-status'
  const branch = { steps: [{ cmd: 'core.tree/insert-template', args: { text: 'x' } }] }
  const def = clickDef(propId, branch.steps)
  assert.deepEqual(clickRunGuards(def, branch, 'auto', 'target', propId), { ok: true })
  assert.equal(clickRunGuards(null, branch, 'auto', 'target', propId).reason, 'noClick')
  assert.equal(clickRunGuards({ ...def, enabled: false }, branch, 'auto', 'target', propId).reason, 'disabled')
  assert.equal(clickRunGuards(def, branch, 'auto', 'target', 'other').reason, 'noClick')
  assert.equal(clickRunGuards(def, undefined, 'auto', 'target', propId).reason, 'whenFailed')
  assert.equal(clickRunGuards(def, branch, 'auto', 'target', propId).ok, true)
  assert.equal(clickRunGuards(def, branch, 'auto', 'auto', propId).reason, 'selfTarget')
  assert.equal(clickRunGuards(def, { steps: [] }, 'auto', 'target', propId).reason, 'noSteps')
  assert.deepEqual(
    clickRunGuards(def, { steps: [], recipeId: 'recipe' }, 'auto', 'target', propId),
    { ok: true },
    'AI 分支仍可进入提案审阅',
  )
  assert.equal(
    clickRunGuards(def, { steps: [{ cmd: 'core.editor/insert-text', args: { text: 'x' } }] }, 'auto', 'target', propId).reason,
    'noCaret',
    '即使有坏形状绕过校验，运行前守卫也拒绝无光标的文本步骤',
  )
})

test('runAutomationOnClick：命中运行、未命中/停用/无分支返回 false 且不写', () => {
  const prop = mkPropDef('状态', 'select', { _uiPosition: 'block-left' }, 'prop-status')
  const target = mkBlock('目标')
  const rule = mkAutomationBlock({ name: '点图标建子项', def: clickDef(prop.id) })
  const { kb, cmd } = commandFixture([prop, target, rule])

  assert.equal(cmd.runAutomationOnClick(target.id, prop.id), true, '唯一启用规则命中并执行')
  const children = kb.children(target.id)
  assert.equal(children.length, 1, '步骤写入目标块')
  assert.equal(plainText(children[0]!.content), '子项')

  assert.equal(cmd.runAutomationOnClick(target.id, 'no-such-prop'), false, '没有规则 ⇒ 调用方开菜单')
  const prop2 = mkPropDef('状态', 'select', { _uiPosition: 'block-left' }, 'prop-status-2')
  const target2 = mkBlock('目标二')
  const disabled = mkAutomationBlock({ name: '停用规则', def: { ...clickDef(prop2.id), enabled: false } })
  const skipped = mkAutomationBlock({
    name: '条件不命中',
    def: { ...clickDef(prop2.id), branches: [{ when: { is: 'missing-block' }, steps: [{ cmd: 'core.tree/insert-template', args: { text: '不该写' } }] }] },
  })
  const second = commandFixture([prop2, target2, disabled, skipped])
  assert.equal(second.cmd.runAutomationOnClick(target2.id, prop2.id), false, '停用或无分支不执行')
  assert.equal(second.kb.children(target2.id).length, 0, '未命中不产生任何写入')
})

test('runAutomationOnClick：AI 分支走提案审阅而不是直接写', () => {
  const prop = mkPropDef('状态', 'select', { _uiPosition: 'block-left' }, 'prop-status-ai')
  const target = mkBlock('目标')
  const rule = mkAutomationBlock({
    name: '点击交给 AI',
    def: { enabled: true, triggers: [{ on: 'click', propId: prop.id }], branches: [{ recipeId: 'recipe-1', steps: [] }] },
  })
  const { kb, cmd, proposals } = commandFixture([prop, target, rule])
  assert.equal(cmd.runAutomationOnClick(target.id, prop.id), true)
  assert.deepEqual(proposals, [{ recipeId: 'recipe-1', targetIds: [target.id] }])
  assert.equal(kb.children(target.id).length, 0)
})

test('写闸：同一状态图标不能有两条启用的点击规则；停用后让位', () => {
  const prop = mkPropDef('状态', 'select', { _uiPosition: 'block-left' }, 'prop-status-writing')
  const ruleA = mkAutomationBlock({ name: '规则 A', def: clickDef(prop.id) })
  const ruleB = mkAutomationBlock({ name: '规则 B', def: { ...clickDef(prop.id), enabled: false } })
  const { kb, cmd, toasts } = commandFixture([prop, ruleA, ruleB])

  assert.equal(cmd.setAutomationDef(ruleB.id, clickDef(prop.id)), false, '启用第二条撞同一图标：写闸拒绝')
  assert.equal(
    (kb.get(ruleB.id)?.props?._automation as AutomationDef | undefined)?.enabled,
    false,
    '拒绝后落盘形状不变',
  )
  assert.ok(toasts.some((x) => x.includes('同一个状态图标')), '拒绝时说明冲突')
  assert.equal(cmd.toggleAutomation(ruleB.id, true), false, 'toggle 启用同样被闸住')
  assert.equal(cmd.toggleAutomation(ruleA.id, false), true)
  assert.equal(cmd.toggleAutomation(ruleB.id, true), true, '前一条停用后第二条可以接管图标')
})

test('引擎不把点击触发器当事件：普通数据修改不会触发它', () => {
  const prop = mkPropDef('状态', 'select', { _uiPosition: 'block-left' }, 'prop-status-engine')
  const target = mkBlock('目标')
  const rule = mkAutomationBlock({ name: '只认点击', def: clickDef(prop.id) })
  const { kb } = fixture([prop, target, rule])
  const engine = createAutomationEngine({ kb, lookup: kb })
  kb.setReactor((ctx) => engine.react(ctx))
  kb.tx((tx) => tx.patch(target.id, (b) => {
    b.props = { ...(b.props ?? {}), [prop.id]: 'changed' }
  }))
  assert.equal(kb.children(target.id).length, 0, '点击规则只等点击调用，不随数据事务开火')
})
