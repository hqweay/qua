import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { libraryId } from '../src/core/identity/library.ts'
import { uuidv7Hex } from '../src/core/model/ids.ts'
import { mkBlock, writeBlockContent } from '../src/core/model/model.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { mkTagBlock, tagIdsOf } from '../src/core/identity/tags.ts'
import { declareField, mkPropDef } from '../src/core/props/props.ts'
import { batchInput, batchScope, batchPlan, parseBatch, changedInputs, refreshBatch, validBatchValue } from '../src/core/ai/batch.ts'
import { readChatText } from '../src/core/ai/provider.ts'
import { applyBatch, type BatchWriter } from '../src/app/wiring/ai-batch-write.ts'
import { workspaceToRowWrites, rowWritesFor, rowsToWorkspace } from '../src/core/storage/db-rows.ts'
import { createWorkspaceStore } from '../src/core/storage/index.ts'
import { WORKSPACE_VERSION } from '../src/core/storage/shape.ts'
import type { ReviewedWrite } from '../src/core/storage/library-reads.ts'
import { openSession, saveContent, readBlocks } from '../src/kernel/library/session.ts'
import { commitReviewed, reviewedReceipt, REVIEWED_RECEIPT_KEEP } from '../src/kernel/library/reviewed.ts'

test('reviewed batch shares kind/cardinality shape gate', () => {
  const invalidDateMany = mkPropDef('错误多值日期', 'date', { _cardinality: 'many' })
  const manyText = mkPropDef('多值备注', 'text', { _cardinality: 'many' })
  assert.equal(validBatchValue(invalidDateMany, ['2026-12-30']), false)
  assert.equal(validBatchValue(manyText, ['有效']), true)
})

function sample(n = 30) {
  const tag = mkTagBlock('镜头')
  const done = uuidv7Hex()
  const state = mkPropDef('状态', 'select', { _choices: [{ id: done, label: '已完成' }] })
  const other = mkPropDef('状态')
  const duration = mkPropDef('预计时长', 'number', { _unit: '秒' })
  const check = mkPropDef('核验', 'checkbox')
  const formula = mkPropDef('计算', 'number', { _formula: {} })
  const rollup = mkPropDef('汇总', 'number', { _rollup: {} })
  const text = mkPropDef('备注')
  const defs = [state, other, duration, check, text, formula, rollup]
  for (const def of defs) declareField(tag, def.id)
  const items = Array.from({ length: n }, (_, i) => mkBlock('镜头 ' + i + ' 已完成，留 ' + (i + 1.5) + ' 秒' + (i === 2 ? ' 或 4 秒' : '')))
  items[0]!.props = { [duration.id]: 0, [check.id]: false, [text.id]: '' }
  const mirror = mkBlock([{ id: 'r-mirror', t: 'ref', to: items[0]!.id }])
  const unrelated = mkBlock('private')
  const ws = { version: WORKSPACE_VERSION, blocks: [tag, ...defs, ...items, unrelated, mirror], savedAt: 1, activeId: items[0]!.id }
  const blocks = new BlockStore(ws.blocks)
  const kb = new MemoryKb(blocks)
  const ids = items.map(b => b.id)
  const scope = batchScope(kb, [...ids, mirror.id, ids[0]!])
  const input = () => batchInput(kb, scope, '挂 #镜头，补状态和时长')
  const answer = {
    fields: [state.id, duration.id, check.id, text.id], missing: ['缺定义'],
    rows: items.map((b, i) => ({
      id: b.id, match: true, quote: '镜头',
      values: [
        { propId: duration.id, value: i + 1.5, evidence: (i + 1.5) + ' 秒' },
        { propId: state.id, value: done, evidence: i === 1 ? '不存在的证据' : '已完成' },
      ],
    })).reverse(),
  }
  const review = () => parseBatch(input(), JSON.stringify(answer))
  return { ws, blocks, kb, scope, ids, items, unrelated, tag, state, done, other, duration, check, text, input, answer, review }
}

