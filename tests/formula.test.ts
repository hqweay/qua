/**
 * 属性公式（`_formula`）的纯逻辑测试。
 *
 * 钉这些事（与 `rollup.test.ts` 同族：派生值读时算、不落盘、只有一个读入口）：
 *   ① 时刻−时刻＝时长，规范值按表达式 unit 出数（不设 unit 时分钟）；
 *   ② 源头缺席／类型不合／成环都是正常状态：`undefined`（呈现「—」），不抛、不猜 0；
 *   ③ 源头经 readField 读：公式可引用另一个公式（组合），存量残留值不冒充派生值；
 *   ④ 查询读公式值与面板同一份答案（readField 是唯一入口，rollup 同一条口径）；
 *   ⑤ 表达式语言与自动化步骤参数共用一份类型表（`core/props/value-expr.ts`）——
 *      这里只钉公式侧的消费：文本拼接落 text、数运算落 number。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  effectiveUnitOf,
  fieldRows,
  fieldTableOf,
  mkBlock,
  mkPropDef,
  readField,
  runQuery,
  FORMULA_PROP,
  ROLLUP_PROP,
  UNIT_PROP,
  type Block,
  type QuerySpec,
} from '../src/core/index.ts'
import { durationTextOf, progressTextOf, progressViewOf } from '../src/ui/block-ui/progress-value.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { resolveRows, sortRecords, fieldCoverageOfForest } from '../src/core/index.ts'
import { bucketize } from '../src/ui/views/grouping.ts'

const START = mkPropDef('开始', 'date', { _format: 'datetime' }, 'startAt')
const END = mkPropDef('结束', 'date', { _format: 'datetime' }, 'endAt')
const START_DAY = mkPropDef('开始日', 'date', {}, 'startDay')
const END_DAY = mkPropDef('结束日', 'date', {}, 'endDay')

/** 时长公式：结束 − 开始（不设 unit ⇒ 规范分钟） */
function durationDef(extra: Record<string, unknown> = {}): Block {
  return mkPropDef('时长', 'number', {
    [FORMULA_PROP]: {
      op: '-',
      left: { from: 'prop', prop: 'endAt' },
      right: { from: 'prop', prop: 'startAt' },
      ...extra,
    },
  }, 'durationMin')
}

function blockWith(props: Record<string, unknown>): Block {
  return mkBlock('任务', { props })
}

test('timeDiff：datetime 相差 90 分钟 ⇒ 规范分钟 90（不设 unit）', () => {
  const b = blockWith({ startAt: '2026-01-01T09:00', endAt: '2026-01-01T10:30' })
  const forest = [START, END, durationDef(), b]
  const read = readField(b, 'durationMin', fieldTableOf(forest))
  assert.equal(read.declared, true)
  assert.equal(read.value, 90)
  assert.equal(b.props?.['durationMin'], undefined, '派生值不落盘')
})

test('timeDiff：只到日期时相差以分钟计（3 天 = 4320），unit=day 时出 3', () => {
  const b = blockWith({ startDay: '2026-01-01', endDay: '2026-01-04' })
  const mk = (unit?: string) =>
    mkPropDef('工期', 'number', {
      [FORMULA_PROP]: {
        op: '-',
        left: { from: 'prop', prop: 'endDay' },
        right: { from: 'prop', prop: 'startDay' },
        ...(unit ? { unit } : {}),
      },
    }, 'spanDays')
  const f1 = fieldTableOf([START_DAY, END_DAY, mk(), b])
  assert.equal(readField(b, 'spanDays', f1).value, 4320)
  const f2 = fieldTableOf([START_DAY, END_DAY, mk('day'), b])
  assert.equal(readField(b, 'spanDays', f2).value, 3)
})

test('源头缺席 ⇒ undefined，不猜 0（没填结束时间不是「时长 0」）', () => {
  const b = blockWith({ startAt: '2026-01-01T09:00' })
  const forest = [START, END, durationDef(), b]
  const read = readField(b, 'durationMin', fieldTableOf(forest))
  assert.equal(read.declared, true, '有这一栏')
  assert.equal(read.value, undefined)
})

