/**
 * 外部本机文件：**设备上已授权的根 ＋ 库内相对路径**。
 *
 * 库内容只保存 `{root, path, mime, size, mtime}`；根的绝对路径只住在这台机器的
 * `userData/external-roots.json`。于是：
 *   · 换机器/换挂载点，映射一次根，所有相对路径一起恢复；
 *   · 库同步不会带出用户名或 NAS 地址；
 *   · 协议处理器只服务已授权根内的文件，渲染层拿不到裸路径。
 *
 * 应用**不挂载、不认证、不存凭据**：NAS/SMB 的连接归操作系统；这里只读已挂载的卷。
 *
 * ## 两个状态是两件事
 *
 * **根是连接**：它在不在线决定「整片引用能不能碰」，按 rootId 探测并缓存几秒；
 * **文件是引用**：它存在与否、有没有换版，按每个 sourceKey 探。把两者压成一个
 * 「文件不可用」，用户在 NAS 掉线时会看到一墙「缺失」，然后去重新链接一堆其实
 * 好好躺着的文件。
 */
import { app, dialog, type BrowserWindow, type OpenDialogOptions } from 'electron'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { open as openFile, realpath, stat, access } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { t } from '../../src/core/infra/msg.ts'
import { mimeOfExt, sniffAssetMime } from '../../src/core/infra/assets.ts'
import { isSafeAssetRelPath } from '../../src/core/infra/safe-path.ts'
import {
  fileStateOfError,
  fileVersionState,
  rootStateOfError,
  type ExternalRootInfo,
  type ProbedState,
  type RootState,
  type SourceProbeResult,
} from '../../src/core/infra/source-state.ts'
import type { AssetRef } from '../../src/core/model/model.ts'

interface ExternalRootRecord {
  id: string
  /** 已 realpath 的挂载点/目录；只在本机 */
  path: string
  label: string
  addedAt: number
}

interface RootsFile {
  version: 1
  roots: ExternalRootRecord[]
}

export type ExternalPickResult =
  | { status: 'ok'; ref: AssetRef; name: string }
  | { status: 'canceled' }
  | { status: 'error'; code: 'unsupported' | 'io' | 'permission' | 'unsafe' }

export type ExternalResolveResult =
  | { status: 'ok'; path: string; size: number; mtime: number }
  | { status: 'offline' | 'missing' | 'unreadable' | 'unsafe' | 'error' }

export type ExternalRemapResult =
  | { status: 'ok'; path: string; label: string }
  | { status: 'canceled' }
  | { status: 'error'; code: 'io' | 'permission' | 'unsafe' }

const ROOTS_VERSION = 1 as const
const READ_HEAD = 4096
const IO_TIMEOUT_MS = 8000
/** 根状态缓存：一次 `stat` 管住这几秒内的所有文件探测，避免一墙引用打出一场 stat 风暴。 */
const ROOT_TTL_MS = 5000
/** 批量探测的并发上限：SMB 上同时开几十个请求会把这段网络抽干。 */
const PROBE_CONCURRENCY = 4

let cache: ExternalRootRecord[] | null = null

interface RootCacheEntry {
  state: RootState
  at: number
  lastSeen?: number
}

const rootCache = new Map<string, RootCacheEntry>()
const rootInflight = new Map<string, Promise<RootCacheEntry>>()

function rootsFile(): string {
  return join(app.getPath('userData'), 'external-roots.json')
}

function loadRoots(): ExternalRootRecord[] {
  if (cache) return cache
  try {
    if (!existsSync(rootsFile())) {
      cache = []
      return cache
    }
    const raw = JSON.parse(readFileSync(rootsFile(), 'utf8')) as Partial<RootsFile>
    if (raw.version !== ROOTS_VERSION || !Array.isArray(raw.roots)) {
      cache = []
      return cache
    }
    cache = raw.roots.filter(
      (r): r is ExternalRootRecord =>
        Boolean(r) &&
        typeof r.id === 'string' &&
        /^[a-z0-9_-]{4,64}$/i.test(r.id) &&
        typeof r.path === 'string' &&
        r.path !== '' &&
        typeof r.label === 'string' &&
        typeof r.addedAt === 'number',
    )
  } catch {
    cache = []
  }
  return cache
}

