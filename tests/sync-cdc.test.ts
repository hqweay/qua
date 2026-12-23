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
import { CdcCutter, DEFAULT_CDC, type CdcParams, chunkOf, cutPoints, missingChunks, sliceOf } from '../src/core/sync/cdc.ts'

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

/** 算法断言用的小参数：几百 KB 的语料就切得出很多块（生产用的 `DEFAULT_CDC` 一块约 1MB） */
const SMALL: CdcParams = { minSize: 4 * 1024, avgSize: 16 * 1024, maxSize: 64 * 1024 }

/* ------------------------------------------------------------ 确定性 */

test('确定性：同一份字节切出同一组块（跨调用）', () => {
  const bytes = textBytes(200_000)
  const a = cutPoints(bytes, SMALL)
  const b = cutPoints(bytes, SMALL)
  assert.deepEqual(a, b, '分块必须确定性 —— 否则同一资产两次上传得到不同块')
  assert.ok(a.length > 1, '200KB 应该切出多块')
})

test('确定性：块的字节拼接回来等于原文（不丢字节）', () => {
  const bytes = textBytes(150_000)
  const spans = cutPoints(bytes, SMALL)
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
  const spans = cutPoints(textBytes(100_000), SMALL)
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
  const spans = cutPoints(textBytes(500_000), SMALL)
  for (let i = 0; i < spans.length - 1; i++) {
    const len = spans[i]!.end - spans[i]!.start
    assert.ok(len >= SMALL.minSize, `块 ${i} 太短：${len}`)
    assert.ok(len <= SMALL.maxSize, `块 ${i} 太长：${len}`)
  }
})

/* ------------------------------------------------------------ 去重（CDC 的存在理由） */

/**
 * ⚠️ **已知边界**：本实现用 FNV 式乘法滚动哈希，**没有真滚动窗口**。
 *
 * 所以：
 *   · 追加内容 ⇒ 已有切点不变（完整增量，见下一条测试）；
 *   · **前置插入 ⇒ 切点跟着内容走**（真滚动窗口，见 `cdc.ts` 文件头）。
 *
 * 这条是 CDC 存在的**唯一理由**：内容变了但大部分没变时，只传变的那几块。
 */
test('前置插入：切点跟着内容走，绝大部分块被复用', () => {
  const original = textBytes(1_000_000, 7)
  const inserted = new Uint8Array(original.length + 1024)
  inserted.set(textBytes(1024, 99), 0)
  inserted.set(original, 1024)

  const before = new Set(chunkOf(original, sha, SMALL).map((c) => c.hash))
  const after = chunkOf(inserted, sha, SMALL)
  const kept = after.filter((c) => before.has(c.hash)).length

  /**
   * 判据是**高复用率**，不是「有一些」：buzhash 的真滚动窗口让插入点之后的切点
   * 只取决于其后 32 字节，所以插入 1KiB 只影响它所在的那一两块。
   *
   * 实测（本夹具）：16/17 块复用（94%）。对照：无窗口的 FNV 是 35%，定长切块是 0%。
   * 阈值取 80%——留足语料差异的余量，又足以把「退化成定长」打红（那是 0%）。
   */
  const rate = kept / after.length
  assert.ok(
    rate > 0.8,
    `前置插入后应复用绝大部分块（真滚动窗口），实际 ${kept}/${after.length} = ${(rate * 100).toFixed(1)}%`,
  )
  // 但**不丢字节**：拼回来必须与原文一致
  const spans = cutPoints(inserted)
  const joined = new Uint8Array(inserted.length)
  let at = 0
  for (const s of spans) {
    joined.set(sliceOf(inserted, s), at)
    at += s.end - s.start
  }
  assert.deepEqual(joined, inserted, '切点错位不影响正确性')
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

  const before = new Set(chunkOf(original, sha, SMALL).map((c) => c.hash))
  const after = chunkOf(appended, sha, SMALL)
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

/* ------------------------------------------------------------ 流式切分等价 */

test('流式切分器与整份切分逐块一致（任意喂入粒度）', () => {
  // 等价性是流式上传的全部安全网：切点漂一字节，同一资产在两台机器上就切出两套块（去重静默失效）。
  for (const [n, seed, feed, params] of [
    [0, 1, 7, SMALL],
    [100, 2, 7, SMALL],
    [4096, 3, 1024, SMALL],
    [200_000, 4, 7, SMALL],
    [200_000, 5, 65_536, SMALL],
    [150_001, 6, 1, SMALL],
    [6_000_000, 7, 65_536, DEFAULT_CDC],
  ] as const) {
    const bytes = textBytes(n, seed)
    const whole = chunkOf(bytes, sha, params).map((c) => c.hash)
    const cutter = new CdcCutter(params)
    const streamed: string[] = []
    for (let i = 0; i < n; i += feed) {
      for (const chunk of cutter.push(bytes.subarray(i, i + feed))) streamed.push(sha(chunk))
    }
    const tail = cutter.flush()
    if (tail !== null) streamed.push(sha(tail))
    assert.deepEqual(streamed, whole, `n=${n} feed=${feed} 时流式切点必须与整份版逐块一致`)
  }
})