test('行派生 filled：公式算不出数（源头缺席）⇒ 未填（块下行隐藏、面板标待填），与普通属性同一判据', () => {
  const b = mkBlock('任务', { props: { startAt: '2026-01-01T09:00', _ownProps: ['durationMin'] } })
  const row = fieldRows(b, [START, END, durationDef(), b]).find((r) => r.propId === 'durationMin')
  assert.equal(row?.filled, false, '没填结束时间 ⇒ 时长行未填（此前按声明判 filled，块下行给空环占一行）')
  const b2 = mkBlock('任务', {
    props: { startAt: '2026-01-01T09:00', endAt: '2026-01-01T09:00', _ownProps: ['durationMin'] },
  })
  const row2 = fieldRows(b2, [START, END, durationDef(), b2]).find((r) => r.propId === 'durationMin')
  assert.equal(row2?.filled, true, '时长为 0 是有值（0 不是缺席），照常占行')
})

test('存量残留值不冒充派生值：props 里写了旧数也读到现算', () => {
  const b = blockWith({ startAt: '2026-01-01T09:00', endAt: '2026-01-01T10:00', durationMin: 999 })
  const forest = [START, END, durationDef(), b]
  assert.equal(readField(b, 'durationMin', fieldTableOf(forest)).value, 60)
})

test('组合：公式可以引用另一个公式（时长 + 60，缓冲后总时长）', () => {
  const plus = mkPropDef('总时长', 'number', {
    [FORMULA_PROP]: { op: '+', left: { from: 'prop', prop: 'durationMin' }, right: { from: 'lit', value: 60 } },
  }, 'totalMin')
  const b = blockWith({ startAt: '2026-01-01T09:00', endAt: '2026-01-01T10:30' })
  const forest = [START, END, durationDef(), plus, b]
  assert.equal(readField(b, 'totalMin', fieldTableOf(forest)).value, 150)
})

test('成环 ⇒ undefined（护栏挡下，不爆栈）', () => {
  const a = mkPropDef('甲', 'number', {
    [FORMULA_PROP]: { op: '+', left: { from: 'prop', prop: 'fb' }, right: { from: 'lit', value: 1 } },
  }, 'fa')
  const bb = mkPropDef('乙', 'number', {
    [FORMULA_PROP]: { op: '+', left: { from: 'prop', prop: 'fa' }, right: { from: 'lit', value: 1 } },
  }, 'fb')
  const b = blockWith({})
  const forest = [a, bb, b]
  assert.equal(readField(b, 'fa', fieldTableOf(forest)).value, undefined)
  assert.equal(readField(b, 'fb', fieldTableOf(forest)).value, undefined)
})

test('自引用 ⇒ undefined', () => {
  const self = mkPropDef('自', 'number', {
    [FORMULA_PROP]: { op: '+', left: { from: 'prop', prop: 'selfRef' }, right: { from: 'lit', value: 1 } },
  }, 'selfRef')
  const b = mkBlock('块', { props: { selfRef: 5 } })
  assert.equal(readField(b, 'selfRef', fieldTableOf([self, b])).value, undefined)
})

test('类型不合 ⇒ undefined（文本 × 数字在读侧降级，不抛）', () => {
  const name = mkPropDef('名称', 'text', {}, 'nameX')
  const weird = mkPropDef('怪', 'number', {
    [FORMULA_PROP]: { op: '*', left: { from: 'prop', prop: 'nameX' }, right: { from: 'lit', value: 2 } },
  }, 'weird')
  const b = blockWith({ nameX: 'abc' })
  assert.equal(readField(b, 'weird', fieldTableOf([name, weird, b])).value, undefined)
})

test('除零 ⇒ undefined', () => {
  const price = mkPropDef('单价', 'number', {}, 'price')
  const div = mkPropDef('商', 'number', {
    [FORMULA_PROP]: { op: '/', left: { from: 'prop', prop: 'price' }, right: { from: 'lit', value: 0 } },
  }, 'quot')
  const b = blockWith({ price: 10 })
  assert.equal(readField(b, 'quot', fieldTableOf([price, div, b])).value, undefined)
})

test('数运算同形：单价 × 数量落 number', () => {
  const price = mkPropDef('单价', 'number', {}, 'price')
  const qty = mkPropDef('数量', 'number', {}, 'qty')
  const total = mkPropDef('金额', 'number', {
    [FORMULA_PROP]: { op: '*', left: { from: 'prop', prop: 'price' }, right: { from: 'prop', prop: 'qty' } },
  }, 'amount')
  const b = blockWith({ price: 12, qty: 3 })
  assert.equal(readField(b, 'amount', fieldTableOf([price, qty, total, b])).value, 36)
})