function saveRoots(roots: readonly ExternalRootRecord[]): void {
  cache = [...roots]
  const file = rootsFile()
  const tmp = `${file}.tmp-${process.pid}`
  writeFileSync(tmp, JSON.stringify({ version: ROOTS_VERSION, roots }, null, 2), { mode: 0o600 })
  renameSync(tmp, file)
}

export async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  const { promise, reject } = Promise.withResolvers<T>()
  const timer = setTimeout(() => reject(new Error('external root timeout')), ms)
  try {
    return await Promise.race([p, promise])
  } finally {
    clearTimeout(timer)
  }
}

function isInside(root: string, path: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)
}

function errnoOf(e: unknown): string | undefined {
  return (e as NodeJS.ErrnoException | undefined)?.code
}

/** 探测一个根，短 TTL 内复用结果。`lastSeen` 只留在内存：它是设备事实，不写库。 */
async function probeRoot(record: ExternalRootRecord): Promise<RootCacheEntry> {
  const now = Date.now()
  const cached = rootCache.get(record.id)
  if (cached && now - cached.at < ROOT_TTL_MS) return cached
  const pending = rootInflight.get(record.id)
  if (pending) return pending
  const job = (async (): Promise<RootCacheEntry> => {
    let entry: RootCacheEntry
    try {
      const st = await withTimeout(stat(record.path), IO_TIMEOUT_MS)
      if (st.isDirectory()) {
        entry = { state: 'online', at: Date.now(), lastSeen: Date.now() }
      } else {
        entry = {
          state: 'offline',
          at: Date.now(),
          ...(cached?.lastSeen !== undefined ? { lastSeen: cached.lastSeen } : {}),
        }
      }
    } catch (e) {
      entry = {
        state: rootStateOfError(errnoOf(e)),
        at: Date.now(),
        ...(cached?.lastSeen !== undefined ? { lastSeen: cached.lastSeen } : {}),
      }
    }
    rootCache.set(record.id, entry)
    return entry
  })().finally(() => rootInflight.delete(record.id))
  rootInflight.set(record.id, job)
  return job
}

/** 一个根此刻的状态（设置面/重试动作/文件探测共用）。 */
export async function rootState(rootId: string): Promise<{ state: RootState; lastSeen?: number }> {
  const root = loadRoots().find((r) => r.id === rootId)
  if (!root) return { state: 'offline' }
  const entry = await probeRoot(root)
  return { state: entry.state, ...(entry.lastSeen !== undefined ? { lastSeen: entry.lastSeen } : {}) }
}

async function findRootForFile(realFile: string): Promise<ExternalRootRecord | null> {
  const roots = loadRoots()
  // 最长根优先：嵌套挂载时用更具体的那个
  const sorted = [...roots].sort((a, b) => b.path.length - a.path.length)
  for (const root of sorted) {
    try {
      const realRoot = await withTimeout(realpath(root.path), IO_TIMEOUT_MS)
      if (isInside(realRoot, realFile)) {
        if (realRoot !== root.path) {
          root.path = realRoot
          rootCache.delete(root.id)
          saveRoots(roots)
        }
        return root
      }
    } catch {
      // 掉线的根跳过；不去猜它是不是“应该”包含这个文件
    }
  }
  return null
}

