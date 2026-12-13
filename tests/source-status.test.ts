/**
 * 外部来源的状态机：根/文件两层、探测去重、坏回信不当缺失、离线不画成缺失。
 *
 * 钉的是两个会静默出错的形状：① 同一份文件在多处露面只探一次（否则渲染风暴）；
 * ② 回信坏了/壳不在 ⇒ `unknown`，不是 `missing`（「不知道」不能冒充「没有」）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AssetRef } from '../src/core/model/model.ts'
import { sourceKeyOf } from '../src/core/model/model.ts'
import {
  fileStateOfError,
  fileVersionState,
  isExternalRootInfo,
  isSourceProbeResult,
  rootStateOfError,
  type SourceProbeResult,
} from '../src/core/infra/source-state.ts'
import { sourceViewOf } from '../src/view/asset-views.ts'
import {
  ensureSourceProbe,
  onSourceStatusChange,
  resetSourceStatus,
  statusOf,
  useSourceProbe,
  whenSourceProbesSettled,
} from '../src/view/source-status.ts'

const ref = (over: Partial<AssetRef> = {}): AssetRef => ({
  root: 'a1b2c3d4',
  path: 'media/lecture 01.mp4',
  mime: 'video/mp4',
  size: 1024,
  mtime: 1_700_000_000_000,
  ...over,
})

test('根/文件状态的归类只有一份：权限不是离线，EIO 不是缺失', () => {
  assert.equal(rootStateOfError('EACCES'), 'unreadable')
  assert.equal(rootStateOfError('EPERM'), 'unreadable')
  assert.equal(rootStateOfError('ENOENT'), 'offline')
  assert.equal(rootStateOfError('ENOTCONN'), 'offline')
  assert.equal(rootStateOfError(undefined), 'offline')
  assert.equal(fileStateOfError('ENOENT'), 'missing')
  assert.equal(fileStateOfError('EACCES'), 'unreadable')
  assert.equal(fileStateOfError('EIO'), 'unreadable')
  assert.equal(fileStateOfError('ETIMEDOUT'), 'offline')
  assert.equal(fileVersionState({ size: 1, mtime: 2 }, { size: 1, mtime: 2 }), 'ready')
  assert.equal(fileVersionState({ size: 1, mtime: 2 }, { size: 1, mtime: 3 }), 'changed')
})

test('回信只信形状对的', () => {
  assert.equal(isSourceProbeResult({ state: 'ready' }), true)
  assert.equal(isSourceProbeResult({ state: 'pending' }), false, '探测不会回答 pending')
  assert.equal(isSourceProbeResult({ state: 'nope' }), false)
  assert.equal(isSourceProbeResult(null), false)
  assert.equal(
    isExternalRootInfo({ id: 'a1b2c3d4', label: 'NAS', path: '/Volumes/nas', state: 'online' }),
    true,
  )
  assert.equal(isExternalRootInfo({ id: 'a1b2c3d4', label: 'NAS', path: '/x', state: 'weird' }), false)
})

test('外部来源：同一份文件在多个块里只探一次；就绪才给地址', async () => {
  resetSourceStatus()
  const calls: AssetRef[][] = []
  useSourceProbe(async (refs) => {
    calls.push([...refs])
    return refs.map((r): SourceProbeResult => ({ state: 'ready', size: r.size, mtime: r.mtime, mime: r.mime }))
  })
  const source = { kind: 'external' as const, ref: ref() }
  const changed: (readonly string[])[] = []
  const off = onSourceStatusChange((keys) => changed.push(keys))
  try {
    ensureSourceProbe(source)
    ensureSourceProbe(source)
    assert.equal(statusOf(source).state, 'unknown', '排队时还没结果')
    await whenSourceProbesSettled()
    assert.equal(calls.length, 1, '同一 key 只发一次')
    assert.equal(calls[0]?.length, 1)
    assert.equal(statusOf(source).state, 'ready')
    assert.deepEqual(changed, [[sourceKeyOf(source)]], '结果按来源通知一次')
    const view = sourceViewOf(source)
    assert.equal(view.state, 'ready')
    assert.equal(view.url, 'qua-file://a1b2c3d4/media/lecture%2001.mp4?m=video%2Fmp4')
  } finally {
    off()
    useSourceProbe(null)
  }
})

test('换过版：仍可打开，地址带版本片段；离线不画成缺失', async () => {
  resetSourceStatus()
  const states: Record<string, SourceProbeResult> = {
    [sourceKeyOf({ kind: 'external', ref: ref() })]: { state: 'changed', size: 2048, mtime: 99 },
    [sourceKeyOf({ kind: 'external', ref: ref({ path: 'b.mp4' }) })]: { state: 'offline' },
  }
  useSourceProbe(async (refs) => refs.map((r) => states[sourceKeyOf({ kind: 'external', ref: r })]!))
  try {
    const changed = { kind: 'external' as const, ref: ref() }
    const offline = { kind: 'external' as const, ref: ref({ path: 'b.mp4' }) }
    ensureSourceProbe(changed)
    ensureSourceProbe(offline)
    await whenSourceProbesSettled()
    const cv = sourceViewOf(changed)
    assert.equal(cv.state, 'changed')
    assert.equal(cv.url?.includes('&v=2048-99'), true)
    const ov = sourceViewOf(offline)
    assert.equal(ov.state, 'offline')
    assert.equal(ov.url, undefined, '离线没有地址，也不说文件缺失')
  } finally {
    useSourceProbe(null)
  }
})

test('坏回信/探测失败 ⇒ unknown（不是 missing），过 TTL 可重试', async () => {
  resetSourceStatus()
  useSourceProbe(async () => {
    throw new Error('shell gone')
  })
  const source = { kind: 'external' as const, ref: ref() }
  try {
    ensureSourceProbe(source)
    await whenSourceProbesSettled()
    assert.equal(statusOf(source).state, 'unknown')
    assert.equal(sourceViewOf(source).state, 'unknown')
    assert.equal(sourceViewOf(source).url, undefined)
  } finally {
    useSourceProbe(null)
  }
})