test('文本拼接落到 text 目标（模板的一档）：姓 + 名', () => {
  const first = mkPropDef('姓', 'text', {}, 'firstName')
  const last = mkPropDef('名', 'text', {}, 'lastName')
  const full = mkPropDef('全名', 'text', {
    [FORMULA_PROP]: { op: '+', left: { from: 'prop', prop: 'firstName' }, right: { from: 'prop', prop: 'lastName' } },
  }, 'fullName')
  const b = blockWith({ firstName: '李', lastName: '雷' })
  assert.equal(readField(b, 'fullName', fieldTableOf([first, last, full, b])).value, '李雷')
})

test('时刻来源经 readField 读缺省外的值：查询按公式值筛（与面板同一份答案）', () => {
  const short = blockWith({ startAt: '2026-01-01T09:00', endAt: '2026-01-01T09:30' })
  const long = blockWith({ startAt: '2026-01-01T09:00', endAt: '2026-01-01T12:00' })
  const forest = [START, END, durationDef(), short, long]
  const spec: QuerySpec = { where: { prop: { id: 'durationMin', lte: 60 } } }
  const hits = runQuery(spec, { blocks: forest })
  assert.deepEqual(hits.map((h) => h.blockId), [short.id])
})

test('duration 显示：不足小时按分钟、不足天按小时、其余按天（规范值仍是分钟一份）', () => {
  assert.equal(durationTextOf(0), '0 分钟')
  assert.equal(durationTextOf(45), '45 分钟')
  assert.equal(durationTextOf(59), '59 分钟')
  assert.equal(durationTextOf(60), '1 小时')
  assert.equal(durationTextOf(90), '1.5 小时')
  assert.equal(durationTextOf(1439), '24 小时')
  assert.equal(durationTextOf(1440), '1 天')
  assert.equal(durationTextOf(4320), '3 天')
  assert.equal(durationTextOf(2160), '1.5 天')
  assert.equal(durationTextOf(-90), '-1.5 小时')
  assert.equal(durationTextOf(Number.NaN), '—')
})

test('行派生：时长公式＋环画法＋目标属性 ⇒ duration 标记在场、target 按块解析', () => {
  const plan = mkPropDef('计划工时', 'number', {}, 'planMin')
  const dur = mkPropDef('时长', 'number', {
    _format: 'ring',
    _targetProp: 'planMin',
    [FORMULA_PROP]: {
      op: '-',
      left: { from: 'prop', prop: 'endAt' },
      right: { from: 'prop', prop: 'startAt' },
    },
  }, 'durationMin')
  const b = mkBlock('任务', {
    props: {
      startAt: '2026-01-01T09:00',
      endAt: '2026-01-01T10:30',
      planMin: 480,
      _ownProps: ['durationMin'],
    },
  })
  const rows = fieldRows(b, [START, END, plan, dur, b])
  const row = rows.find((r) => r.propId === 'durationMin')
  assert.ok(row)
  assert.equal(row.value, 90)
  assert.equal(row.formula, true)
  assert.equal(row.duration, true, '选了环画法，时长语义仍派生在场（显示按自动单位）')
  assert.equal(row.target, 480, '分母取同块计划工时属性的值')
})

test('行派生：目标属性没填 ⇒ 无目标（不猜 0）；常数目标照旧', () => {
  const plan = mkPropDef('计划工时', 'number', {}, 'planMin')
  const dur = mkPropDef('时长', 'number', {
    _targetProp: 'planMin',
    [FORMULA_PROP]: {
      op: '-',
      left: { from: 'prop', prop: 'endAt' },
      right: { from: 'prop', prop: 'startAt' },
    },
  }, 'durationMin')
  const b = mkBlock('任务', {
    props: { startAt: '2026-01-01T09:00', endAt: '2026-01-01T10:30', _ownProps: ['durationMin'] },
  })
  const row = fieldRows(b, [START, END, plan, dur, b]).find((r) => r.propId === 'durationMin')
  assert.equal(row?.target, undefined, '目标属性没填 ⇒ 无目标，渲染层按无目标降级')
})

test('行派生单位：继承来的时长压过统计定义上的手配后缀（总时长仍是规范分钟）', () => {
  const dur = durationDef()
  const totalDur = mkPropDef('总时长', 'number', {
    _unit: '小时',
    _rollup: { domain: { kind: 'children' }, measure: { kind: 'sum', prop: 'durationMin' } },
  }, 'totalDur')
  const b = mkBlock('项目', { props: { _ownProps: ['totalDur'] } })
  const row = fieldRows(b, [START, END, dur, totalDur, b]).find((r) => r.propId === 'totalDur')
  assert.equal(row?.duration, true, '继承时长语义压对手配后缀（「5400 小时」式误读防在最外层）')
  assert.equal(row?.unit, undefined)
})