async function ensureRootForFile(realFile: string): Promise<ExternalRootRecord> {
  const hit = await findRootForFile(realFile)
  if (hit) return hit
  const parent = await withTimeout(realpath(dirname(realFile)), IO_TIMEOUT_MS)
  if (dirname(parent) === parent) return Promise.reject(Object.assign(new Error('unsafe root'), { code: 'EUNSAFE' }))
  const roots = loadRoots()
  const root: ExternalRootRecord = {
    id: randomBytes(8).toString('hex'),
    path: parent,
    label: basename(parent) || parent,
    addedAt: Date.now(),
  }
  saveRoots([...roots, root])
  return root
}

async function readHead(path: string): Promise<Uint8Array | null> {
  const fh = await withTimeout(openFile(path), IO_TIMEOUT_MS)
  try {
    const buf = new Uint8Array(READ_HEAD)
    const { bytesRead } = await withTimeout(fh.read(buf, 0, buf.length, 0), IO_TIMEOUT_MS)
    return bytesRead > 0 ? buf.subarray(0, bytesRead) : null
  } finally {
    await fh.close()
  }
}

/**
 * 选一个本机文件并登记成外部引用。文件所在目录若还没有授权根，就授这一个目录
 * （不扫描、不递归；应用只读被引用的那一个文件）。
 */
