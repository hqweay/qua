/**
 * **快照格式：manifest ＋ 内容寻址分片**（纯函数，零 I/O）。
 *
 * ## 一句话
 *
 * 快照 = 一份小的 manifest（身份、时刻、`cur`、root→分片引用）＋ 若干**内容寻址分片**
 * （`segments/<HMAC>`）。分片先写、manifest 最后写——没有 manifest 的分片只是垃圾，
 * 不会被当成基线。
 *
 * 为什么用 `segments/` 而不是和资产共用 `blobs/`：资产去重靠「列出服务端已有的块名」，
 * 若两者同前缀，这一步会顺带列出全库快照分片（1M 库十万条），边界成本重新绑上库体量。
 * 一个前缀一个家族，各自的 LIST 只看见自己的对象。
 *
 * ## 孤儿分片
 *
 * 分片是内容寻址的、不可变的：一次编辑让一个 root 的旧分片不再被新 manifest 引用。
 * 这些孤儿由 `engine.collect` 回收——判据是「不被任何 manifest 引用 **且**
 * 已存在超过宽限期」（见 `snapshot.ts` 的 `unreachableSegments`）。宽限期防的是
 * 另一台设备正在写快照（分片已 PUT、manifest 未落），不是本地时序。
 *
 * ## 为什么切分片（而不是单对象）
 *
 * 1M 块 ≈ 4–6M 格 ≈ 0.5–1.6GB 明文。单对象要把整库格攒在内存、一次 `JSON.stringify`、
 * 一次加密、一次 PUT：峰值 5–6GB，1M 必 OOM；失败一次从头再来。切分片把内存压到
 * O(分片)，并让分片可去重、可重试、可跳过（内容寻址名字相同 ⇒ 不必重传）。
 *
 * ## 为什么分片不跨 root（也不合并 root）
 *
 * 树的失效单位是**顶层 root**：一次编辑只脏它所在的 root（写路径记的就是 root）。
 * 分片是传输单位，若一片装 m 个 root，一次快照要重传「含脏 root 的整片」——
 * 设库 L 字节、分片 S 字节、一次快照周期脏 N 个 root，则上传量
 *
 *     C = L·(1 − e^(−N·S/L)) ≈ m × 脏数据量
 *
 * **放大倍数恒等于「每片装几个 root」**。这是对每一次写入永久抽的税；合并唯一的好处
 * 是冷启动 GET 少 m 倍，那是一次性事件。⇒ **不合并**：分片永远不跨 root，上传放大恒为 1×。
 * 代价（诚实登记）：对象数 ≈ root 数；「一篇笔记一个 root」的 1M 块 = 10 万 root ⇒ 10 万对象、
 * manifest ~7MB、冷启动 10 万 GET（并行取分片把它压到一个可接受的一次性等待）。
 *
 * ## 为什么分片内按「块数」切
 *
 * 正文编辑不改变块数 ⇒ 分片边界稳定 ⇒ 内容寻址的分片名不变 ⇒ 只重传真正变了的那一片。
 * 按字节切会让正文长几十字节就推走后续所有分片的边界，等于重传整个 root。
 * 代价是分片字节随文字密度浮动（500 块 ≈ 0.31MB 短笔记 / 0.82MB 长文本）——有界即可。
 *
 * ## 分片的字节必须确定
 *
 * 分片名由明文算（`sealContent`）。同一份格在两个快照里必须产出同一份字节，否则去重失效。
 * 所以：**root 内保持结构序（父先于子）**、对象的键排序、`undefined` 值**省略**
 * （与 JSON 语义一致，读回时按「没有 value」解析成 `undefined`）。
 * 别按格地址排序——那会把子块排到父块前面，收端 genesis 找不到父。
 */
import type { CellValue } from './cells.ts'
import type { PackCtx } from './merge.ts'

/** 快照格式版本（只写在 manifest；分片有自己的 SEGMENT_FORMAT） */
export const SNAPSHOT_FORMAT = 4
/** 分片格式版本 */
export const SEGMENT_FORMAT = 1

