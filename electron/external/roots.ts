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
 */
import { app, dialog, type BrowserWindow, type OpenDialogOptions } from 'electron'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { open as openFile, realpath, stat } from 'node:fs/promises'
import { t } from '../../src/core/infra/msg.ts'
import { sniffAssetMime } from '../../src/core/infra/assets.ts'
import { isSafeAssetRelPath } from '../../src/core/infra/safe-path.ts'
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
  | { status: 'offline' | 'missing' | 'unsafe' | 'error' }

const ROOTS_VERSION = 1 as const
const READ_HEAD = 4096
const IO_TIMEOUT_MS = 8000

let cache: ExternalRootRecord[] | null = null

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
      { name: 'Media', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'mp4', 'webm', 'mov', 'm4v', 'pdf', 'epub'] },
      { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'] },
      { name: 'Videos', extensions: ['mp4', 'webm', 'mov', 'm4v'] },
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
    realFile = await withTimeout(realpath(filePath), IO_TIMEOUT_MS)
    st = await withTimeout(stat(realFile), IO_TIMEOUT_MS)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    return { status: 'error', code: code === 'EACCES' || code === 'EPERM' ? 'permission' : 'io' }
  }
  if (!st.isFile()) return { status: 'error', code: 'unsupported' }

  let head: Uint8Array | null
  try {
    head = await readHead(realFile)
  } catch {
    return { status: 'error', code: 'io' }
  }
  const mime = head ? sniffAssetMime(head) : null
  if (!mime) return { status: 'error', code: 'unsupported' }

  let root: ExternalRootRecord
  try {
    root = await ensureRootForFile(realFile)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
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

/**
 * 把 `rootId + 相对路径` 解析成本机绝对路径。**每个文件请求都验根内包含**：
 * 相对路径只挡 `..`，符号链接逃逸由 `realpath` 再挡一次。
 */
export async function resolveExternalFile(rootId: string, relPath: string): Promise<ExternalResolveResult> {
  if (!isSafeAssetRelPath(relPath)) return { status: 'unsafe' }
  const root = loadRoots().find((r) => r.id === rootId)
  if (!root) return { status: 'offline' }

  let rootStat: Stats
  try {
    rootStat = await withTimeout(stat(root.path), IO_TIMEOUT_MS)
  } catch {
    return { status: 'offline' }
  }
  if (!rootStat.isDirectory()) return { status: 'offline' }

  const abs = resolve(root.path, ...relPath.split('/'))
  if (!isInside(root.path, abs)) return { status: 'unsafe' }

  let realFile: string
  let st: Stats
  try {
    realFile = await withTimeout(realpath(abs), IO_TIMEOUT_MS)
    if (!isInside(root.path, realFile)) return { status: 'unsafe' }
    st = await withTimeout(stat(realFile), IO_TIMEOUT_MS)
  } catch (e) {
    return { status: (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'error' }
  }
  if (!st.isFile()) return { status: 'missing' }
  return { status: 'ok', path: realFile, size: st.size, mtime: Math.floor(st.mtimeMs) }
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
