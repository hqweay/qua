/**
 * **汇总来源的写命令**（`core.props/set-rollup` 背后的 `setPropRollup`）。
 *
 * 钉住的口径：
 *   · 只对 `number` 定义成立——别的 kind 拒绝写入（写了也没有读路径）；
 *   · 落盘的是**归一后的规格**，不是调用方原样对象；坏形状静默拒绝，不写半格；
 *   · `_format` 跟着来源走：比率＝`progress`，统计＝摘掉；摘来源（手填）不动格式；
 *   · 换走 `number` 时来源一起摘（不留「被静默忽略的来源」）；切回 `number` 不丢进度格式。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/core/index.ts'
import { mkPropDef, readRollup, ROLLUP_PROP } from '../src/core/index.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { propsCommands } from '../src/app/commands/props.ts'
import type { PropsDeps } from '../src/app/commands/types.ts'

const harness = (blocks: Block[]) => {
  const store = new BlockStore(blocks)
  const kb = new MemoryKb(store)
  const deps: PropsDeps = {
    kb,
    write: (_blockId, mutate) => mutate(),
    run: (fn) => {
      const r = kb.tx(fn)
      return { ops: r.ops, result: r.result }
    },
    toast: () => {},
    repaintBlocks: () => {},
  }
  return { cmds: propsCommands(deps), kb }
}

const numberDef = (id: string): Block => mkPropDef('进度', 'number', {}, id)

const ratioSpec = () => ({
  domain: { kind: 'children' },
  measure: {
    kind: 'ratio',
    numerator: { kind: 'count', where: { prop: { id: 'done', eq: true } } },
    denominator: { kind: 'count', where: { prop: { id: 'isTask', eq: true } } },
  },
})

test('比率来源：写对称形状 ＋ `_format: progress`', () => {
  const def = numberDef('progress')
  const { cmds, kb } = harness([def])
  cmds.setPropRollup('progress', ratioSpec())
  const after = kb.get('progress')!
  assert.deepEqual(after.props?.[ROLLUP_PROP], ratioSpec())
  assert.equal(after.props?._format, 'progress')
})

test('统计来源：写 `_rollup`，摘掉进度格式', () => {
  const def = numberDef('count')
  def.props = { ...(def.props ?? {}), _format: 'progress' }
  const { cmds, kb } = harness([def])
  cmds.setPropRollup('count', { domain: { kind: 'children' }, measure: { kind: 'count' } })
  const after = kb.get('count')!
  assert.deepEqual(after.props?.[ROLLUP_PROP], { domain: { kind: 'children' }, measure: { kind: 'count' } })
  assert.equal(after.props?._format, undefined, '统计是普通数字，进度格式收走')
})

test('手填（null）：只摘 `_rollup`，进度格式不动（手填的 number 仍可用进度）', () => {
  const def = numberDef('manual')
  def.props = { ...(def.props ?? {}), [ROLLUP_PROP]: ratioSpec(), _format: 'progress' }
  const { cmds, kb } = harness([def])
  cmds.setPropRollup('manual', null)
  const after = kb.get('manual')!
  assert.equal(after.props?.[ROLLUP_PROP], undefined)
  assert.equal(after.props?._format, 'progress', '格式是格式轴的事，摘来源不该顺手改画法')
})

test('写侧归一：杂键不跟着落盘', () => {
  const def = numberDef('norm')
  const { cmds, kb } = harness([def])
  cmds.setPropRollup('norm', { ...ratioSpec(), extra: 1 })
  const raw = kb.get('norm')!.props?.[ROLLUP_PROP] as Record<string, unknown>
  assert.equal(raw.extra, undefined)
  assert.deepEqual(raw, ratioSpec())
})

test('非 number 定义拒写；坏形状拒写（不落半格）', () => {
  const text = mkPropDef('名字', 'text', {}, 'name')
  const { cmds, kb } = harness([text])
  cmds.setPropRollup('name', ratioSpec())
  assert.equal(kb.get('name')!.props?.[ROLLUP_PROP], undefined, 'text 定义不接受来源')

  const num = numberDef('bad')
  const h = harness([num])
  h.cmds.setPropRollup('bad', { domain: { kind: 'children' }, measure: { kind: 'ratio' } })
  assert.equal(h.kb.get('bad')!.props?.[ROLLUP_PROP], undefined, '坏形状不写')
})

test('throughRefs 经命令落盘后仍为 true（定义页勾选 → 命令 → 读回）', () => {
  const def = numberDef('refs')
  const { cmds, kb } = harness([def])
  cmds.setPropRollup('refs', { domain: { kind: 'children', throughRefs: true }, measure: { kind: 'count' } })
  const after = readRollup(kb.get('refs')!)
  assert.ok(after)
  assert.equal(after.domain.throughRefs, true)
})

test('写来源顺手摘掉 `_cardinality: many`（派生值是单值，多值开关不生效）', () => {
  const def = numberDef('card')
  def.props = { ...(def.props ?? {}), _cardinality: 'many' }
  const { cmds, kb } = harness([def])
  cmds.setPropRollup('card', { domain: { kind: 'children' }, measure: { kind: 'count' } })
  assert.equal(kb.get('card')!.props?._cardinality, undefined)
})

test('换走 number 时来源一起摘；切回 number 不丢进度格式', () => {
  const def = numberDef('switch')
  def.props = { ...(def.props ?? {}), [ROLLUP_PROP]: ratioSpec(), _format: 'progress' }
  const { cmds, kb } = harness([def])
  cmds.setPropKind('switch', 'number')
  assert.equal(kb.get('switch')!.props?._format, 'progress', '同 kind 重选不摘格式')
  cmds.setPropKind('switch', 'text')
  assert.equal(kb.get('switch')!.props?.[ROLLUP_PROP], undefined, '换走 number ⇒ 来源摘掉')
  assert.equal(kb.get('switch')!.props?._format, undefined, '进度格式随来源离开')
})