/**
 * **一个分片的目标块数**（不是格数，也不是字节数——见头注）。
 *
 * 500 块 ≈ 0.31MB（短笔记）/ 0.82MB（长文本）明文；1M 块 ⇒ 约 2000 个分片。
 * 这个数同时决定两件事：单对象体量（PUT/内存）与「改一块」的重传粒度（≤1 片）。
 */
export const SEGMENT_TARGET_BLOCKS = 500

/**
 * **「下一次快照必须全量」的库设置键**。
 *
 * 整份替换／远端世代切换/升级后，本地的上一份 manifest 已不再描述当前库；
 * 置 1 让快照忽略它、全量重建，成功后由 book flush 清掉。
 */
export const SNAPSHOT_ALL_SETTING = 'sync-snapshot-all'

/**
 * **「这个库要先从某份快照恢复」的库设置键**（fork 恢复的待办标记）。
 *
 * 值是一份 manifest 的对象名；第一次同步用它 `bootstrap({ name })`，成功后清空。
 * 为什么是「待办」而不是在新建库时直接应用：快照的格要走渲染层的模型与落盘队列
 * （主进程不理解块），所以恢复发生在那个库的**第一轮同步**里。
 */
export const RESTORE_SNAPSHOT_SETTING = 'sync-restore-snapshot'

/**
 * manifest 里的一个 root：顶层块 id ＋ 它的分片（按结构序）＋ 格数。
 *
 * 键短是因为 10 万 root 的 manifest 只由这些条目组成。
 *
 * **每个分片带自己的字节数**（`p: [{n,z}]`），不是每个 root 一个总数：
 * 冷启动按字节切并行窗口，要的是「这一片多大」。用 root 总量冒充会让一个拆成
 * 3 片的 root 被记成 3 倍体量（实测虚高 3×），窗口只剩 1/3 的并行度——恰好
 * 把这个字段要服务的指标打坏。多出来的字节在 10 万 root 上是 ~0.5MB（7.0→7.5MB）。
 */
export interface SnapshotSegmentRef {
  /** 分片名（`sealContent` 的 HMAC） */
  n: string
  /** 这一片的明文页字节数（窗口记账用） */
  z: number
}

export interface SnapshotRootRef {
  /** 顶层块 id */
  i: string
  /** 分片（按结构序） */
  p: SnapshotSegmentRef[]
  /** 这个 root 的格数 */
  c: number
}

/** 一份快照的 manifest */
export interface SnapshotManifest {
  f: number
  dev: string
  seq: number
  at: number
  schema: number
  cur: PackCtx
  /** 构建时的分片预算（块数）；与本地设置不一致 ⇒ 复用失效，全量重建 */
  segmentBlocks: number
  roots: SnapshotRootRef[]
  totalCells: number
  totalBytes: number
  /**
   * **全量 purge 墓碑**（排序去重）。快照是冷启动的完整基线，墓碑也必须全量——
   * 旧日志截断后，新设备就再也学不到这些 id 已经终结。
   */
  purged?: string[]
  /**
   * **含墓碑的包坐标**（`{dev, seq}`）：截断永不删这些包。
   *
   * 为什么清单要带它：截断按设计**不读包体**（只信快照年龄），所以
   * 「哪些包里有墓碑」只能由写过/收到过它的设备记下来，再随清单传给读清单的设备。
   * 没有它，离线设备补墓碑的那几个包会被当成普通旧包删掉。
   */
  purgePacks?: { dev: string; seq: number }[]
  /** 用户给这次快照起的名字（自动基线没有） */
  label?: string
}

/** 一个分片的明文 */
export interface SnapshotSegment {
  f: number
  cells: CellValue[]
}

/** manifest 的对象名（唯一对象；AAD 绑 dev/seq） */
export function manifestName(dev: string, seq: number): string {
  return `snapshots/${dev}/${String(seq).padStart(12, '0')}/manifest`
}