function fixture(t: TestContext) {
  const data = sample()
  const { ws, blocks, kb, ids } = data
  const dir = mkdtempSync(join(tmpdir(), 'qua-review-'))
  const id = libraryId()
  function open() {
    const r = openSession(dir, { expectId: id })
    assert.equal(r.status, 'ok')
    return r.session
  }
  let session = open()
  t.after(() => { session.close(); rmSync(dir, { recursive: true, force: true }) })
  saveContent(session, workspaceToRowWrites(ws), { replace: true })
  const requests: ReviewedWrite[] = []
  const store = createWorkspaceStore({
    kind: 'test', consumes: 'rows',
    commit: async () => assert.fail('reviewed batches must not enter ordinary retry'),
    clear: async () => {},
  })
  const writer: BatchWriter = {
    store, kb, blocks, workspace: () => ws, selection: () => null, repaint: () => {}, flush: async () => true,
    send: (req, checkOnly) => {
      if (checkOnly) return reviewedReceipt(session, req)
      requests.push(req)
      return commitReviewed(session, req)
    },
    undo: () => {
      const r = blocks.undo(null, null)
      assert.ok(r)
      saveContent(session, rowWritesFor(ws, r.ops))
    },
  }
  const review = data.review()
  const key = uuidv7Hex()
  const apply = (excluded = new Set<string>(), valid = () => true) => applyBatch(writer, review, excluded, id, key, valid)
  return {
    ...data, writer, requests, apply, key,
    session: () => session, restart: () => { session.close(); session = open() },
    disk: () => new Map(rowsToWorkspace(readBlocks(session, ids)).blocks.map(b => [b.id, b])),
  }
}

test('30 个源块含重复镜像与同名字段，逐项证据对应，整批提交、一次撤销且旧提交不能重放', async t => {
  const f = fixture(t)
  const before = f.disk()
  assert.equal(f.scope.length, 30)
  const plan = batchPlan(f.review(), new Set())
  assert.equal(plan.added, 30)
  assert.equal(plan.kept, 3)
  assert.equal(plan.fills.get(f.duration.id), 28)
  assert.equal(plan.fills.get(f.state.id), 29)
  f.ws.activeId = f.unrelated.id
  f.kb.tx(tx => tx.setProp(f.unrelated.id, f.text.id, '其他修改'))
  const result = await f.apply()
  assert.equal(result.status, 'applied')
  assert.ok(f.ws.savedAt > 1)
  const disk = f.disk()
  for (const [i, b] of f.items.entries()) {
    assert.deepEqual(tagIdsOf(b), [f.tag.id])
    assert.deepEqual(disk.get(b.id)?.props, b.props)
    assert.equal(b.props?.[f.state.id], i === 1 ? undefined : f.done)
    assert.equal(b.props?.[f.other.id], undefined)
    assert.equal(b.props?.[f.duration.id], i === 0 ? 0 : i === 2 ? undefined : i + 1.5)
  }
  assert.equal(f.items[0]!.props?.[f.check.id], false)
  assert.equal(f.items[0]!.props?.[f.text.id], '')
  assert.equal(f.blocks.undoStack.depth(), 1)
  assert.equal(commitReviewed(f.session(), f.requests[0]!).status, 'committed')
  assert.equal(await result.undo(), true)
  assert.deepEqual(f.disk(), before)
  f.restart()
  assert.equal(reviewedReceipt(f.session(), f.requests[0]!).status, 'committed')
  assert.equal(commitReviewed(f.session(), f.requests[0]!).status, 'committed')
  assert.deepEqual(f.disk(), before)
})

