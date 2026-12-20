import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { mkBlock, writeBlockContent } from '../src/core/model/model.ts'
import { plainText, textRuns } from '../src/core/model/runs.ts'
import { applyOps, forestFingerprint } from '../src/core/kb/diff.ts'
import { mkPropDef } from '../src/core/props/props.ts'
import { tagIdsOf } from '../src/core/identity/tags.ts'
import type { Op } from '../src/core/kb/types.ts'
import type { UndoCapture } from '../src/core/kb/scoped.ts'
import { apiCommands } from '../src/app/commands/api.ts'
import { ProposalBook, createProposalKb } from '../src/app/wiring/proposal.ts'

function fixture(runId = 'run-1') {
  const page = mkBlock('收件箱', { props: { _aliases: ['收件箱'], _lists: ['page'], _display: 'alias' } })
  page.id = 'page-inbox'
  const a1 = mkBlock('甲子')
  a1.id = 'a-child'
  const a = mkBlock('甲')
  a.id = 'a'
  a.children = [a1]
  const b = mkBlock('乙')
  b.id = 'b'
  const c = mkBlock('丙')
  c.id = 'c'
  const store = new BlockStore([page, a, b, c])
  const kb = new MemoryKb(store, { now: () => 5000 })
  const book = new ProposalBook({ store, kb, now: () => 6000 })
  book.begin(runId)
  let action: string | null = runId
  const facade = createProposalKb(book, () => action)
  const cmds = apiCommands({
    kb: facade,
    run: (fn) => {
      const r = book.write(runId, fn)
      return { ops: r.ops, result: r.result }
    },
    proposeRun: () => ({ ok: false, error: { code: 'unused', message: 'unused' } }),
  })
  return {
    page, a, a1, b, c, store, kb, book, cmds, facade, runId,
    setAction: (next: string | null) => { action = next },
  }
}

function applyPlan(store: BlockStore, plan: { ops?: readonly Op[]; capture?: UndoCapture }) {
  assert.ok(plan.ops && plan.capture)
  const lookup = store.undoLookup()
  applyOps(store.blocks, plan.ops, lookup)
  store.apply(plan.ops)
  store.record(plan.capture, null, 'other', 1, { standalone: true })
}

test('提案簿：写只在草稿，整轮一条审阅，应用后一次撤销/重做回到两边', async () => {
  const f = fixture()
  const baseFp = forestFingerprint(f.store.blocks)
  const readBefore = f.cmds.apiGetBlock({ block: { alias: '甲' } })
  assert.equal(readBefore.ok, true, '写前读走主库')
  assert.equal(f.book.activeKb(f.runId), f.kb)

  const u = f.cmds.apiUpdateBlock({ block: { id: f.a.id }, text: '甲改' })
  assert.equal(u.ok, true, JSON.stringify(u))
  const ins = f.cmds.apiInsertMarkdown({ markdown: '# 新块\n子内容', parent: { alias: '收件箱' } })
  assert.equal(ins.ok, true, JSON.stringify(ins))
  const rootId = ins.rootIds[0]!
  assert.equal(f.cmds.apiUpdateBlock({ block: { id: rootId }, text: '新块改' }).ok, true)
  assert.equal(f.cmds.apiDeleteBlock({ block: { id: f.b.id } }).ok, true)
  assert.equal(f.cmds.apiMoveBlock({ block: { id: f.c.id }, parent: { alias: '收件箱' }, index: 0 }).ok, true)
  assert.equal(forestFingerprint(f.store.blocks), baseFp, '应用前主库零变化')
  assert.equal(f.book.activeKb(f.runId).get(f.a.id)?.content.length, 1, '写后读走草稿')
  assert.equal(plainText(f.book.activeKb(f.runId).get(rootId)!.content), '新块改')

  const review = f.book.seal(f.runId)
  assert.ok(review)
  assert.equal(review.count, review.rows.length)
  const kinds = new Set(review.rows.map((row) => row.kind))
  for (const kind of ['update', 'create', 'delete', 'move']) assert.ok(kinds.has(kind as never), `审阅行含 ${kind}`)
  assert.ok(review.rows.some((row) => row.id === f.a.id && row.beforeText === '甲' && row.afterText === '甲改'))

  const draftFp = forestFingerprint((f.book.activeKb(f.runId) as MemoryKb).roots())
  const plan = await f.book.planApply(f.runId)
  assert.equal(plan.status, 'ready', JSON.stringify(plan))
  applyPlan(f.store, plan)
  assert.equal(forestFingerprint(f.store.blocks), draftFp, '应用后主库等于草稿')
  assert.equal(plainText(f.kb.get(f.a.id)!.content), '甲改')
  assert.equal(f.kb.parentOf(f.c.id)?.id, f.page.id)
  assert.equal(f.kb.get(f.b.id), undefined, '删除的块不可见')

  const undo = f.store.undo(null, null)
  assert.ok(undo)
  assert.equal(forestFingerprint(f.store.blocks), baseFp, '一次撤销回到应用前')
  const redo = f.store.redo(null, null)
  assert.ok(redo)
  assert.equal(forestFingerprint(f.store.blocks), draftFp, '重做回到应用后')
})

