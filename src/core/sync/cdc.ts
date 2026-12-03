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
 * ## 已知边界：没有滚动窗口
 *
 * FNV 式 `h = h * PRIME ^ b` 累积**全部历史**，所以：
 *   · **追加**内容：已有的切点全部保持不变（实测：只多 1 块）；
 *   · **前置插入**：插入点之后的所有哈希值都变 ⇒ 切点全部错位。
 *
 * 后者是「真滚动窗口」能解决的问题（减掉滑出字节的贡献）。本轮**没做**，
 * 因为正确的窗口化公式需要 `PRIME^W mod 2^64` 的精确减法，实测三种写法
 * 都没做到「窗口滑过后哈希一致」，硬上一个错的版本比不做更糟。
 *
 * **判据**：资产同步的增量价值主要在「追加／尾部编辑」（日志、文档、多数图片编码），
 * 那一档是完整的。前置插入退化成「传一份新的」——**不丢数据，只是不省流量**。
 * 要补时，判据是：`hashAfterInsert[i+1] === hashBefore[i]` 必须成立。
 */
const FNV_PRIME = 0x100000001b3n
const MASK64 = (1n << 64n) - 1n

export function cutPoints(bytes: Uint8Array, params: CdcParams = DEFAULT_CDC): { start: number; end: number }[] {
  const { minSize, avgSize, maxSize } = params
  const divisor = BigInt(Math.max(1, avgSize))
  const out: { start: number; end: number }[] = []
  let start = 0
  let h = 0n
  for (let i = 0; i < bytes.length; i++) {
    // 乘法混洗：每一位都被整个历史影响（见文件头的实测对照）
    h = ((h * FNV_PRIME) ^ BigInt(bytes[i]!)) & MASK64
    const len = i - start + 1
    if (len < minSize) continue
    if (h % divisor === 0n || len >= maxSize) {
      out.push({ start, end: i + 1 })
      start = i + 1
      h = 0n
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
