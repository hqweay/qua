import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isAutomationDef, readAutomation } from '../src/core/automation/automation.ts'
import { systemPropViolation } from '../src/core/props/system-props.ts'
import { applyOps, forestFingerprint } from '../src/core/kb/diff.ts'
import { mkBlock } from '../src/core/model/model.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import type { Op } from '../src/core/kb/types.ts'

const steps = [{ cmd: 'core.props/set-value', args: { target: { ref: 'target' }, propId: 'p', value: 'done' } }]
const legacy = [
  { enabled: true, triggers: ['manual'], steps, shortcut: { slot: 'status', priority: 3 } },
  { enabled: true, triggers: [{ kind: 'prop', prop: 'p', to: 'done' }], steps },
  { enabled: false, triggers: [{ kind: 'tag', tag: 't', on: 'removed' }], steps },
  { enabled: true, triggers: [{ kind: 'child.added', parent: 'p', followRefs: true }], steps },
  { enabled: true, triggers: [{ kind: 'child.added', parent: { is: 'p' } }], steps },
  { enabled: true, triggers: [{ kind: 'prop', prop: 'p' }], branches: [{ steps }] },
]
const current = { enabled: true, triggers: ['manual'], branches: [{ steps }] }
const invalid = [
  'garbage', null, {}, { enabled: 'yes', triggers: ['manual'], branches: [{ steps }] },
  { ...current, triggers: [] }, { ...current, branches: [] },
  { ...current, triggers: ['unknown'] },
  { enabled: true, triggers: [{ kind: 'prop', prop: '' }], steps },
  { enabled: true, triggers: [{ kind: 'tag', tag: 't', on: 'unknown' }], steps },
  { enabled: true, triggers: ['manual'], steps, shortcut: { slot: '', priority: 3 } },
  { enabled: true, triggers: ['manual'], steps: [{ args: {} }] },
  { ...current, branches: [{ steps }, { steps }] },
]
const writeOp = (id: string, value: unknown): Op => ({ e: 'prop', block: id, name: '_automation', op: 'set', value, at: 1 })

test('自动化系统键契约：已知旧形状只可按 JSON 原样重放，不可新写或执行；新版严格合法', () => {
  for (const v of legacy) {
    const raw = JSON.parse(JSON.stringify(v))
    assert.equal(isAutomationDef(raw), false, '遗留格式不可执行')
    assert.notEqual(systemPropViolation('_automation', raw), null, '新写入严格拒绝')
    assert.equal(systemPropViolation('_automation', raw, 'replay'), null, '已知遗留格式可复制')
    const b = mkBlock('legacy')
    const store = new BlockStore([b])
    const kb = new MemoryKb(store)
    const before = forestFingerprint(store.blocks)
    assert.throws(() => kb.tx((tx) => tx.setProp(b.id, '_automation', raw)), /invalid value/)
    assert.equal(forestFingerprint(store.blocks), before)
    applyOps(store.blocks, [writeOp(b.id, raw)])
    assert.deepEqual(b.props?._automation, raw)
    assert.equal(readAutomation(b), null, '原样留存，不启动旧规则')
  }
  assert.equal(isAutomationDef(current), true)
  assert.equal(systemPropViolation('_automation', current), null)
  assert.equal(systemPropViolation('_automation', current, 'replay'), null)
})

test('现代坏定义及不受支持的旧形状仍拒绝；第 39 条坏 op 不应用同批前 39 条', () => {
  const b = mkBlock('atomic')
  const forest = [b]
  const before = forestFingerprint(forest)
  const preceding: Op[] = Array.from({ length: 39 }, (_, i) => ({
    e: 'prop', block: b.id, name: `fixture-${i}`, op: 'set', value: i, at: 1,
  }))
  for (const v of invalid) {
    assert.notEqual(systemPropViolation('_automation', v), null)
    assert.notEqual(systemPropViolation('_automation', v, 'replay'), null)
    assert.throws(() => applyOps(forest, [...preceding, writeOp(b.id, v)]), /op batch rejected at #39.*invalid value for system prop "_automation"/)
    assert.equal(forestFingerprint(forest), before)
  }
  applyOps(forest, [...preceding, writeOp(b.id, legacy[0])])
  assert.deepEqual(b.props?._automation, legacy[0])
  assert.equal(b.props?.['fixture-38'], 38)
  assert.equal(readAutomation(b), null)
})
