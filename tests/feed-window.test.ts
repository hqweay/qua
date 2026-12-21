/**
 * 日记流窗口按视口高度装：重的一天只装一天，短的天装到盖住视口为止；滚动追加跳过已装的天。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { feedDayIds, journalId, mkBlock, mkJournalBlock, type Block, type JournalFeedEntry } from '../src/core/index.ts'
import { feedAheadGap, feedEstimateHeight, feedEstimateHeightWithShells, feedTargetHeight, loadFeedWindow, pickFeedWindow, type FeedGeometry, type FeedWindowResult, type FeedWindowSource } from '../src/app/feed-window.ts'

const day = (date: string, children: number): Block => {
  const root = mkJournalBlock(date)
  for (let i = 0; i < children; i++) {
    const child = mkBlock('一行内容')
    child.id = `${date}-${i}`
    root.children.push(child)
  }
  return root
}

const dateOf = (b: Block): string => String(b.props?._date ?? '')

const geom: FeedGeometry = { height: 600, width: 700 }

function loadOne(src: FeedWindowSource, opts: Parameters<typeof loadFeedWindow>[1]): Promise<FeedWindowResult> {
  const { promise, resolve } = Promise.withResolvers<FeedWindowResult>()
  loadFeedWindow(src, opts, resolve)
  return promise
}

const entriesOf = (dates: readonly string[], pending: readonly string[] = []): JournalFeedEntry[] =>
  [...dates.map((date) => ({ date, pending: false })), ...pending.map((date) => ({ date, pending: true }))].sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : 0,
  )

test('按视口挑窗口：重的一天只装一天，短的天装到盖住视口', () => {
  const heavy = [day('2026-12-16', 40), day('2026-12-15', 40)]
  const heavyPick = pickFeedWindow(heavy, geom)
  assert.deepEqual(heavyPick.blocks.map(dateOf), ['2026-12-16'], '一天已经超过首屏目标时不该预拉更早的天')
  assert.equal(heavyPick.visible.length, 1)

  const dates = Array.from({ length: 20 }, (_, i) => `2026-12-${String(16 - i).padStart(2, '0')}`)
  const short = dates.map((d) => day(d, 1))
  const pick = pickFeedWindow(short, geom)
  assert.ok(pick.blocks.length > 1, '短的天要装多天才能盖住视口')
  assert.ok(pick.blocks.length < short.length, '不该把全部历史都装进来')
  assert.ok(feedEstimateHeight(pick.blocks, geom) >= feedTargetHeight(geom.height), '装到盖住视口目标')
  assert.ok(
    feedEstimateHeight(pick.blocks.slice(0, -1), geom) < feedTargetHeight(geom.height),
    '最后一天是刚好跨过目标才加的：少一天就不够',
  )
  assert.ok(pick.visible.length >= 1 && pick.visible.length <= pick.blocks.length)
})

test('异步逐天装：首次铺满，下一次带 skip 追加更早的天且不重复', async () => {
  const dates = Array.from({ length: 12 }, (_, i) => `2026-12-${String(16 - i).padStart(2, '0')}`)
  const blocks = new Map(dates.map((d) => [mkJournalBlock(d).id, day(d, 1)]))
  const src: FeedWindowSource = {
    entries: () => entriesOf(dates),
    load: (ids: readonly string[], then: () => void) => {
      assert.equal(ids.length, 1, '视口模式每次只装一天')
      then()
    },
    get: (id: string) => blocks.get(id),
    geometry: () => geom,
  }
  const first = await loadOne(src, { anchor: '2026-12-16' })
  assert.ok(first.blocks.length > 1 && first.blocks.length < dates.length, '首窗够用即停，不装固定上限')
  const skip = new Set(first.blocks.map((b) => b.id))
  const next = await loadOne(src, { anchor: '2026-12-16', skip, minHeight: 200 })
  assert.ok(next.blocks.length > 0, '追加要取到更早的天')
  assert.ok(next.blocks.every((b) => !skip.has(b.id)), '追加不重复已装的天')
  assert.ok(dateOf(next.blocks[0]!) < dateOf(first.blocks[first.blocks.length - 1]!), '追加的是连续更早的天')
})

test('下滚预读：视口下方常驻一屏缓冲，缺口按还差多少算', () => {
  // 视口 600、文档 1200、滚到顶：视口下方刚好一屏 ⇒ 不用再取
  assert.equal(feedAheadGap({ viewport: 600, scrollTop: 0, scrollHeight: 1200 }), 0)
  // 还差 1px 就开始取；最小一批交给调用方兜底
  assert.equal(feedAheadGap({ viewport: 600, scrollTop: 0, scrollHeight: 1199 }), 1)
  // 往下滚走多少，缺口就增长多少（预读跟着视口走）
  assert.equal(feedAheadGap({ viewport: 600, scrollTop: 300, scrollHeight: 1200 }), 300)
  // 页比视口短（没有滚动条）：缺口包含「先把视口铺满」那一段
  assert.equal(feedAheadGap({ viewport: 600, scrollTop: 0, scrollHeight: 200 }), 1000)
})

test('固定 N 天（复盘）走同一条候选口径；未来天不占名额', () => {
  const ids = feedDayIds(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'], '2026-12-16', 2)
  assert.equal(ids.length, 2)
  assert.deepEqual(ids, [mkJournalBlock('2026-12-16').id, mkJournalBlock('2026-12-15').id])
})

test('历史回放装载：through 装到锚点日并在其下补足一屏，经过的空天段保留；普通首窗不变', async () => {
  const all = Array.from({ length: 24 }, (_, i) => `2026-12-${String(30 - i).padStart(2, '0')}`)
  const dates = all.filter((d) => d !== '2026-12-28')
  const blocks = new Map(dates.map((d) => [mkJournalBlock(d).id, day(d, 1)]))
  const src: FeedWindowSource = {
    entries: () => entriesOf(dates, ['2026-12-28']),
    load: (_ids, then) => then(),
    get: (id) => blocks.get(id),
    geometry: () => geom,
  }

  const first = await loadOne(src, { anchor: '2026-12-30' })
  assert.ok(!first.blocks.some((b) => dateOf(b) === '2026-12-15'), '普通首窗只盖住视口，不装到更早的锚点日')

  const restored = await loadOne(src, { anchor: '2026-12-30', through: '2026-12-15' })
  const got = restored.blocks.map(dateOf)
  assert.ok(got.includes('2026-12-15'), `through 锚点日应在窗口里：${got.join(',')}`)
  assert.ok(got.every((d, i) => i === 0 || d < got[i - 1]!), '窗口保持日期降序且不重复')
  const suffix = restored.blocks.filter((b) => dateOf(b) < '2026-12-15')
  assert.ok(
    feedEstimateHeightWithShells(suffix, 0, geom) >= feedTargetHeight(geom.height),
    '锚点日下面仍要够一屏，否则把锚点对到顶会被滚到底夹住',
  )
  assert.ok(got[got.length - 1]! < '2026-12-15', '锚点日之后还要继续装更早的段，不恰好停在锚点日')
  assert.ok(restored.shells.some((c) => c.date === '2026-12-28'), '经过的引用空天段随窗口保留')
})

test('回退到长日记末尾时，锚点当天的高度不能算作下方余量', async () => {
  const dates = ['2026-12-16', '2026-12-15', '2026-12-14']
  const blocks = new Map(dates.map((d) => [journalId(d), day(d, 80)]))
  const batches: string[][] = []
  const result = await loadOne({
    entries: () => entriesOf(dates),
    load: (ids, then) => { batches.push([...ids]); then() },
    get: (id) => blocks.get(id),
    geometry: () => geom,
  }, { anchor: dates[0]!, through: dates[1]! })
  assert.deepEqual(result.blocks.map(dateOf), dates)
  assert.deepEqual(batches[0], dates.slice(0, 2).map((d) => journalId(d)))
})

test('被引用未物化的天：并入日记流候选只画空天段；未来引用不进今天的流', async () => {
  const dates = ['2026-12-16', '2026-12-14']
  const blocks = new Map(dates.map((d) => [mkJournalBlock(d).id, day(d, 1)]))
  const src: FeedWindowSource = {
    entries: () => entriesOf(dates, ['2026-12-15', '2026-12-17']),
    load: (_ids, then) => then(),
    get: (id) => blocks.get(id),
    geometry: () => geom,
  }
  const first = await loadOne(src, { anchor: '2026-12-16' })
  assert.deepEqual(first.blocks.map(dateOf), ['2026-12-16', '2026-12-14'])
  assert.deepEqual(
    first.shells.map((c) => ({ date: c.date, before: c.beforeRootId })),
    [{ date: '2026-12-15', before: mkJournalBlock('2026-12-14').id }],
    '空天段按日期插在更早的真实天之前；未来引用日期不出现',
  )
  assert.ok(!first.shells.some((c) => c.date === '2026-12-17'), '未来引用不得落进今天的流')
  const skip = new Set([...first.blocks.map((b) => b.id), journalId('2026-12-15')])
  const next = await loadOne(src, { anchor: '2026-12-16', skip, minHeight: 200 })
  assert.ok(next.blocks.length === 0 && next.shells.length === 0, '已出现的空天段也走 skip，不重复追加')
})
