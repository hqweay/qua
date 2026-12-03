/**
 * **同步页状态的判据**：每一步只在「前一步成立」时才被考虑。
 *
 * 这一组测试的价值不在「函数返回什么」，而在**顺序**——把「有没有钥匙」
 * 排到「有没有连接器」前面，用户会先被要求生成钥匙，然后才发现连桶都没选。
 * 那种顺序错误在代码里看不出来，只有把整张状态表跑一遍才看得见。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { brokenReasonOf, syncPhaseOf, syncSectionsOf, type SyncFacts } from '../src/core/sync/sync-phase.ts'
import type { ResolveResult } from '../src/core/connectors/connectors.ts'

const OK: ResolveResult = {
  ok: true,
  value: {
    record: { id: 'c1', kind: 's3', name: '桶', config: { bucket: 'b' } },
    secrets: { secretAccessKey: 'SK' },
  },
}
const MISSING: ResolveResult = { ok: false, reason: 'missing' }
const INCOMPLETE: ResolveResult = {
  ok: false,
  reason: 'incomplete',
  issues: [{ field: 'bucket', message: 'connector.error.required' }],
}
const UNKNOWN: ResolveResult = { ok: false, reason: 'unknown-kind', kind: 'future' }

const base: SyncFacts = {
  connectorCount: 1,
  selected: { connectorId: 'c1' },
  resolved: OK,
  hasKeyState: true,
  unlocked: true,
}

test('ready：一切就绪', () => {
  const r = syncPhaseOf(base)
  assert.equal(r.phase, 'ready')
  assert.equal(r.canSync, true)
  assert.equal(r.hint, null)
})

test('no-connector：一条都没有 ⇒ 先建连接器（此时「选哪个」是空问题）', () => {
  const r = syncPhaseOf({ ...base, connectorCount: 0, selected: undefined, resolved: undefined })
  assert.equal(r.phase, 'no-connector')
  assert.equal(r.canSync, false)
  assert.equal(r.hint, 'ui.sync.hint.noConnector')
})

test('no-connector-pick：有连接器但没选', () => {
  const r = syncPhaseOf({ ...base, selected: undefined, resolved: undefined })
  assert.equal(r.phase, 'no-connector-pick')
  assert.equal(r.hint, 'ui.sync.hint.pickConnector')
})

test('connector-broken：选了但解析失败', () => {
  const r = syncPhaseOf({ ...base, resolved: MISSING })
  assert.equal(r.phase, 'connector-broken')
  assert.equal(r.hint, 'ui.sync.hint.connectorBroken')
})

test('no-key：连接器可用但还没生成钥匙', () => {
  const r = syncPhaseOf({ ...base, hasKeyState: false, unlocked: false })
  assert.equal(r.phase, 'no-key')
  assert.equal(r.hint, 'ui.sync.hint.noKey')
})

test('locked：有钥匙但本机没解锁（换机器 / 钥匙串被清）', () => {
  const r = syncPhaseOf({ ...base, unlocked: false })
  assert.equal(r.phase, 'locked')
  assert.equal(r.hint, 'ui.sync.hint.locked')
})

/* ------------------------------------------------------------ 顺序（真正的判据） */

test('顺序：没连接器时，即使也没钥匙，先说「建连接器」', () => {
  const r = syncPhaseOf({ connectorCount: 0, selected: undefined, resolved: undefined, hasKeyState: false, unlocked: false })
  assert.equal(r.phase, 'no-connector', '第一步该说的事，不是第四步的')
})

test('顺序：没选连接器时，即使也没钥匙，先说「选连接器」', () => {
  const r = syncPhaseOf({ connectorCount: 2, selected: undefined, resolved: undefined, hasKeyState: false, unlocked: false })
  assert.equal(r.phase, 'no-connector-pick')
})

test('顺序：连接器坏了时，即使也没钥匙，先说「连接器坏了」', () => {
  const r = syncPhaseOf({ ...base, resolved: INCOMPLETE, hasKeyState: false, unlocked: false })
  assert.equal(r.phase, 'connector-broken', '钥匙晚于连接器 —— 否则用户填完钥匙才发现桶填错了')
})

/* ------------------------------------------------------------ 失败原因要具体 */

test('brokenReasonOf：三种失败分开', () => {
  assert.equal(brokenReasonOf(MISSING), 'missing')
  assert.equal(brokenReasonOf(INCOMPLETE), 'incomplete')
  assert.equal(brokenReasonOf(UNKNOWN), 'unknown-kind')
  assert.equal(brokenReasonOf(OK), null, '可用时没有「坏」的原因')
  assert.equal(brokenReasonOf(undefined), null, '没选不是「坏」')
})

/* ------------------------------------------------------------ 分区可见性 */

test('分区：连接器与钥匙一直显示（换机器后要在这里解锁）', () => {
  for (const phase of ['no-connector', 'no-connector-pick', 'connector-broken', 'no-key', 'locked', 'ready'] as const) {
    const v = syncSectionsOf(phase)
    assert.equal(v.connector, true, `${phase}: 连接器区必须可见`)
    assert.equal(v.key, true, `${phase}: 钥匙区必须可见`)
  }
})

test('分区：只有 ready 时同步动作可点', () => {
  assert.equal(syncSectionsOf('ready').actions, true)
  for (const phase of ['no-connector', 'no-connector-pick', 'connector-broken', 'no-key', 'locked'] as const) {
    assert.equal(syncSectionsOf(phase).actions, false, `${phase}: 不该能点同步`)
  }
})
