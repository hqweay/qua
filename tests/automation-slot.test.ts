/**
 * **快捷键槽的派发**：一个键 → 一个槽 → 有序规则 → 第一条条件命中。
 *
 * 钉住五件事：
 *   · 同槽按 priority 升序、同优先级按块 id 升序（确定性）；
 *   · `when` 不命中看下一条；`when` 缺省＝兜底；
 *   · 停用跳过；全不命中提示；
 *   · 命中后步骤失败**即停报错**，不静默 fallthrough 到兜底。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkAutomationBlock,
  mkBlock,
  mkPropDef,
  shortcutRules,
  type AutomationDef,
  type Block,
} from '../src/core/index.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { automationCommands } from '../src/app/commands/automation.ts'

const SLOT = 'status'

/** 一条带步骤的规则：槽 / 优先级 / 条件；步骤把数字属性写成 `value` */
function rule(opts: {
  name: string
  slot?: string
  priority?: number
  enabled?: boolean
  when?: AutomationDef['when']
  value: unknown
  propId: string
}): Block {
  return mkAutomationBlock({
    name: opts.name,
    def: {
      enabled: opts.enabled ?? true,
      triggers: ['manual'],
      ...(opts.when !== undefined ? { when: opts.when } : {}),
      ...(opts.slot === undefined
        ? {}
        : { shortcut: { slot: opts.slot, priority: opts.priority ?? 100 } }),
      steps: [{ cmd: 'core.props/set-value', args: { propId: opts.propId, value: opts.value } }],
    },
  })
}

function harness(blocks: Block[]) {
  const store = new BlockStore(blocks)
  const kb = new MemoryKb(store)
  const toasts: { text: string; kind?: string }[] = []
  const cmd = automationCommands({
    kb,
    tx: (fn) => kb.tx(fn),
    runGroup: (fn) => fn(),
    repaintBlocks: () => {},
    openBlock: () => {},
    toast: (text, kind) => void toasts.push({ text, kind }),
  })
  return { kb, cmd, toasts }
}

/* ------------------------------------------------------------ 排序 */

test('shortcutRules：只收手动＋启用＋同槽；priority 升序、同优先级按 id 升序', () => {
  const def = (priority: number): AutomationDef => ({
    enabled: true,
    triggers: ['manual'],
    steps: [],
    shortcut: { slot: SLOT, priority },
  })
  const rules = shortcutRules(
    [
      { id: 'z', def: def(5) },
      { id: 'a', def: def(5) },
      { id: 'm', def: def(1) },
      { id: 'off', def: { ...def(0), enabled: false } },
      { id: 'event', def: { ...def(0), triggers: [{ on: 'entered', query: { is: 'x' } }] } },
      { id: 'other', def: { ...def(0), shortcut: { slot: 'other', priority: 0 } } },
      { id: 'broken', def: null },
    ],
    SLOT,
  )
  assert.deepEqual(rules.map((r) => r.id), ['m', 'a', 'z'], '同槽、启用、手动；priority → id')
  assert.deepEqual(shortcutRules([{ id: 'a', def: def(1) }], '   '), [], '空槽不匹配任何键')
})

/* ------------------------------------------------------------ 派发 */

test('派发：条件不命中看下一条，命中规则写入目标', () => {
  const num = mkPropDef('数量', 'number')
  const target = mkBlock('目标块')
  const other = mkBlock('别的块')
  const skip = rule({ name: '不命中', slot: SLOT, priority: 1, when: { is: other.id }, value: 1, propId: num.id })
  const hit = rule({ name: '命中', slot: SLOT, priority: 2, when: { is: target.id }, value: 2, propId: num.id })
  const { kb, cmd, toasts } = harness([num, target, other, skip, hit])

  assert.equal(cmd.runAutomationSlot(SLOT, target.id), true)
  assert.equal(kb.get(target.id)?.props?.[num.id], 2, '第一条命中的规则执行')
  assert.ok(toasts.some((t) => t.text.includes('命中')), '运行成功有提示')
})

