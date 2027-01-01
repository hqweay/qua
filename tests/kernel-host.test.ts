import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { createKernelClient } from '../src/app/kernel-client.ts'
import { KernelHost } from '../src/kernel/host.ts'
import { openSession, saveContent } from '../src/kernel/library/session.ts'
import { libraryId } from '../src/core/identity/library.ts'
import { mkBlock } from '../src/core/model/model.ts'
import { diff } from '../src/core/kb/diff.ts'
import { createDeviceStore, createLibrarySettingsPort, LIBRARY_STATE_KEY } from '../src/core/storage/device.ts'
import type { StoragePort } from '../src/core/storage/port.ts'
import { workspaceToRowWrites } from '../src/core/storage/db-rows.ts'
import { WORKSPACE_VERSION } from '../src/core/storage/shape.ts'

interface Reply {
  type: 'reply'
  id: string
  ok: boolean
  result?: any
  error?: { code: string; message: string }
}

async function fixture(t: TestContext, blocks = [mkBlock('seed')]) {
  const dir = mkdtempSync(join(tmpdir(), 'qua-kernel-host-'))
  const id = libraryId()
  const seed = blocks[0]!
  const opened = openSession(dir, { expectId: id })
  assert.equal(opened.status, 'ok')
  const session = opened.session
  saveContent(
    session,
    workspaceToRowWrites({ version: WORKSPACE_VERSION, blocks, savedAt: 1, activeId: seed.id }),
    { replace: true },
  )
  session.close()

  const host = new KernelHost()
  const started = await host.start({ id, dir, name: 'host-test' })
  assert.equal(started.hello.libraryId, id)
  const events: Record<string, any[]> = { a: [], b: [] }
  host.attachClient({ id: 'win-a', post: (m) => events.a!.push(m), close: () => {} })
  host.attachClient({ id: 'win-b', post: (m) => events.b!.push(m), close: () => {} })
  let seq = 0
  const ask = async (client: string, body: Record<string, unknown>): Promise<Reply> => {
    const reply = (await host.handleRequest(client, { id: `r${++seq}`, ...body })) as Reply
    assert.ok(reply)
    return reply
  }
  await ask('win-a', { op: 'subscribe' })
  await ask('win-b', { op: 'subscribe' })
  await ask('win-a', { op: 'call', method: 'ftsRebuild', args: [] })
  t.after(async () => {
    await host.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  return { host, id, seed, events, ask, dir }
}

test('冷启动重建期间可握手，关系批查在派生表就绪后返回持久化的标签提及', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qua-index-boot-'))
  const id = libraryId()
  const opened = openSession(dir, { expectId: id })
  assert.equal(opened.status, 'ok')
  const blocks = [mkBlock('first'), mkBlock('second'), mkBlock('third')]
  blocks[1]!.content.push({ t: 'ref', id: 'mention', to: blocks[0]!.id, flavor: 'tag' })
  saveContent(opened.session, workspaceToRowWrites({
    version: WORKSPACE_VERSION, blocks, savedAt: 1, activeId: blocks[0]!.id,
  }), { replace: true })
  opened.session.close()
  const host = new KernelHost()
  await host.start({ id, dir })
  t.after(async () => {
    await host.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  const call = async (method: string, args: unknown[] = []) => {
    const reply = await host.handleRequest('test', { id: method, op: 'call', method, args })
    assert.ok(reply?.ok)
    return reply.result as { ready?: boolean; status?: string; rows?: { from_id: string; kind: string; count: number }[] }
  }
  await nextTurn()
  assert.equal((await call('derivedStatus')).ready, false)
  const relations = () => call('relations', [[blocks[0]!.id]])
  assert.deepEqual(await relations(), { status: 'ok', ready: false, rows: [] })
  for (let i = 0; i <= blocks.length && !(await call('derivedStatus')).ready; i++) await nextTurn()
  assert.equal((await call('ftsStatus')).status, 'building')
  const hello = await host.handleRequest('test', { id: 'h', op: 'hello' })
  assert.ok(hello?.ok)
  assert.equal((hello.result as { libraryId: string }).libraryId, id)
  assert.equal((await call('ftsRebuild')).status, 'ready')
  assert.equal((await call('derivedStatus')).ready, true)
  const refs = await relations()
  assert.equal(refs.ready, true)
  assert.deepEqual(refs.rows?.map((r) => [r.from_id, r.kind, r.count]), [[blocks[1]!.id, 'tagMention', 1]])
})

test('宿主契约：唯一写者提交成功后广播，提交方不回放；读面命中落盘行', async (t) => {
  const { events, seed, ask } = await fixture(t)
  const added = mkBlock('added')
  const tx = await ask('win-a', {
    op: 'tx',
    ops: diff([], [added]),
    meta: { origin: 'user', undo: { mode: 'entry', kind: 'other' } },
  })
  assert.equal(tx.ok, true)
  assert.equal(tx.result.recorded, true)
  assert.equal(events.a!.filter((e) => e.type === 'event' && e.event === 'change').length, 0, '提交方不回放自己的变更')
  const changes = events.b!.filter((e) => e.type === 'event' && e.event === 'change')
  assert.equal(changes.length, 1, '其他订阅面实时收到一次变更')
  assert.ok(changes[0]!.body.ops.some((op: any) => op.e === 'block' && op.id === added.id))

  const read = await ask('win-b', { op: 'call', method: 'blocks', args: [[added.id]] })
  assert.equal(read.ok, true)
  assert.equal(read.result.status, 'ok')
  assert.equal(read.result.rows.blocks.length, 1)
  assert.equal(read.result.rows.blocks[0].id, added.id)
  const seedRead = await ask('win-b', { op: 'call', method: 'blocks', args: [[seed.id]] })
  assert.equal(seedRead.result.rows.blocks.length, 1)
})

test('宿主权威查询：query / queryPage 由内核统一求值，渲染层只消费命中', async (t) => {
  const { ask } = await fixture(t)
  const another = mkBlock('seed two')
  const tx = await ask('win-a', {
    op: 'tx',
    ops: diff([], [another]),
    meta: { origin: 'user', undo: { mode: 'entry', kind: 'other' } },
  })
  assert.ok(tx.ok)
  const spec = { where: { text: 'seed' } }
  const all = await ask('win-b', { op: 'call', method: 'query', args: [spec, {}] })
  assert.equal(all.ok, true)
  assert.equal(all.result.status, 'ok')
  assert.equal(all.result.hits.length, 2)
  assert.equal(new Set(all.result.hits.map((h: { blockId: string }) => h.blockId)).size, 2)
  const first = await ask('win-b', { op: 'call', method: 'queryPage', args: [spec, {}, null, 1] })
  assert.equal(first.ok, true)
  assert.equal(first.result.status, 'ok')
  assert.equal(first.result.hits.length, 1)
  assert.equal(typeof first.result.next, 'string')
  const second = await ask('win-b', {
    op: 'call',
    method: 'queryPage',
    args: [spec, {}, first.result.next, 1],
  })
  assert.equal(second.ok, true)
  assert.equal(second.result.hits.length, 1)
  assert.equal(second.result.next, null)
  assert.notEqual(second.result.hits[0].blockId, first.result.hits[0].blockId)
})

test('内核 queryPage：沿候选流分页，不重复不跳过且与完整查询同序', async (t) => {
  const { ask, seed, host } = await fixture(t)
  const added = [mkBlock('seed one'), mkBlock('seed two'), mkBlock('seed three')]
  const tx = await ask('win-a', {
    op: 'tx',
    ops: diff([], added),
    meta: { origin: 'user', undo: { mode: 'entry', kind: 'other' } },
  })
  assert.equal(tx.ok, true)
  await (host as unknown as { ensureDerived(): Promise<void> }).ensureDerived()
  const spec = { where: { text: 'seed' } }
  const all = await ask('win-b', { op: 'call', method: 'query', args: [spec, {}] })
  assert.equal(all.ok, true)
  const allIds = all.result.hits.map((h: { blockId: string }) => h.blockId)
  assert.ok(allIds.includes(seed.id), '完整查询包含种子块')
  const paged: string[] = []
  let after: string | null = null
  for (let i = 0; i < 10; i++) {
    const page = await ask('win-b', { op: 'call', method: 'queryPage', args: [spec, {}, after, 1] })
    assert.equal(page.ok, true)
    assert.equal(page.result.status, 'ok')
    if (i === 0) assert.match(String(page.result.next), /^p:/, '无排序分页走内核候选流游标')
    paged.push(...page.result.hits.map((h: { blockId: string }) => h.blockId))
    after = page.result.next
    if (after === null) break
  }
  assert.deepEqual(paged, allIds)
  assert.equal(new Set(paged).size, paged.length)
})

test('内核 queryPage：无命中的稀疏候选按页有界推进，不一次扫完', async (t) => {
  const { ask, seed, host } = await fixture(t)
  const blocks = Array.from({ length: 900 }, (_, i) => mkBlock(`bulk ${i}`, { created: 1000 + i }))
  const tx = await ask('win-a', {
    op: 'tx',
    ops: diff([], blocks),
    meta: { origin: 'user', undo: { mode: 'entry', kind: 'other' } },
  })
  assert.equal(tx.ok, true)
  await (host as unknown as { ensureDerived(): Promise<void> }).ensureDerived()
  const excludeIds = [seed.id, ...blocks.map((b) => b.id)]
  const spec = { where: { not: { is: 'NOPE' } } }
  const first = await ask('win-b', { op: 'call', method: 'queryPage', args: [spec, { excludeIds }, null, 10] })
  assert.equal(first.result.status, 'ok')
  assert.deepEqual(first.result.hits, [], '前两页候选都被排除，本页尚无命中')
  assert.match(String(first.result.next), /^p:/, '预算耗尽返回候选游标，不伪装成到底')
  const second = await ask('win-b', { op: 'call', method: 'queryPage', args: [spec, { excludeIds }, first.result.next, 10] })
  assert.equal(second.result.status, 'ok')
  assert.deepEqual(second.result.hits, [])
  assert.equal(second.result.next, null, '候选到尾部后由调用方收到到底')
})

test('内核 queryPage：排序查询按候选预算分步扫描，扫完返回全局排序结果', async (t) => {
  const { ask, host } = await fixture(t)
  const blocks = Array.from({ length: 900 }, (_, i) => mkBlock(`sort ${i}`, { created: 1000 + i }))
  const tx = await ask('win-a', {
    op: 'tx',
    ops: diff([], blocks),
    meta: { origin: 'user', undo: { mode: 'entry', kind: 'other' } },
  })
  assert.equal(tx.ok, true)
  await (host as unknown as { ensureDerived(): Promise<void> }).ensureDerived()
  const spec = { where: { not: { is: 'NOPE' } }, sort: [{ by: 'created', dir: 'desc' }] }
  const full = await ask('win-b', { op: 'call', method: 'query', args: [spec, {}] })
  assert.equal(full.result.status, 'ok')
  const expected = full.result.hits.map((h: { blockId: string }) => h.blockId)
  const got: string[] = []
  let after: string | null = null
  let scanSteps = 0
  for (let i = 0; i < 20; i++) {
    const page = await ask('win-b', { op: 'call', method: 'queryPage', args: [spec, {}, after, 100] })
    assert.equal(page.result.status, 'ok')
    assert.equal(page.result.total, page.result.hits.length === 0 ? undefined : expected.length)
    if (page.result.hits.length === 0) scanSteps += 1
    got.push(...page.result.hits.map((h: { blockId: string }) => h.blockId))
    after = page.result.next
    if (after === null) break
  }
  assert.ok(scanSteps >= 1, '超过一次预算的候选流应先返回扫描游标')
  assert.deepEqual(got, expected)
  assert.equal(new Set(got).size, got.length)
})

test('内核 queryPage：热态非法游标返回 bad-args，不静默落回整集求值', async (t) => {
  const { ask, host } = await fixture(t)
  await (host as unknown as { ensureDerived(): Promise<void> }).ensureDerived()
  const spec = { where: { not: { is: 'NOPE' } } }
  const page = await ask('win-b', { op: 'call', method: 'queryPage', args: [spec, {}, 'legacy-block-id-cursor', 10] })
  assert.equal(page.ok, true)
  assert.equal(page.result.status, 'bad-args')
})

test('内核 queryPage：排序扫描游标过期/未完成页游标返回 bad-args，不静默重扫', async (t) => {
  const { ask, host } = await fixture(t)
  const blocks = Array.from({ length: 900 }, (_, i) => mkBlock(`stale ${i}`, { created: 1000 + i }))
  const tx = await ask('win-a', {
    op: 'tx',
    ops: diff([], blocks),
    meta: { origin: 'user', undo: { mode: 'entry', kind: 'other' } },
  })
  assert.equal(tx.ok, true)
  await (host as unknown as { ensureDerived(): Promise<void> }).ensureDerived()
  const spec = { where: { not: { is: 'NOPE' } }, sort: [{ by: 'created', dir: 'desc' }] }
  const first = await ask('win-b', { op: 'call', method: 'queryPage', args: [spec, {}, null, 100] })
  assert.equal(first.result.status, 'ok')
  assert.match(String(first.result.next), /^s:.*:scan:/, '首次返回扫描游标')
  const token = String(first.result.next).split(':')[1]
  const premature = await ask('win-b', {
    op: 'call',
    method: 'queryPage',
    args: [spec, {}, `s:${token}:page:0`, 100],
  })
  assert.equal(premature.result.status, 'bad-args', '扫描未完成时页游标无效')
  const unknown = await ask('win-b', {
    op: 'call',
    method: 'queryPage',
    args: [spec, {}, 's:missing:page:0', 100],
  })
  assert.equal(unknown.result.status, 'bad-args', '过期/未知排序 token 不得静默重开扫描')
})

test('内核 queryPage：排序 + limit 只保留 top-K，终页后扫描状态释放', async (t) => {
  const { ask, host } = await fixture(t)
  const blocks = Array.from({ length: 900 }, (_, i) => mkBlock(`topk ${i}`, { created: 1000 + i }))
  const tx = await ask('win-a', {
    op: 'tx',
    ops: diff([], blocks),
    meta: { origin: 'user', undo: { mode: 'entry', kind: 'other' } },
  })
  assert.equal(tx.ok, true)
  await (host as unknown as { ensureDerived(): Promise<void> }).ensureDerived()
  const spec = { where: { not: { is: 'NOPE' } }, sort: [{ by: 'created', dir: 'desc' }], limit: 5 }
  const full = await ask('win-b', { op: 'call', method: 'query', args: [spec, {}] })
  assert.equal(full.result.status, 'ok')
  const expected = full.result.hits.map((h: { blockId: string }) => h.blockId)
  assert.equal(expected.length, 5)
  const got: string[] = []
  let after: string | null = null
  let terminalCursor: string | null = null
  for (let i = 0; i < 10; i++) {
    const page = await ask('win-b', { op: 'call', method: 'queryPage', args: [spec, {}, after, 2] })
    assert.equal(page.result.status, 'ok')
    assert.equal(page.result.total, page.result.hits.length === 0 ? undefined : 5, '总数服从显式 limit')
    got.push(...page.result.hits.map((h: { blockId: string }) => h.blockId))
    if (page.result.next === null) {
      terminalCursor = after
      break
    }
    after = page.result.next
  }
  assert.deepEqual(got, expected)
  assert.ok(terminalCursor !== null, '至少经过一次分页游标')
  const stale = await ask('win-b', { op: 'call', method: 'queryPage', args: [spec, {}, terminalCursor, 2] })
  assert.equal(stale.result.status, 'bad-args', '终页已释放扫描状态，旧游标显式失效')
})

test('内核 queryPage：无排序游标绑定查询作用域，换条件/换上下文/重放均显式失效', async (t) => {
  const { ask, host } = await fixture(t)
  const added = [mkBlock('seed one'), mkBlock('seed two')]
  const tx = await ask('win-a', {
    op: 'tx',
    ops: diff([], added),
    meta: { origin: 'user', undo: { mode: 'entry', kind: 'other' } },
  })
  assert.equal(tx.ok, true)
  await (host as unknown as { ensureDerived(): Promise<void> }).ensureDerived()
  const spec = { where: { text: 'seed' } }
  const first = await ask('win-b', { op: 'call', method: 'queryPage', args: [spec, {}, null, 1] })
  assert.equal(first.result.status, 'ok')
  assert.match(String(first.result.next), /^p:/, '无排序分页返回绑定作用域的游标')
  const otherSpec = await ask('win-b', {
    op: 'call',
    method: 'queryPage',
    args: [{ where: { text: 'one' } }, {}, first.result.next, 1],
  })
  assert.equal(otherSpec.result.status, 'bad-args', '换条件后旧游标不得继续扫')
  const otherCtx = await ask('win-b', {
    op: 'call',
    method: 'queryPage',
    args: [spec, { excludeIds: [added[0]!.id] }, first.result.next, 1],
  })
  assert.equal(otherCtx.result.status, 'bad-args', '换上下文后旧游标不得继续扫')
  const second = await ask('win-b', { op: 'call', method: 'queryPage', args: [spec, {}, first.result.next, 1] })
  assert.equal(second.result.status, 'ok')
  const replay = await ask('win-b', { op: 'call', method: 'queryPage', args: [spec, {}, first.result.next, 1] })
  assert.equal(replay.result.status, 'bad-args', '推进后的旧游标不得重放')
})

test('内核 queryPage：模型写入后旧分页游标显式失效（写边界统一清查询状态）', async (t) => {
  const { ask, seed, host } = await fixture(t)
  const added = [mkBlock('seed one'), mkBlock('seed two')]
  const tx = await ask('win-a', {
    op: 'tx',
    ops: diff([], added),
    meta: { origin: 'user', undo: { mode: 'entry', kind: 'other' } },
  })
  assert.equal(tx.ok, true)
  await (host as unknown as { ensureDerived(): Promise<void> }).ensureDerived()
  const spec = { where: { not: { is: 'NOPE' } } }
  const first = await ask('win-b', { op: 'call', method: 'queryPage', args: [spec, {}, null, 1] })
  assert.equal(first.result.status, 'ok')
  assert.match(String(first.result.next), /^p:/)
  const another = mkBlock('seed three')
  const write = await ask('win-a', {
    op: 'tx',
    ops: diff([], [another]),
    meta: { origin: 'user', undo: { mode: 'entry', kind: 'other' } },
  })
  assert.equal(write.ok, true)
  const stale = await ask('win-b', { op: 'call', method: 'queryPage', args: [spec, {}, first.result.next, 1] })
  assert.equal(stale.result.status, 'bad-args', '模型换代后旧游标不得静默续扫')
  assert.ok(seed.id)
})

test('宿主契约：资产入库广播 invalidate assets（别的窗口据此重取资产索引）', async (t) => {
  const { events, ask } = await fixture(t)
  const bytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4])
  const res = await ask('win-a', {
    op: 'call',
    method: 'assetPut',
    args: [bytes.buffer, 'image/png'],
  })
  assert.equal(res.ok, true)
  assert.equal(res.result.status, 'ok')
  assert.equal(res.result.meta.size, bytes.byteLength)
  const invalidations = events.b!.filter(
    (e) => e.type === 'event' && e.event === 'invalidate' && e.body.topics.includes('assets'),
  )
  assert.equal(invalidations.length, 1, '其他订阅面实时收到资产变更通知')
  const before = events.a!.length
  const refused = await ask('win-b', { op: 'call', method: 'assetPut', args: ['not-bytes', 'image/png'] })
  assert.equal(refused.ok, true)
  assert.equal(refused.result.status, 'bad-args')
  assert.equal(events.a!.length, before, '失败调用不广播')
})

test('宿主契约：撤销/重做由宿主账本执行并广播 op；动作袋按 action 合并', async (t) => {
  const { events, ask } = await fixture(t)
  const added = mkBlock('undo-me')
  const tx = await ask('win-a', {
    op: 'tx',
    ops: diff([], [added]),
    meta: { origin: 'user', undo: { mode: 'action', action: 'act-1' } },
  })
  assert.ok(tx.ok)
  const finished = await ask('win-a', { op: 'undo/action-finish', action: 'act-1', kind: 'other' })
  assert.equal(finished.ok, true)
  const before = events.a!.length
  const undo = await ask('win-b', { op: 'undo' })
  assert.equal(undo.ok, true)
  assert.ok(undo.result.ops.some((op: any) => op.e === 'block' && op.id === added.id))
  const seen = events.a!.slice(before).filter((e) => e.event === 'change')
  assert.equal(seen.length, 1, 'undo 广播一笔变更到其他订阅面（不含发起 undo 的面）')
  const redo = await ask('win-a', { op: 'redo' })
  assert.equal(redo.ok, true)
  assert.ok(redo.result.ops.length > 0)
})

test('编辑收尾只更新原动作的重做时间，写盘和跨窗广播照常，主动改时间仍独占一步', async (t) => {
  const { seed, ask, events } = await fixture(t)
  const typed = { ...seed, content: mkBlock('seed한').content }
  const stamped = { ...typed, modified: seed.modified + 100 }
  const deliberate = { ...stamped, modified: seed.modified + 200 }
  const read = async () => {
    const row = (await ask('win-b', { op: 'call', method: 'blocks', args: [[seed.id]] })).result.rows.blocks[0]
    return { content: JSON.parse(row.content), modified: row.modified }
  }
  const tx = async (before: typeof seed, after: typeof seed, undo: unknown) => {
    const res = await ask('win-a', { op: 'tx', ops: diff([before], [after]), meta: { origin: 'user', undo } })
    assert.ok(res.ok)
    return res.result.recorded
  }
  const step = async (op: 'undo' | 'redo', expected: typeof seed) => {
    const res = await ask('win-a', { op })
    assert.ok(res.ok)
    assert.deepEqual(await read(), { content: expected.content, modified: expected.modified })
    return res.result.ops
  }
  const action = 'commit-ko'
  await tx(seed, typed, { mode: 'action', action })
  await ask('win-a', { op: 'undo/action-finish', action, kind: 'other', standalone: false })
  const boundary = await tx(typed, stamped, { mode: 'finish-edit', action, block: seed.id })
  assert.deepEqual(await read(), { content: typed.content, modified: stamped.modified })
  assert.deepEqual(events.b!.filter((e) => e.event === 'change').at(-1).body.ops, diff([typed], [stamped]))
  await tx(stamped, deliberate, { mode: 'entry', kind: 'other' })
  await step('undo', stamped)
  await step('undo', seed)
  const redone = await step('redo', stamped)
  assert.deepEqual(redone[0].value, { content: typed.content, modified: stamped.modified })
  await step('redo', deliberate)
  assert.equal(boundary, false)
})

test('机器 API 占用旧别名时拒绝 UI undo，释放后可重试且落盘不丢 owner', async (t) => {
  const a = mkBlock('A', { props: { _aliases: ['old'] } })
  a.id = 'alias-owner-a'
  const b = mkBlock('B', { props: { _aliases: ['other'] } })
  b.id = 'alias-owner-b'
  const { id, dir, events, ask } = await fixture(t, [a, b])
  const dbAliases = () => {
    const opened = openSession(dir, { expectId: id })
    assert.equal(opened.status, 'ok')
    try {
      return (opened.session.db.prepare('select name, block from BlockAlias order by name').all() as {
        name: string
        block: string
      }[]).map(({ name, block }) => ({ name, block }))
    } finally {
      opened.session.close()
    }
  }
  const readAliases = async (blockId: string): Promise<string[]> => {
    const result = await ask('win-a', {
      op: 'api/invoke',
      envelope: { command: 'core.api/get-block', args: { block: { id: blockId } } },
    })
    assert.equal(result.ok, true)
    assert.equal(result.result.ok, true)
    assert.equal(result.result.result.exists, true)
    return result.result.result.block.aliases
  }

  const uiRename = await ask('win-a', {
    op: 'tx',
    ops: [{ e: 'prop', block: a.id, name: '_aliases', op: 'set', value: ['new'], at: 1 }],
    meta: { origin: 'user', undo: { mode: 'entry', kind: 'other' } },
  })
  assert.equal(uiRename.ok, true)
  const machineRename = await ask('win-b', {
    op: 'api/invoke',
    envelope: { command: 'core.api/update-block', args: { block: { id: b.id }, aliases: ['old'] } },
  })
  assert.equal(machineRename.ok, true)
  assert.equal(machineRename.result.ok, true)
  assert.deepEqual(dbAliases(), [
    { name: 'new', block: a.id },
    { name: 'old', block: b.id },
  ])

  const changesBeforeUndo = events.b!.filter((event) => event.event === 'change')
  const revisionBeforeUndo = changesBeforeUndo.at(-1)!.body.rev
  const blockedUndo = await ask('win-b', { op: 'undo' })
  assert.equal(blockedUndo.ok, true)
  assert.deepEqual(blockedUndo.result.ops, [], '冲突 undo 应无操作返回，历史条目留在栈上')
  assert.equal(blockedUndo.result.rev, revisionBeforeUndo)
  assert.equal(events.b!.filter((event) => event.event === 'change').length, changesBeforeUndo.length)
  assert.deepEqual(await readAliases(a.id), ['new'])
  assert.deepEqual(await readAliases(b.id), ['old'])
  assert.deepEqual(dbAliases(), [
    { name: 'new', block: a.id },
    { name: 'old', block: b.id },
  ])

  const releaseAlias = await ask('win-b', {
    op: 'api/invoke',
    envelope: { command: 'core.api/update-block', args: { block: { id: b.id }, aliases: ['other'] } },
  })
  assert.equal(releaseAlias.ok, true)
  assert.equal(releaseAlias.result.ok, true)
  const retriedUndo = await ask('win-a', { op: 'undo' })
  assert.equal(retriedUndo.ok, true)
  assert.ok(retriedUndo.result.ops.length > 0, '冲突解除后原 UI undo 条目可重试')
  assert.deepEqual(await readAliases(a.id), ['old'])
  assert.deepEqual(await readAliases(b.id), ['other'])
  assert.deepEqual(dbAliases(), [
    { name: 'old', block: a.id },
    { name: 'other', block: b.id },
  ])
  const retriedRedo = await ask('win-b', { op: 'redo' })
  assert.equal(retriedRedo.ok, true)
  assert.ok(retriedRedo.result.ops.length > 0)
  assert.deepEqual(await readAliases(a.id), ['new'])
  assert.deepEqual(await readAliases(b.id), ['other'])
  assert.deepEqual(dbAliases(), [
    { name: 'new', block: a.id },
    { name: 'other', block: b.id },
  ])
})

test('软删块仍占用别名：API 与直达 tx 应拒绝认领并允许恢复原块', async (t) => {
  const a = mkBlock('A')
  a.id = 'soft-alias-parent'
  const owner = mkBlock('nested owner', { props: { _aliases: ['old'] } })
  owner.id = 'soft-alias-owner'
  a.children = [owner]
  const b = mkBlock('B', { props: { _aliases: ['other'] } })
  b.id = 'soft-alias-claimant'
  const { id, dir, events, ask } = await fixture(t, [a, b])
  const softDelete = await ask('win-a', {
    op: 'tx',
    ops: [{ e: 'block', op: 'exist', id: a.id, state: 'deleted', at: 42 }],
    meta: { origin: 'user', undo: { mode: 'entry', kind: 'other' } },
  })
  assert.equal(softDelete.ok, true)

  const before = events.b!.filter((event) => event.event === 'change').length
  const apiClaim = await ask('win-b', {
    op: 'api/invoke',
    envelope: { command: 'core.api/update-block', args: { block: { id: b.id }, aliases: [' OLD '] } },
  })
  assert.equal(apiClaim.ok, true)
  assert.equal(apiClaim.result.ok, false)
  assert.equal(apiClaim.result.error.code, 'alias-conflict')
  const ensureTagClaim = await ask('win-b', {
    op: 'api/invoke',
    envelope: { command: 'core.api/ensure-tag', args: { name: 'old' } },
  })
  assert.equal(ensureTagClaim.ok, true)
  assert.equal(ensureTagClaim.result.ok, false)
  assert.equal(ensureTagClaim.result.error.code, 'alias-conflict')

  const directClaim = await ask('win-b', {
    op: 'tx',
    ops: [{ e: 'prop', block: b.id, name: '_aliases', op: 'set', value: ['old'], at: 43 }],
    meta: { origin: 'user', undo: { mode: 'entry', kind: 'other' } },
  })
  assert.equal(directClaim.ok, false, 'Host 应向直接 tx 调用方报告落盘失败')
  assert.equal(directClaim.error?.code, 'apply-failed')
  assert.equal(events.b!.filter((event) => event.event === 'change').length, before)

  const undoAfterRejectedTx = await ask('win-a', { op: 'undo' })
  assert.equal(undoAfterRejectedTx.ok, true)
  assert.ok(undoAfterRejectedTx.result.ops.some((op: any) => op.e === 'block' && op.id === a.id && op.state === 'present'), '冲突 tx 不应留下撤销历史')
  const redoSoftDelete = await ask('win-a', { op: 'redo' })
  assert.equal(redoSoftDelete.ok, true)
  assert.ok(redoSoftDelete.result.ops.some((op: any) => op.e === 'block' && op.id === a.id && op.state === 'deleted'))

  const restore = await ask('win-a', {
    op: 'tx',
    ops: [
      { e: 'prop', block: owner.id, name: '_aliases', op: 'set', value: ['new'], at: 44 },
      { e: 'prop', block: b.id, name: '_aliases', op: 'set', value: ['old'], at: 44 },
    ],
    meta: { origin: 'user', undo: { mode: 'entry', kind: 'other' } },
  })
  assert.equal(restore.ok, true, '同一笔先让名再认领应通过预检')
  assert.ok(restore.result.changes.length > 0)

  const revived = await ask('win-a', {
    op: 'tx',
    ops: [{ e: 'block', op: 'exist', id: a.id, state: 'present', at: 44 }],
    meta: { origin: 'user', undo: { mode: 'entry', kind: 'other' } },
  })
  assert.equal(revived.ok, true)
  const opened = openSession(dir, { expectId: id })
  assert.equal(opened.status, 'ok')
  try {
    const aliases = (opened.session.db.prepare('select name, block from BlockAlias order by name').all() as {
      name: string
      block: string
    }[]).map(({ name, block }) => ({ name, block }))
    assert.deepEqual(aliases, [{ name: 'new', block: owner.id }, { name: 'old', block: b.id }])
  } finally {
    opened.session.close()
  }
})

test('同批 purge 释放软删地址后允许另一个块认领', async (t) => {
  const owner = mkBlock('A', { props: { _aliases: ['old'] } })
  owner.id = 'purged-alias-owner'
  const claimant = mkBlock('B', { props: { _aliases: ['other'] } })
  claimant.id = 'purged-alias-claimant'
  const { id, dir, ask } = await fixture(t, [owner, claimant])
  const deleted = await ask('win-a', {
    op: 'tx',
    ops: [{ e: 'block', id: owner.id, op: 'exist', state: 'deleted', at: 51 }],
    meta: { origin: 'user', undo: { mode: 'entry', kind: 'other' } },
  })
  assert.equal(deleted.ok, true)
  const releaseAndClaim = await ask('win-b', {
    op: 'tx',
    ops: [
      { e: 'prop', block: claimant.id, name: '_aliases', op: 'set', value: ['old'], at: 52 },
      { e: 'block', id: owner.id, op: 'exist', state: 'purged', at: 52 },
    ],
    meta: { origin: 'user', undo: { mode: 'none' }, purged: [owner.id] },
  })
  assert.equal(releaseAndClaim.ok, true)
  const opened = openSession(dir, { expectId: id })
  assert.equal(opened.status, 'ok')
  try {
    const aliases = opened.session.db.prepare('select name,block from BlockAlias order by name').all() as {
      name: string
      block: string
    }[]
    assert.deepEqual(aliases.map(({ name, block }) => ({ name, block })), [
      { name: 'old', block: claimant.id },
    ])
    assert.equal(opened.session.db.prepare('select id from Block where id=?').get(owner.id), undefined)
  } finally {
    opened.session.close()
  }
})

test('宿主契约：失效订阅与机器接口共用宿主；未知调用零副作用', async (t) => {
  const { events, ask } = await fixture(t)
  const settings = await ask('win-a', { op: 'call', method: 'settings/set', args: ['probe', 'v1'] })
  assert.equal(settings.ok, true)
  const invalidations = events.b!.filter((e) => e.event === 'invalidate' && e.body.topics.includes('settings'))
  assert.equal(invalidations.length, 1)
  const readSetting = await ask('win-b', { op: 'call', method: 'settings/get', args: ['probe'] })
  assert.equal(readSetting.result.value, 'v1')

  const before = events.b!.length
  const bad = await ask('win-a', { op: 'call', method: 'no-such-method', args: [] })
  assert.equal(bad.ok, false)
  assert.equal(bad.error?.code, 'unknown-method')
  assert.equal(events.b!.length, before, '失败调用不广播')

  const api = await ask('win-b', {
    op: 'api/invoke',
    envelope: { command: 'core.api/find-blocks', args: { kind: 'page' } },
  })
  assert.equal(api.ok, true)
  assert.equal(api.result.ok, true)
})

test('库 settings：双窗口只合入各自变更格，保留快速记录与无关状态', async (t) => {
  const { ask } = await fixture(t)
  const initial = {
    quickNoteLast: { journal: 'note-before' },
    folded: { 'page-a': true },
    bodyFolded: {},
    pageMode: 'outline',
  }
  const seeded = await ask('win-a', {
    op: 'call',
    method: 'settings/set',
    args: [LIBRARY_STATE_KEY, JSON.stringify(initial)],
  })
  assert.equal(seeded.result.ok, true)
  const bytes = (failFirst = false): StoragePort => {
    let shouldFail = failFirst
    return {
      kind: 'test',
      consumes: 'bytes',
      load: async () => ({ status: 'empty' }),
      commit: async (batch) => {
        if (shouldFail) {
          shouldFail = false
          return { ok: false, error: 'local byte save failed' }
        }
        return { ok: true, savedAt: batch.savedAt }
      },
      clear: async () => {},
      settle: async () => {},
    }
  }
  const windowStore = (client: string, failFirst = false) => createDeviceStore(bytes(failFirst), createLibrarySettingsPort({
    getSetting: async (key) => (await ask(client, { op: 'call', method: 'settings/get', args: [key] })).result,
    setSetting: async (key, value, changes) => (await ask(client, {
      op: 'call',
      method: 'settings/set',
      args: [key, value, ...(changes === undefined ? [] : [changes])],
    })).result,
  }))
  const storeA = windowStore('win-a', true)
  const storeB = windowStore('win-b')
  const fromA = await storeA.load()
  const fromB = await storeB.load()
  assert.equal(fromA.prefs.quickNoteLast.journal, 'note-before')
  assert.equal(fromB.prefs.quickNoteLast.journal, 'note-before', '两窗从同一库状态加载')

  fromA.prefs.quickNoteLast = { journal: 'note-a' }
  fromA.folded = {}
  assert.equal((await storeA.save(fromA)).ok, false, '本机字节失败要如实报错')

  fromB.prefs.quickNoteLast = { ...fromB.prefs.quickNoteLast, 'block-b': 'note-b' }
  fromB.folded = { ...fromB.folded, 'page-b': true }
  fromB.prefs.pageMode = 'document'
  assert.equal((await storeB.save(fromB)).ok, true)

  fromA.prefs.quickNoteLast = { journal: 'note-before' }
  assert.equal((await storeA.save(fromA)).ok, true, '库写成功的前次失败后仍可重试')

  const merged = await windowStore('win-a').load()
  assert.deepEqual(merged.prefs.quickNoteLast, { journal: 'note-before', 'block-b': 'note-b' }, 'A 的回撤和 B 的新增都保留')
  assert.deepEqual(merged.folded, { 'page-b': true }, 'A 的真实清除生效，B 的新折叠保留')
  assert.equal(merged.prefs.pageMode, 'document', '普通标量变更合入')

  const noChange = await storeB.save(fromB)
  assert.equal(noChange.ok, true, '窗口退出时重复保存成功')
  const afterExit = await windowStore('win-a').load()
  assert.deepEqual(afterExit.prefs.quickNoteLast, { journal: 'note-before', 'block-b': 'note-b' }, '无关退出保存仍不能丢快速记录')
  assert.deepEqual(afterExit.folded, { 'page-b': true })
})

test('宿主契约：整份替换把内容、模型与派生索引一起换掉', async (t) => {
  const { events, seed, ask } = await fixture(t)
  const next = mkBlock('fresh')
  const replaced = await ask('win-a', {
    op: 'call',
    method: 'replaceWorkspace',
    args: [{ version: WORKSPACE_VERSION, blocks: [next], activeId: next.id, savedAt: 2 }],
  })
  assert.equal(replaced.ok, true)
  assert.equal(replaced.result.status, 'ok')
  const oldRead = await ask('win-b', { op: 'call', method: 'blocks', args: [[seed.id]] })
  assert.equal(oldRead.result.rows.blocks.length, 0, '旧内容不再存在')
  const newRead = await ask('win-b', { op: 'call', method: 'blocks', args: [[next.id]] })
  assert.equal(newRead.result.rows.blocks.length, 1)
  const roots = await ask('win-b', { op: 'call', method: 'roots', args: [] })
  assert.deepEqual(roots.result.ids, [next.id])
  assert.ok(events.b!.some((e) => e.event === 'invalidate' && e.body.topics.includes('derived')))
})

test('宿主契约：新库第一次整份写入后，上下级与引用索引自己建好，不用等重启', async (t) => {
  const { ask } = await fixture(t)
  const first = mkBlock('新库的第一块')
  const tx = await ask('win-a', {
    op: 'tx',
    ops: diff([], [first]),
    meta: { replace: true, origin: 'machine', undo: { mode: 'none' } },
  })
  assert.equal(tx.ok, true)
  let ready = false
  for (let i = 0; i < 100 && !ready; i++) {
    ready = (await ask('win-a', { op: 'call', method: 'derivedStatus', args: [] })).result.ready
    if (!ready) await new Promise((r) => setTimeout(r, 20))
  }
  assert.equal(ready, true)
  const rows = await ask('win-a', { op: 'call', method: 'indexRows', args: [[first.id]] })
  assert.equal(rows.result.rows.length, 1)
})

test('面侧客户端对真宿主：整份替换与整库备份都办得成（不只是单边测过）', async (t) => {
  const { host } = await fixture(t)
  let deliver: (m: unknown) => void = () => {}
  const client = createKernelClient({
    post: (m) => void host.handleRequest('win-a', m as never).then((r) => deliver(r)),
    onMessage: (cb) => (deliver = cb),
    close: () => {},
  })
  const next = mkBlock('fresh')
  const replaced = await client.replaceWorkspace({ version: WORKSPACE_VERSION, blocks: [next], activeId: next.id, savedAt: 2 })
  assert.equal(replaced?.status, 'ok')
  const backup = await client.backupLibrary('before-reset')
  assert.equal(backup?.status, 'ok')
  assert.match(String(backup?.path), /before-reset/)
})

test('宿主 SQLite：旧自动化只准同步机器重放，保值不执行；日常写仍拒绝且整批不落盘', async (t) => {
  const { seed, ask } = await fixture(t)
  const legacy = { enabled: true, triggers: ['manual'], steps: [{ cmd: 'old-command', args: { value: 'retained' } }] }
  const ops = [
    { e: 'prop', block: seed.id, name: 'fixture-common', op: 'set', value: 'kept', at: 2 },
    { e: 'prop', block: seed.id, name: '_automation', op: 'set', value: legacy, at: 2 },
  ]
  for (const meta of [{ origin: 'user' }, { origin: 'machine' }, { origin: 'user', replay: 'sync', undo: { mode: 'none' } }]) {
    const rejected = await ask('win-a', { op: 'tx', ops, meta })
    assert.equal(rejected.ok, false, '不得把一般用户/机器写伪装成同步')
    assert.match(rejected.error?.message ?? '', /invalid value for system prop "_automation"/)
    const r = await ask('win-b', { op: 'call', method: 'blocks', args: [[seed.id]] })
    assert.ok(!r.result.rows.props.some((p: Record<string, unknown>) => p.name === 'fixture-common'))
  }
  const meta = { origin: 'machine', replay: 'sync', undo: { mode: 'none' } }
  const accepted = await ask('win-a', { op: 'tx', ops, meta })
  assert.equal(accepted.ok, true, JSON.stringify(accepted.error))
  assert.equal(accepted.result.recorded, false)
  assert.deepEqual(accepted.result.extraOps, [])
  const r = await ask('win-b', { op: 'call', method: 'blocks', args: [[seed.id]] })
  const rows = r.result.rows.props as Record<string, unknown>[]
  assert.deepEqual(JSON.parse(String(rows.find((p) => p.name === '_automation')?.value)), legacy)
  assert.equal(JSON.parse(String(rows.find((p) => p.name === 'fixture-common')?.value)), 'kept')
})