export async function pickExternalMedia(win: BrowserWindow | null): Promise<ExternalPickResult> {
  const opts: OpenDialogOptions = {
    title: t('ui.asset.referenceLocal'),
    properties: ['openFile'],
    filters: [
      { name: 'Media', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'mp4', 'webm', 'mov', 'm4v', 'mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'pdf', 'epub'] },
      { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'] },
      { name: 'Videos', extensions: ['mp4', 'webm', 'mov', 'm4v'] },
      { name: 'Audio', extensions: ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac'] },
      { name: 'Books', extensions: ['pdf', 'epub'] },
      { name: 'All files', extensions: ['*'] },
    ],
  }
  const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (picked.canceled || picked.filePaths.length === 0) return { status: 'canceled' }
  return registerExternalFile(picked.filePaths[0]!)
}

/** 把一个已存在的本机文件登记成外部引用（拖入/选择共用这一个入口）。 */
export async function registerExternalFile(filePath: string): Promise<ExternalPickResult> {
  let realFile: string
  let st: Stats
  try {
    const expanded = filePath.startsWith('~/') ? join(homedir(), filePath.slice(2)) : filePath
    realFile = await withTimeout(realpath(expanded), IO_TIMEOUT_MS)
    st = await withTimeout(stat(realFile), IO_TIMEOUT_MS)
  } catch (e) {
    const code = errnoOf(e)
    return { status: 'error', code: code === 'EACCES' || code === 'EPERM' ? 'permission' : 'io' }
  }
  if (!st.isFile()) return { status: 'error', code: 'unsupported' }

  let head: Uint8Array | null
  try {
    head = await readHead(realFile)
  } catch {
    return { status: 'error', code: 'io' }
  }
  /**
   * 类型识别不是准入闸：嗅得出走嗅出的，嗅不出的信后缀、再兜底 octet-stream——
   * 身体分派只认三种能力，其余一律文件 chip，mime 认错不驱动任何渲染。
   */
  const mime = (head ? sniffAssetMime(head) : null) ?? mimeOfExt(basename(realFile)) ?? 'application/octet-stream'

  let root: ExternalRootRecord
  try {
    root = await ensureRootForFile(realFile)
  } catch (e) {
    const code = errnoOf(e)
    return {
      status: 'error',
      code: code === 'EACCES' || code === 'EPERM' ? 'permission' : code === 'EUNSAFE' ? 'unsafe' : 'io',
    }
  }

  const rel = relative(root.path, realFile)
  const posix = rel.split(sep).join('/')
  if (!isSafeAssetRelPath(posix)) return { status: 'error', code: 'unsafe' }

  return {
    status: 'ok',
    name: basename(realFile),
    ref: {
      root: root.id,
      path: posix,
      mime,
      size: st.size,
      mtime: Math.floor(st.mtimeMs),
    },
  }
}

type LocateResult =
  | { status: 'ok'; path: string; size: number; mtime: number }
  | { status: 'offline' | 'missing' | 'unreadable' | 'unsafe' }

/**
 * 把 `rootId + 相对路径` 定位成本机文件（**唯一一份路径校验**：协议、封面、探测共用）。
 *
 * 相对路径只挡 `..`，符号链接逃逸由 `realpath` 再挡一次。根先按短 TTL 探测：
 * 掉线时不再对每个文件各 stat 一次根。
 */
async function locateExternal(rootId: string, relPath: string): Promise<LocateResult> {
  if (!isSafeAssetRelPath(relPath)) return { status: 'unsafe' }
  const root = loadRoots().find((r) => r.id === rootId)
  // 这台设备从没授权过这个根（典型：外部引用随库同步到新电脑）：是「缺失」，不是「盘离线」。
  if (!root) return { status: 'missing' }
  const rs = await probeRoot(root)
  if (rs.state !== 'online') return { status: rs.state }

  const abs = resolve(root.path, ...relPath.split('/'))
  if (!isInside(root.path, abs)) return { status: 'unsafe' }

  let realFile: string
  let st: Stats
  try {
    realFile = await withTimeout(realpath(abs), IO_TIMEOUT_MS)
    if (!isInside(root.path, realFile)) return { status: 'unsafe' }
    st = await withTimeout(stat(realFile), IO_TIMEOUT_MS)
  } catch (e) {
    return { status: fileStateOfError(errnoOf(e)) }
  }
  if (!st.isFile()) return { status: 'missing' }
  return { status: 'ok', path: realFile, size: st.size, mtime: Math.floor(st.mtimeMs) }
}

/**
 * 把 `rootId + 相对路径` 解析成本机绝对路径。**每个文件请求都验根内包含**。
 */
export async function resolveExternalFile(rootId: string, relPath: string): Promise<ExternalResolveResult> {
  const r = await locateExternal(rootId, relPath)
  if (r.status === 'ok') return r
  return { status: r.status }
}

/**
 * 探一个文件来源**此刻**的样子：根离线就是离线（不把文件说成缺失），
 * 文件在但与快照版本不同就是 `changed`。不给绝对路径——那是设备事实。
 */
export async function probeSource(ref: AssetRef): Promise<SourceProbeResult> {
  const r = await locateExternal(ref.root, ref.path)
  if (r.status !== 'ok') {
    // `unsafe` 是坏引用（路径逃逸/形状不对），对用户而言等于这一格解析不到文件
    const state: ProbedState = r.status === 'unsafe' ? 'missing' : r.status
    return { state, mime: ref.mime }
  }
  /**
   * `stat` 成功不等于读得出来：目录有 `x` 而文件没有 `r` 时，stat 照常回答。
   * 只用一次 `access(R_OK)` 把「在但没权限」与「缺失」分开——两者的动作不同。
   */
  try {
    await withTimeout(access(r.path, fsConstants.R_OK), IO_TIMEOUT_MS)
  } catch (e) {
    return { state: fileStateOfError(errnoOf(e)), mime: ref.mime, size: r.size, mtime: r.mtime }
  }
  return {
    state: fileVersionState(ref, r),
    mime: ref.mime,
    size: r.size,
    mtime: r.mtime,
  }
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++
      if (i >= items.length) return
      out[i] = await fn(items[i]!)
    }
  })
  await Promise.all(workers)
  return out
}

/**
 * 批量探测（渲染层只探可见项；上限由 IPC 入口挡）。
 *
 * **按根分组、每组 8s 收口**：一根慢/掉线的 NAS 不该把另一个好根的文件也标成离线
 * （整批共用一个超时就会这样）。同组内并发 4；不同根并行（上限 4 个根）。
 */
