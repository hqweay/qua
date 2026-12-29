/**
 * 闪卡的数据层契约：哪一行算卡、进度跟着谁走、两台设备怎么合、今天复习哪些。
 *
 * 多数用例来自别家闪卡真实踩过的坑：编辑一下答案进度就没了、同步后复习白做、
 * 刷一遍卡把所有笔记顶到「最近修改」、昨晚学的卡要等到今晚才到期。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cardsOf, cardArrowOf } from '../src/core/cards/card.ts'
import { isCardFlagList, reviewsOf, type Review } from '../src/core/cards/record.ts'
import { cardRowsOf, questionRunsOf, type CardRow } from '../src/core/cards/rows.ts'
import { countsOf, dueByHome, newLeft, queueOf, rowsIn, totalByHome, type CardScope } from '../src/core/cards/queue.ts'
import { dueFrom, gradeMemory, isDueToday, progressOf } from '../src/core/cards/schedule.ts'
import { graded, currentCard, reconcileSession, remaining, reveal, showMore, startSession, stepBack } from '../src/core/cards/session.ts'
import { addReview, dropReview, setCardFix, setCardFlag } from '../src/core/cards/write.ts'
import { dayStartMs } from '../src/core/identity/journal.ts'
import { mkNoteBlock } from '../src/core/kb/ensure-note.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { diffTouched } from '../src/core/kb/diff.ts'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import {
  cardRunOf,
  clearMarks,
  cloneRunsNewIds,
  clozeOf,
  isRun,
  mathRunOf,
  nextCardDir,
  normalizeRuns,
  plainText,
  setCloze,
  spliceRuns,
  splitRuns,
  textRuns,
  toggleMark,
  type Run,
} from '../src/core/model/runs.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { cloneSubtree, mergeIntoPrevPlan } from '../src/core/model/tree.ts'
import { RECORD_SET_PROPS, applyRecordElemCells, expandRecordSetProp } from '../src/core/sync/cells.ts'
import { systemPropViolation } from '../src/core/props/system-props.ts'

const R = 0.9
const DAY = 86_400_000
const NOON = dayStartMs('2026-03-10') + 12 * 3_600_000

const line = (front: string, back: string, dir: 'forward' | 'back' | 'both' = 'forward'): Block =>
  mkBlock([...textRuns(front), cardRunOf(dir), ...textRuns(back)])
const kbOf = (...roots: Block[]): MemoryKb => new MemoryKb(new BlockStore(roots))
const rowsOf = (kb: MemoryKb, roots: readonly Block[]): CardRow[] =>
  cardRowsOf(roots, R, (id) => kb.get(id) ?? undefined, (b) => plainText(b.content))
const clozed = (text: string, from: number, to: number, id = 'c1'): Run[] => setCloze(textRuns(text), from, to, id)
const clozeText = (runs: readonly Run[], id: string): string =>
  runs.filter((r) => clozeOf(r) === id).map((r) => (r.t === 'text' ? r.v : '*')).join('')

/* ---------------------------------------------------------------- 挖空跟着字走 */

test('挖空跟着字走：在前后和里面改字，答案还是那一段', () => {
  const base = clozed('首都是北京对吧', 3, 5)
  assert.equal(clozeText(spliceRuns(base, 0, 0, '中国'), 'c1'), '北京', '前面插字')
  assert.equal(clozeText(spliceRuns(base, 4, 4, '平'), 'c1'), '北平京', '里面插字')
  assert.equal(clozeText(spliceRuns(base, 3, 5, '上海'), 'c1'), '上海', '整段重打，卡片还在')
  assert.equal(clozeText(spliceRuns(base, 5, 5, '市'), 'c1'), '北京', '紧跟在后面写的字不算答案')
  assert.equal(clozeText(spliceRuns(base, 3, 5, ''), 'c1'), '', '答案删光，这张卡就没了')
  assert.equal(clozeText(spliceRuns(base, 1, 4, ''), 'c1'), '京', '跨边删，留下的那半仍是答案')
})

test('公式能当答案；加粗、清格式都不影响挖空', () => {
  const runs = setCloze([...textRuns('质能方程'), mathRunOf('E=mc^2')], 2, 5, 'c1')
  assert.equal(clozeText(runs, 'c1'), '方程*')
  assert.equal(clozeText(toggleMark(runs, { bold: true }, 0, 3), 'c1'), '方程*')
  assert.equal(clozeText(clearMarks(runs, 0, 5), 'c1'), '方程*')
  assert.deepEqual(normalizeRuns(normalizeRuns(runs)), normalizeRuns(runs))
  assert.ok(runs.every(isRun))
})

