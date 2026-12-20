import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  aggregateQuotaGroups,
  QuotaLoadQueue,
  type QuotaAggregateEntry,
  type QuotaProviderTarget,
} from '../src/core/ai/quota-aggregate.ts'
import {
  makeUnavailableQuota,
  type QuotaSnapshot,
  type QuotaWindow,
} from '../src/core/ai/quota.ts'

const CHECKED = '2026-12-20T10:00:00.000Z'

const target = (
  configId: string,
  providerName: string,
  providerKey: string,
  disabled = false,
): QuotaProviderTarget => ({
  configId,
  providerName,
  providerKey,
  ...(disabled ? { disabled: true } : {}),
})

const snapshot = (
  over: Partial<QuotaSnapshot> = {},
): QuotaSnapshot => ({
  checkedAt: CHECKED,
  windows: [{ id: 'five_hour', kind: 'session', usedPercent: 10, resetsAt: '2026-12-20T15:00:00.000Z' }],
  account: { email: 'a@example.com', plan: 'Plus' },
  ...over,
})

const done = (t: QuotaProviderTarget, snap: QuotaSnapshot): QuotaAggregateEntry => ({
  target: t,
  phase: 'done',
  snapshot: snap,
})

test('汇总分组：当前配置组优先，其他组按配置原顺序稳定；不同账号分组不混合', () => {
  const a = target('a', 'Codex A', 'codex')
  const b = target('b', 'OpenCode Go', 'opencode')
  const c = target('c', 'Codex B', 'codex')
  const d = target('d', 'HTTP 网关', 'http:http://localhost:11434')
  const entries: QuotaAggregateEntry[] = [
    done(a, snapshot({ account: { email: 'one@codex.test', plan: 'Plus' } })),
    done(b, snapshot({ account: { email: 'two@opencode.test' } })),
    done(c, snapshot({ account: { email: 'three@codex.test', plan: 'Pro' } })),
    { target: d, phase: 'loading' },
  ]
  const groups = aggregateQuotaGroups(entries, 'c')
  assert.deepEqual(groups.map((g) => [g.providerName, g.current, g.phase]), [
    ['Codex B', true, 'done'],
    ['Codex A', false, 'done'],
    ['OpenCode Go', false, 'done'],
    ['HTTP 网关', false, 'loading'],
  ])
  assert.equal(groups.length, 4, '不同确认账号不合并')
  // 当前配置切换只换优先组，其余顺序稳定
  const next = aggregateQuotaGroups(entries, 'b')
  assert.deepEqual(next.map((g) => g.providerName), ['OpenCode Go', 'Codex A', 'Codex B', 'HTTP 网关'])
  assert.equal(aggregateQuotaGroups([], 'a').length, 0)
})

test('汇总去重：同一已确认账户的相同窗口合并取最新读取；不同账户/不同服务商不合并', () => {
  const w1: QuotaWindow = { id: 'primary', kind: 'session', usedPercent: 10, windowDurationMins: 300 }
  const w2: QuotaWindow = { id: 'primary', kind: 'session', usedPercent: 10, windowDurationMins: 300 }
  const t1 = target('c1', 'Codex One', 'codex')
  const t2 = target('c2', 'Codex Two', 'codex')
  const merged = aggregateQuotaGroups(
    [
      done(t1, snapshot({ checkedAt: '2026-12-20T10:00:00.000Z', windows: [w1], account: { email: 'Same@Example.com', plan: 'Plus' } })),
      done(t2, snapshot({ checkedAt: '2026-12-20T10:01:00.000Z', windows: [{ ...w2, usedPercent: 22 }], account: { email: 'same@example.com', plan: 'Plus' } })),
    ],
    'c2',
  )
  assert.equal(merged.length, 1)
  assert.equal(merged[0]!.current, true)
  assert.deepEqual(merged[0]!.configIds, ['c1', 'c2'])
  assert.equal(merged[0]!.windows.length, 1)
  assert.equal(merged[0]!.windows[0]!.usedPercent, 22, '同窗口保留较新的读取')
  assert.equal(merged[0]!.snapshot?.account?.email, 'Same@Example.com')

  // 不同确认账号即使窗口完全相同也不合并
  const otherAccount = aggregateQuotaGroups(
    [
      done(t1, snapshot({ windows: [w1], account: { email: 'a@example.com' } })),
      done(t2, snapshot({ windows: [{ ...w2 }], account: { email: 'b@example.com' } })),
    ],
    null,
  )
  assert.equal(otherAccount.length, 2)
  assert.deepEqual(otherAccount.map((g) => g.windows.length), [1, 1])

  // 不同 providerKey（不同服务商）即使邮箱相同也不合并
  const otherProvider = aggregateQuotaGroups(
    [
      done(target('c1', 'Codex', 'codex'), snapshot({ account: { email: 'same@example.com' } })),
      done(target('c2', 'Claude', 'claude'), snapshot({ account: { email: 'same@example.com' } })),
    ],
    null,
  )
  assert.equal(otherProvider.length, 2)

  // 无确认账户身份的窗口不得跨配置去重
  const unconfirmed = aggregateQuotaGroups(
    [
      done(t1, snapshot({ windows: [w1], account: undefined })),
      done(t2, snapshot({ windows: [{ ...w2 }], account: undefined })),
    ],
    null,
  )
  assert.equal(unconfirmed.length, 2)
})

