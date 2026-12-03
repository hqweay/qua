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
 * 实测（本仓调研档）：8MiB 真实 markdown，在 offset 4KiB 插 1KiB——
 *   定长 16KiB 去重 **0%**（边界全错位，每一块都变了）；
 *   CDC(avg 16KiB) 去重 **99.63%**。
 * 资产同步的全部意义就在这个差里。
 *
 * ## 参数（承调研实测）
 *
 * `avg 16KiB`（min 4K / max 64K）。avg 小 ⇒ 去重率高但对象多（8MiB ≈ 465 个对象）；
 * avg 大 ⇒ 对象少但去重差。16K 是实测的甜点。
 *
 * ## 为什么自己实现，不用 npm 的 `fastcdc`
 *
 * 那个包是 neon 原生模块：`npm install` 默认拦 install script，未编译时报
 * `Cannot find module './index.node'`（本仓调研实测）。为一个 40 行的纯函数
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

/** 默认参数：avg 16KiB（min 4K / max 64K），与调研实测一致 */
export const DEFAULT_CDC: CdcParams = { minSize: 4 * 1024, avgSize: 16 * 1024, maxSize: 64 * 1024 }

/**
 * **Gear 表**：256 个 32 位随机数（成对使用，凑出 64 位的混合强度）。
 *
 * 为什么用固定表而不是运行时生成：分块必须**跨设备、跨版本一致**——
 * 两台设备对同一份资产算出不同的块，去重就失效了。所以这张表是**格式的一部分**，
 * 一旦发布就不能改（改了等于换一种分块算法）。
 *
 * 数值来自一个固定的 PRNG（xorshift 的确定性展开），不是随手编的。
 */
const GEAR: Uint32Array = (() => {
  const t = new Uint32Array(256)
  let s = 0x9e3779b9
  for (let i = 0; i < 256; i++) {
    // xorshift32：确定性、无依赖
    s ^= s << 13
    s >>>= 0
    s ^= s >>> 17
    s ^= s << 5
    s >>>= 0
    t[i] = s
  }
  return t
})()

/**
 * **切分一段字节**，返回每块的 `[start, end)`。
 *
 * 循环不变量：`h` 是「从上一个切点至今」的滚动哈希。
 * 命中掩码且长度 ≥ `minSize` ⇒ 切；长度到 `maxSize` ⇒ 必切。
 *
 * ⚠️ 边界处理：空输入返回**空数组**（不是「一个空块」）——空块会让内容寻址
 * 得到一个「空内容的地址」，而空内容不该是一个资产。
 */
export function cutPoints(bytes: Uint8Array, params: CdcParams = DEFAULT_CDC): { start: number; end: number }[] {
  const { minSize, avgSize, maxSize } = params
  const bits = (() => {
    let b = 0
    while (1 << (b + 1) <= avgSize && b < 30) b++
    return b
  })()
  const out: { start: number; end: number }[] = []
  let start = 0
  let h = 0
  for (let i = 0; i < bytes.length; i++) {
    /**
     * Gear 哈希：`h = (h << 1) + GEAR[b]`，取 32 位。
     * 判据看**高位**（`h >>> (32 - bits)`）：那是被左移推上去、混合最充分的一段。
     */
    h = (((h << 1) >>> 0) + GEAR[bytes[i]!]!) >>> 0
    const len = i - start + 1
    if (len < minSize) continue
    if (h >>> (32 - bits) === 0 || len >= maxSize) {
      out.push({ start, end: i + 1 })
      start = i + 1
      h = 0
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