test('复核回执只保留最近窗口：旧回执被剪掉，非回执设置原样', async t => {
  const f = fixture(t)
  const db = f.session().db
  const insert = db.prepare('insert into settings (key, value) values (?, ?)')
  db.exec('begin')
  insert.run('view-state', '{"theme":"x"}')
  for (let i = 0; i < REVIEWED_RECEIPT_KEEP + 20; i++) {
    insert.run(`reviewed/${String(i).padStart(32, '0')}`, 'old')
  }
  db.exec('commit')

  assert.equal((await f.apply()).status, 'applied')
  const keys = (db.prepare('select key from settings order by rowid').all() as { key: string }[]).map(r => r.key)
  const receipts = keys.filter(k => k.startsWith('reviewed/'))
  assert.equal(receipts.length, REVIEWED_RECEIPT_KEEP, '回执行数必须收敛到窗口上限')
  assert.ok(receipts.includes('reviewed/' + f.key), '本次提交的回执必须保留')
  assert.equal(receipts.includes('reviewed/' + '0'.repeat(32)), false, '最旧的旧回执必须被剪掉')
  assert.ok(keys.includes('view-state'), '剪枝不许碰非回执设置')
  assert.equal(reviewedReceipt(f.session(), f.requests[0]!).status, 'committed')
})

test('第二个写者改原文或字段时数据库拒绝整批，内存与撤销栈不发布半笔', async t => {
  const f = fixture(t)
  const b = f.items[3]!
  const other = new MemoryKb(new BlockStore(structuredClone(f.ws.blocks)))
  const tx = other.tx(tx => tx.setProp(b.id, f.duration.id, 12))
  saveContent(f.session(), rowWritesFor(f.ws, tx.ops))
  assert.deepEqual(await f.apply(), { status: 'conflict', ids: [b.id] })
  assert.equal(f.disk().get(b.id)?.props?.[f.duration.id], 12)
  assert.equal(f.blocks.undoStack.depth(), 0)
  assert.ok([...f.disk().values()].every(b => !tagIdsOf(b).length))
  assert.equal((await f.apply(new Set([b.id]))).status, 'applied')
  assert.equal(f.disk().get(b.id)?.props?.[f.duration.id], 12)
})

test('第十个块的写入报错，库行、回执、撤销和内存全部不变', async t => {
  const f = fixture(t)
  const before = f.disk()
  f.session().db.exec("create trigger fail_write before insert on BlockProperty when new.block = '" + f.ids[9] + "' begin select raise(abort, 'fault'); end")
  assert.equal((await f.apply()).status, 'failed')
  assert.deepEqual(f.disk(), before)
  assert.equal(f.blocks.undoStack.depth(), 0)
  assert.ok(f.items.every(b => !tagIdsOf(b).length))
  assert.equal(reviewedReceipt(f.session(), f.requests[0]!).status, 'unknown')
})

test('SQLite 静默漏写一格时，事务内回读拒签，已经执行的行一并回滚', async t => {
  const f = fixture(t)
  const before = f.disk()
  f.session().db.exec("create trigger ignore_cell before insert on BlockProperty when new.block = '" +
    f.ids[9] + "' and new.name = '" + f.duration.id + "' begin select raise(ignore); end")
  assert.equal((await f.apply()).status, 'failed')
  assert.deepEqual(f.disk(), before)
  assert.equal(f.blocks.undoStack.depth(), 0)
  assert.equal(reviewedReceipt(f.session(), f.requests[0]!).status, 'unknown')
})

for (const [table, condition] of [
  ['meta', "new.key = 'saved_at'"],
  ['settings', "new.key like 'reviewed/%'"],
  ['BlockRelation', '1'],
  ['BlockFTSMap', '1'],
] as const) {
  test('静默跳过 ' + table + ' ' + condition + ' 时拒签并回滚全部内容', async t => {
    const f = fixture(t)
    const before = f.disk()
    const block = f.ids[0]!
    const send = f.writer.send
    f.writer.send = (req, check) => {
      if (!check && table === 'BlockRelation') req.writes.push({
        table, op: 'upsert', key: { from_id: block, to_id: f.tag.id, kind: 'tag' },
        values: { from_root: block, count: 1 },
      })
      if (!check && table === 'BlockFTSMap') req.writes.push({
        table, op: 'upsert', key: { block_id: block, source: 'tag' }, values: { fts_rowid: 777 },
      })
      return send(req, check)
    }
    const db = f.session().db
    db.exec('create trigger skip_row before insert on ' + table + ' when ' + condition + ' begin select raise(ignore); end')
    assert.equal((await f.apply()).status, 'failed')
    assert.equal(reviewedReceipt(f.session(), f.requests[0]!).status, 'unknown')
    assert.deepEqual(f.disk(), before)
    assert.equal(f.blocks.undoStack.depth(), 0)
    db.exec('drop trigger skip_row')
    assert.equal((await f.apply()).status, 'applied')
  })
}