test('汇总窗口：模型作用域保留并标明，相同作用域同窗口去重；部分失败独立保留', () => {
  const t1 = target('c1', 'Claude A', 'claude')
  const t2 = target('c2', 'Claude B', 'claude')
  const t3 = target('c3', 'Codex', 'codex')
  const scoped: QuotaWindow = {
    id: 'seven_day_fable',
    kind: 'weekly',
    scope: 'Fable',
    usedPercent: 30,
    resetsAt: '2026-12-27T00:00:00.000Z',
    windowDurationMins: 10080,
  }
  const groups = aggregateQuotaGroups(
    [
      done(t1, snapshot({
        windows: [{ id: 'five_hour', kind: 'session', usedPercent: 5 }, scoped],
        account: { email: 'claude@example.com' },
      })),
      done(t2, snapshot({
        windows: [scoped, { id: 'five_hour', kind: 'session', usedPercent: 5 }],
        account: { email: 'claude@example.com' },
      })),
      done(t3, makeUnavailableQuota(CHECKED, 'probeFailed', 'timeout')),
    ],
    null,
  )
  assert.equal(groups.length, 2)
  assert.deepEqual(groups[0]!.windows.map((w) => [w.id, w.scope]), [
    ['five_hour', undefined],
    ['seven_day_fable', 'Fable'],
  ])
  assert.equal(groups[1]!.providerName, 'Codex')
  assert.equal(groups[1]!.windows.length, 0)
  assert.deepEqual(groups[1]!.snapshot?.unavailable, { reason: 'probeFailed', code: 'timeout' })
})

