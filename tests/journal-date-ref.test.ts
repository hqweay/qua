/**
 * 日期引用派生表与日记流候选口径：
 *   · RefRun.date 只在 `to === journalId(date)` 时算日期引用；
 *   · 日记流成员＝写过的天 ∪ 被引用但还没有块的天（升序，去重）；
 *   · 全库候选来自 BlockDateRef 派生表；本地已装载/动过的源以当前正文为准；
 *   · 派生行的重建/增量写都带 BlockDateRef，catalog 能按索引取到这份日期清单。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  isJournalDate,
  journalDateRefsOf,
  journalFeedEntriesOf,
  journalId,
  mkBlock,
  mkJournalBlock,
  type Block,
} from '../src/core/index.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { derivedPruneWrites, derivedRowWrites, derivedRowsOf } from '../src/core/storage/derived-rows.ts'
import { Workset } from '../src/core/storage/workset.ts'
import { createMemoryLibraryClient } from '../src/core/storage/memory-client.ts'
import { loadWorksetBoot } from '../src/app/boot/workset-boot.ts'
import { applyRowWrites, openLibraryDb } from '../src/kernel/library/sqlite.ts'
import { readCatalogRows } from '../src/kernel/library/reads.ts'

const DATE = '2026-12-05'

function hostWithRef(date: string, id = 'host'): Block {
  const b = mkBlock('引用一下')
  b.id = id
  b.content = [
    { t: 'text', v: '看 ' },
    { t: 'ref', id: 'run-1', to: journalId(date), label: '某天', date },
  ]
  return b
}

test('日期引用判据：date 合法且 to 对齐 journalId；派生行写/清都带 BlockDateRef', () => {
  const host = hostWithRef(DATE)
  const bad = mkBlock('坏引用')
  bad.id = 'bad'
  bad.content = [
    { t: 'ref', id: 'bad-1', to: 'somewhere-else', label: '某天', date: DATE },
    { t: 'ref', id: 'bad-2', to: journalId('not-a-date'), date: 'not-a-date' },
    { t: 'ref', id: 'bad-3', to: journalId('2026-02-31'), date: '2026-02-31' },
  ]
  assert.deepEqual(journalDateRefsOf([host, bad]), [{ from: 'host', date: DATE }])

  const rows = derivedRowsOf([host])
  assert.deepEqual(rows.dateRefs, [{ from_id: 'host', date: DATE }])

  const writes = derivedRowWrites(rows, { clear: true })
  assert.ok(writes.some((w) => w.table === 'BlockDateRef' && w.op === 'clear'), '重建先清空日期引用表')
  assert.ok(
    writes.some((w) => w.table === 'BlockDateRef' && w.op === 'upsert' && w.key.from_id === 'host' && w.key.date === DATE),
    '重建要写入日期引用行',
  )
  const pruned = derivedPruneWrites([], ['host'])
  assert.ok(
    pruned.some((w) => w.table === 'BlockDateRef' && w.op === 'delete' && w.key.from_id === 'host'),
    '源块内容/可见性变化时先清旧日期引用行',
  )
})

test('公历日期判据：接受真实闰日，拒绝不存在的月日', () => {
  assert.equal(isJournalDate('2024-02-29'), true)
  assert.equal(isJournalDate('2000-02-29'), true)
  assert.equal(isJournalDate('1900-02-29'), false)
  assert.equal(isJournalDate('2025-02-29'), false)
  assert.equal(isJournalDate('2026-02-31'), false)
  assert.equal(isJournalDate('2026-13-01'), false)
  assert.deepEqual(journalFeedEntriesOf([], [{ date: '2026-02-31' }]), [], '不存在的日期不能成为 pending 日记天')
})

test('catalog 的 BlockDateRef 行可落盘并由 catalog 读回（目录口径进 feed 候选）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qua-journal-date-ref-'))
  const opened = openLibraryDb(join(dir, 'qua.db'))
  assert.ok(opened.db, `open failed: ${opened.status}`)
  try {
    applyRowWrites(opened.db, derivedRowWrites(derivedRowsOf([hostWithRef(DATE)]), { clear: true }))
    const catalog = readCatalogRows(opened.db)
    assert.deepEqual(
      catalog.dateRefs?.map((r) => ({ ...r })),
      [{ from_id: 'host', date: DATE }],
      'BlockDateRef 行按 (from_id, date) 进 catalog',
    )
  } finally {
    opened.db?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('日记流成员：写过的天 ∪ 被引用未物化的天；物化后 pending 转普通天且不重复', () => {
  const host = hostWithRef(DATE)
  const kb = new MemoryKb(new BlockStore([host]))
  assert.deepEqual(kb.journalFeedEntries(), [{ date: DATE, pending: true }])
  assert.ok(!kb.journalWrittenDates().includes(DATE), '引用日期不是写过的天：日历圆点不因引用点亮')

  kb.tx((tx) => tx.insert(mkJournalBlock(DATE), null, 1))
  assert.deepEqual(kb.journalFeedEntries(), [{ date: DATE, pending: false }], '同一天物化后只算普通天一次')
  assert.ok(!kb.journalWrittenDates().includes(DATE), '物化但空的天仍不算写过')
})

test('workset 启动：被引用未物化的过去天以空天段进首窗；未来引用不进今天的流', async () => {
  const today = '2026-12-16'
  const todayDay = mkJournalBlock(today)
  const pastHost = hostWithRef('2020-01-02', 'past-host')
  const futureHost = hostWithRef('2099-01-01', 'future-host')
  const source = new BlockStore([todayDay, pastHost, futureHost])
  const ws = { blocks: source.blocks, activeId: journalId(today), savedAt: 1 }
  const client = createMemoryLibraryClient({ ws: () => ws, store: source })
  const store = new BlockStore([])
  const workset = new Workset(store)
  const boot = await loadWorksetBoot({ client, workset, today, viewport: { height: 300, width: 700 } })
  assert.equal(boot.status, 'ok')
  if (boot.status !== 'ok') return
  assert.deepEqual(
    boot.shells.map((c) => c.date),
    ['2020-01-02'],
    '过去引用进首窗空天段；未来引用不出现',
  )
  assert.ok(!boot.roots.some((b) => b.props?._date === '2020-01-02'), '空天段不是真实块')
})

test('catalog 里的未装载引用来源参与候选；已装载/动过的源以当前正文为准（删引用即撤空天）', () => {
  const host = hostWithRef(DATE)
  const store = new BlockStore([host])
  const kb = new MemoryKb(store)
  const today = '2026-12-16'
  kb.setCatalog({
    journals: [{ id: journalId(today), date: today, deleted: null }],
    // 旧目录仍有 host 的日期引用（模拟本地删引用前的快照）；也有一条来自未装载页的引用
    dateRefs: [
      { from_id: host.id, date: DATE },
      { from_id: 'unloaded-page', date: '2026-12-06' },
    ],
  })
  assert.deepEqual(kb.journalFeedEntries(), [
    { date: DATE, pending: true },
    { date: '2026-12-06', pending: true },
    { date: today, pending: false },
  ])

  kb.tx((tx) =>
    tx.patch(host.id, (b) => {
      b.content = []
    }),
  )
  assert.deepEqual(
    kb.journalFeedEntries(),
    [
      { date: '2026-12-06', pending: true },
      { date: today, pending: false },
    ],
    '本地删掉日期引用后，旧 catalog 行不能把空天再拖回来',
  )
})