test('派发：`when` 缺省＝兜底（条件规则都不命中时执行）', () => {
  const num = mkPropDef('数量', 'number')
  const target = mkBlock('目标块')
  const other = mkBlock('别的块')
  const conditional = rule({
    name: '条件',
    slot: SLOT,
    priority: 1,
    when: { is: other.id },
    value: 1,
    propId: num.id,
  })
  const fallback = rule({ name: '兜底', slot: SLOT, priority: 2, value: 9, propId: num.id })
  const { kb, cmd } = harness([num, target, other, conditional, fallback])

  assert.equal(cmd.runAutomationSlot(SLOT, target.id), true)
  assert.equal(kb.get(target.id)?.props?.[num.id], 9, '兜底被执行')
})

test('派发：停用跳过（即使优先级更高）', () => {
  const num = mkPropDef('数量', 'number')
  const target = mkBlock('目标块')
  const off = rule({ name: '停用', slot: SLOT, priority: 1, enabled: false, value: 1, propId: num.id })
  const on = rule({ name: '启用', slot: SLOT, priority: 2, value: 2, propId: num.id })
  const { kb, cmd } = harness([num, target, off, on])

  assert.equal(cmd.runAutomationSlot(SLOT, target.id), true)
  assert.equal(kb.get(target.id)?.props?.[num.id], 2, '停用规则不参与')
})

test('派发：全不命中 ⇒ 提示且不写库', () => {
  const num = mkPropDef('数量', 'number')
  const target = mkBlock('目标块')
  const other = mkBlock('别的块')
  const only = rule({ name: '不命中', slot: SLOT, when: { is: other.id }, value: 1, propId: num.id })
  const { kb, cmd, toasts } = harness([num, target, other, only])

  assert.equal(cmd.runAutomationSlot(SLOT, target.id), false)
  assert.equal(kb.get(target.id)?.props?.[num.id], undefined, '没有规则命中就不写')
  assert.ok(toasts.some((t) => t.text.includes('没有匹配规则')), '提示说清没有匹配规则')
})

test('保存闸：循环步骤指向多值属性 ⇒ 拒绝写回并提示', () => {
  const many = mkPropDef('状态', 'select')
  many.props = {
    ...many.props,
    _choices: [
      { id: 'c1', label: '一' },
      { id: 'c2', label: '二' },
    ],
    _cardinality: 'many',
  }
  const auto = mkAutomationBlock({
    name: '循环规则',
    def: { enabled: true, triggers: ['manual'], steps: [] },
  })
  const { kb, cmd, toasts } = harness([many, auto])
  const def: AutomationDef = {
    enabled: true,
    triggers: ['manual'],
    steps: [{ cmd: 'core.props/cycle', args: { propId: many.id } }],
  }
  assert.equal(cmd.setAutomationDef(auto.id, def), false, '多值属性不能循环：写回被拒')
  assert.deepEqual(kb.get(auto.id)?.props?._automation, { enabled: true, triggers: ['manual'], steps: [] })
  assert.ok(toasts.some((t) => t.text.includes('不能循环')), '拒绝要说话')
})

test('失败不 fallthrough：命中规则步骤失败即停，兜底不执行', () => {
  const num = mkPropDef('数量', 'number')
  const target = mkBlock('目标块')
  const bad = rule({ name: '坏规则', slot: SLOT, priority: 1, value: '不是数字', propId: num.id })
  const fallback = rule({ name: '兜底', slot: SLOT, priority: 2, value: 9, propId: num.id })
  const { kb, cmd, toasts } = harness([num, target, bad, fallback])

  assert.equal(cmd.runAutomationSlot(SLOT, target.id), false, '失败返回 false')
  assert.equal(kb.get(target.id)?.props?.[num.id], undefined, '整笔回滚，兜底没有被静默执行')
  assert.ok(toasts.some((t) => t.text.includes('不是数字') || t.kind === 'warn'), '失败要报错')
})