test('不完整的前后值、额外写入和事务内被修改的锁行都拒绝提交', async t => {
  const f = fixture(t)
  const before = f.disk()
  const session = f.session()
  const original = readBlocks(session, [f.tag.id, f.unrelated.id])
  f.writer.send = req => { f.requests.push(req); return { status: 'failed' } }
  assert.equal((await f.apply()).status, 'failed')
  const request = f.requests[0]!
  for (const side of ['before', 'after']) {
    for (const bad of [undefined, null, {}, { ...request.before, props: null }, { ...request.after, aliases: [null] }]) {
      assert.equal(commitReviewed(session, { ...request, [side]: bad }).status, 'failed')
    }
  }
  for (const id of [f.tag.id, f.unrelated.id]) {
    assert.equal(commitReviewed(session, {
      ...request, writes: [...request.writes, { table: 'Block', op: 'update', key: { id }, values: { modified: 77 } }],
    }).status, 'failed')
  }
  session.db.exec("create trigger drift after insert on BlockProperty begin update Block set modified = 77 where id = '" + f.tag.id + "'; end")
  assert.equal(commitReviewed(session, request).status, 'failed')
  assert.deepEqual(readBlocks(session, [f.tag.id, f.unrelated.id]), original)
  assert.deepEqual(f.disk(), before)
  assert.equal(reviewedReceipt(session, request).status, 'unknown')
})

test('IPC 明确返回未知时只查原键，查询结果决定能否显示成功', async t => {
  for (const available of [true, false]) {
    const f = fixture(t)
    const send = f.writer.send
    const calls: boolean[] = []
    f.writer.send = (req, check) => {
      calls.push(check)
      if (!check) send(req, false)
      if (check && available) return send(req, true)
      return { status: 'unknown' }
    }
    assert.equal((await f.apply()).status, available ? 'applied' : 'unknown')
    assert.deepEqual(calls, [false, true])
    assert.equal(f.blocks.undoStack.depth(), available ? 1 : 0)
  }
})

test('提交成功回执丢失只查原键，重开后仍匹配；跨库或篡改请求不得套用回执', async t => {
  const f = fixture(t)
  const send = f.writer.send
  f.writer.send = (req, check) => {
    const r = send(req, check)
    if (!check) throw new Error('lost reply')
    return r
  }
  assert.equal((await f.apply()).status, 'applied')
  f.restart()
  assert.equal(f.requests.length, 1)
  const request = f.requests[0]!
  assert.equal(reviewedReceipt(f.session(), request).status, 'committed')
  assert.equal(commitReviewed(f.session(), { ...request, libraryId: libraryId() }).status, 'failed')
  assert.equal(commitReviewed(f.session(), { ...request, writes: request.writes.slice(1) }).status, 'failed')
})

test('断线且无法核对时只发一次写，未知不能显示成功或自动重排', async t => {
  const f = fixture(t)
  const calls: boolean[] = []
  f.writer.send = (_, check) => { calls.push(check); throw new Error('offline') }
  assert.equal((await f.apply()).status, 'unknown')
  assert.deepEqual(calls, [false, true])
  assert.equal(f.blocks.undoStack.depth(), 0)
})

test('撤权、失效定义、空批次、等待落盘期间的编辑均不能提交', async t => {
  const f = fixture(t)
  assert.equal((await f.apply(new Set(f.ids))).status, 'failed')
  assert.equal((await f.apply(new Set(), () => false)).status, 'failed')
  f.writer.flush = async () => {
    f.kb.tx(tx => tx.setProp(f.duration.id, '_unit', '分钟'))
    return true
  }
  assert.equal((await f.apply()).status, 'conflict')
  assert.equal(f.requests.length, 0)
})