test('从挖空中间拆行：两半是两张卡，不共用一个 id', () => {
  const [left, right] = splitRuns(clozed('首都是北京对吧', 3, 5), 4)
  const id = clozeOf(right[0]!)
  assert.equal(clozeText(left, 'c1'), '北')
  assert.ok(id !== undefined && id !== 'c1')
  assert.equal(clozeText(right, id), '京')
})

test('复制出来的是新卡：箭头和挖空都换 id，同一处挖空的几段仍是一处', () => {
  const src = setCloze([...textRuns('甲乙'), mathRunOf('x')], 1, 3, 'c1')
  const copy = cloneRunsNewIds(src)
  const ids = new Set(copy.map(clozeOf).filter((x) => x !== undefined))
  assert.equal(ids.size, 1)
  assert.ok(!ids.has('c1'))
  const block = line('问', '答')
  assert.notEqual(cardArrowOf(cloneSubtree(block).block.content)!.id, cardArrowOf(block.content)!.id)
})

/* ---------------------------------------------------------------- 哪一行算卡 */

test('箭头三个方向：正向一张、反向一张、双向两张且 id 不同', () => {
  const kinds = (b: Block): string[] => cardsOf(b, [b]).map((c) => c.kind)
  assert.deepEqual(kinds(line('问', '答')), ['forward'])
  assert.deepEqual(kinds(line('问', '答', 'back')), ['back'])
  const both = cardsOf(line('问', '答', 'both'), [])
  assert.deepEqual(both.map((c) => c.kind), ['forward', 'back'])
  assert.notEqual(both[0]!.id, both[1]!.id)
  assert.equal(nextCardDir(nextCardDir(nextCardDir('forward'))), 'forward')
})

test('没有题目或没有答案都不算卡；箭头后只有标签也不算', () => {
  const tag: Run = { id: 't1', t: 'ref', to: 'x', flavor: 'tag' }
  assert.equal(cardsOf(line('', '答'), []).length, 0)
  assert.equal(cardsOf(line('问', ' '), []).length, 0)
  assert.equal(cardsOf(mkBlock([...textRuns('问'), cardRunOf(), tag]), []).length, 0)
})

test('答案在下级：普通行取子行；标题再加后面的平级行，到下一个标题为止', () => {
  const q = mkBlock([...textRuns('三要素'), cardRunOf()])
  q.children = [mkBlock('一'), mkBlock('二')]
  assert.deepEqual(cardsOf(q, [q])[0]!.answer.blocks.map((b) => plainText(b.content)), ['一', '二'])

  const h = mkBlock([...textRuns('光合作用'), cardRunOf()], { props: { _style: 'h' } })
  const next = mkBlock('呼吸作用', { props: { _style: 'h' } })
  const layer = [mkBlock('前面'), h, mkBlock('正文一'), mkBlock('正文二'), next, mkBlock('别的')]
  assert.deepEqual(cardsOf(h, layer)[0]!.answer.blocks.map((b) => plainText(b.content)), ['正文一', '正文二'])
})

test('挖空题只遮自己那一处', () => {
  const b = mkBlock(setCloze(clozed('甲乙丙丁', 0, 1, 'a'), 2, 3, 'b'))
  assert.deepEqual(cardsOf(b, []).map((c) => c.id), ['a', 'b'])
  assert.equal(plainText(questionRunsOf({ id: 'b', kind: 'cloze' }, b)), '甲乙［…］丁')
})

/* ---------------------------------------------------------------- 记录与排期 */

test('评一次加一条；撤销去掉那条，进度原样回来；笔记的修改时间不动', () => {
  const b = line('问', '答')
  b.modified = 123
  const kb = kbOf(b)
  const card = cardsOf(b, [b])[0]!.id
  kb.tx((tx) => addReview(tx, kb.get(b.id)!, card, 3, NOON, R))
  const first = progressOf(reviewsOf(kb.get(b.id)!), R)
  const { result } = kb.tx((tx) => addReview(tx, kb.get(b.id)!, card, 1, NOON + DAY, R))
  assert.equal(reviewsOf(kb.get(b.id)!).length, 2)
  kb.tx((tx) => dropReview(tx, b.id, result.id))
  assert.deepEqual(progressOf(reviewsOf(kb.get(b.id)!), R), first)
  assert.equal(kb.get(b.id)!.modified, 123)
  assert.equal(systemPropViolation('_reviews', reviewsOf(kb.get(b.id)!)), null)
})