test('提案簿：封存后没有改动/放弃提案都不碰主库', async () => {
  const quiet = fixture()
  assert.equal(quiet.book.seal(quiet.runId), null)
  assert.equal(quiet.book.has(quiet.runId), false)

  const f = fixture()
  const baseFp = forestFingerprint(f.store.blocks)
  assert.equal(f.cmds.apiUpdateBlock({ block: { id: f.a.id }, text: '甲改' }).ok, true)
  const review = f.book.seal(f.runId)
  assert.ok(review)
  f.book.discard(f.runId)
  assert.equal(f.book.has(f.runId), false)
  assert.equal(forestFingerprint(f.store.blocks), baseFp, '丢弃不改主库')
  assert.equal((await f.book.planApply(f.runId)).status, 'empty')
})

test('提案簿：外部改过相关块、父链被删都判冲突且不应用', async () => {
  const f = fixture()
  const baseFp = forestFingerprint(f.store.blocks)
  assert.equal(f.cmds.apiUpdateBlock({ block: { id: f.a.id }, text: '甲改' }).ok, true)
  assert.ok(f.book.seal(f.runId))
  f.kb.tx((tx) => tx.patch(f.a.id, (block) => {
    writeBlockContent(block, textRuns('外部改'))
    block.modified = 9000
  }))
  const changedFp = forestFingerprint(f.store.blocks)
  const plan = await f.book.planApply(f.runId)
  assert.equal(plan.status, 'conflict')
  assert.ok(plan.conflicts?.includes(f.a.id))
  assert.equal(forestFingerprint(f.store.blocks), changedFp, '冲突时主库不动')
  assert.equal(f.store.undoStack.depth(), 0)

  const g = fixture()
  assert.equal(g.cmds.apiUpdateBlock({ block: { id: g.a1.id }, text: '子块改' }).ok, true)
  assert.ok(g.book.seal(g.runId))
  g.kb.tx((tx) => tx.remove(g.a.id))
  const parentPlan = await g.book.planApply(g.runId)
  assert.equal(parentPlan.status, 'conflict')
  assert.equal(plainText(g.kb.getIncludingDeleted(g.a1.id)!.content), '甲子', '父链被删时子块提案不落库')
  assert.ok(forestFingerprint(g.store.blocks) !== baseFp)
})

test('提案簿：命令失败回到命令前捕获（已成功写保留、失败半截消失）', () => {
  const f = fixture()
  assert.equal(f.cmds.apiUpdateBlock({ block: { id: f.a.id }, text: '甲改' }).ok, true)
  const checkpoint = f.book.checkpoint(f.runId)
  assert.ok(f.book.activeKb(f.runId).get(f.a.id))
  const ins = f.cmds.apiInsertMarkdown({ markdown: '临时的块', parent: { alias: '收件箱' } })
  assert.equal(ins.ok, true)
  const tempId = ins.rootIds[0]!
  assert.ok(f.book.activeKb(f.runId).get(tempId))
  f.book.restore(f.runId, checkpoint)
  assert.equal(f.book.activeKb(f.runId).get(tempId), undefined, '失败命令新建的块不留')
  assert.equal(plainText(f.book.activeKb(f.runId).get(f.a.id)!.content), '甲改', '此前成功写保留')
  const review = f.book.seal(f.runId)
  assert.ok(review)
  assert.ok(review.rows.every((row) => row.id !== tempId))
})

