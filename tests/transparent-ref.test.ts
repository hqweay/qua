/**
 * **传递型引用**的唯一判据与走法（显示声明／自动化祖先链／汇总域共用）。
 *
 * 钉住的口径：
 *   · 判据从严：投影无可见文字 ＋ 恰一枚引用（空白 run 不算字；有关联字就是提及）；
 *   · 走一步会区分「没拿到」的原因（不是门／悬空／成环／策略拒绝）；
 *   · 链是线性的：按跳序、含每跳目标、不含起点，环处停。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkBlock,
  nextTransparentRef,
  passThroughRefTarget,
  transparentRefChain,
  transparentRefReaches,
  type Block,
} from '../src/core/index.ts'

const ref = (to?: string): { id: string; t: 'ref'; to?: string } => ({
  id: `ref-${Math.random().toString(16).slice(2)}`,
  t: 'ref',
  ...(to === undefined ? {} : { to }),
})

const lookupOf = (blocks: Block[]) => {
  const byId = new Map(blocks.map((b) => [b.id, b]))
  return { get: (id: string) => byId.get(id) }
}

test('判据：无可见文字 ＋ 恰一枚引用；空白不算字，有关联字就是提及', () => {
  assert.equal(passThroughRefTarget(mkBlock([ref('t')])), 't')
  // 引用后跟一个空格：投影为空 ⇒ 仍是透传（真机踩过的形状）
  assert.equal(passThroughRefTarget(mkBlock([ref('t'), ...textRunsFor(' ')])), 't')
  // 有关联文字 ⇒ 只是提及，不透传
  assert.equal(passThroughRefTarget(mkBlock([...textRunsFor('见'), ref('t')])), null)
  // 两枚引用不是「只有一枚」
  assert.equal(passThroughRefTarget(mkBlock([ref('a'), ref('b')])), null)
  // 别的原子（外链）也不是透传
  assert.equal(
    passThroughRefTarget(mkBlock([ref('t'), { id: 'l1', t: 'link', v: 'x', url: 'https://e.com' }])),
    null,
  )
})

test('走一步：不是门／悬空／成环／策略拒绝各有其因', () => {
  const target = mkBlock('目标')
  const gate = mkBlock([ref(target.id)])
  const dangling = mkBlock([ref()])
  const plain = mkBlock('普通')
  const lookup = lookupOf([target, gate, dangling, plain])

  assert.deepEqual(nextTransparentRef(plain, lookup), null)
  assert.equal(nextTransparentRef(gate, lookup)?.id, target.id)
  assert.equal(nextTransparentRef(dangling, lookup), null, '悬空引用不透传')
  assert.equal(
    nextTransparentRef(gate, lookup, { seen: new Set([target.id]) }),
    null,
    '目标已走过 ⇒ 成环，停',
  )
  assert.equal(
    nextTransparentRef(gate, lookup, { follow: () => false }),
    null,
    '消费者策略拒绝时也不走',
  )
})

test('走一条链：按跳序、含每跳目标、不含起点；环处停', () => {
  const end = mkBlock('末端')
  const hop2 = mkBlock([ref(end.id)])
  const hop1 = mkBlock([ref(hop2.id)])
  const lookup = lookupOf([end, hop2, hop1])
  assert.deepEqual(
    transparentRefChain(hop1, lookup).map((b) => b.id),
    [hop2.id, end.id],
  )

  const a = mkBlock('a')
  const b = mkBlock('b')
  a.content = [ref(b.id)] as typeof a.content
  b.content = [ref(a.id)] as typeof b.content
  const cycleLookup = lookupOf([a, b])
  assert.deepEqual(transparentRefChain(a, cycleLookup).map((x) => x.id), [b.id], '回到起点的下一跳停住')
})

test('可达判据：起点自己算可达；反向扫描用它找「引用方」', () => {
  const end = mkBlock('末端')
  const hop = mkBlock([ref(end.id)])
  const start = mkBlock([ref(hop.id)])
  const lookup = lookupOf([end, hop, start])
  assert.equal(transparentRefReaches(start, end.id, lookup), true)
  assert.equal(transparentRefReaches(start, start.id, lookup), true)
  assert.equal(transparentRefReaches(start, 'nope', lookup), false)
})

/** 只为拼一个空白文本 run（不依赖 core 的 textRuns 是否导出） */
function textRunsFor(text: string): { id: string; t: 'text'; v: string }[] {
  return [{ id: `t-${Math.random().toString(16).slice(2)}`, t: 'text', v: text }]
}
