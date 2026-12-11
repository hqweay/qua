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
  fieldTableOf,
  mkBlock,
  mkPropDef,
  readField,
  runQuery,
  FORMULA_PROP,
  type Block,
  type QuerySpec,
} from '../src/core/index.ts'
import { durationTextOf } from '../src/ui/block-ui/progress-value.ts'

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

test('坏形状公式 ⇒ 有栏无值（读侧降级，不抛、不整库打不开）', () => {
  const bad = mkPropDef('坏格', 'number', { [FORMULA_PROP]: { op: '**', left: 1 } }, 'badFormula')
  const b = blockWith({})
  const read = readField(b, 'badFormula', fieldTableOf([bad, b]))
  assert.equal(read.declared, true)
  assert.equal(read.value, undefined)
})