test('提案簿：同轮新建标签与属性值可一次应用（含新造身份块）', async () => {
  const f = fixture()
  const def = mkPropDef('封面标题', 'text', {}, 'def-title')
  f.store.blocks.push(def)
  f.store.apply([])
  f.store.discardIndex()
  const baseFp = forestFingerprint(f.store.blocks)
  const ins = f.cmds.apiInsertMarkdown({
    markdown: '新条目',
    parent: { alias: '收件箱' },
    tags: [{ name: '新标签' }],
    props: { 封面标题: '值一' },
  })
  assert.equal(ins.ok, true, JSON.stringify(ins))
  const rowId = ins.rootIds[0]!
  assert.deepEqual(ins.created.tags, ['新标签'])
  const review = f.book.seal(f.runId)
  assert.ok(review)
  assert.ok(review.rows.some((row) => row.kind === 'create' && row.label === '新标签'))
  assert.ok(review.rows.some((row) => row.kind === 'create' && row.afterText === '新条目'))
  const draftFp = forestFingerprint((f.book.activeKb(f.runId) as MemoryKb).roots())
  const plan = await f.book.planApply(f.runId)
  assert.equal(plan.status, 'ready', JSON.stringify(plan))
  applyPlan(f.store, plan)
  assert.equal(forestFingerprint(f.store.blocks), draftFp)
  assert.equal(f.kb.get(rowId)?.props?.['def-title'], '值一')
  const tagId = tagIdsOf(f.kb.get(rowId)!).at(0)
  assert.ok(tagId)
  assert.equal(f.kb.get(tagId)?.props?._aliases?.[0], '新标签')
  assert.ok(f.store.undo(null, null))
  assert.equal(forestFingerprint(f.store.blocks), baseFp)
})

test('提案簿：新建页的别名被外部占用时判冲突', async () => {
  const f = fixture()
  assert.equal(
    f.cmds.apiInsertMarkdown({ markdown: '内容', parent: { alias: '同名页' } }).ok,
    true,
  )
  assert.ok(f.book.seal(f.runId))
  const external = mkBlock('外部同名页', { props: { _aliases: ['同名页'], _lists: ['page'], _display: 'alias' } })
  external.id = 'external-page'
  f.kb.tx((tx) => tx.insert(external, null, f.store.blocks.length))
  const plan = await f.book.planApply(f.runId)
  assert.equal(plan.status, 'conflict')
  assert.equal(f.kb.resolveAlias('同名页')?.id, 'external-page', '冲突时外部同名页保持不变')
})

test('提案簿：ensure-property 两笔事务（新建标签＋专属定义）同轮合并应用', async () => {
  const f = fixture()
  const res = f.cmds.apiEnsureProperty({ label: '评分', kind: 'number', ownerTag: { name: '影评' } })
  assert.equal(res.ok, true, JSON.stringify(res))
  if (!res.ok) return
  assert.equal(res.created, true)
  const review = f.book.seal(f.runId)
  assert.ok(review)
  assert.equal(review.rows.length, 2, '新建标签与定义各一行')
  const draftFp = forestFingerprint((f.book.activeKb(f.runId) as MemoryKb).roots())
  const plan = await f.book.planApply(f.runId)
  assert.equal(plan.status, 'ready', JSON.stringify(plan))
  applyPlan(f.store, plan)
  assert.equal(forestFingerprint(f.store.blocks), draftFp)
  assert.ok(f.kb.get(res.propId))
  assert.equal(f.kb.get(f.kb.resolveAlias('影评')!.id)?.props?.['_exclusiveTo'], undefined)
  assert.ok(f.kb.get(res.propId)?.props?.['_exclusiveTo'])
})

test('提案簿：部分装载下主库新装载的块同步进草稿且不算本轮改动', () => {
  const a = mkBlock('甲')
  a.id = 'a'
  const b = mkBlock('乙')
  b.id = 'b'
  const store = new BlockStore([a])
  store.setWorkset([a], new Set([a.id]))
  const kb = new MemoryKb(store, { now: () => 5000 })
  const book = new ProposalBook({ store, kb, now: () => 6000 })
  book.begin('run-part')
  const facade = createProposalKb(book, () => 'run-part')
  const cmds = apiCommands({
    kb: facade,
    run: (fn) => {
      const r = book.write('run-part', fn)
      return { ops: r.ops, result: r.result }
    },
    proposeRun: () => ({ ok: false, error: { code: 'unused', message: 'unused' } }),
  })
  assert.equal(cmds.apiUpdateBlock({ block: { id: a.id }, text: '甲改' }).ok, true)
  store.setWorkset([a, b], new Set([a.id, b.id]))
  book.syncLoaded('run-part')
  assert.ok(book.activeKb('run-part').get(b.id), '新装载的块进入草稿读面')
  const review = book.seal('run-part')
  assert.ok(review)
  assert.equal(review.rows.length, 1)
  assert.equal(review.rows[0]?.id, a.id)
})
