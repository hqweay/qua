import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { libraryId } from '../src/core/identity/library.ts'
import { uuidv7Hex } from '../src/core/model/ids.ts'
import { mkBlock } from '../src/core/model/model.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { mkTagBlock, tagIdsOf } from '../src/core/identity/tags.ts'
import { declareField, mkPropDef } from '../src/core/props/props.ts'
import { batchInput, batchScope, batchPlan, parseBatch, changedInputs } from '../src/core/ai/batch.ts'
import { readChatText } from '../src/core/ai/provider.ts'
import { applyBatch, type BatchWriter } from '../src/app/wiring/ai-batch-write.ts'
import { workspaceToRowWrites, rowWritesFor, rowsToWorkspace } from '../src/core/storage/db-rows.ts'
import { createWorkspaceStore } from '../src/core/storage/index.ts'
import { WORKSPACE_VERSION } from '../src/core/storage/shape.ts'
import type { ReviewedWrite } from '../src/core/storage/library-reads.ts'
import { openSession, saveContent, readBlocks } from '../electron/library/session.ts'
import { readSeq } from '../electron/library/sqlite.ts'
import { commitReviewed, reviewedReceipt } from '../electron/library/reviewed.ts'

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
  const mirror = mkBlock('', { props: { _embed: { block: items[0]!.id, view: '' } } })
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
    const r = openSession(dir, { expectId: id, deviceId: 'test-device' })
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
  const seq = readSeq(f.session().db)
  assert.ok(seq > 30)
  assert.equal(commitReviewed(f.session(), f.requests[0]!).status, 'committed')
  assert.equal(readSeq(f.session().db), seq)
  assert.equal(await result.undo(), true)
  assert.deepEqual(f.disk(), before)
  f.restart()
  assert.equal(reviewedReceipt(f.session(), f.requests[0]!).status, 'committed')
  assert.equal(commitReviewed(f.session(), f.requests[0]!).status, 'committed')
  assert.deepEqual(f.disk(), before)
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

test('第十个块的写入报错，库行、日志、回执、撤销和内存全部不变', async t => {
  const f = fixture(t)
  const before = f.disk()
  f.session().db.exec("create trigger fail_write before insert on BlockProperty when new.block = '" + f.ids[9] + "' begin select raise(abort, 'fault'); end")
  assert.equal((await f.apply()).status, 'failed')
  assert.equal(readSeq(f.session().db), 0)
  assert.deepEqual(f.disk(), before)
  assert.equal(f.blocks.undoStack.depth(), 0)
  assert.ok(f.items.every(b => !tagIdsOf(b).length))
  assert.equal(reviewedReceipt(f.session(), f.requests[0]!).status, 'unknown')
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
  assert.equal(readSeq(f.session().db), 0)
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
  f.kb.tx(tx => tx.setProp(f.scope[0]!.via[0]!, '_embed', { block: f.ids[1], view: '' }))
  assert.deepEqual(changedInputs(f.kb, input), f.scope[0]!.via)
})