test('汇总停用标记：全部成员停用才算停用', () => {
  const t1 = target('c1', 'Codex', 'codex', true)
  const t2 = target('c2', 'Codex 2', 'codex', true)
  const t3 = target('c3', 'Codex 3', 'codex', false)
  const allDisabled = aggregateQuotaGroups(
    [done(t1, snapshot({ account: { email: 'a@example.com' } })), done(t2, snapshot({ account: { email: 'a@example.com' } }))],
    null,
  )
  assert.equal(allDisabled[0]!.disabled, true)
  const mixed = aggregateQuotaGroups(
    [done(t1, snapshot({ account: { email: 'a@example.com' } })), done(t3, snapshot({ account: { email: 'a@example.com' } }))],
    null,
  )
  assert.equal(mixed[0]!.disabled, false)
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

test('读取队列：并发上限、按配置去重、刷新跳过在途、过期响应丢弃', async () => {
  const gates = new Map<string, ReturnType<typeof deferred<QuotaSnapshot>>>()
  const calls: string[] = []
  const changes: string[] = []
  const queue = new QuotaLoadQueue({
    limit: 2,
    load: (configId) => {
      calls.push(configId)
      const gate = deferred<QuotaSnapshot>()
      gates.set(configId, gate)
      return gate.promise
    },
    onChange: (configId) => changes.push(configId),
    now: () => Date.parse(CHECKED),
  })
  queue.setTargets(['a', 'b', 'c', 'd'])
  queue.ensureLoaded()
  assert.deepEqual(calls, ['a', 'b'], '首批只启动并发上限 2 个')
  assert.equal(queue.isLoading(), true)
  queue.ensureLoaded()
  queue.refreshAll()
  assert.deepEqual(calls, ['a', 'b'], '加载/排队中不重复请求')

  gates.get('a')!.resolve(snapshot({ account: { email: 'a@example.com' } }))
  await flush()
  assert.deepEqual(calls, ['a', 'b', 'c'], '完成后补位下一个')
  gates.get('b')!.resolve(snapshot({ account: { email: 'b@example.com' } }))
  await flush()
  assert.deepEqual(calls, ['a', 'b', 'c', 'd'])
  assert.deepEqual(queue.entry('a')?.phase, 'done')
  assert.equal(queue.entry('a')?.snapshot?.account?.email, 'a@example.com')
  gates.get('c')!.resolve(snapshot({ account: { email: 'c@example.com' } }))
  gates.get('d')!.resolve(snapshot({ account: { email: 'd@example.com' } }))
  await flush()
  assert.equal(queue.isLoading(), false)

  // 刷新会清旧快照并只重读非在途项
  const beforeRefresh = calls.length
  queue.refreshAll()
  assert.equal(calls.length, beforeRefresh + 2, '已完成的 a/b 重读')
  assert.deepEqual(calls.slice(beforeRefresh), ['a', 'b'])
  assert.equal(queue.entry('a')?.snapshot, undefined, '刷新清旧快照')
  assert.equal(queue.entry('a')?.phase, 'loading')
  gates.get('a')!.resolve(snapshot({ account: { email: 'a@example.com' } }))
  gates.get('b')!.resolve(snapshot({ account: { email: 'b@example.com' } }))
  await flush()
  assert.equal(queue.entry('a')?.phase, 'done')
  assert.ok(changes.includes('a'))
})

test('读取队列：移除并重新加入同一配置后，旧请求响应被丢弃', async () => {
  const gates: Array<ReturnType<typeof deferred<QuotaSnapshot>>> = []
  const calls: string[] = []
  const queue = new QuotaLoadQueue({
    limit: 2,
    load: (configId) => {
      calls.push(configId)
      const gate = deferred<QuotaSnapshot>()
      gates.push(gate)
      return gate.promise
    },
    now: () => Date.parse(CHECKED),
  })
  queue.setTargets(['a'])
  queue.ensureLoaded()
  assert.deepEqual(calls, ['a'])
  const oldGate = gates[0]!
  queue.setTargets([])
  queue.setTargets(['a'])
  queue.ensureLoaded()
  assert.deepEqual(calls, ['a', 'a'])
  const newGate = gates[1]!
  oldGate.resolve(snapshot({ account: { email: 'stale@example.com' } }))
  await flush()
  assert.equal(queue.entry('a')?.phase, 'loading', '被移除前的旧请求不能落盘')
  newGate.resolve(snapshot({ account: { email: 'fresh@example.com' } }))
  await flush()
  assert.equal(queue.entry('a')?.snapshot?.account?.email, 'fresh@example.com')
  queue.dispose()
})

test('读取队列：失败组独立落为失败快照，不影响其他成功组', async () => {
  const queue = new QuotaLoadQueue({
    limit: 2,
    load: (configId) => {
      if (configId === 'bad') return Promise.reject(new Error('boom'))
      return Promise.resolve(snapshot({ account: { email: `${configId}@example.com` } }))
    },
    now: () => Date.parse(CHECKED),
  })
  queue.setTargets(['good', 'bad'])
  queue.ensureLoaded()
  await flush()
  const good = queue.entry('good')
  const bad = queue.entry('bad')
  assert.equal(good?.phase, 'done')
  assert.equal(good?.snapshot?.account?.email, 'good@example.com')
  assert.equal(bad?.phase, 'done')
  assert.deepEqual(bad?.snapshot?.windows, [])
  assert.deepEqual(bad?.snapshot?.unavailable, { reason: 'probeFailed', code: 'unexpected' })
  assert.equal(bad?.snapshot?.checkedAt, CHECKED)

  // 已失败/完成的组不会因 ensureLoaded 重复请求；显式刷新才重读
  let loads = 0
  const counting = new QuotaLoadQueue({
    limit: 1,
    load: () => {
      loads += 1
      return Promise.resolve(snapshot())
    },
    now: () => Date.parse(CHECKED),
  })
  counting.setTargets(['x'])
  counting.ensureLoaded()
  await flush()
  counting.ensureLoaded()
  assert.equal(loads, 1)
  counting.refreshAll()
  await flush()
  assert.equal(loads, 2)
  counting.dispose()
})