test('改目标记住率不会改掉旧卡的到期日，只影响下一次评分', () => {
  const b = line('问', '答')
  const kb = kbOf(b)
  const card = cardsOf(b, [b])[0]!.id
  for (let i = 0; i < 4; i++) kb.tx((tx) => addReview(tx, kb.get(b.id)!, card, 3, NOON + i * 3 * DAY, R))
  const list = reviewsOf(kb.get(b.id)!)
  assert.equal(progressOf(list, 0.95).memory!.due, progressOf(list, 0.85).memory!.due)
})

test('两台设备离线各评一次：两条都留下，谁先同步结果都一样，「忘了」不会丢', () => {
  const b = line('问', '答')
  const kb = kbOf(b)
  const card = cardsOf(b, [b])[0]!.id
  for (let i = 0; i < 3; i++) kb.tx((tx) => addReview(tx, kb.get(b.id)!, card, 3, NOON + i * 5 * DAY, R))
  const base = reviewsOf(kb.get(b.id)!)
  const on = (grade: 1 | 3, at: number): Review[] => {
    const copy = kbOf(mkBlock(b.content, { props: { _reviews: base } }))
    const it = copy.store.blocks[0]!
    copy.tx((tx) => addReview(tx, it, card, grade, at, R))
    return reviewsOf(copy.store.blocks[0]!)
  }
  const a = on(1, NOON + 20 * DAY)
  const c = on(3, NOON + 20 * DAY + 60_000)
  const v = { hlc: { wall: 1, counter: 0, dev: 'x' }, seq: 1 }
  const merge = (mine: Review[], theirs: Review[]): Review[] =>
    applyRecordElemCells('_reviews', mine, expandRecordSetProp('b', '_reviews', base, theirs, v)) as Review[]
  const ac = merge(a, c)
  const ca = merge(c, a)
  assert.equal(ac.length, 5)
  assert.deepEqual(progressOf(ac, R).memory, progressOf(ca, R).memory)
  assert.equal(progressOf(ac, R).memory!.lapses, 1)
  assert.ok(RECORD_SET_PROPS._reviews && RECORD_SET_PROPS._cards)
})

test('昨晚学的隔天卡，今天一早就能复习；当天的学习步骤按时刻算', () => {
  const night = dayStartMs('2026-03-10') + 22 * 3_600_000
  let m = gradeMemory(undefined, undefined, 4, night, R)
  assert.ok(m.days >= 1)
  assert.equal(dueFrom(m), dayStartMs('2026-03-10') + m.days * DAY)
  m = gradeMemory(undefined, undefined, 1, night, R)
  assert.equal(m.days, 0)
  assert.equal(dueFrom(m), m.due)
  assert.ok(isDueToday(m, night))
})

test('从头学：进度清空，历史还在，今天重新算一张新卡', () => {
  const b = line('问', '答')
  const kb = kbOf(b)
  const card = cardsOf(b, [b])[0]!.id
  kb.tx((tx) => addReview(tx, kb.get(b.id)!, card, 4, NOON, R))
  kb.tx((tx) => addReview(tx, kb.get(b.id)!, card, 0, NOON + DAY, R))
  const row = rowsOf(kb, kb.store.blocks)[0]!
  assert.equal(row.memory, undefined)
  assert.equal(row.first, undefined)
  assert.equal(reviewsOf(kb.get(b.id)!).length, 2)
})

/* ---------------------------------------------------------------- 记录跟着卡走 */

test('并行：卡搬到上一行，复习记录和标记跟着搬', () => {
  const up = mkBlock('上一行')
  const card = line('问', '答')
  const kb = kbOf(mkBlock(''))
  kb.tx((tx) => {
    tx.insert(up, null, 0)
    tx.insert(card, null, 1)
  })
  const id = cardsOf(card, [])[0]!.id
  kb.tx((tx) => {
    addReview(tx, kb.get(card.id)!, id, 3, NOON, R)
    setCardFlag(tx, card.id, id, 'marked', true)
  })
  const plan = mergeIntoPrevPlan({ roots: kb.store.blocks, folded: {} } as never, card.id)!
  kb.tx((tx) => {
    tx.patch(plan.kept, (b) => {
      b.content = plan.content
    })
    tx.remove(plan.removed)
  })
  assert.equal(reviewsOf(kb.get(plan.kept)!).length, 1)
  const row = rowsOf(kb, kb.store.blocks).find((r) => r.id === id)!
  assert.ok(row.memory && row.marked)
})

