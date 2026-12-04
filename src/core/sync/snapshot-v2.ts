/**
 * **v2 快照：manifest ＋ 内容寻址页**（纯函数，零 I/O）。
 *
 * ## 一句话
 *
 * 快照 = 一份小的 manifest（身份、时刻、`cur`、root 列表、页引用）＋ 若干**内容寻址页**
 * （`blobs/<HMAC>`，与资产共用命名空间）。页先写、manifest 最后写——没有 manifest 的页
 * 只是垃圾，不会被当成基线。
 *
 * ## 为什么不是单对象
 *
 * 1M 块 ≈ 6.3M 格 ≈ 1GB 明文。单对象要把整库格攒在内存、一次 `JSON.stringify`、
 * 一次加密、一次 PUT：峰值 5–6GB，1M 必 OOM；失败一次从头再来。分页把内存压到
 * O(页)，并让页可去重、可重试、可跳过（内容寻址名字相同 ⇒ 不必重传）。
 *
 * ## 为什么页按 root 分组
 *
 * 树里唯一稳定、自包含、天然父先于子的单位是**顶层 root 的子树**：一次改动只失效
 * 它所在的 root。构建时结构序已经是 DFS（root 先、后代随后），所以不需要额外查询：
 * 见到 `parent === null` 就开一个新 root，页永远不跨 root。
 *
 * ## 页的字节必须确定
 *
 * 页名由明文算（`sealContent`）。同一份格在两个快照里必须产出同一份字节，否则去重失效。
 * 所以：**保持构建器的 DFS 结构序（父先于子）**、对象的键排序、`undefined` 值**省略**
 * （与 JSON 语义一致，读回时按「没有 value」解析成 `undefined`）。别按格地址排序——
 * 那会把子块排到父块前面，收端 genesis 找不到父。
 */
import type { CellValue } from './cells.ts'
import type { PackCtx } from './merge.ts'

/** 快照格式版本（只写在 manifest；页有自己的 PAGE_FORMAT） */
export const SNAPSHOT_FORMAT = 2
/** 页格式版本 */
export const PAGE_FORMAT = 1

/** 一页的目标格数（≈0.6–1MB 明文；实际字节记在 manifest 里） */
export const PAGE_TARGET_CELLS = 4000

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

/** manifest 里的一页：对象名（`sealContent` 的 HMAC）＋ 格数 ＋ 明文字节数 */
export interface SnapshotPageRef {
  name: string
  cells: number
  bytes: number
}

/** manifest 里的一个 root：顶层块 id ＋ 它的页（按结构序） */
export interface SnapshotRoot {
  id: string
  /**
   * 这个 root 子树在结构序里的最后一个块 id。
   *
   * 增量构建靠它跳过**整个干净 root**：不读它的块，只复制它的页，然后把游标
   * 推到 `last`。缺它（旧 manifest）⇒ 这个 root 只能重建。
   */
  last?: string
  pages: SnapshotPageRef[]
}

/** 一份快照的 manifest */
export interface SnapshotManifest {
  f: number
  dev: string
  seq: number
  at: number
  schema: number
  cur: PackCtx
  roots: SnapshotRoot[]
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
   * 为什么清单要带它：截断按 429 的口径**不读包体**（只信快照年龄），所以
   * 「哪些包里有墓碑」只能由写过/收到过它的设备记下来，再随清单传给读清单的设备。
   * 没有它，离线设备补墓碑的那几个包会被当成普通旧包删掉。
   */
  purgePacks?: { dev: string; seq: number }[]
  /** 用户给这次快照起的名字（自动基线没有） */
  label?: string
}

/** 一页的明文 */
export interface SnapshotPage {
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

/** 名字 → `{dev, seq}`；不是 v2 manifest ⇒ `null`（旧单对象名字会被忽略） */
export function parseManifestName(name: string): { dev: string; seq: number } | null {
  const m = /^snapshots\/([^/]+)\/(\d{12})\/manifest$/.exec(name)
  if (!m) return null
  const seq = Number(m[2])
  if (!Number.isInteger(seq) || seq < 1) return null
  return { dev: m[1]!, seq }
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
 * **一页的明文**：格保持**结构序（父先于子）**、值按键排序、`undefined` 值省略。
 *
 * ⚠️ **不能按格地址排序**：收端 `cellsToOps` 按格首次出现的顺序逐块造 genesis，
 * 子块的 `place` 若排在父块前面，`placeAt` 会抛 `missing parent`（实测：一页里
 * 子块 id 排序在父页之前，整页装不进来）。确定性改由两件事保证：
 * 构建器给的就是 DFS 结构序；块内的值由 `stableJson` 键排序。
 *
 * 省略 `value` 不是省字节，是保持与 `JSON.stringify` 同一个语义：
 * 删除格的值就是 `undefined`，读回时「没有 value 键」＝ `undefined`。
 */
export function serializePage(cells: readonly CellValue[]): Uint8Array {
  const body = cells
    .map((c) => {
      const value = c.value === undefined ? '' : `,"value":${stableJson(c.value)}`
      return `{"key":${JSON.stringify(c.key)}${value},"v":${stableJson(c.v)}}`
    })
    .join(',')
  return new TextEncoder().encode(`{"f":${PAGE_FORMAT},"cells":[${body}]}`)
}

/** manifest 的明文（唯一对象，不需要内容去重；仍按稳定顺序写） */
export function serializeManifest(manifest: SnapshotManifest): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(manifest))
}

/** 读一页；形状坏 ⇒ `null`（调用方按「缺页」处理，不静默半份） */
export function parsePage(bytes: Uint8Array): SnapshotPage | null {
  try {
    const v = JSON.parse(new TextDecoder().decode(bytes)) as unknown
    if (v === null || typeof v !== 'object') return null
    const o = v as Record<string, unknown>
    if (o.f !== PAGE_FORMAT || !Array.isArray(o.cells)) return null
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
    return { f: PAGE_FORMAT, cells }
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
    if (!Array.isArray(o.roots)) return null
    const cur: Record<string, number> = {}
    for (const [k, n] of Object.entries(o.cur as Record<string, unknown>)) {
      if (typeof n === 'number' && Number.isInteger(n) && n >= 0) cur[k] = n
    }
    const roots: SnapshotRoot[] = []
    let totalCells = 0
    let totalBytes = 0
    for (const r of o.roots) {
      if (r === null || typeof r !== 'object') return null
      const ro = r as Record<string, unknown>
      if (typeof ro.id !== 'string' || !Array.isArray(ro.pages)) return null
      if (ro.last !== undefined && typeof ro.last !== 'string') return null
      const pages: SnapshotPageRef[] = []
      for (const p of ro.pages) {
        if (p === null || typeof p !== 'object') return null
        const po = p as Record<string, unknown>
        if (typeof po.name !== 'string' || typeof po.cells !== 'number' || typeof po.bytes !== 'number') return null
        pages.push({ name: po.name, cells: po.cells, bytes: po.bytes })
        totalCells += po.cells
        totalBytes += po.bytes
      }
      roots.push({ id: ro.id, ...(typeof ro.last === 'string' && ro.last !== '' ? { last: ro.last } : {}), pages })
    }
    return {
      f: SNAPSHOT_FORMAT,
      dev: o.dev,
      seq: o.seq,
      at: o.at,
      schema: o.schema,
      cur,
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
