/**
 * **公式来源的写命令**（`core.props/set-formula` 背后的 `setPropFormula`）
 * 与 **目标属性**（`core.props/set-target-prop`）。
 *
 * 钉住的口径：
 *   · 时长公式无 unit ⇒ 盖 `duration` 格式；用户已选条／环／点阵画法时**保留画法**
 *     （画法与时长语义正交：选环不丢自动单位，时长由公式本身派生）；
 *   · 目标常数与目标属性互斥（写一条摘另一条）；
 *   · 源属性必须存在、是单值 number 定义（公式源）／number 定义（目标源）、不是自己；
 *     类型不合整条拒写，不落半格。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/core/index.ts'
import { mkPropDef, FORMULA_PROP, TARGET_PROPERTY_PROP } from '../src/core/index.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { propsCommands } from '../src/app/commands/props.ts'
import type { PropsDeps } from '../src/app/commands/types.ts'

const harness = (blocks: Block[]) => {
  const store = new BlockStore(blocks)
  const kb = new MemoryKb(store)
  const deps: PropsDeps = {
    kb,
    write: (_blockId, mutate) => mutate(),
    run: (fn) => {
      const r = kb.tx(fn)
      return { ops: r.ops, result: r.result }
    },
    toast: () => {},
    repaintBlocks: () => {},
  }
  return { cmds: propsCommands(deps), kb }
}

const timeDefs = (): Block[] => [
  mkPropDef('开始', 'date', { _format: 'datetime' }, 'startAt'),
  mkPropDef('结束', 'date', { _format: 'datetime' }, 'endAt'),
]

const timeDiff = {
  op: '-',
  left: { from: 'prop', prop: 'endAt' },
  right: { from: 'prop', prop: 'startAt' },
}

test('时长公式（无 unit）：落 `_formula` ＋ 盖 `duration` 格式', () => {
  const def = mkPropDef('时长', 'number', {}, 'dur')
  const { cmds, kb } = harness([...timeDefs(), def])
  cmds.setPropFormula('dur', timeDiff)
  const after = kb.get('dur')!
  assert.deepEqual(after.props?.[FORMULA_PROP], timeDiff)
  assert.equal(after.props?._format, 'duration')
})

test('已有环画法时写时长公式：保住 ring（不被 duration 默认格式冲掉）', () => {
  const def = mkPropDef('时长', 'number', { _format: 'ring' }, 'dur2')
  const { cmds, kb } = harness([...timeDefs(), def])
  cmds.setPropFormula('dur2', timeDiff)
  const after = kb.get('dur2')!
  assert.equal(after.props?._format, 'ring', '用户画法优先于写侧默认格式')
  assert.deepEqual(after.props?.[FORMULA_PROP], timeDiff)
})

test('摘公式（null）：摘 `_formula` 与 duration 格式；ring 等用户画法不动', () => {
  const def = mkPropDef('时长', 'number', { _format: 'duration', [FORMULA_PROP]: timeDiff }, 'dur3')
  const h1 = harness([...timeDefs(), def])
  h1.cmds.setPropFormula('dur3', null)
  assert.equal(h1.kb.get('dur3')!.props?.[FORMULA_PROP], undefined)
  assert.equal(h1.kb.get('dur3')!.props?._format, undefined, 'duration 是公式的默认画法，公式摘了它一并摘')

  const ringDef = mkPropDef('时长', 'number', { _format: 'ring', [FORMULA_PROP]: timeDiff }, 'dur4')
  const h2 = harness([...timeDefs(), ringDef])
  h2.cmds.setPropFormula('dur4', null)
  assert.equal(h2.kb.get('dur4')!.props?._format, 'ring', 'ring 是用户画法，摘公式不动它')
})

test('目标常数与目标属性互斥：写一条摘另一条', () => {
  const def = mkPropDef('时长', 'number', {}, 'dur5')
  const plan = mkPropDef('计划工时', 'number', {}, 'planMin')
  const { cmds, kb } = harness([def, plan])
  cmds.setPropTargetProp('dur5', 'planMin')
  assert.equal(kb.get('dur5')!.props?.[TARGET_PROPERTY_PROP], 'planMin')
  cmds.setPropTarget('dur5', 480)
  assert.equal(kb.get('dur5')!.props?._target, 480)
  assert.equal(kb.get('dur5')!.props?.[TARGET_PROPERTY_PROP], undefined, '写常数摘目标属性')
  cmds.setPropTargetProp('dur5', 'planMin')
  assert.equal(kb.get('dur5')!.props?.[TARGET_PROPERTY_PROP], 'planMin')
  assert.equal(kb.get('dur5')!.props?._target, undefined, '写目标属性摘常数')
  cmds.setPropTargetProp('dur5', null)
  assert.equal(kb.get('dur5')!.props?.[TARGET_PROPERTY_PROP], undefined)
})

test('拒写：悬空源／自引／多值源／非 number 目标属性；公式源同理', () => {
  const def = mkPropDef('时长', 'number', {}, 'dur6')
  const plan = mkPropDef('计划工时', 'number', {}, 'plan6')
  const many = mkPropDef('多值数', 'number', { _cardinality: 'many' }, 'manyNum')
  const text = mkPropDef('名称', 'text', {}, 'name6')
  const { cmds, kb } = harness([...timeDefs(), def, plan, many, text])
  cmds.setPropTargetProp('dur6', 'ghost')
  assert.equal(kb.get('dur6')!.props?.[TARGET_PROPERTY_PROP], undefined, '悬空目标属性拒写')
  cmds.setPropTargetProp('dur6', 'dur6')
  assert.equal(kb.get('dur6')!.props?.[TARGET_PROPERTY_PROP], undefined, '自引拒写')
  cmds.setPropTargetProp('dur6', 'manyNum')
  assert.equal(kb.get('dur6')!.props?.[TARGET_PROPERTY_PROP], undefined, '多值源拒写')
  cmds.setPropTargetProp('dur6', 'name6')
  assert.equal(kb.get('dur6')!.props?.[TARGET_PROPERTY_PROP], undefined, '非 number 源拒写')

  cmds.setPropFormula('dur6', { op: '-', left: { from: 'prop', prop: 'ghost' }, right: { from: 'prop', prop: 'endAt' } })
  assert.equal(kb.get('dur6')!.props?.[FORMULA_PROP], undefined, '悬空公式源拒写')
  cmds.setPropFormula('dur6', { op: '+', left: { from: 'prop', prop: 'dur6' }, right: { from: 'lit', value: 1 } })
  assert.equal(kb.get('dur6')!.props?.[FORMULA_PROP], undefined, '自引公式拒写')
})

test('命令链全程：写公式（无 unit）→ 配目标 → 选环 ⇒ 行派生带 duration 标记与目标', async () => {
  const { fieldRows } = await import('../src/core/index.ts')
  const task = {
    id: 'taskX',
    content: [{ t: 'text' as const, v: '任务' }],
    children: [],
    created: 1,
    modified: 1,
    props: {
      startAt: '2026-01-01T09:00',
      endAt: '2026-01-01T10:30',
      _ownProps: ['dur8'],
    },
  }
  const def = mkPropDef('时长', 'number', {}, 'dur8')
  const { cmds, kb } = harness([...timeDefs(), def, task as unknown as Block])
  cmds.setPropFormula('dur8', timeDiff)
  cmds.setPropTarget('dur8', 480)
  cmds.setPropFormat('dur8', 'ring')
  const rows = fieldRows(kb.get('taskX')!, [kb.get('startAt')!, kb.get('endAt')!, kb.get('dur8')!, kb.get('taskX')!])
  const row = rows.find((r) => r.propId === 'dur8')
  assert.equal(row?.value, 90)
  assert.equal(row?.duration, true, '命令写出的时长公式 + 环画法 ⇒ duration 标记')
  assert.equal(row?.target, 480)
})

test('单位：写入修剪后落盘、null 摘键、超长与非 number 拒写；换走 number 一并摘', () => {
  const def = mkPropDef('打卡', 'number', {}, 'cupDef')
  const { cmds, kb } = harness([def])
  cmds.setPropUnit('cupDef', ' 杯 ')
  assert.equal(kb.get('cupDef')!.props?._unit, '杯', '修剪后落盘')
  cmds.setPropUnit('cupDef', '这是一个明显超过十六个字符的单位字符串啊')
  assert.equal(kb.get('cupDef')!.props?._unit, '杯', '超长拒写，旧值不动')
  cmds.setPropUnit('cupDef', null)
  assert.equal(kb.get('cupDef')!.props?._unit, undefined, 'null 摘键')

  const text = mkPropDef('名字', 'text', {}, 'nameU')
  const h2 = harness([text])
  h2.cmds.setPropUnit('nameU', '杯')
  assert.equal(h2.kb.get('nameU')!.props?._unit, undefined, '非 number 定义拒写')

  const h3def = mkPropDef('打卡', 'number', { _unit: '杯' }, 'cupDef3')
  const h3 = harness([h3def])
  h3.cmds.setPropKind('cupDef3', 'text')
  assert.equal(h3.kb.get('cupDef3')!.props?._unit, undefined, '换走 number ⇒ 单位摘掉')
})

test('类型不合整条拒写（文本 × 数字落不进 number）', () => {
  const def = mkPropDef('怪', 'number', {}, 'dur7')
  const name = mkPropDef('名称', 'text', {}, 'name7')
  const { cmds, kb } = harness([def, name])
  cmds.setPropFormula('dur7', { op: '*', left: { from: 'prop', prop: 'name7' }, right: { from: 'lit', value: 2 } })
  assert.equal(kb.get('dur7')!.props?.[FORMULA_PROP], undefined)
})