test('待改：可以带一句话也可以空着；改好了不留痕迹，别的标记还在', () => {
  const b = line('问', '答')
  const kb = kbOf(b)
  const id = cardsOf(b, [])[0]!.id
  const fix = (): string | undefined => rowsOf(kb, kb.store.blocks)[0]!.fix
  kb.tx((tx) => setCardFix(tx, b.id, id, ''))
  assert.equal(fix(), '')
  kb.tx((tx) => setCardFix(tx, b.id, id, '说法不准'))
  assert.equal(fix(), '说法不准')
  assert.equal(isCardFlagList(kb.get(b.id)!.props!._cards), true)
  kb.tx((tx) => setCardFlag(tx, b.id, id, 'marked', true))
  kb.tx((tx) => setCardFix(tx, b.id, id, null))
  assert.deepEqual([fix(), rowsOf(kb, kb.store.blocks)[0]!.marked], [undefined, true])
  kb.tx((tx) => setCardFlag(tx, b.id, id, 'marked', false))
  assert.equal(kb.get(b.id)!.props?._cards, undefined)
})

test('备注跟着它评的那一块走：一块上的几张卡都看得到，删掉就没了', () => {
  const b = line('问', '答', 'both')
  const [late, early] = [2, 1].map((at) => Object.assign(mkNoteBlock([{ block: b.id, anno: `a${at}` }, { block: b.id, anno: `c${at}` }]), { created: at }))
  const kb = kbOf(b, late!, early!, mkNoteBlock([{ block: 'elsewhere', anno: 'x' }]))
  assert.deepEqual(rowsOf(kb, kb.store.blocks).map((r) => r.notes), [[early!.id, late!.id], [early!.id, late!.id]])
  kb.tx((tx) => tx.remove(early!.id))
  assert.deepEqual(rowsOf(kb, kb.store.blocks)[0]!.notes, [late!.id])
})

test('复制整块：副本从零学起；移到别处：进度还在', () => {
  const b = line('问', '答')
  const kb = kbOf(b, mkBlock('别处'))
  const id = cardsOf(b, [])[0]!.id
  kb.tx((tx) => addReview(tx, kb.get(b.id)!, id, 3, NOON, R))
  assert.equal(cloneSubtree(kb.get(b.id)!).block.props, undefined)
  kb.tx((tx) => tx.move(b.id, kb.store.blocks[1]!.id, 0))
  assert.ok(rowsOf(kb, kb.store.blocks)[0]!.memory)
})

test('进回收站卡就停，恢复后进度回来', () => {
  const b = line('问', '答')
  const kb = kbOf(b, mkBlock('别处'))
  const id = cardsOf(b, [])[0]!.id
  kb.tx((tx) => addReview(tx, kb.get(b.id)!, id, 3, NOON, R))
  kb.tx((tx) => tx.remove(b.id))
  assert.equal(rowsOf(kb, kb.store.blocks).length, 0)
  kb.tx((tx) => tx.restore(b.id))
  assert.ok(rowsOf(kb, kb.store.blocks)[0]!.memory)
})

test('没有复习数据的事务不多写一个字', () => {
  const b = line('问', '答')
  const kb = kbOf(b)
  const { ops } = kb.tx((tx) => tx.patch(b.id, (x) => {
    x.modified = 5
  }))
  assert.equal(ops.length, 1)
  assert.deepEqual(diffTouched([]), [])
})

/* ---------------------------------------------------------------- 复习哪些、什么顺序 */

const row = (id: string, over: Partial<CardRow> = {}): CardRow => ({
  id, block: id, kind: 'forward', front: id, back: '', home: 'd1', homeTitle: '', tags: [], inlineTags: [], created: 0, seq: 0, ...over,
})
const learned = (due: number): Partial<CardRow> => ({
  memory: { due, stability: 5, difficulty: 5, phase: 'review', step: 0, days: 5, reps: 3, lapses: 0 }, at: due - 5 * DAY, first: 0,
})
const env = { docsUnder: (id: string): string[] => (id === 'd1' ? ['d1', 'd2'] : [id]) }
const ids = (rows: readonly CardRow[]): string[] => rows.map((r) => r.id)
const queue = (rows: CardRow[], scopes: CardScope[], mode: 'due' | 'order' = 'due', left = 20): string[] =>
  ids(queueOf(rows, { mode, now: NOON, left, env, scopes }))

