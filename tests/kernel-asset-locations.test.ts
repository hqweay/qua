import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { libraryId } from '../src/core/identity/library.ts'
import { sha256Hex, type AssetMeta } from '../src/core/infra/assets.ts'
import { t } from '../src/core/infra/msg.ts'
import { diff } from '../src/core/kb/diff.ts'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import { assetRefsOf, mkPropDef } from '../src/core/props/props.ts'
import { rowsToWorkspace, workspaceToRowWrites, type RawLibraryRows } from '../src/core/storage/db-rows.ts'
import type { AssetLocationRow } from '../src/core/sync/asset-gaps.ts'
import { KernelHost } from '../src/kernel/host.ts'
import { openSession, saveContent } from '../src/kernel/library/session.ts'

const a = 'a'.repeat(64)
const b = 'b'.repeat(64)
const c = 'c'.repeat(64)

async function fixture(ctx: TestContext, blocks: Block[]) {
  const dir = mkdtempSync(join(tmpdir(), 'qua-asset-locations-'))
  const id = libraryId()
  const opened = openSession(dir, { expectId: id })
  assert.equal(opened.status, 'ok')
  saveContent(opened.session, workspaceToRowWrites({
    blocks, savedAt: 1, activeId: blocks[0]!.id,
  }), { replace: true })
  opened.session.close()
  const host = new KernelHost()
  await host.start({ id, dir })
  ctx.after(async () => {
    await host.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  const request = async (body: Record<string, unknown>) => {
    const reply = await host.handleRequest('test', { id: 'r', ...body })
    assert.ok(reply?.ok, JSON.stringify(reply))
    return reply.result
  }
  const call = (method: string, ...args: unknown[]) => request({ op: 'call', method, args })
  const locations = async (hashes: string[], offset = 0) => {
    const result = await call('assetLocations', hashes, offset) as { status: string; rows: AssetLocationRow[] }
    assert.equal(result.status, 'ok')
    return result.rows
  }
  return { request, call, locations }
}

test('内核附件清单同时保留未引用文件和未到的冷块引用，软删能还原，最后引用清除后立即消失', async ctx => {
  const active = mkBlock('当前')
  const parent = mkBlock('资料')
  const child = mkBlock('插图', { props: { _type: 'core/asset', _asset: a } })
  parent.children.push(child)
  const { call, locations, request } = await fixture(ctx, [active, parent])
  const put = await call('assetPut', new Uint8Array([1, 2, 3]).buffer, 'application/octet-stream') as {
    status: string; meta: AssetMeta
  }
  assert.equal(put.status, 'ok')
  const index = () => call('syncAssetIndex')
  const expected = { status: 'ok', rows: [put.meta], referenced: [a] }
  const existence = (state: 'deleted' | 'present') => request({
    op: 'tx', ops: [{ e: 'block', id: parent.id, op: 'exist', state, at: Date.now() }], meta: { origin: 'user' },
  })
  assert.deepEqual(await index(), expected)
  for (const state of ['deleted', 'present'] as const) {
    await existence(state)
    assert.deepEqual(await index(), expected)
    assert.deepEqual(await locations([a]), [{
      hash: a, total: 1, locations: [{ id: child.id, title: '插图', path: '资料', deleted: state === 'deleted' }],
    }])
  }
  await request({ op: 'tx', ops: diff([active, parent], [active]), meta: { origin: 'user' } })
  assert.deepEqual(await index(), { ...expected, referenced: [] })
  assert.deepEqual(await locations([a]), [{ hash: a, total: 0, locations: [] }])
})

test('内核附件清单只传 64 位地址，其他合法本地引用原样保留，不挡同库文件或回收站引用', async ctx => {
  const field = mkPropDef('附件', 'asset')
  const localKeys = [16, 32, 63, 64, 65].flatMap(n => ['a'.repeat(n), 'B'.repeat(n)])
  const mixed = mkBlock('资料', { props: { [field.id]: localKeys } })
  const bytes = new Uint8Array([4, 9, 16, 25])
  const hash = await sha256Hex(bytes)
  const live = mkBlock([
    { t: 'asset', id: 'local', asset: 'D'.repeat(32) },
    { t: 'asset', id: 'file', asset: hash.toUpperCase(), label: '图纸.png' },
  ])
  const trash = mkBlock('旧图', { props: { _type: 'core/asset', _asset: c.toUpperCase(), _deletedAt: 1234 } })
  const { call, locations } = await fixture(ctx, [field, mixed, live, trash])
  const put = await call('assetPut', bytes.buffer, 'application/octet-stream') as { status: string; meta: AssetMeta }
  assert.equal(put.status, 'ok')
  assert.equal(put.meta.hash, hash)
  const index = await call('syncAssetIndex') as { status: string; rows: AssetMeta[]; referenced: string[] }
  assert.equal(index.status, 'ok')
  assert.deepEqual(index.rows, [put.meta])
  assert.deepEqual(index.referenced.sort(), [a, b, c, hash].sort())
  const [deleted] = await locations([c])
  assert.equal(deleted!.locations[0]!.id, trash.id)
  assert.equal(deleted!.locations[0]!.deleted, true)
  const saved = await call('blocks', [mixed.id]) as { status: string; rows: RawLibraryRows }
  assert.equal(saved.status, 'ok')
  const local = rowsToWorkspace(saved.rows).blocks[0]!.props?.[field.id]
  assert.deepEqual(local, localKeys)
  assert.deepEqual(assetRefsOf(local), localKeys.map(key => key.toLowerCase()))
})

test('附件定位按请求顺序只投影命中的文件名和真实祖先，冷启动包含回收站后代及顶层', async ctx => {
  const page = mkBlock('不应回传的页面正文', { props: { _aliases: ['旅行/相册'], _lists: ['page'] } })
  const parent = mkBlock('日程', { props: { _deletedAt: 1234 } })
  const line = mkBlock([
    { t: 'text', v: '不应回传的行内文字' },
    { t: 'asset', id: 'other', asset: c, label: '不应回传的别件.png' },
    { t: 'asset', id: 'here', asset: a, label: '车票.pdf' },
    { t: 'asset', id: 'again', asset: a, label: '重复.pdf' },
  ])
  page.children.push(parent)
  parent.children.push(line)
  const cover = mkBlock('封面', { props: { _poster: b } })
  const { locations } = await fixture(ctx, [mkBlock('不应回传的当前块'), page, cover])
  const missing = 'd'.repeat(64)
  assert.deepEqual(await locations([b, missing, a]), [
    { hash: b, total: 1, locations: [{ id: cover.id, title: '封面', path: t('ui.query.group.topLevel'), deleted: false }] },
    { hash: missing, total: 0, locations: [] },
    { hash: a, total: 1, locations: [{ id: line.id, title: '车票.pdf', path: '相册 › 日程', deleted: true }] },
  ])
})

test('附件定位同时限制批次和单件页长，跨页无遗漏或重复，超过末尾仍给总数', async ctx => {
  const blocks = Array.from({ length: 23 }, (_, i) => mkBlock([
    { t: 'text', v: '无关正文' }, { t: 'asset', id: String(i), asset: a },
  ]))
  const { locations } = await fixture(ctx, [...blocks].reverse())
  const hashes = Array.from({ length: 20 }, (_, i) => i.toString(16).padStart(64, '0'))
  hashes[0] = a
  const rows = await locations(hashes)
  assert.deepEqual(rows.map(row => row.hash), hashes)
  const first = rows[0]!
  const next = (await locations([a], 20))[0]!
  assert.equal(first.total, 23)
  assert.equal(first.locations.length, 20)
  assert.equal(next.total, 23)
  assert.equal(next.locations.length, 3)
  const all = [...first.locations, ...next.locations]
  assert.deepEqual(all.map(loc => loc.id), blocks.map(block => block.id).sort())
  assert.ok(all.every(loc => loc.path.trim() && loc.title.trim() && !loc.title.includes('无关正文')))
  assert.deepEqual(await locations([a], 45), [{ hash: a, total: 23, locations: [] }])
})

test('内核附件清单区分未开库、已关库和真实空清单，附件定位严格拒绝无效批次和偏移', async ctx => {
  const cold = new KernelHost()
  for (const method of ['syncAssetIndex', 'assetLocations']) {
    const args = method === 'assetLocations' ? [[a], 0] : []
    const reply = await cold.handleRequest('test', { id: method, op: 'call', method, args })
    assert.ok(reply?.ok)
    assert.partialDeepStrictEqual(reply.result, { status: 'error' })
  }
  const { call } = await fixture(ctx, [mkBlock('无附件')])
  assert.deepEqual(await call('syncAssetIndex'), { status: 'ok', rows: [], referenced: [] })
  // 在 fixture 的关库钩子之后调用，不能因旧元数据仍在内存而报告成功。
  ctx.after(async () => {
    assert.partialDeepStrictEqual(await call('syncAssetIndex'), { status: 'error' })
    assert.partialDeepStrictEqual(await call('assetLocations', [a], 0), { status: 'error' })
  })
  assert.deepEqual(await call('syncAssetIndex', []), { status: 'bad-args' })
  for (const args of [
    [], [[a]], [[], 0], [a, 0], [Array(1), 0], [[a, 1], 0], [['bad'], 0], [Array(21).fill(a), 0],
    [[a], -1], [[a], 0.1], [[a], '0'], [[a], NaN], [[a], 2 ** 53], [[a], 0, 1],
  ]) {
    assert.deepEqual(await call('assetLocations', ...args), { status: 'bad-args' })
  }
})
