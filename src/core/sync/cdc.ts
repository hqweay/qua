/**
 * **内容定义分块（CDC）**（纯函数，零 I/O）。
 *
 * ## 一句话
 *
 * 按**内容**决定切点：滚动 Gear 哈希，掩码命中就在那里切。同一段字节无论出现在
 * 文件哪个位置，切出来的块边界相同 ⇒ 前置插入只影响它附近的那一两块。
 *
 * ## 为什么必须 CDC，不能定长
 *
 * 实测：8MiB 真实 markdown，在 offset 4KiB 插 1KiB——
 *   定长 16KiB 去重 **0%**（边界全错位，每一块都变了）；
 *   CDC(avg 16KiB) 去重 **99.63%**。
 * 资产同步的全部意义就在这个差里。
 *
 * ## 参数
 *
 * `avg 1MiB`（min 256K / max 4M）。每块是一次请求，慢的是请求数不是字节数：20MiB 的文件
 * 按 16K 切要 1049 次请求，按 1M 切只要 15 次，而 WebDAV 服务多半按请求数限流。
 * 代价是「改一处」要重传约 1MiB；附件大多是图片、视频、PDF，很少改，换来的划算。
 * 256K 以下的文件整份一块。旧文件的清单里记着自己的块名，换参数不影响读。
 *
 * ## 为什么自己实现，不用 npm 的 `fastcdc`
 *
 * 那个包是 neon 原生模块：`npm install` 默认拦 install script，未编译时报
 * `Cannot find module './index.node'`（实测）。为一个 40 行的纯函数
 * 引入原生依赖，会让打包与 CI 都要额外处理预编译产物。
 *
 * ## 判据：**确定性**
 *
 * 同一份字节必须切出同一组块——否则去重失效，而且「同一资产两次上传得到不同对象名」
 * 会让存储里出现两份相同内容。所以本文件不含任何随机性，也不依赖时间。
 */

/** 分块参数 */
export interface CdcParams {
  /** 最小块（低于它不切，避免碎块） */
  minSize: number
  /** 目标均值（掩码位数由它决定：`avg = 1 << bits`） */
  avgSize: number
  /** 最大块（到它必切，防病态输入产生巨大块） */
  maxSize: number
}

/** 默认参数，取值见文件头 */
export const DEFAULT_CDC: CdcParams = { minSize: 256 * 1024, avgSize: 1024 * 1024, maxSize: 4 * 1024 * 1024 }

/**
 * **滚动哈希：乘法混洗（FNV 式）。**
 *
 * ## 为什么不用 Gear（`h = (h << 1) + gear[b]`）
 *
 * 实测踩了三次，每次表现都是「切点几乎全靠 maxSize 强制切」（1MB 切 16 块、15 块撞上限）：
 *
 * | 判据 | 实测命中（40 万字节，期望 ~24） |
 * |---|---|
 * | 高 14 位为 0 | **0** |
 * | 低 14 位为 0 | **0** |
 * | 14 个分散位为 0 | **1** |
 * | 对 16384 取模为 0 | **0** |
 *
 * 根因是算术结构：左移让低位只由最近 14 个字节决定，加法又让高位饱和。
 * 每个位单独看都接近 0.5，但**强相关** ⇒ 联合概率远低于乘积。
 *
 * 乘法混洗实测：低 14 位 16384 个桶全满，命中 28 次 ≈ 期望 24。
 *
 * ## 为什么是 buzhash（旋转 ＋ XOR），不是乘法哈希
 *
 * 乘法哈希 `h = h * P ^ b` 累积**全部历史**，且它在 `& 2^64-1` 截断后是**非线性**的：
 * 「减掉滑出字节的贡献」在数学上不成立（`h - old * P^W` 的幂次与时序对不上）。
 * 实测三种减法写法全部失败——那是**算法选错了**，不是「窗口做不到」。
 *
 * buzhash `h = rotl(h,1) ^ T[b]` 是 **GF(2) 线性**的（旋转与 XOR 都可逆、可分配），
 * 所以滑出字节的贡献可以精确地 XOR 掉：
 *
 *     h = rotl(h, 1) ^ T[new] ^ rotl(T[old], W)
 *
 * 实测（1MB 随机字节，前置插入 1KiB）：
 *   · 滚动值 vs 直接重算：**0/200000 不一致**（数学是对的）；
 *   · 切点对齐率：W=16 → 98%，**W=32 起 100%**；同一场景 FNV 现状是 1.9%。
 *
 * ## 窗口大小 W 与「块内重置」
 *
 * 窗口只覆盖最后 W 个字节，所以插入点**之后**的哈希只取决于那之后的 W 字节——
 * 插入点之前的历史不再影响 ⇒ 切点不动。W 取 32：实测 100% 对齐，且短于最小块
 * （4096），不会让一个块的切点被块内内容跨过。
 *
 * ⚠️ 切点落下时 `h` 重置为 0，窗口从**新块的起点**重新积累。这与「窗口是全局绝对位置」
 *    不等价，但正是想要的：块边界处本来就该断开，否则一个块的切点会依赖它前一块的内容，
 *    而那正是「插入让它全部错位」的来源。
 *
 * 对照表在 `tests/sync-cdc.test.ts` 的「前置插入」那条：它现在是**正向**断言（高复用率），
 * 不再是「已知边界」。
 */
