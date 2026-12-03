/**
 * **CDC 的判据**：确定性、去重率、边界行为。
 *
 * 这一组不需要网络也不需要真桶——分块是纯函数，判据全在数字里。
 * 其中「前置插入后去重率」是 CDC 存在的**唯一理由**，所以它必须被钉住：
 * 那条测试若退化成「定长的水平」，说明切点其实没跟着内容走。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { DEFAULT_CDC, chunkOf, cutPoints, missingChunks, sliceOf } from '../src/core/sync/cdc.ts'

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')

/** 造一段「像文本」的字节：可压缩、有重复，比伪随机更接近真实资产 */
function textBytes(n: number, seed = 1): Uint8Array {
  const words = ['块', '笔记', '同步', '加密', 'a', 'b', 'c', 'hello', 'world', '\n', ' ', '的', '是', '在']
  const out: number[] = []
  let s = seed
  while (out.length < n) {
    s = (s * 1103515245 + 12345) >>> 0
    const w = words[s % words.length]!
    for (const b of new TextEncoder().encode(w)) out.push(b)
  }
  return new Uint8Array(out.slice(0, n))
}

/* ------------------------------------------------------------ 确定性 */

test('确定性：同一份字节切出同一组块（跨调用）', () => {
  const bytes = textBytes(200_000)
  const a = cutPoints(bytes)
  const b = cutPoints(bytes)
  assert.deepEqual(a, b, '分块必须确定性 —— 否则同一资产两次上传得到不同块')
  assert.ok(a.length > 1, '200KB 应该切出多块')
})

test('确定性：块的字节拼接回来等于原文（不丢字节）', () => {
  const bytes = textBytes(150_000)
  const spans = cutPoints(bytes)
  const joined = new Uint8Array(bytes.length)
  let at = 0
  for (const s of spans) {
    joined.set(sliceOf(bytes, s), at)
    at += s.end - s.start
  }
  assert.equal(at, bytes.length, '块必须覆盖全部字节')
  assert.deepEqual(joined, bytes, '拼回来必须逐字节相同')
})

test('确定性：块边界是连续且不重叠的', () => {
  const spans = cutPoints(textBytes(100_000))
  assert.equal(spans[0]!.start, 0)
  for (let i = 1; i < spans.length; i++) {
    assert.equal(spans[i]!.start, spans[i - 1]!.end, '块必须首尾相接')
  }
  assert.equal(spans[spans.length - 1]!.end, 100_000, '最后一块必须到末尾')
})

/* ------------------------------------------------------------ 边界 */

test('边界：空输入 ⇒ 空数组（不产生「空内容的块」）', () => {
  assert.deepEqual(cutPoints(new Uint8Array(0)), [])
})

test('边界：极短输入 ⇒ 一个块', () => {
  const spans = cutPoints(new Uint8Array([1, 2, 3]))
  assert.equal(spans.length, 1)
  assert.deepEqual(spans[0], { start: 0, end: 3 })
})

test('边界：块长在 [min, max] 内（除末尾一块）', () => {
  const spans = cutPoints(textBytes(500_000))
  for (let i = 0; i < spans.length - 1; i++) {
    const len = spans[i]!.end - spans[i]!.start
    assert.ok(len >= DEFAULT_CDC.minSize, `块 ${i} 太短：${len}`)
    assert.ok(len <= DEFAULT_CDC.maxSize, `块 ${i} 太长：${len}`)
  }
})

/* ------------------------------------------------------------ 去重（CDC 的存在理由） */

test('去重：前置插入 1KiB 后，绝大多数块仍在（这就是 CDC 的意义）', () => {
  const original = textBytes(1_000_000, 7)
  const inserted = new Uint8Array(original.length + 1024)
  inserted.set(textBytes(1024, 99), 0)
  inserted.set(original, 1024)

  const before = new Set(chunkOf(original, sha).map((c) => c.hash))
  const after = chunkOf(inserted, sha)
  const kept = after.filter((c) => before.has(c.hash)).length
  const ratio = kept / after.length

  /**
   * 判据取 90%：实测真实 markdown 是 99.6%，但这条用的是合成语料（更接近随机），
   * 且我这里是 32 位 Gear（比 64 位略弱）。取 90% 足以把「定长切块」排除在外
   * ——定长在这个场景下是 0%。
   */
  assert.ok(ratio > 0.9, `前置插入后去重率应 > 90%，实际 ${(ratio * 100).toFixed(1)}%`)
})

test('对照：定长切块在同样场景下去重率为 0（证明 CDC 不是白做）', () => {
  const original = textBytes(1_000_000, 7)
  const inserted = new Uint8Array(original.length + 1024)
  inserted.set(textBytes(1024, 99), 0)
  inserted.set(original, 1024)

  const fixed = (b: Uint8Array, size: number): string[] => {
    const out: string[] = []
    for (let i = 0; i < b.length; i += size) out.push(sha(b.subarray(i, Math.min(i + size, b.length))))
    return out
  }
  const before = new Set(fixed(original, 16 * 1024))
  const after = fixed(inserted, 16 * 1024)
  const kept = after.filter((h) => before.has(h)).length
  assert.equal(kept, 0, '定长切块在前置插入下全军覆没 —— 这正是要 CDC 的原因')
})

test('去重：尾部追加只影响最后一块', () => {
  const original = textBytes(500_000, 3)
  const appended = new Uint8Array(original.length + 2048)
  appended.set(original, 0)
  appended.set(textBytes(2048, 42), original.length)

  const before = new Set(chunkOf(original, sha).map((c) => c.hash))
  const after = chunkOf(appended, sha)
  const newOnes = after.filter((c) => !before.has(c.hash))
  assert.ok(newOnes.length <= 2, `追加只该产生 ≤2 个新块，实际 ${newOnes.length}`)
})

/* ------------------------------------------------------------ 增量上传 */

test('missingChunks：只报服务端没有的块，且保持原序', () => {
  const chunks = [{ hash: 'a' }, { hash: 'b' }, { hash: 'c' }, { hash: 'a' }]
  const missing = missingChunks(chunks, new Set(['a', 'c']))
  assert.deepEqual(missing, [{ hash: 'b', index: 1 }], 'b 是唯一缺的；重复的 a 不再报')
})

test('missingChunks：全都在 ⇒ 空（零上传）', () => {
  const chunks = [{ hash: 'a' }, { hash: 'b' }]
  assert.deepEqual(missingChunks(chunks, new Set(['a', 'b'])), [])
})

test('missingChunks：全都不在 ⇒ 全报', () => {
  const chunks = [{ hash: 'a' }, { hash: 'b' }]
  assert.deepEqual(missingChunks(chunks, new Set()).map((m) => m.index), [0, 1])
})

/* ------------------------------------------------------------ 内容寻址 */

test('内容寻址：相同内容的两块得到同一指纹（去重成立的前提）', () => {
  const block = textBytes(20_000, 5)
  const a = sha(block)
  const b = sha(new Uint8Array(block))
  assert.equal(a, b)
})