test('范围叠加：文件夹含下级、标签含行内、日记按天，同一张卡只出现一次', () => {
  const rows = [
    row('a', { home: 'd1', tags: ['t'] }),
    row('b', { home: 'd2' }),
    row('c', { home: 'j', day: '2026-03-01' }),
    row('d', { home: 'x', inlineTags: ['t'] }),
    row('e', { home: 'x' }),
  ]
  const pick: CardScope[] = [{ k: 'doc', id: 'd1' }, { k: 'tag', id: 't' }, { k: 'days', from: '2026-03-01', to: '2026-03-31' }]
  assert.deepEqual(ids(rowsIn(rows, pick, env)), ['a', 'b', 'c', 'd'])
  assert.deepEqual(rowsIn(rows, [], env), [])
})

test('默认顺序：到期的先来，再补新卡；停用的不出；新卡不超过今天的额度', () => {
  const rows = [
    row('new1', { seq: 1 }), row('new2', { seq: 2 }), row('late', { ...learned(NOON - 3 * DAY) }),
    row('today', { ...learned(NOON + 3_600_000) }), row('future', { ...learned(NOON + 3 * DAY) }), row('off', { paused: true }),
  ]
  assert.deepEqual(queue(rows, [{ k: 'all' }], 'due', 1), ['late', 'today', 'new1'])
  assert.deepEqual(countsOf(rows, 1, NOON), { due: 2, fresh: 1 })
  assert.equal(newLeft([row('x', { first: NOON - 60_000 }), row('y', { first: NOON - DAY })], 20, NOON), 19)
})

test('今天新卡额度只统计本地今天，明日零点已经属于明天', () => {
  const today = dayStartMs('2026-03-10')
  const tomorrow = dayStartMs('2026-03-11')
  const rows = [
    row('yesterday', { first: today - 1 }),
    row('today-start', { first: today }),
    row('today-end', { first: tomorrow - 1 }),
    row('tomorrow-start', { first: tomorrow }),
    row('future', { first: tomorrow + DAY }),
  ]
  assert.equal(newLeft(rows, 20, NOON), 18)
})

test('同一行的几张卡错开出，但今天照样全都出', () => {
  const rows = [row('a1', { block: 'a', seq: 0 }), row('a2', { block: 'a', seq: 1 }), row('b1', { block: 'b', seq: 2 })]
  assert.deepEqual(queue(rows, [{ k: 'all' }]), ['a1', 'b1', 'a2'])
})

test('每处的数字：下级算进上级，日记和页面各算各的，新卡按额度截', () => {
  const rows = [row('a', { home: 'f' }), row('b', { home: 'd' }), row('c', { home: 'd', ...learned(NOON) }), row('j', { home: 'day1', day: '2026-03-01' }), row('z', { home: 'd', paused: true }), row('n', { home: 'd', ...learned(NOON + 5 * DAY) })]
  const docs = [{ id: 'f', title: '', kids: [{ id: 'd', title: '', kids: [] }] }, { id: 'none', title: '', kids: [] }]
  assert.deepEqual([...dueByHome(rows, docs, 1, NOON)].sort(), [['d', 2], ['day1', 1], ['f', 2]])
})

test('卡片盒总数含暂停和未来未到期卡，克隆文档按唯一文档计数', () => {
  const rows = [row('a', { home: 'f' }), row('b', { home: 'd', paused: true }), row('c', { home: 'd', ...learned(NOON + 5 * DAY) }), row('j', { home: 'day1' })]
  const leaf = { id: 'd', title: '', kids: [] }
  const docs = [{ id: 'f', title: '', kids: [leaf, { id: 'nested', title: '', kids: [leaf] }] }, { id: 'none', title: '', kids: [] }]
  assert.deepEqual([...totalByHome(rows, docs)].sort(), [['d', 2], ['day1', 1], ['f', 3], ['nested', 2]])
  assert.deepEqual([...totalByHome([], docs)], [])
})

test('顺序复习：文档按目录和文章顺序、日记按日期，没到期的也出', () => {
  const rows = [
    row('j2', { home: 'j2', day: '2026-03-02', seq: 0 }), row('late', { home: 'd2', seq: 1 }),
    row('p2', { home: 'd1', seq: 3 }), row('p1', { home: 'd1', seq: 2, ...learned(NOON + 9 * DAY) }), row('j1', { home: 'j1', day: '2026-03-01', seq: 9 }),
  ]
  assert.deepEqual(queue(rows, [{ k: 'doc', id: 'd1' }, { k: 'days', from: '2026-03-01', to: '2026-03-02' }], 'order'), ['p1', 'p2', 'late', 'j1', 'j2'])
})

