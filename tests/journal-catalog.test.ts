/**
 * catalog 的日记表是全库摘要，不是启动快照。
 *
 * 判据（每条都能被独立推翻）：
 *   · 本地物化新天 ⇒ 立刻进 journalDates／journalRecord（旧实现停在启动那张表）；
 *   · 软删／恢复／purge ⇒ 摘要跟着 deleted 走，不需要同步出口重读；
 *   · 未装载块上的非 purge op ≠ 删除：工作集查不到不能当全库不存在；
 *   · 同步 replay 走 `applyOps`＋`store.apply` ⇒ 与本地写同一份投影；
 *   · reset 换库 ⇒ 清掉上一份库的摘要，不拿旧 id 当全库答案。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { mkJournalBlock, journalId, shiftISO, todayISO } from '../src/core/identity/journal.ts'
import { applyOps } from '../src/core/kb/diff.ts'
import type { Op } from '../src/core/kb/types.ts'

const DAY = '2026-01-01'
const OLDER = '2025-12-31'

function storeWithCatalog(): { store: BlockStore; kb: MemoryKb; today: string; older: string } {
  const store = new BlockStore([])
  const kb = new MemoryKb(store)
  const today = todayISO()
  const older = shiftISO(today, -1)
  kb.tx((tx) => tx.insert(mkJournalBlock(today), null, 0))
  // 只有今天写在启动目录里：昨天是后面才出现／才装进来的那批
  kb.setCatalog({ journals: [{ id: journalId(today), date: today, deleted: null }] })
  return { store, kb, today, older }
}

test('① 本地物化新天 ⇒ journalDates／journalRecord 当场看见（不等同步）', () => {
  const { kb, today, older } = storeWithCatalog()
  kb.tx((tx) => tx.insert(mkJournalBlock(older), null, 0))
  assert.deepEqual(kb.journalDates(), [older, today].sort())
  assert.deepEqual(kb.journalRecord(older), { id: journalId(older), deleted: null })
})

test('② 软删／恢复／purge ⇒ 摘要跟着存在状态走', () => {
  const { kb, today, older } = storeWithCatalog()
  const id = journalId(older)
  kb.tx((tx) => tx.insert(mkJournalBlock(older), null, 0))
  kb.tx((tx) => tx.remove(id))
  assert.deepEqual(kb.journalDates(), [today])
  const rec = kb.journalRecord(older)
  assert.equal(rec?.id, id)
  assert.ok(typeof rec?.deleted === 'number', '软删要带删除时刻，ensureLoaded 据此复活同一块')

  kb.tx((tx) => tx.restore(id))
  assert.deepEqual(kb.journalDates(), [older, today].sort())
  assert.equal(kb.journalRecord(older)?.deleted, null)

  kb.tx((tx) => tx.remove(id))
  kb.purgeTrash([id])
  assert.deepEqual(kb.journalDates(), [today])
  assert.equal(kb.journalRecord(older), undefined, 'purge 后不能把旧 id 当全库答案')
})

test('③ 同步 replay（applyOps ＋ store.apply）与本地写落同一份摘要', () => {
  const { store, kb, today, older } = storeWithCatalog()
  const ops: Op[] = [
    { e: 'block', id: journalId(older), op: 'upsert', value: { parent: null, prev: null, created: 1, modified: 1, content: [] }, at: 1 },
    { e: 'prop', block: journalId(older), name: '_date', op: 'set', value: older, at: 1 },
  ]
  applyOps(store.blocks, ops, store.undoLookup())
  store.apply(ops)
  assert.deepEqual(kb.journalDates(), [older, today].sort())
  assert.equal(kb.journalRecord(older)?.id, journalId(older))
})

test('④ reset 换库 ⇒ 摘要不属于上一份库', () => {
  const { store, kb, today } = storeWithCatalog()
  const fresh = mkJournalBlock(DAY)
  store.reset([fresh])
  assert.deepEqual(kb.journalDates(), [DAY], 'catalog 清空后走整库索引，不能留下上一份库的天')
  assert.equal(kb.journalRecord(today), undefined)
  assert.equal(kb.journalRecord(DAY)?.id, fresh.id)
})

test('⑤ 未装载块上的非 purge op 不摘摘要；只有 exist{purged} 能摘', () => {
  const { store, kb, today, older } = storeWithCatalog()
  const id = journalId(older)
  kb.setCatalog({ journals: [
    { id: journalId(today), date: today, deleted: null },
    { id, date: older, deleted: null },
  ] })
  // 块不在工作集里；内容 op 不能证明全库里这一天没了
  store.apply([{ e: 'prop', block: id, name: '_tags', op: 'set', value: [], at: 1 }])
  assert.deepEqual(kb.journalDates(), [older, today].sort())

  store.apply([{ e: 'block', id, op: 'exist', state: 'purged', at: 2 }])
  assert.deepEqual(kb.journalDates(), [today], 'purge 是全库删除的显式证明')
  assert.equal(kb.journalRecord(older), undefined)
})