export async function probeSources(refs: readonly AssetRef[]): Promise<SourceProbeResult[]> {
  if (refs.length === 0) return []
  const groups = new Map<string, { ref: AssetRef; index: number }[]>()
  refs.forEach((ref, index) => {
    const group = groups.get(ref.root)
    if (group) group.push({ ref, index })
    else groups.set(ref.root, [{ ref, index }])
  })
  const out: SourceProbeResult[] = []
  await mapLimit([...groups.values()], PROBE_CONCURRENCY, async (group) => {
    let results: SourceProbeResult[]
    try {
      results = await withTimeout(
        mapLimit(group.map((item) => item.ref), PROBE_CONCURRENCY, probeSource),
        IO_TIMEOUT_MS,
      )
    } catch {
      // 这一根没在 8s 内回答：只把它自己的项报成离线，用户拿到的动作是重试
      results = group.map((item) => ({ state: 'offline' as const, mime: item.ref.mime }))
    }
    group.forEach((item, i) => {
      out[item.index] = results[i]!
    })
  })
  return out
}

/** 设备上登记的所有根：给「管理外部根」面用（path 只在设置/详情里显示）。 */
export async function listExternalRoots(): Promise<ExternalRootInfo[]> {
  return mapLimit(loadRoots(), PROBE_CONCURRENCY, async (root) => {
    const entry = await probeRoot(root)
    return {
      id: root.id,
      label: root.label,
      path: root.path,
      state: entry.state,
      ...(entry.lastSeen !== undefined ? { lastSeen: entry.lastSeen } : {}),
    }
  })
}

/**
 * **重新定位一个根**：根 id 不变，只换本机挂载点 ⇒ 所有库内相对引用一起恢复。
 *
 * 不吃凭据、不挂载；只认一个已存在的目录。文件系统根被拒（与授权一个文件时的
 * 上界判据同一条：不给整块盘）。
 */
export async function remapExternalRoot(rootId: string, newPath: string): Promise<ExternalRemapResult> {
  const roots = loadRoots()
  const root = roots.find((r) => r.id === rootId)
  if (!root) return { status: 'error', code: 'io' }
  let real: string
  let st: Stats
  try {
    real = await withTimeout(realpath(newPath), IO_TIMEOUT_MS)
    st = await withTimeout(stat(real), IO_TIMEOUT_MS)
  } catch (e) {
    const code = errnoOf(e)
    return { status: 'error', code: code === 'EACCES' || code === 'EPERM' ? 'permission' : 'io' }
  }
  if (!st.isDirectory()) return { status: 'error', code: 'io' }
  if (dirname(real) === real) return { status: 'error', code: 'unsafe' }
  root.path = real
  saveRoots(roots)
  rootCache.delete(rootId)
  return { status: 'ok', path: real, label: root.label }
}

/** 选一个目录并把它接到已有根上（案件入口；取消与失败分开回答）。 */
export async function remapExternalRootViaDialog(
  win: BrowserWindow | null,
  rootId: string,
): Promise<ExternalRemapResult> {
  const opts: OpenDialogOptions = {
    title: t('ui.asset.relocateRoot'),
    properties: ['openDirectory'],
  }
  const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (picked.canceled || picked.filePaths.length === 0) return { status: 'canceled' }
  return remapExternalRoot(rootId, picked.filePaths[0]!)
}

/** 设备上当前登记了几个外部根（诊断/设置面用；不暴露路径）。 */
export function externalRootCount(): number {
  return loadRoots().length
}

/** 根 id → 显示名（设置面/详情用；不暴露路径）。 */
export function externalRootLabel(rootId: string): string | null {
  return loadRoots().find((r) => r.id === rootId)?.label ?? null
}

/** 封面缓存键的一部分：外部来源按当前文件版本变；库内按 hash 不变。 */
export function externalVersionKey(rootId: string, relPath: string, size: number, mtime: number): string {
  return createHash('sha256').update(`${rootId}\0${relPath}\0${size}\0${mtime}`).digest('hex').slice(0, 24)
}