/* ---------------------------------------------------------------- 一轮复习 */

test('没看答案不能评分；评完走下一张；撤销退回看答案那一刻', () => {
  const s0 = startSession('due', ['a', 'b'], NOON)
  assert.equal(currentCard(s0), 'a')
  assert.equal(graded(s0, { card: 'a', review: 'r1' }, null, NOON), s0)
  const s1 = reveal(s0, false)
  const s2 = graded(s1, { card: 'a', review: 'r1' }, null, NOON)
  assert.equal(currentCard(s2), 'b')
  const back = stepBack(s2)!
  assert.deepEqual(back.session, s1)
  assert.equal(back.graded!.review, 'r1')
  assert.equal(stepBack(s0), null)
})

test('分钟级卡到点才重出，没到时结束这轮；重开仍尊重原定时间', () => {
  let s = graded(reveal(startSession('due', ['a', 'b'], NOON), false), { card: 'a', review: 'r' }, NOON + 60_000, NOON)
  assert.equal(currentCard(s), 'b')
  assert.equal(remaining(s), 2)
  s = graded(reveal(s, false), { card: 'b', review: 'r2' }, null, NOON + 5_000)
  assert.equal(s.face.t, 'done')
  assert.equal(currentCard(stepBack(s)!.session), 'b')
  const r = row('a', learned(NOON + 60_000))
  r.memory!.days = 0
  const opts = { scopes: [{ k: 'all' } as const], mode: 'due' as const, left: 20, env }
  assert.deepEqual(queueOf([r], { ...opts, now: NOON + 59_999 }), [])
  assert.equal(countsOf([r], 20, NOON).due, 0)
  assert.deepEqual(ids(queueOf([r], { ...opts, now: NOON + 60_000 })), ['a'])
  assert.equal(countsOf([r], 20, NOON + 60_000).due, 1)
})

test('答案逐条显示：露完最后一条就是全部露出', () => {
  let s = reveal(startSession('due', ['a'], NOON), true)
  s = showMore(s, 3)
  assert.deepEqual(s.face, { t: 'answer', card: 'a', shown: 2 })
  assert.deepEqual(showMore(s, 3).face, { t: 'answer', card: 'a', shown: null })
})

test('清理失效卡时不计作已复习，并优先接上已到时的等待卡', () => {
  const historical = startSession('due', ['old'], NOON)
  const before = {
    ...startSession('due', ['gone', 'queued'], NOON),
    waiting: [
      { card: 'ready', due: NOON },
      { card: 'later', due: NOON + 1 },
    ],
    passed: 7,
    back: { session: historical },
  }
  const next = reconcileSession(before, (id) => id !== 'gone' && id !== 'later', NOON)
  assert.deepEqual(next.face, { t: 'question', card: 'ready' })
  assert.deepEqual(next.queue, ['queued'])
  assert.deepEqual(next.waiting, [])
  assert.equal(next.passed, 7)
  assert.equal(next.back, before.back)
  assert.deepEqual(before.face, { t: 'question', card: 'gone' })
  assert.deepEqual(before.waiting, [{ card: 'ready', due: NOON }, { card: 'later', due: NOON + 1 }])
  assert.deepEqual(before.back.session, historical)
})

test('有效当前卡不动；清理后状态等同则复用原对象', () => {
  const active = startSession('due', ['current', 'gone'], NOON)
  assert.equal(reconcileSession(active, (id) => id === 'current' || id === 'gone', NOON), active)
  const filtered = reconcileSession(active, (id) => id === 'current', NOON)
  assert.notEqual(filtered, active)
  assert.deepEqual(filtered.face, active.face)
  assert.deepEqual(filtered.queue, [])
  assert.equal(filtered.passed, active.passed)
})

test('done 清理无效项但不因等待卡到时而重开', () => {
  const done = { ...startSession('due', [], NOON), queue: ['gone'], waiting: [{ card: 'ready', due: NOON }] }
  const next = reconcileSession(done, (id) => id === 'ready', NOON)
  assert.deepEqual(next.face, { t: 'done' })
  assert.deepEqual(next.queue, [])
  assert.deepEqual(next.waiting, [{ card: 'ready', due: NOON }])
  assert.equal(next.passed, done.passed)
})
