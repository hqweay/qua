/**
 * **资产没到齐时提示什么的判据**：「还不在桶里」和「在桶里却读不出」必须分成两句。
 *
 * 后者是「对象在、内容读不出」唯一会被看见的地方——上传侧只看名字，发现不了。
 * 这条若退化成合成一句「没拉全」，那个状态就重新变成静默的。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertAssetSyncSucceeded, assetGapNoticesOf } from '../src/core/sync/asset-gaps.ts'
import { tEvery } from '../src/core/infra/msg.ts'

test('只有「还不在桶里」⇒ 只提这一句', () => {
  assert.deepEqual(assetGapNoticesOf({ ok: true, uploaded: 0, downloaded: 0, missing: ['a', 'b'], unreadable: [] }), [
    { key: 'ui.sync.assetsMissing', args: { n: '2' }, hashes: ['a', 'b'] },
  ])
})

test('只有「在桶里却读不出」⇒ 单独一句，不和前一句混在一起', () => {
  assert.deepEqual(assetGapNoticesOf({ ok: true, uploaded: 0, downloaded: 0, missing: [], unreadable: ['x'] }), [
    { key: 'ui.sync.assetsUnreadable', args: { n: '1' }, hashes: ['x'] },
  ])
})

test('两种都有 ⇒ 两句都提，先「还不在」后「读不出」', () => {
  const notices = assetGapNoticesOf({ ok: true, missing: ['a'], unreadable: ['x', 'y'] })
  assert.deepEqual(
    notices.map((n) => n.key),
    ['ui.sync.assetsMissing', 'ui.sync.assetsUnreadable'],
  )
  assert.equal(notices[1]?.args.n, '2')
})

test('没有缺口、主进程报错、没有桥 ⇒ 一句都不提，也不抛', () => {
  assert.deepEqual(assetGapNoticesOf({ ok: true, missing: [], unreadable: [] }), [])
  assert.deepEqual(assetGapNoticesOf({ ok: false, error: 'no-library' }), [])
  assert.deepEqual(assetGapNoticesOf(undefined), [])
})

test('未轮到的只报待检查，不冒充缺失或不可读，下一轮清空后不残留', () => {
  const waiting = { key: 'ui.sync.assetsDeferred', args: { n: '3' } }
  assert.deepEqual(assetGapNoticesOf({ ok: true, deferredCount: 3 }), [waiting])
  assert.deepEqual(assetGapNoticesOf({ ok: true, missing: ['a'], unreadable: ['b'], deferredCount: 3 }), [
    { key: 'ui.sync.assetsMissing', args: { n: '1' }, hashes: ['a'] },
    { key: 'ui.sync.assetsUnreadable', args: { n: '1' }, hashes: ['b'] },
    waiting,
  ])
  for (const count of [undefined, null, 0, -1, 1.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '3', true]) {
    assert.deepEqual(assetGapNoticesOf({ ok: true, deferredCount: count }), [])
  }
})

test('按同一个去重后的引用序列计数和定位，已弹出的警告不随原数组变化', () => {
  const missing = ['ABC', 'abc', null, 'def', '']
  const notices = assetGapNoticesOf({ ok: true, missing })
  missing.length = 0
  assert.deepEqual(notices, [{ key: 'ui.sync.assetsMissing', args: { n: '2' }, hashes: ['abc', 'def'] }])
})

test('不可读提示提醒先保留原件副本，不指导删除存储中的附件', () => {
  for (const text of tEvery('ui.sync.assetsUnreadable')) {
    assert.match(text, /副本|copy/i)
    assert.doesNotMatch(text, /删除|删掉|delete/i)
  }
})

test('资产传输 IPC 失败不等于零缺口成功，保留原因并拒绝错误回执', () => {
  assert.doesNotThrow(() => assertAssetSyncSucceeded({ ok: true, missing: ['a'] }))
  assert.throws(() => assertAssetSyncSucceeded({ ok: false, error: 'network down' }), /network down/)
  assert.throws(() => assertAssetSyncSucceeded(undefined), /invalid asset sync response/)
})