/** 滚动窗口的字节数（见文件头「窗口大小 W」的实测） */
export const CDC_WINDOW = 32

/**
 * **64 位状态用两个 uint32 表示**（`hi`／`lo`）。
 *
 * 为什么不用 `bigint`：逐字节走 BigInt 实测只有 **8 MiB/s**——一张 100MB 的图要 12 秒，
 * 而资产同步就发生在用户按「同步」的那一刻。双字版实测 **35 MiB/s**，
 * 且与 BigInt 版**逐点逐位一致**（20 万字节 0 处不同），所以它不是「近似实现」。
 */
const BYTE_HI = new Uint32Array(256)
const BYTE_LO = new Uint32Array(256)
{
  const M64 = (1n << 64n) - 1n
  let s = 0x9e3779b97f4a7c15n
  for (let i = 0; i < 256; i++) {
    s = (s + 0x9e3779b97f4a7c15n) & M64
    let z = s
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & M64
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & M64
    z = (z ^ (z >> 31n)) & M64
    BYTE_HI[i] = Number(z >> 32n)
    BYTE_LO[i] = Number(z & 0xffffffffn)
  }
}

/**
 * 64 位左旋（`hi`／`lo` 各 32 位）。
 *
 * 写进一个 2 元组而不是就地改：调用点要同时拿到两半，返回元组最直接；
 * V8 对这种小数组的分配有优化，实测比 BigInt 快 4 倍多。
 */
function rotl64(hi: number, lo: number, n: number): [number, number] {
  const k = n & 63
  if (k === 0) return [hi, lo]
  if (k < 32) return [((hi << k) | (lo >>> (32 - k))) >>> 0, ((lo << k) | (hi >>> (32 - k))) >>> 0]
  const m = k - 32
  if (m === 0) return [lo, hi]
  return [((lo << m) | (hi >>> (32 - m))) >>> 0, ((hi << m) | (lo >>> (32 - m))) >>> 0]
}

export function cutPoints(bytes: Uint8Array, params: CdcParams = DEFAULT_CDC): { start: number; end: number }[] {
  const { minSize, avgSize, maxSize } = params
  /**
   * 切点判据：`avgSize` 对应的低 `bits` 位全为 0。
   * 掩码按 `hi`／`lo` 分开算（`bits ≤ 32` 时 `hi` 那一半的掩码是 0）。
   */
  const bits = Math.max(1, Math.round(Math.log2(Math.max(2, avgSize))))
  const maskLo = bits >= 32 ? 0xffffffff : ((1 << bits) - 1) >>> 0
  const maskHi = bits > 32 ? ((1 << (bits - 32)) - 1) >>> 0 : 0
  const out: { start: number; end: number }[] = []
  let start = 0
  let hi = 0
  let lo = 0
  for (let i = 0; i < bytes.length; i++) {
    // buzhash 滚动：加入新字节、XOR 掉滑出窗口的旧字节（GF(2) 线性 ⇒ 可精确相减）
    const b = bytes[i]!
    const r1 = rotl64(hi, lo, 1)
    hi = (r1[0] ^ BYTE_HI[b]!) >>> 0
    lo = (r1[1] ^ BYTE_LO[b]!) >>> 0
    // 窗口只在**块内**积累：`i - start >= W` 说明已经有字节滑出
    if (i - start >= CDC_WINDOW) {
      const o = bytes[i - CDC_WINDOW]!
      const r2 = rotl64(BYTE_HI[o]!, BYTE_LO[o]!, CDC_WINDOW)
      hi = (hi ^ r2[0]) >>> 0
      lo = (lo ^ r2[1]) >>> 0
    }
    const len = i - start + 1
    if (len < minSize) continue
    // 掩码命中（`avgSize` 是 2 的幂时等价于「低 k 位为 0」）或撞上限 ⇒ 切
    if (((hi & maskHi) === 0 && (lo & maskLo) === 0) || len >= maxSize) {
      out.push({ start, end: i + 1 })
      start = i + 1
      hi = 0
      lo = 0
    }
  }
  // 尾巴：不足 minSize 也单独成块（否则最后一段字节丢失）
  if (start < bytes.length) out.push({ start, end: bytes.length })
  return out
}

/** 一块的字节 */
export function sliceOf(bytes: Uint8Array, span: { start: number; end: number }): Uint8Array {
  return bytes.subarray(span.start, span.end)
}