/** 清单里的 purge 包坐标：形状坏 ⇒ 整列当没有（不让坏字段炸整份清单） */
function isPurgePackCoord(v: unknown): boolean {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const o = v as Record<string, unknown>
  return typeof o.dev === 'string' && o.dev !== '' && typeof o.seq === 'number' && Number.isInteger(o.seq) && o.seq >= 1
}

/** 名字 → `{dev, seq}`；不是 manifest ⇒ `null`（旧单对象名字会被忽略） */
export function parseManifestName(name: string): { dev: string; seq: number } | null {
  const m = /^snapshots\/([^/]+)\/(\d{12})\/manifest$/.exec(name)
  if (!m) return null
  const seq = Number(m[2])
  if (!Number.isInteger(seq) || seq < 1) return null
  return { dev: m[1]!, seq }
}

// 同名清单可存在于另一个目标。只凭设备与序号无法证明这是本地准备发布的那一份。
const INITIAL_SNAPSHOT_PREFIX = 'snapshot:'

export interface InitialSnapshotCheckpoint {
  name: string
  digest: string
  token: string
  offset: number
  /** 远端未保留首拍时，重发日志仍需用原批次判断下一页删了哪些格。 */
  after?: string
}

export function initialSnapshotCheckpoint(receipt: InitialSnapshotCheckpoint): string {
  return INITIAL_SNAPSHOT_PREFIX + JSON.stringify(receipt)
}

export function parseInitialSnapshotCheckpoint(after: string | null): InitialSnapshotCheckpoint | null {
  if (!after?.startsWith(INITIAL_SNAPSHOT_PREFIX)) return null
  const c = JSON.parse(after.slice(INITIAL_SNAPSHOT_PREFIX.length)) as InitialSnapshotCheckpoint
  if (!c || typeof c.name !== 'string' || !parseManifestName(c.name)
    || typeof c.digest !== 'string' || !/^[0-9a-f]{64}$/.test(c.digest)
    || typeof c.token !== 'string' || !c.token || !Number.isSafeInteger(c.offset) || c.offset < 0
    || (c.after !== undefined && typeof c.after !== 'string')) throw new Error('sync: invalid snapshot checkpoint')
  return c
}

/* ------------------------------------------------------------ 确定性编码 */

/** 对象的键排序后再序列化（数组保持顺序） */
function stableJson(v: unknown): string {
  if (v === undefined) return 'null'
  if (Array.isArray(v)) return `[${v.map((x) => stableJson(x)).join(',')}]`
  if (v !== null && typeof v === 'object') {
    const rec = v as Record<string, unknown>
    const keys = Object.keys(rec).sort()
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(rec[k])}`).join(',')}}`
  }
  return JSON.stringify(v)
}

/**
 * **一格的 JSON**（不带逗号/包裹）。
 *
 * 单独导出是为了让构建器**边装边量字节**：分片的明文长度 = 分片开销 + 各格长度 + 逗号，
 * 装分片时不必把候选分片整体序列化一遍（那会让切片变成 O(分片²)）。
 */
export function encodeCell(c: CellValue): string {
  const value = c.value === undefined ? '' : `,"value":${stableJson(c.value)}`
  return `{"key":${JSON.stringify(c.key)}${value},"v":${stableJson(c.v)}}`
}

/** 分片开销：`{"f":1,"cells":[]}` 的字节数（ASCII ⇒ 长度即字节数） */
export const SEGMENT_OVERHEAD = '{"f":1,"cells":[]}'.length

/** 用已编码的格拼一个分片（唯一产地：构建器的流式切片与测试） */
export function serializeEncodedSegment(parts: readonly string[]): Uint8Array {
  return new TextEncoder().encode(`{"f":${SEGMENT_FORMAT},"cells":[${parts.join(',')}]}`)
}

/** manifest 的明文（唯一对象，不需要内容去重；数组顺序已由构建器定死） */
export function serializeManifest(manifest: SnapshotManifest): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(manifest))
}

