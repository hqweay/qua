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
import {
  clearSourceMissing,
  clearSourceMissingForRoot,
  markSourceMissing,
  sourceViewOf,
} from '../src/view/asset-views.ts'
import {
  ensureSourceProbe,
  expireSourceStatuses,
  invalidateRoot,
  onSourceStatusChange,
  resetSourceStatus,
  retrySource,
  statusOf,
  useSourceProbe,
  whenSourceProbesSettled,
} from '../src/view/source-status.ts'
import { externalFileUrl, externalThumbUrl } from '../src/core/infra/assets.ts'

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

test('显式重试绕过 TTL；焦点失效只标脏，重画才再探', async () => {
  resetSourceStatus()
  let answer: SourceProbeResult = { state: 'ready', size: 1, mtime: 1, mime: 'image/png' }
  let calls = 0
  useSourceProbe(async () => {
    calls++
    return [answer]
  })
  const source = { kind: 'external' as const, ref: ref({ mime: 'image/png' }) }
  try {
    ensureSourceProbe(source)
    await whenSourceProbesSettled()
    assert.equal(calls, 1)
    assert.equal(statusOf(source).state, 'ready')

    // TTL 内再画不会重探
    ensureSourceProbe(source)
    await whenSourceProbesSettled()
    assert.equal(calls, 1, 'TTL 内不重复')

    // 用户点「重试」：旧状态继续画（离线封面不闪），动作位进入检查中
    answer = { state: 'offline' }
    retrySource(source)
    assert.equal(statusOf(source).state, 'ready', '旧答案还画着')
    assert.equal(statusOf(source).checking, true)
    assert.equal(sourceViewOf(source).state, 'ready')
    assert.equal(sourceViewOf(source).checking, true)
    await whenSourceProbesSettled()
    assert.equal(calls, 2)
    assert.equal(statusOf(source).state, 'offline')
    assert.equal(statusOf(source).checking, undefined, '结果回来才清掉检查中')

    // 回到前台只标脏；离屏的引用不该被顺手打出去
    const expired = expireSourceStatuses()
    assert.equal(expired, true)
    await whenSourceProbesSettled()
    assert.equal(calls, 2, '标脏本身不发请求')
    ensureSourceProbe(source)
    await whenSourceProbesSettled()
    assert.equal(calls, 3, '重画这一行才再探')
  } finally {
    useSourceProbe(null)
  }
})

test('根重映射：旧答案立刻作废，晚到的旧回信不能盖回来', async () => {
  resetSourceStatus()
  const pending: ((value: SourceProbeResult[]) => void)[] = []
  let calls = 0
  useSourceProbe(() => {
    calls++
    return new Promise<SourceProbeResult[]>((resolve) => pending.push(resolve))
  })
  const source = { kind: 'external' as const, ref: ref() }
  try {
    ensureSourceProbe(source)
    while (calls === 0) await Promise.resolve()
    assert.equal(statusOf(source).state, 'pending')

    invalidateRoot(ref().root)
    assert.equal(statusOf(source).state, 'unknown', '换根后旧答案作废')

    // 旧探测这时才回来：序号已被删，必须丢弃
    pending[0]!([{ state: 'offline' }])
    await whenSourceProbesSettled()
    assert.equal(statusOf(source).state, 'unknown')
  } finally {
    useSourceProbe(null)
  }
})

test('取字节失败的上锁：恢复动作能撤掉；撤根一次清一组', async () => {
  resetSourceStatus()
  useSourceProbe(async (refs) =>
    refs.map((r): SourceProbeResult => ({ state: 'ready', size: r.size, mtime: r.mtime, mime: r.mime })),
  )
  const a = { kind: 'external' as const, ref: ref({ path: 'lock-a.png', mime: 'image/png' }) }
  const b = { kind: 'external' as const, ref: ref({ path: 'lock-b.png', mime: 'image/png' }) }
  try {
    ensureSourceProbe(a)
    ensureSourceProbe(b)
    await whenSourceProbesSettled()
    markSourceMissing(a)
    markSourceMissing(b)
    assert.equal(sourceViewOf(a).state, 'missing', '取字节失败比探测结果更硬')
    clearSourceMissing(a)
    assert.equal(sourceViewOf(a).state, 'ready', '撤锁后回到探测答案')
    clearSourceMissingForRoot(a.ref.root)
    assert.equal(sourceViewOf(b).state, 'ready')
  } finally {
    useSourceProbe(null)
  }
})

test('封面/字节地址都带同一个版本片段', () => {
  const r = ref()
  assert.equal(
    externalThumbUrl(r, { size: 1024, mtime: 1_700_000_000_000 }),
    'qua-thumb://file/a1b2c3d4/media/lecture%2001.mp4?v=1024-1700000000000',
  )
  assert.equal(
    externalFileUrl(r, { size: 1024, mtime: 1_700_000_000_000 }).includes('&v=1024-1700000000000'),
    true,
  )
})