test('进度文本：duration 时分子分母都按自动单位（环里读「1.5 小时/8 小时 · 19%」）', () => {
  const view = progressViewOf(90, undefined, 480)
  assert.equal(progressTextOf(view, true), '1.5 小时/8 小时 · 19%')
  assert.equal(progressTextOf(view), '90/480 · 19%')
})

test('行派生单位：手配在场；统计 sum 继承源单位；源是时长公式则继承时长语义', () => {
  const cup = mkPropDef('喝水', 'number', { _unit: '杯' }, 'cup')
  const totalCup = mkPropDef('总杯数', 'number', {
    _rollup: { domain: { kind: 'children' }, measure: { kind: 'sum', prop: 'cup' } },
  }, 'totalCup')
  const b = mkBlock('日子', { props: { _ownProps: ['cup', 'totalCup'] } })
  const rows = fieldRows(b, [cup, totalCup, b])
  assert.equal(rows.find((r) => r.propId === 'cup')?.unit, '杯', '手配单位直接生效')
  assert.equal(rows.find((r) => r.propId === 'totalCup')?.unit, '杯', '统计求和继承源单位')

  const dur = durationDef()
  const totalDur = mkPropDef('总时长', 'number', {
    _rollup: { domain: { kind: 'children' }, measure: { kind: 'sum', prop: 'durationMin' } },
  }, 'totalDur')
  const b2 = mkBlock('项目', { props: { _ownProps: ['totalDur'] } })
  const row2 = fieldRows(b2, [START, END, dur, totalDur, b2]).find((r) => r.propId === 'totalDur')
  assert.equal(row2?.duration, true, '源是时长公式 ⇒ 求和结果仍是时长（自动量级）')
  assert.equal(row2?.unit, undefined)
})

test('行派生单位：进度画法在场时时长自动档压过手配后缀（裸分钟贴「小时」会说谎）', () => {
  const dur = mkPropDef('时长', 'number', {
    _format: 'ring',
    _unit: '小时',
    [FORMULA_PROP]: {
      op: '-',
      left: { from: 'prop', prop: 'endAt' },
      right: { from: 'prop', prop: 'startAt' },
    },
  }, 'durationMin')
  const b = mkBlock('任务', {
    props: { startAt: '2026-01-01T09:00', endAt: '2026-01-01T10:30', _ownProps: ['durationMin'] },
  })
  const row = fieldRows(b, [START, END, dur, b]).find((r) => r.propId === 'durationMin')
  assert.equal(row?.duration, true)
  assert.equal(row?.unit, undefined, '有进度画法时时长自动档压过手配后缀')
})

test('进度文本：手配单位贴在分数后（3/8 杯 · 38%）', () => {
  assert.equal(progressTextOf(progressViewOf(3, undefined, 8), false, '杯'), '3/8 杯 · 38%')
})

test('坏形状公式 ⇒ 有栏无值（读侧降级，不抛、不整库打不开）', () => {
  const bad = mkPropDef('坏格', 'number', { [FORMULA_PROP]: { op: '**', left: 1 } }, 'badFormula')
  const b = blockWith({})
  const read = readField(b, 'badFormula', fieldTableOf([bad, b]))
  assert.equal(read.declared, true)
  assert.equal(read.value, undefined)
})

test('成员排序按公式键（where 不用 prop 也要建表）：升序按现算值、不是森林序', () => {
  const long = blockWith({ startAt: '2026-01-01T09:00', endAt: '2026-01-01T10:30' })
  const short = blockWith({ startAt: '2026-01-01T09:00', endAt: '2026-01-01T09:30' })
  const forest = [START, END, durationDef(), long, short]
  const hits = runQuery(
    { where: { text: '任务' }, sort: [{ by: 'durationMin', dir: 'asc' }] },
    { blocks: forest },
  )
  assert.deepEqual(hits.map((h) => h.blockId), [short.id, long.id], 'where 不含 prop 时排序键仍要读到公式值')
})