/** 读一个分片；形状坏 ⇒ `null`（调用方按「缺片」处理，不静默半份） */
export function parseSegment(bytes: Uint8Array): SnapshotSegment | null {
  try {
    const v = JSON.parse(new TextDecoder().decode(bytes)) as unknown
    if (v === null || typeof v !== 'object') return null
    const o = v as Record<string, unknown>
    if (o.f !== SEGMENT_FORMAT || !Array.isArray(o.cells)) return null
    const cells: CellValue[] = []
    for (const raw of o.cells) {
      if (raw === null || typeof raw !== 'object') return null
      const c = raw as Record<string, unknown>
      if (typeof c.key !== 'string' || c.v === null || typeof c.v !== 'object') return null
      cells.push({
        key: c.key,
        value: 'value' in c ? c.value : undefined,
        v: c.v as CellValue['v'],
      })
    }
    return { f: SEGMENT_FORMAT, cells }
  } catch {
    return null
  }
}

/** 读 manifest；形状坏 ⇒ `null`（它不是我们的格式，跳过而不是炸整轮） */
export function parseManifest(bytes: Uint8Array): SnapshotManifest | null {
  try {
    const v = JSON.parse(new TextDecoder().decode(bytes)) as unknown
    if (v === null || typeof v !== 'object') return null
    const o = v as Record<string, unknown>
    if (o.f !== SNAPSHOT_FORMAT) return null
    if (typeof o.dev !== 'string' || typeof o.seq !== 'number' || !Number.isInteger(o.seq) || o.seq < 1) return null
    if (typeof o.at !== 'number' || typeof o.schema !== 'number') return null
    if (o.cur === null || typeof o.cur !== 'object' || Array.isArray(o.cur)) return null
    if (typeof o.segmentBlocks !== 'number' || !Number.isInteger(o.segmentBlocks) || o.segmentBlocks < 1) return null
    if (!Array.isArray(o.roots)) return null
    const cur: Record<string, number> = {}
    for (const [k, n] of Object.entries(o.cur as Record<string, unknown>)) {
      if (typeof n === 'number' && Number.isInteger(n) && n >= 0) cur[k] = n
    }
    const roots: SnapshotRootRef[] = []
    let totalCells = 0
    let totalBytes = 0
    for (const raw of o.roots) {
      if (raw === null || typeof raw !== 'object') return null
      const ro = raw as Record<string, unknown>
      if (typeof ro.i !== 'string' || ro.i === '' || !Array.isArray(ro.p)) return null
      if (typeof ro.c !== 'number') return null
      const segments: SnapshotSegmentRef[] = []
      let rootBytes = 0
      for (const raw of ro.p) {
        if (raw === null || typeof raw !== 'object') return null
        const seg = raw as Record<string, unknown>
        if (typeof seg.n !== 'string' || seg.n === '') return null
        if (typeof seg.z !== 'number' || !Number.isFinite(seg.z) || seg.z < 0) return null
        segments.push({ n: seg.n, z: seg.z })
        rootBytes += seg.z
      }
      roots.push({ i: ro.i, p: segments, c: ro.c })
      totalCells += ro.c
      totalBytes += rootBytes
    }
    return {
      f: SNAPSHOT_FORMAT,
      dev: o.dev,
      seq: o.seq,
      at: o.at,
      schema: o.schema,
      cur,
      segmentBlocks: o.segmentBlocks,
      roots,
      totalCells,
      totalBytes,
      ...(typeof o.label === 'string' && o.label !== '' ? { label: o.label } : {}),
      ...(Array.isArray(o.purged) && o.purged.every((x) => typeof x === 'string' && x !== '')
        ? { purged: o.purged as string[] }
        : {}),
      ...(Array.isArray(o.purgePacks) && o.purgePacks.every(isPurgePackCoord)
        ? { purgePacks: o.purgePacks as { dev: string; seq: number }[] }
        : {}),
    }
  } catch {
    return null
  }
}
