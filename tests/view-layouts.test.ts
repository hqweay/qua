/**
 * **四种布局里能脱离 DOM 验的那一半**：日历的月网格、日期取值、以及「一格的纯文本」。
 *
 * 其余（拖卡、SVG 连线、窄宽降级）只能靠真浏览器验 —— 它们错起来是「看着不对」，
 * 而这里的错法是**静默的**：网格少一格、日期解析不到、`select` 的值显示成一串 hex。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CREATED_COLUMN,
  MODIFIED_COLUMN,
  dayKeyOf,
  dayStartMs,
  fieldTextOf,
  mkBlock,
  sortRecords,

  spanOf,
  spanTouchesDay,
  timeValueOf,
  TAGS_COLUMN,
  TITLE_COLUMN,
  type Block,
  type ViewRecord,
} from '../src/core/index.ts'
import { barLabelMode, dateOf, dayInMonth, durationLabel, monthCellTimeLabel, monthCells, packAllDayLanes, shiftAnchor, shiftMonth, spanDayRange, spanTimeLabel, weekDays, yearDays } from '../src/ui/views/view-calendar.ts'

const rec = (b: Block, values: Record<string, unknown> = {}): ViewRecord => ({
  block: b,
  path: [],
  title: '标题',
  tags: [],
  values,
})

test('monthCells：六格恒定的 42 天，覆盖整月且含前后补白', () => {
  const cells = monthCells('2026-10')
  assert.equal(cells.length, 6, '月网格固定 6 行（长短月都对齐，翻月时高度不跳）')
  assert.ok(cells.every((w) => w.length === 7), '每行 7 天')
  const flat = cells.flat()
  assert.equal(flat.length, 42)
  assert.ok(flat.includes('2026-10-01'), '这个月的一号在网格里')
  assert.ok(flat.includes('2026-10-31'), '这个月的最后一天也在')
  // 周一开头：第一格的星期一是 9-28（2026-10-01 是周四）
  assert.equal(flat[0], '2026-09-28')
  assert.equal(new Date(`${flat[0]}T00:00:00`).getDay(), 1, '第一格是周一')
})

test('monthCells：跨年也对（12 月 → 次年 1 月的补白）', () => {
  const flat = monthCells('2026-12').flat()
  assert.ok(flat.includes('2026-12-01'))
  assert.ok(flat.some((d) => d.startsWith('2027-01')), '12 月的网格尾部会伸进次年 1 月')
})

test('低年份月/年网格与月跳转保留字面公历年份', () => {
  assert.equal(monthCells('0001-02', 1)[0]![0], '0001-01-29')
  assert.ok(monthCells('0099-12', 1).flat().includes('0100-01-01'))
  assert.equal(yearDays('0001')[0], '0001-01-01')
  assert.equal(yearDays('0000').length, 366, '公元 0 年按 400 年规则是闰年')
  assert.equal(shiftMonth('0099-12', 1), '0100-01')
  assert.equal(shiftAnchor('0099-12-31', 'year', 1), '0100-01-01')
  assert.equal(dayInMonth('0000-02', '0000-02-29'), '0000-02-29')
  assert.equal(dayInMonth('0100-02', '0100-02-29'), '0100-02-28')
})

test('dateOf：按值形状读时刻，本地日投影；坏值落「没有日期的」一列', () => {
  const b = mkBlock('x')
  const ms = Date.parse('2026-10-05T12:00:00Z')
  assert.equal(dateOf(rec(b, { d: '2026-10-05' }), 'd'), '2026-10-05')
  assert.equal(dateOf(rec(b, { d: '2026-10-05T12:00:00Z' }), 'd'), dayKeyOf(ms))
  assert.equal(dateOf(rec(b, { d: '不是日期' }), 'd'), '')
  assert.equal(dateOf(rec(b, {}), 'd'), '')
  assert.equal(dateOf(rec(b, { d: 20261005 }), 'd'), '')
})

test('dateOf：`_date` 沿祖先链读所属那一天，与显示排序同一口径', () => {
  const day = { ...mkBlock(''), props: { _date: '2026-10-26' } }
  const child = mkBlock('x')
  assert.equal(dateOf(rec(day), '_date'), '2026-10-26')
  assert.equal(dateOf({ ...rec(child), path: [day] }, '_date'), '2026-10-26')
})

test('timeValueOf：日粒度与时刻分开，带时区的串按绝对毫秒', () => {
  assert.deepEqual(timeValueOf('2026-10-05'), { at: dayStartMs('2026-10-05'), dayOnly: true })
  assert.equal(timeValueOf('2026-10-05T14:30')?.at, new Date(2026, 9, 5, 14, 30).getTime())
  assert.equal(timeValueOf('2026-10-05T14:30')?.dayOnly, false)
  assert.equal(timeValueOf('2026-10-05T12:00:00Z')?.at, Date.parse('2026-10-05T12:00:00Z'))
  assert.equal(timeValueOf('不是日期'), null)
  assert.equal(timeValueOf(20261005), null)
})

test('timeValueOf：低年份本地时刻不被 Date 构造器映射到 1900 年代', () => {
  for (const value of [
    '0000-02-29T12:34',
    '0001-02-28T12:34',
    '0099-12-31T23:59',
    '0100-02-28T12:34',
    '2000-02-29T12:34',
    '2026-10-05T14:30',
  ]) {
    const parsed = timeValueOf(value)
    assert.ok(parsed, `${value} 应解析`)
    const at = new Date(parsed.at)
    const [date, time] = value.split('T')
    assert.equal(`${String(at.getFullYear()).padStart(4, '0')}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`, date)
    assert.equal(`${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`, time)
  }
})

test('timeOfKey：创建/修改走引擎毫秒，不往属性袋里找', () => {
  const at = Date.parse('2026-10-01T10:00:00+08:00')
  const b = { ...mkBlock('x'), created: at, modified: at + 1000 }
  const r = rec(b)
  assert.equal(dateOf(r, CREATED_COLUMN), dayKeyOf(at))
  assert.equal(dateOf(r, MODIFIED_COLUMN), dayKeyOf(at + 1000))
})

test('spanOf：没有终点是点；反向终点退化为点且可见；跨午夜的段盖住两侧', () => {
  const b = mkBlock('x')
  const start = '2026-10-05T23:00'
  const end = '2026-10-06T01:00'
  const r = rec(b, { start, end })
  assert.equal(spanOf(r, { dateBy: 'start' })?.end, undefined, '没选结束列就不补时长')
  assert.equal(spanOf(r, { dateBy: 'start', endBy: 'start' })?.invalidEnd, true)
  const span = spanOf(r, { dateBy: 'start', endBy: 'end' })
  assert.deepEqual(spanDayRange(span!), { from: '2026-10-05', to: '2026-10-06' })
  assert.equal(spanTouchesDay(span!, '2026-10-05'), true)
  assert.equal(spanTouchesDay(span!, '2026-10-06'), true)
  assert.equal(spanTouchesDay(span!, '2026-10-07'), false)
})

test('spanOf：时间点列只在起始列为空时补位——有起止时不叠画，两边都缺席才落无日期', () => {
  const b = mkBlock('x')
  const cfg = { dateBy: 'start', endBy: 'end', pointBy: 'at' }
  // 起始缺席、只有时间点时刻 → 点
  const only = spanOf(rec(b, { at: '2026-10-05T09:30' }), cfg)
  assert.equal(only?.start.at, new Date(2026, 9, 5, 9, 30).getTime(), '兜底时刻成为点')
  assert.equal(only?.end, undefined, '兜底只画点，不补结束')
  // 起止都在时时间点不掺和：仍是一条段，不多出第二个点
  const both = spanOf(rec(b, { start: '2026-10-05T08:00', end: '2026-10-05T10:00', at: '2026-10-05T09:30' }), cfg)
  assert.equal(both?.end?.at, new Date(2026, 9, 5, 10, 0).getTime(), '主声明在场时兜底列被忽略')
  // 只有日期的时间点仍是只有日期的点（走全天行，不假装时刻）
  const dayOnly = spanOf(rec(b, { at: '2026-10-05' }), cfg)
  assert.equal(dayOnly?.start.dayOnly, true, '兜底值只有日期就还是全天点')
  // 三列皆缺席 → 无日期（与没配兜底列时同口径）
  assert.equal(spanOf(rec(b, {}), cfg), null)
  assert.equal(spanOf(rec(b, { at: '2026-10-05T09:30' }), { dateBy: 'start' }), null, '没选时间点列就不兜底')
})

test('spanTimeLabel：同日段报起止＋时长，点只报时刻，只有日期的点不报（日期就是格子）', () => {
  const b = mkBlock('x')
  const seg = (values: Record<string, unknown>) => spanOf(rec(b, values), { dateBy: 'start', endBy: 'end' })!
  // 参考图的形状：04:49–08:49 (4h 00m)
  assert.equal(spanTimeLabel(seg({ start: '2026-10-05T04:49', end: '2026-10-05T08:49' })), '04:49–08:49 (4h 00m)')
  assert.equal(spanTimeLabel(seg({ start: '2026-10-05T09:00', end: '2026-10-05T09:45' })), '09:00–09:45 (45m)', '不足一小时不补 0h')
  assert.equal(spanTimeLabel(spanOf(rec(b, { start: '2026-10-05T04:49' }), { dateBy: 'start' })!), '04:49', '没有结束列的点只报开始时刻')
  assert.equal(spanTimeLabel(spanOf(rec(b, { d: '2026-10-05' }), { dateBy: 'd' })!), '', '只有日期的点没有可报的，别假装零点')
})

test('spanTimeLabel：结束恰在午夜折回同一天；真跨日把日期带上；只有日期的段按含端点天数报', () => {
  const b = mkBlock('x')
  const seg = spanOf(rec(b, { start: '2026-10-05T23:00', end: '2026-10-06T00:00' }), { dateBy: 'start', endBy: 'end' })!
  assert.equal(spanTimeLabel(seg), '23:00–00:00 (1h 00m)', '半开区间贴边：结束是当天午夜，不报成跨日')
  const cross = spanOf(rec(b, { start: '2026-10-05T23:00', end: '2026-10-07T01:00' }), { dateBy: 'start', endBy: 'end' })!
  assert.equal(spanTimeLabel(cross), '10-05 23:00 – 10-07 01:00 (1d 2h)')
  const days = spanOf(rec(b, { start: '2026-10-05', end: '2026-10-08' }), { dateBy: 'start', endBy: 'end' })!
  assert.equal(spanTimeLabel(days), '10-05–10-07 (3d)', '日期段的结束是半开的：10-08 不含，天数按实际覆盖的 3 天算')
  const oneDay = spanOf(rec(b, { start: '2026-10-05', end: '2026-10-06' }), { dateBy: 'start', endBy: 'end' })!
  assert.equal(spanTimeLabel(oneDay), '', '只盖一天的日期段不报——列头已经说了是哪天')
})

test('月格标签只报时长、起止留给提示层：格与提示各取一份，互不串改', () => {
  const b = mkBlock('x')
  const cfg = { dateBy: 'start', endBy: 'end' }
  const seg = (start: string, end: string) => spanOf(rec(b, { start, end }), cfg)!
  const sameDay = seg('2026-10-05T04:49', '2026-10-05T08:49')
  assert.equal(monthCellTimeLabel(sameDay), '4h 00m', '同日段只报时长，不报读不全的起止')
  assert.equal(spanTimeLabel(sameDay), '04:49–08:49 (4h 00m)', '提示层仍报完整起止，格标签没改到共用函数')
  const crossDay = seg('2026-10-05T23:00', '2026-10-07T01:00')
  assert.equal(monthCellTimeLabel(crossDay), '1d 2h', '带时钟的跨日段也报时长，日期由格子位置承载')
  assert.equal(spanTimeLabel(crossDay), '10-05 23:00 – 10-07 01:00 (1d 2h)')
  const days = spanOf(rec(b, { start: '2026-10-05', end: '2026-10-08' }), cfg)!
  assert.equal(monthCellTimeLabel(days), '3d', '纯日期的多日段报覆盖天数')
  assert.equal(spanTimeLabel(days), '10-05–10-07 (3d)')
  assert.equal(monthCellTimeLabel(spanOf(rec(b, { start: '2026-10-05', end: '2026-10-06' }), cfg)!), '', '只盖一天的日期段不占行')
  const point = spanOf(rec(b, { start: '2026-10-05T04:49' }), { dateBy: 'start' })!
  assert.equal(monthCellTimeLabel(point), '04:49', '点没有时长可报，保留时刻')
  assert.equal(monthCellTimeLabel(spanOf(rec(b, { d: '2026-10-05' }), { dateBy: 'd' })!), '', '只有日期的点没有可报的')
  const badEnd = spanOf(rec(b, { start: '2026-10-05T04:49', end: '2026-10-05T04:00' }), cfg)!
  assert.equal(monthCellTimeLabel(badEnd), '04:49', '反向终点退化为点，按点报且不露无效时长')
})

test('durationLabel：最多两个单位，钟头档补齐分钟', () => {
  const min = 60_000
  assert.equal(durationLabel(0), '0m')
  assert.equal(durationLabel(45 * min), '45m')
  assert.equal(durationLabel(60 * min), '1h 00m')
  assert.equal(durationLabel(4 * 60 * min), '4h 00m')
  assert.equal(durationLabel(26 * 60 * min), '1d 2h')
  assert.equal(durationLabel(48 * 60 * min), '2d')
})

test('packAllDayLanes：重叠的全天段分行，首尾相接共用一行', () => {
  const same = packAllDayLanes([{ first: 2, last: 4 }, { first: 2, last: 3 }])
  assert.deepEqual(same.map((x) => x.lane).sort(), [0, 1], '同起点的两条必须各有自己的行')
  assert.ok(same.every((x) => x.lanes === 2))
  const touch = packAllDayLanes([{ first: 2, last: 3 }, { first: 4, last: 5 }])
  assert.deepEqual(touch, [{ lane: 0, lanes: 1 }, { lane: 0, lanes: 1 }], '第 3 天结束、第 4 天开始不重叠')
  const contained = packAllDayLanes([{ first: 0, last: 6 }, { first: 2, last: 3 }, { first: 1, last: 2 }])
  assert.ok(contained.every((x) => x.lanes === 3), '包含也算交叠（三条各一行）')
  assert.deepEqual(packAllDayLanes([]), [])
})

test('barLabelMode：条面按可见时长分档——两行要两小时，一行要一小时', () => {
  assert.equal(barLabelMode(30), 'none')
  assert.equal(barLabelMode(59), 'none')
  assert.equal(barLabelMode(60), 'time')
  assert.equal(barLabelMode(119), 'time')
  assert.equal(barLabelMode(120), 'full')
})

test('年/周网格与锚点平移：周一为周首，切尺度不换锚日', () => {
  assert.equal(weekDays('2026-10-07')[0], '2026-10-05')
  assert.equal(weekDays('2026-10-07').length, 7)
  assert.equal(yearDays('2026').length, 365)
  assert.equal(yearDays('2028').length, 366)
  assert.equal(shiftAnchor('2026-10-07', 'week', 1), '2026-10-14')
  assert.equal(shiftAnchor('2026-10-07', 'month', 1), '2026-11-01')
  assert.equal(shiftAnchor('2026-10-07', 'year', 1), '2027-01-01')
})

test('fieldTextOf：标题／标签／子块数／值各按各的口径，值不是字符串也能显示', () => {
  const b = { ...mkBlock('这是一条'), children: [mkBlock('a'), mkBlock('b')] }
  const tag = { ...mkBlock('任务'), props: {} }
  const r: ViewRecord = { block: b, path: [], title: '这是一条', tags: [tag], values: { n: 3, arr: ['甲', '乙'], obj: { k: 1 } } }
  assert.equal(fieldTextOf(r, TITLE_COLUMN), '这是一条')
  assert.equal(fieldTextOf(r, TAGS_COLUMN), '任务')
  assert.equal(fieldTextOf(r, 'children'), '2')
  assert.equal(fieldTextOf(r, 'n'), '3')
  assert.equal(fieldTextOf(r, 'arr'), '甲 乙')
  assert.equal(fieldTextOf(r, 'obj'), '{"k":1}', '对象退化成 JSON 也不许空白')
  assert.equal(fieldTextOf(r, '没有这一槽'), '')
})

test('fieldTextOf：`resolve` 给「值是块 id」的列一次解析机会；解析不到就原样显示', () => {
  const r = rec(mkBlock('x'), { sel: 'choice-1' })
  assert.equal(fieldTextOf(r, 'sel', (v) => (v === 'choice-1' ? '进行中' : null)), '进行中')
  // 解析不到（选项被删）⇒ 原样显示：数据不静默消失
  assert.equal(fieldTextOf(r, 'sel', () => null), 'choice-1')
})

test('看板分组的次序：按值分组时保持「第一次出现」的顺序（稳定）', () => {
  // 分组本身在渲染器里；这里钉的是它的输入契约：`sortRecords` 不改变来源顺序
  const rows = [rec(mkBlock('a'), { g: 'x' }), rec(mkBlock('b'), { g: 'y' }), rec(mkBlock('c'), { g: 'x' })]
  assert.deepEqual(
    sortRecords(rows, undefined).map((r) => r.block.id),
    rows.map((r) => r.block.id),
  )
})