test('原文变化、镜像改指向、模型漏行或越权、响应截断都不产生可用提案', () => {
  const f = sample(3)
  const input = f.input()
  assert.equal(input.defs.length, 5)
  assert.ok(!input.prompt.user.includes('private'))
  assert.throws(() => batchScope(f.kb, ['bad-id']))
  assert.throws(() => batchInput(f.kb, f.scope, '挂 #不存在'))
  assert.throws(() => sample(31).input())
  assert.throws(() => parseBatch(input, '{'))
  assert.throws(() => parseBatch(input, JSON.stringify({ ...f.answer, rows: f.answer.rows.slice(1) })))
  assert.throws(() => parseBatch(input, JSON.stringify({ ...f.answer, fields: ['_tags'] })))
  assert.equal(readChatText({ choices: [{ message: { content: '{}' }, finish_reason: 'length' }] }), null)
  f.kb.tx(tx => tx.patch(f.scope[0]!.via[0]!, b => writeBlockContent(b, [{ id: 'r-mirror2', t: 'ref', to: f.ids[1] }])))
  assert.deepEqual(changedInputs(f.kb, input), f.scope[0]!.via)
})

test('多选仅认合法选项 ID 和逐项证据，否定语句、歧义时长、单位错误和非法日期留空', () => {
  const a = uuidv7Hex(), b = uuidv7Hex()
  const set = mkPropDef('类型', 'select', {
    _cardinality: 'many', _choices: [{ id: a, label: '远景' }, { id: b, label: '长镜头' }],
  })
  const duration = mkPropDef('时长', 'number', { _unit: '秒' })
  const status = mkPropDef('状态', 'select', { _choices: [{ id: a, label: '完成' }] })
  const date = mkPropDef('日期', 'date')
  const tag = mkTagBlock('镜头')
  for (const def of [set, status, duration, date]) declareField(tag, def.id)
  const result = (text: string, def: typeof date, value: unknown, evidence = text) => {
    const item = mkBlock(text)
    const kb = new MemoryKb(new BlockStore([tag, set, status, duration, date, item]))
    const input = batchInput(kb, batchScope(kb, [item.id]), '挂 #镜头')
    const review = parseBatch(input, JSON.stringify({
      fields: [def.id], missing: [],
      rows: [{ id: item.id, match: true, quote: text, values: [{ propId: def.id, value, evidence }] }],
    }))
    return review.rows[0]!.cells[0]!.kind
  }
  assert.equal(result('远景 长镜头', set, [a, b]), 'fill')
  assert.equal(result('远景 长镜头', set, [a, a]), 'skip')
  assert.equal(result('远景 长镜头', set, [a, 'unknown']), 'skip')
  assert.equal(result('远景 长镜头', set, [a, b], '远景'), 'skip')
  for (const example of ['镜头尚未完成', '无法完成', '未能完成', '已完成，但复核未能完成']) {
    assert.equal(result(example, status, a, '完成'), 'skip', example)
  }
  assert.equal(result('已完成', status, a), 'fill')
  assert.equal(result('2026-02-29', date, '2026-02-29'), 'skip')
  assert.equal(result('明天', date, '2026-12-18'), 'skip')
  assert.equal(result('2026-12-17', date, '2026-12-17'), 'fill')
  for (const text of ['无法改期到 2026-12-17', '2026-12-17（暂定）', '可能在 2026-12-17']) {
    assert.equal(result(text, date, '2026-12-17', '2026-12-17'), 'skip', text)
  }
  for (const text of ['2 至 3 秒', '2~3 秒', '3 秒或 5 秒', '3 分钟', '3 秒半', '约 3 秒', '3 秒左右', '3',
    '超过 3 秒', '多于 3 秒', '大概 3 秒', '不足 3 秒', '3 秒多', '不超过 3 秒', '3 秒（待确认）']) {
    assert.equal(result(text, duration, 3), 'skip', text)
  }
  assert.equal(result('镜头 5，长 2.5 秒', duration, 5, '5 秒'), 'skip')
  assert.equal(result('镜头 5，长 2.5 秒', duration, 2.5, '2.5 秒'), 'fill')
})