test('有效单位：裸数时长公式同样走自动量级（量纲由公式派生、不分画法），表达式 unit 跟着表达式走', () => {
  const plain = durationDef()
  const forest = [START, END, plain]
  const fields = fieldTableOf(forest)
  assert.deepEqual(effectiveUnitOf(plain, fields, 'durationMin'), { duration: true }, '裸数时长：自动量级与汇总继承同一口径')
  // duration 画法仍走换算档
  const durationFormula = (fmt?: string, unit?: 'hour' | 'day', manualUnit?: string): Block =>
    mkPropDef('时长', 'number', {
      ...(fmt ? { _format: fmt } : {}),
      ...(manualUnit ? { [UNIT_PROP]: manualUnit } : {}),
      [FORMULA_PROP]: {
        op: '-',
        left: { from: 'prop', prop: 'endAt' },
        right: { from: 'prop', prop: 'startAt' },
        ...(unit ? { unit } : {}),
      },
    }, 'durationMin')
  const asDuration = durationFormula('duration')
  assert.deepEqual(effectiveUnitOf(asDuration, fieldTableOf([START, END, asDuration]), 'durationMin'), { duration: true })
  // 进度画法同样换算（既有口径）
  const asRing = durationFormula('ring')
  assert.deepEqual(effectiveUnitOf(asRing, fieldTableOf([START, END, asRing]), 'durationMin'), { duration: true })
  // 表达式自带 unit：值已按天出数，后缀是「天」不是「分钟」
  const byDay = durationFormula(undefined, 'day')
  assert.deepEqual(effectiveUnitOf(byDay, fieldTableOf([START, END, byDay]), 'durationMin'), { unit: '天' })
  // 手配压表达式 unit（显式配置优先）
  const manualWin = durationFormula(undefined, 'hour', '工时')
  assert.deepEqual(effectiveUnitOf(manualWin, fieldTableOf([START, END, manualWin]), 'durationMin'), { unit: '工时' })
  // 时长派生压手配：规范分钟贴手配「小时」是说谎（裸数同样压）
  const manualLose = durationDef({ [UNIT_PROP]: '小时' })
  assert.deepEqual(effectiveUnitOf(manualLose, fieldTableOf([START, END, manualLose]), 'durationMin'), { duration: true })
})

test('有效单位：汇总继承时长，裸数与进度画法同样盖自动量级', () => {
  const total = mkPropDef('总时长', 'number', {
    [ROLLUP_PROP]: { domain: { kind: 'children' }, measure: { kind: 'sum', prop: 'durationMin' } },
  }, 'totalDur')
  const forest = [START, END, durationDef(), total]
  assert.deepEqual(effectiveUnitOf(total, fieldTableOf(forest), 'totalDur'), { duration: true })
  const totalRing = mkPropDef('总时长', 'number', {
    _format: 'ring',
    [ROLLUP_PROP]: { domain: { kind: 'children' }, measure: { kind: 'sum', prop: 'durationMin' } },
  }, 'totalDur')
  assert.deepEqual(effectiveUnitOf(totalRing, fieldTableOf([START, END, durationDef(), totalRing]), 'totalDur'), { duration: true })
})

test('显示排序按公式键（query 源记录）：resolveRows 默认带派生读面，sortRecords 排得动', () => {
  const long = blockWith({ startAt: '2026-01-01T09:00', endAt: '2026-01-01T10:30' })
  const short = blockWith({ startAt: '2026-01-01T09:00', endAt: '2026-01-01T09:30' })
  const bare = blockWith({ startAt: '2026-01-01T09:00' })
  const kb = new MemoryKb(new BlockStore([START, END, durationDef(), long, short, bare]))
  const rows = resolveRows([{ blockId: long.id }, { blockId: short.id }, { blockId: bare.id }], kb)
  const sorted = sortRecords(rows, [{ by: 'durationMin', dir: 'asc' }])
  assert.deepEqual(sorted.map((r) => r.block.id), [short.id, long.id, bare.id], '有值按现算值排、无值（源头缺席）永远最后')
  // 分组同理：公式值分桶，不进「未设置」
  const { buckets } = bucketize(rows, 'durationMin', { choices: () => [] })
  const unset = buckets.find((b) => b.unset)
  assert.deepEqual(unset?.records.map((r) => r.block.id), [bare.id], '只有源头缺席的那行落未设置')
  assert.equal(buckets.filter((b) => !b.unset).length, 2, '90 与 30 分钟各成一桶')
  // 覆盖率同理：公式栏的「出现过」按现算值数，不恒 0
  const cov = fieldCoverageOfForest(kb.roots(), rows)
  assert.equal(cov?.counts.get('durationMin'), 2)
})