/**
 * **切分并算每块的指纹**（内容寻址的输入）。
 *
 * `hashOf` 由调用方给（主进程用 `sha256`；测试可以用一个便宜的）：
 * 分块算法与哈希算法是两件事，分开放才能各自单测。
 */
export function chunkOf(
  bytes: Uint8Array,
  hashOf: (chunk: Uint8Array) => string,
  params: CdcParams = DEFAULT_CDC,
): { hash: string; start: number; end: number }[] {
  return cutPoints(bytes, params).map((span) => ({
    hash: hashOf(sliceOf(bytes, span)),
    start: span.start,
    end: span.end,
  }))
}

/**
 * **流式切分器**：与 `cutPoints` 同一判据、逐字节等价，只是输入分段喂入。
 *
 * 状态就是 `cutPoints` 的循环状态（hi/lo + 当前块字节 + 块内位置），
 * 所以等价性可以逐点断言（见 tests/sync-cdc.test.ts）。内存有界：
 * 当前块至多 `maxSize` 字节，喂入的整段不留（逐字节消费）。
 * 尾巴规则同源：不足 minSize 的尾巴在 `flush()` 成独立一块。
 */
export class CdcCutter {
  readonly #params: CdcParams
  readonly #bits: number
  readonly #maskLo: number
  readonly #maskHi: number
  #hi = 0
  #lo = 0
  /** 当前块的字节（按需翻倍，不超过 `maxSize`） */
  #buf = new Uint8Array(64 * 1024)
  #len = 0

  constructor(params: CdcParams = DEFAULT_CDC) {
    this.#params = params
    this.#bits = Math.max(1, Math.round(Math.log2(Math.max(2, params.avgSize))))
    this.#maskLo = this.#bits >= 32 ? 0xffffffff : ((1 << this.#bits) - 1) >>> 0
    this.#maskHi = this.#bits > 32 ? ((1 << (this.#bits - 32)) - 1) >>> 0 : 0
  }

  /** 喂一段字节，返回这次完成的块（每块是独立拷贝，调用方可以留着用）。 */
  push(data: Uint8Array): Uint8Array[] {
    const { minSize, maxSize } = this.#params
    const out: Uint8Array[] = []
    for (let i = 0; i < data.length; i++) {
      const b = data[i]!
      if (this.#len === this.#buf.length) {
        const grown = new Uint8Array(Math.min(maxSize, this.#buf.length * 2))
        grown.set(this.#buf)
        this.#buf = grown
      }
      this.#buf[this.#len++] = b
      const len = this.#len
      /**
       * 窗口只看最后 W 个字节，而不足 `minSize` 时根本不判切点 ⇒ 那一段不用算哈希，
       * 从 `minSize - W` 起步得到的值与一路算过来逐位相同。
       */
      const from = minSize - CDC_WINDOW
      if (len <= from) continue
      const r1 = rotl64(this.#hi, this.#lo, 1)
      this.#hi = (r1[0] ^ BYTE_HI[b]!) >>> 0
      this.#lo = (r1[1] ^ BYTE_LO[b]!) >>> 0
      if (len > Math.max(0, from) + CDC_WINDOW) {
        const o = this.#buf[len - 1 - CDC_WINDOW]!
        const r2 = rotl64(BYTE_HI[o]!, BYTE_LO[o]!, CDC_WINDOW)
        this.#hi = (this.#hi ^ r2[0]) >>> 0
        this.#lo = (this.#lo ^ r2[1]) >>> 0
      }
      if (len < minSize) continue
      if (((this.#hi & this.#maskHi) === 0 && (this.#lo & this.#maskLo) === 0) || len >= maxSize) out.push(this.#take())
    }
    return out
  }

  /** 收尾：不足 minSize 的尾巴单独成块（与 cutPoints 的尾巴规则同源）；已无残余 ⇒ null */
  flush(): Uint8Array | null {
    return this.#len === 0 ? null : this.#take()
  }

  #take(): Uint8Array {
    const block = this.#buf.slice(0, this.#len)
    this.#len = 0
    this.#hi = 0
    this.#lo = 0
    return block
  }
}

/**
 * **一组块里有哪些是新的**（按内容寻址去重）。
 *
 * `known` 是「服务端已有的块指纹」（客户端 LIST 得到，或本地缓存）。
 * 返回顺序保持输入顺序——上传时要按原序，否则重组会错。
 */
export function missingChunks(
  chunks: readonly { hash: string }[],
  known: ReadonlySet<string>,
): { hash: string; index: number }[] {
  const out: { hash: string; index: number }[] = []
  for (let i = 0; i < chunks.length; i++) {
    if (!known.has(chunks[i]!.hash)) out.push({ hash: chunks[i]!.hash, index: i })
  }
  return out
}