test('写入已落盘且回执查询也断线时，界面结果为未知，重开能按原键核对', async t => {
  const f = fixture(t)
  const send = f.writer.send
  f.writer.send = (request, check) => {
    if (!check) assert.equal(send(request, false).status, 'committed')
    throw new Error('disconnected')
  }
  assert.equal((await f.apply()).status, 'unknown')
  assert.equal(f.blocks.undoStack.depth(), 0)
  assert.equal(f.requests.length, 1)
  f.restart()
  assert.equal(reviewedReceipt(f.session(), f.requests[0]!).status, 'committed')
  assert.equal([...f.disk().values()].filter(b => tagIdsOf(b).includes(f.tag.id)).length, 30)
})

test('仅属性变化可以本地刷新，正文或定义变化不得复用原推断', () => {
  const f = sample(3)
  const previous = f.review()
  f.kb.tx(tx => tx.setProp(f.ids[1]!, f.duration.id, 0))
  const refreshed = refreshBatch(f.input(), previous)
  assert.ok(refreshed)
  const current = refreshed.rows[1]!.cells.find(cell => cell.def.id === f.duration.id)
  assert.equal(current?.kind, 'keep')
  assert.equal(current?.value, 0)
  assert.equal(batchPlan(refreshed, new Set()).fills.has(f.duration.id), false)
  f.kb.tx(tx => tx.patch(f.ids[1]!, b => { b.content = mkBlock('新的正文').content }))
  assert.equal(refreshBatch(f.input(), previous), null)
  const g = sample(3)
  const original = g.review()
  g.kb.tx(tx => tx.setProp(g.duration.id, '_unit', '分钟'))
  assert.equal(refreshBatch(g.input(), original), null)
})

test('准备索引时原文变动，紧邻提交的复核使整批失效', async t => {
  const f = fixture(t)
  f.writer.store = createWorkspaceStore({
    kind: 'test', consumes: 'rows', clear: async () => {},
    commit: async () => assert.fail('ordinary commit'),
  }, {
    plan: async () => {
      f.kb.tx(tx => tx.patch(f.ids[2]!, b => { b.content = mkBlock('已修改的正文').content }))
      return null
    },
    onError: () => assert.fail('unexpected index failure'),
  })
  assert.deepEqual(await f.apply(), { status: 'conflict', ids: [f.ids[2]] })
  assert.equal(f.requests.length, 0)
})

test('批改后同步改值，即使编辑器没有更新撤销栈，卡片也不能回退这次手填', async t => {
  const f = fixture(t)
  const result = await f.apply()
  assert.equal(result.status, 'applied')
  f.kb.tx(tx => tx.setProp(f.ids[2]!, f.duration.id, 42))
  assert.equal(await result.undo(), false)
  assert.equal(f.items[2]!.props?.[f.duration.id], 42)
})

test('100 与 10,000 块库打开相同选区只查所选 ID，提示词字节数相同，超限不截断发送', () => {
  const f = sample(3)
  const size = (n: number) => {
    const store = new BlockStore([...structuredClone(f.ws.blocks), ...Array.from({ length: n - f.ws.blocks.length }, () => mkBlock('private'))])
    const kb = new MemoryKb(store)
    const reads: string[] = []
    const scope = batchScope({ get(id) { reads.push(id); return store.find(id) } }, f.ids)
    assert.deepEqual([...new Set(reads)], f.ids)
    const { prompt } = batchInput(kb, scope, '挂 #镜头')
    assert.ok(!prompt.user.includes('private'))
    return Buffer.byteLength(prompt.system + prompt.user)
  }
  assert.equal(size(100), size(10000))
  f.items[0]!.content = mkBlock('长'.repeat(801)).content
  assert.throws(f.input)
  assert.throws(() => batchInput(f.kb, f.scope, '挂 #镜头 和 #其它'))
})
