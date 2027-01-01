/**
 * 一库一窗的窗口管理器：只做窗口、注册表与生命周期。
 *
 * 库数据面的读写/会话/事务全部在内核宿主进程（每库一个独立库宿主）里；
 * 这里不打开 SQLite、不认块语义；壳面 IPC 只按 sender 路由并转给对应宿主。
 */
import { BrowserWindow, dialog, ipcMain, shell, type WebContents } from 'electron'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import {
  DB_FILE,
  HELP_LIBRARY_ID,
  MANIFEST_FILE,
  assessLibraryPath,
  libraryDirName,
  parseManifest,
  type LibraryEntry,
  type OpenFailure,
} from '../../src/core/identity/library.ts'
import { libraryId as mintLibraryId } from '../../src/core/identity/library.ts'
import { findLibraryDirsById, hasLibraryManifest, libraryDir, loadRegistry, markOpened, removeLibrary, saveRegistry, type RegistryIo } from './registry.ts'
import type { KernelInit, KernelRegistry } from '../kernel-registry.ts'
import { SqlRunner } from '../sql-runner.ts'
import { isAssetHash } from '../../src/core/infra/assets.ts'
import { isSqlValues } from '../../src/core/query/sql.ts'
import { isAssetRefValue } from '../../src/core/model/model.ts'
import { registerExternalFile, resolveExternalFile } from '../external/roots.ts'
import { syncAssetIndexOf, SyncService } from '../sync/service.ts'
import type { Transport } from '../net/transport.ts'
import {
  handleOpen,
  handleSeal,
  handleStoreDelete,
  handleStoreDeleteMany,
  handleStoreGet,
  handleStoreList,
  handleStoreListPrefixes,
  handleStoreListWithTime,
  handleStorePut,
  type SyncIpcDeps,
} from '../sync/ipc-handlers.ts'
import { isTargetKind, targetValuesFrom } from '../../src/core/sync/target.ts'
import { syncFolderIn } from '../sync/folder-store.ts'
import type { AssetMeta } from '../../src/core/infra/assets.ts'
import {
  allFlushesAllowClose,
  closeAfterFlush,
  flushAckStatus,
  type CloseDecision,
  type FlushDecision,
} from './close-flush.ts'

export type { OpenFailure }

const CLOSE_ACK_TIMEOUT_MS = 3000
/** 与 `core/query/sql.ts` 的 `SQL_MAX_SOURCE` 同值：壳只引 core 的类型，这里是进程边界的兜底 */
const SQL_MAX_CHARS = 20_000

export interface LibraryManagerDeps {
  io: RegistryIo
  createWindow: (libraryId: string, title: string, blockId?: string) => BrowserWindow
  readBounds: () => { x?: number; y?: number; width: number; height: number; maximized?: boolean }
  writeBounds: (win: BrowserWindow) => void
  onRegistryChanged?: () => void
  hideOnClose?: (win: BrowserWindow) => boolean
  userDataDir: string
  http?: Transport
  kernel: KernelRegistry
  /** 打开/聚焦某库后更新活动落点（机器接口默认目标） */
  onActive?: (libraryId: string) => void
}

export interface OpenedLibrary {
  entry: LibraryEntry
  window: BrowserWindow
}

interface SyncEntry {
  id: string
  current: () => boolean
  svc: SyncService
  cache: Map<string, string>
  pendingPuts: Map<Promise<void>, string>
  pendingSettings: Map<string, string>
  pendingReset: boolean
  hasBook: boolean
}

type OpenResult = { status: 'ok'; window: BrowserWindow } | { status: 'failed'; failure: OpenFailure }

export class LibraryManager {
  private readonly ofContents = new Map<number, string>()
  private readonly deepLinkReady = new Set<number>()
  private readonly pendingDeepLinks = new Map<number, string>()
  private readonly windows = new Map<string, BrowserWindow>()
  private readonly opening = new Map<string, Promise<OpenResult>>()
  private readonly byWindow = new Map<number, string>()
  private readonly flushReady = new Set<number>()
  private readonly flushAttempts = new Map<number, Promise<FlushDecision>>()
  private readonly closing = new Map<number, Promise<CloseDecision>>()
  private readonly skipHide = new Set<number>()
  private readonly syncEntries = new Map<string, Promise<SyncEntry | null>>()
  private readonly sqlRunner = new SqlRunner(join(__dirname, 'sql-worker.cjs'))
  private quitRequested = false
  private flushRequestId = 0

  constructor(private readonly deps: LibraryManagerDeps) {
    ipcMain.on('qua:flush/ready', (event) => {
      if (this.byWindow.has(event.sender.id)) this.flushReady.add(event.sender.id)
    })
  }

  get registry() {
    return loadRegistry(this.deps.io)
  }

  /** 只列主库窗口；快记等 client 窗口不在这张管理表里。 */
  liveWindows(): readonly BrowserWindow[] {
    return [...this.windows.values()].filter((win) => !win.isDestroyed())
  }

  saveRegistry(): void {
    saveRegistry(this.deps.io, this.registry.registry)
  }

  private initOf(id: string, dir: string, name: string, restorePending?: string): KernelInit {
    const loaded = loadRegistry(this.deps.io)
    return {
      id,
      dir,
      name,
      deviceId: loaded.registry.deviceId,
      ...(restorePending !== undefined && restorePending !== '' ? { restorePending } : {}),
    }
  }

  private async startHost(
    id: string,
    dir: string,
    name: string,
    restorePending?: string,
  ): Promise<{ ok: true } | { ok: false; failure: OpenFailure }> {
    const r = await this.deps.kernel.start(this.initOf(id, dir, name, restorePending))
    if (!r.ok) return { ok: false, failure: { reason: 'io', dir, detail: r.error } }
    return { ok: true }
  }

  /* ------------------------------------------------------------ 打开 / 新建 */

  async open(
    id: string,
    blockId?: string,
  ): Promise<OpenResult> {
    if (this.quitRequested) return { status: 'failed', failure: { reason: 'quit-in-progress', dir: id } }
    const opening = this.opening.get(id)
    if (opening) {
      const result = await opening
      if (result.status === 'ok') this.focusWindow(id, result.window, blockId)
      return result
    }

    const existing = this.windows.get(id)
    if (existing && !existing.isDestroyed()) {
      const closing = this.closing.get(existing.webContents.id)
      if (closing) {
        const decision = await closing
        if (this.quitRequested) return { status: 'failed', failure: { reason: 'quit-in-progress', dir: id } }
        if (decision.status === 'blocked' && !existing.isDestroyed()) {
          this.focusWindow(id, existing, blockId)
          return { status: 'ok', window: existing }
        }
        return this.open(id, blockId)
      }
      this.focusWindow(id, existing, blockId)
      return { status: 'ok', window: existing }
    }

    const job = this.openFromRegistry(id, blockId)
    this.opening.set(id, job)
    try {
      return await job
    } finally {
      if (this.opening.get(id) === job) this.opening.delete(id)
    }
  }

  private focusWindow(id: string, win: BrowserWindow, blockId?: string): void {
    if (win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    this.deps.onActive?.(id)
    if (blockId) {
      const wcId = win.webContents.id
      if (this.deepLinkReady.has(wcId)) win.webContents.send('qua:open-block', blockId)
      else this.pendingDeepLinks.set(wcId, blockId)
    }
  }

  private async openFromRegistry(id: string, blockId?: string): Promise<OpenResult> {
    const loaded = loadRegistry(this.deps.io)
    const entry = loaded.registry.libraries.find((l) => l.id === id)
    if (!entry) return { status: 'failed', failure: { reason: 'not-a-library', dir: id } }

    const registeredDir = libraryDir(this.deps.io, entry)
    let dir = registeredDir
    if (!hasLibraryManifest(dir)) {
      const copies = findLibraryDirsById(this.deps.io, id)
      if (copies.length !== 1) {
        return { status: 'failed', failure: { reason: 'missing', dir, copies: copies.length } }
      }
      dir = copies[0]!
    }

    const started = await this.startHost(id, dir, entry.name)
    if (!started.ok) return { status: 'failed', failure: started.failure }
    if (this.quitRequested) return { status: 'failed', failure: { reason: 'quit-in-progress', dir } }

    const latest = loadRegistry(this.deps.io).registry
    const latestEntry = latest.libraries.find((item) => item.id === id)
    if (!latestEntry) {
      await this.deps.kernel.shutdown(id)
      return { status: 'failed', failure: { reason: 'not-a-library', dir: registeredDir } }
    }
    const latestDir = libraryDir(this.deps.io, latestEntry)
    if (latestDir !== registeredDir && latestDir !== dir) {
      await this.deps.kernel.shutdown(id)
      return { status: 'failed', failure: { reason: 'identity-conflict', dir: latestDir, manifestId: id } }
    }
    const resolvedEntry = latestDir === dir ? latestEntry : { ...latestEntry, path: dir }
    const next = {
      ...latest,
      libraries: latest.libraries.map((item) => item.id === id ? resolvedEntry : item),
    }
    saveRegistry(this.deps.io, markOpened(next, id))
    this.deps.onRegistryChanged?.()
    this.deps.onActive?.(id)
    const win = this.deps.createWindow(id, resolvedEntry.name, blockId)
    this.windows.set(id, win)
    this.bind(win, id)
    return { status: 'ok', window: win }
  }

  async openExample(name: string): Promise<OpenResult> {
    const id = HELP_LIBRARY_ID
    if (this.opening.has(id) || this.registry.registry.libraries.some((entry) => entry.id === id)) return this.open(id)
    // 移除只注销注册表，原库可能已有用户笔记。只按清单身份重开，不凭目录名挑副本。
    const copies = findLibraryDirsById(this.deps.io, id)
    if (copies.length > 1) {
      return { status: 'failed', failure: { reason: 'missing', dir: this.deps.io.reposDir, copies: copies.length } }
    }
    return copies.length === 1 ? this.openAt(copies[0]!, name) : this.create(id, name)
  }

  async create(
    id: string,
    name: string,
    parentDir?: string,
    restoreName?: string,
  ): Promise<{ status: 'ok'; window: BrowserWindow } | { status: 'failed'; failure: OpenFailure }> {
    const requestedDir = parentDir ?? join(this.deps.io.reposDir, libraryDirName(name, id))
    if (this.quitRequested) {
      return { status: 'failed', failure: { reason: 'quit-in-progress', dir: requestedDir } }
    }
    if (this.opening.has(id)) return { status: 'failed', failure: { reason: 'identity-conflict', dir: requestedDir, manifestId: id } }
    const loaded = loadRegistry(this.deps.io)
    if (loaded.registry.libraries.some((entry) => entry.id === id)) {
      return { status: 'failed', failure: { reason: 'identity-conflict', dir: requestedDir, manifestId: id } }
    }
    let dir = requestedDir
    if (!parentDir) {
      for (const suffixLen of [8, 12, 16, 32]) {
        if (!existsSync(dir)) break
        dir = join(this.deps.io.reposDir, libraryDirName(name, id, suffixLen))
      }
      if (existsSync(dir)) return { status: 'failed', failure: { reason: 'io', dir, detail: 'library dir already exists' } }
    }
    if (assessLibraryPath(dir, process.platform).zone === 'too-deep') {
      return { status: 'failed', failure: { reason: 'path-too-deep', dir } }
    }

    const job = this.createFresh(id, name, dir, restoreName)
    this.opening.set(id, job)
    try {
      return await job
    } finally {
      if (this.opening.get(id) === job) this.opening.delete(id)
    }
  }

  private async createFresh(
    id: string,
    name: string,
    dir: string,
    restoreName: string | undefined,
  ): Promise<OpenResult> {
    const started = await this.startHost(id, dir, name, restoreName)
    if (!started.ok) return { status: 'failed', failure: started.failure }
    if (this.quitRequested) return { status: 'failed', failure: { reason: 'quit-in-progress', dir } }

    const registry = loadRegistry(this.deps.io).registry
    if (registry.libraries.some((entry) => entry.id === id)) {
      await this.deps.kernel.shutdown(id)
      return { status: 'failed', failure: { reason: 'identity-conflict', dir, manifestId: id } }
    }
    const entry: LibraryEntry = { id, name, path: dir }
    const next = markOpened(
      { ...registry, libraries: [...registry.libraries, entry] },
      id,
    )
    try {
      saveRegistry(this.deps.io, next)
    } catch (e) {
      await this.deps.kernel.shutdown(id)
      return { status: 'failed', failure: { reason: 'io', dir, detail: String(e) } }
    }
    this.deps.onRegistryChanged?.()
    this.deps.onActive?.(id)
    const win = this.deps.createWindow(id, name)
    this.windows.set(id, win)
    this.bind(win, id)
    return { status: 'ok', window: win }
  }

  async openAt(dir: string, defaultName?: string): Promise<OpenResult> {
    if (this.quitRequested) return { status: 'failed', failure: { reason: 'quit-in-progress', dir } }
    const raw = (() => {
      try {
        return readFileSync(join(dir, MANIFEST_FILE), 'utf8')
      } catch {
        return null
      }
    })()
    const parsed = parseManifest(raw)
    if (parsed.status === 'missing') return { status: 'failed', failure: { reason: 'not-a-library', dir } }
    if (parsed.status === 'corrupt') {
      return { status: 'failed', failure: { reason: 'bad-manifest', dir, detail: parsed.reason } }
    }
    const id = parsed.manifest.id
    if (assessLibraryPath(dir, process.platform).zone === 'too-deep') {
      return { status: 'failed', failure: { reason: 'path-too-deep', dir } }
    }
    const loaded = loadRegistry(this.deps.io)
    const known = loaded.registry.libraries.find((l) => l.id === id)
    if (known) {
      const knownDir = libraryDir(this.deps.io, known)
      if (knownDir !== dir) {
        if (hasLibraryManifest(knownDir)) {
          return { status: 'failed', failure: { reason: 'identity-conflict', dir, manifestId: id } }
        }
        saveRegistry(this.deps.io, {
          ...loaded.registry,
          libraries: loaded.registry.libraries.map((l) => (l.id === id ? { ...l, path: dir } : l)),
        })
        this.deps.onRegistryChanged?.()
      }
    } else {
      const entry: LibraryEntry = { id, name: defaultName ?? dir.split('/').pop() ?? id, path: dir }
      saveRegistry(this.deps.io, { ...loaded.registry, libraries: [...loaded.registry.libraries, entry] })
      this.deps.onRegistryChanged?.()
    }
    return this.open(id)
  }

  rename(id: string, name: string): { status: 'ok' } | { status: 'failed'; reason: string } {
    const trimmed = name.trim()
    if (trimmed === '') return { status: 'failed', reason: 'bad-name' }
    const loaded = loadRegistry(this.deps.io)
    if (!loaded.registry.libraries.some((l) => l.id === id)) return { status: 'failed', reason: 'not-a-library' }
    saveRegistry(this.deps.io, {
      ...loaded.registry,
      libraries: loaded.registry.libraries.map((l) => (l.id === id ? { ...l, name: trimmed } : l)),
    })
    this.deps.onRegistryChanged?.()
    const win = this.windows.get(id)
    if (win && !win.isDestroyed()) win.setTitle(trimmed)
    return { status: 'ok' }
  }

  async reveal(id: string): Promise<{ status: 'ok' } | { status: 'failed'; reason: string }> {
    const loaded = loadRegistry(this.deps.io)
    const entry = loaded.registry.libraries.find((l) => l.id === id)
    if (!entry) return { status: 'failed', reason: 'not-a-library' }
    const err = await shell.openPath(libraryDir(this.deps.io, entry))
    return err === '' ? { status: 'ok' } : { status: 'failed', reason: err }
  }

  async remove(id: string): Promise<{ status: 'ok' } | { status: 'failed'; reason: string }> {
    const loaded = loadRegistry(this.deps.io)
    if (!loaded.registry.libraries.some((l) => l.id === id)) return { status: 'failed', reason: 'not-a-library' }
    const win = this.windows.get(id)
    if (win && !win.isDestroyed()) {
      this.skipHide.add(win.webContents.id)
      const closed = await this.closeWithHandshake(win)
      if (closed.status === 'blocked') {
        this.skipHide.delete(win.webContents.id)
        return { status: 'failed', reason: closed.reason }
      }
    }
    const current = loadRegistry(this.deps.io)
    if (!current.registry.libraries.some((l) => l.id === id)) return { status: 'failed', reason: 'not-a-library' }
    saveRegistry(this.deps.io, removeLibrary(current.registry, id))
    this.syncEntries.delete(id)
    this.deps.onRegistryChanged?.()
    await this.deps.kernel.shutdown(id)
    return { status: 'ok' }
  }

  async findByLogicalId(logicalId: string): Promise<string | null> {
    if (this.quitRequested) return null
    const loaded = loadRegistry(this.deps.io)
    for (const entry of loaded.registry.libraries) {
      const dir = libraryDir(this.deps.io, entry)
      if (!hasLibraryManifest(dir)) continue
      const started = await this.deps.kernel.start(this.initOf(entry.id, dir, entry.name))
      if (this.quitRequested) return null
      if (!started.ok) continue
      try {
        const r = (await this.deps.kernel.call(entry.id, 'libraryLogicalId', [])) as
          | { status?: unknown; logicalId?: unknown }
          | null
        if (r?.status === 'ok' && typeof r.logicalId === 'string' && r.logicalId === logicalId) return entry.id
      } catch {
        // 单个库读不了不挡别的库
      }
    }
    return null
  }

  /** 为一个库拉起宿主（不建库窗口）：快捷录入没有主窗时也要能写 */
  async ensureHost(id: string): Promise<boolean> {
    if (this.quitRequested) return false
    const loaded = loadRegistry(this.deps.io)
    let entry = loaded.registry.libraries.find((l) => l.id === id)
    if (!entry) return false
    let dir = libraryDir(this.deps.io, entry)
    if (!hasLibraryManifest(dir)) {
      const copies = findLibraryDirsById(this.deps.io, id)
      if (copies.length !== 1) return false
      dir = copies[0]!
      entry = { ...entry, path: dir }
      saveRegistry(this.deps.io, {
        ...loaded.registry,
        libraries: loaded.registry.libraries.map((l) => (l.id === id ? entry! : l)),
      })
      this.deps.onRegistryChanged?.()
    }
    const started = await this.startHost(id, dir, entry.name)
    return started.ok && !this.quitRequested
  }

  /** 把一个库客户端窗口（快捷录入）登记到 sender→库 的路由表，不进 `windows`（不是主库窗） */
  bindClient(win: BrowserWindow, libraryId: string): void {
    const wc = win.webContents
    const senderId = wc.id
    this.ofContents.set(senderId, libraryId)
    this.byWindow.set(senderId, libraryId)
    win.on('focus', () => this.deps.onActive?.(libraryId))
    wc.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) this.flushReady.delete(senderId)
    })
    wc.on('render-process-gone', () => this.flushReady.delete(senderId))
    wc.on('destroyed', () => {
      this.ofContents.delete(senderId)
      this.byWindow.delete(senderId)
      this.flushReady.delete(senderId)
      this.closing.delete(senderId)
      this.skipHide.delete(senderId)
    })
  }

  /* ------------------------------------------------------------ 绑定与关闭 */

  private bind(win: BrowserWindow, libraryId: string): void {
    const wc = win.webContents
    const senderId = wc.id
    const previous = this.ofContents.get(senderId)
    this.ofContents.set(senderId, libraryId)
    this.byWindow.set(senderId, libraryId)
    if (previous !== undefined && previous !== libraryId) {
      try {
        wc.send('qua:library/changed', { id: libraryId })
      } catch {
        // 还没加载完的窗口启动时会自己读 libraryInfo
      }
    }
    win.on('focus', () => this.deps.onActive?.(libraryId))
    wc.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) this.flushReady.delete(senderId)
    })
    wc.on('render-process-gone', () => this.flushReady.delete(senderId))
    wc.on('destroyed', () => {
      this.ofContents.delete(senderId)
      this.byWindow.delete(senderId)
      this.flushReady.delete(senderId)
      this.closing.delete(senderId)
      this.deepLinkReady.delete(senderId)
      this.pendingDeepLinks.delete(senderId)
      this.skipHide.delete(senderId)
    })
    win.on('close', (e) => {
      if (this.closing.has(senderId) || this.quitRequested) {
        e.preventDefault()
        return
      }
      if (!this.quitRequested && !this.skipHide.has(senderId)) {
        let hidden = false
        try {
          hidden = this.deps.hideOnClose?.(win) === true
        } catch (err) {
          console.warn('[library] hide-on-close failed; closing window', err)
        }
        if (hidden) {
          e.preventDefault()
          return
        }
      }
      e.preventDefault()
      void this.closeWithHandshake(win).then((result) => {
        if (result.status === 'blocked') console.warn(`[library] close kept open (${result.reason})`)
      })
    })
    win.on('closed', () => {
      if (this.windows.get(libraryId) === win) this.windows.delete(libraryId)
    })
  }

  private closeWithHandshake(win: BrowserWindow): Promise<CloseDecision> {
    const wc = win.webContents
    const senderId = wc.id
    const existing = this.closing.get(senderId)
    if (existing) return existing
    const attempt = this.flushAndClose(win).finally(() => {
      if (this.closing.get(senderId) === attempt) this.closing.delete(senderId)
    })
    this.closing.set(senderId, attempt)
    return attempt
  }

  private async flushAndClose(win: BrowserWindow): Promise<CloseDecision> {
    const wc = win.webContents
    const senderId = wc.id
    const flush = await this.askRendererToFlush(wc)
    const result = closeAfterFlush(flush, () => this.destroyLibraryWindow(win, senderId))
    if (result.status === 'blocked' && result.reason === 'close-failed') {
      console.warn('[library] window destroy failed')
    }
    return result
  }

  private destroyLibraryWindow(win: BrowserWindow, senderId: number): void {
    if (win.isDestroyed()) return
    try {
      this.deps.writeBounds(win)
    } catch (e) {
      console.warn('[library] window bounds write failed', e)
    }
    // Windows 的 destroy() 会在 webContents 销毁前同步触发最后关窗退出。
    // 此窗已通过保存判据，继续计作待决会让 quitAll 拒绝唯一一次退出请求。
    this.closing.delete(senderId)
    win.destroy()
    this.ofContents.delete(senderId)
    this.byWindow.delete(senderId)
  }

  private askRendererToFlush(wc: WebContents): Promise<FlushDecision> {
    const senderId = wc.id
    const existing = this.flushAttempts.get(senderId)
    if (existing) return existing
    if (!this.flushReady.has(senderId)) return Promise.resolve({ status: 'not-ready' })
    if (wc.isDestroyed() || wc.isCrashed()) return Promise.resolve({ status: 'renderer-gone' })
    const requestId = ++this.flushRequestId
    const attempt = new Promise<FlushDecision>((resolve) => {
      let done = false
      const finish = (result: FlushDecision): void => {
        if (done) return
        done = true
        ipcMain.removeListener('qua:flush/ack', onAck)
        if (!wc.isDestroyed()) {
          wc.removeListener('destroyed', onDestroyed)
          wc.removeListener('render-process-gone', onGone)
        }
        clearTimeout(timer)
        resolve(result)
      }
      const onAck = (e: Electron.IpcMainEvent, raw: unknown): void => {
        if (e.sender.id !== senderId) return
        const status = flushAckStatus(requestId, raw)
        if (status === 'saved') finish({ status: 'saved' })
        else if (status === 'failed') finish({ status: 'failed' })
      }
      const onDestroyed = (): void => finish({ status: 'renderer-gone' })
      const onGone = (): void => finish({ status: 'renderer-gone' })
      ipcMain.on('qua:flush/ack', onAck)
      wc.once('destroyed', onDestroyed)
      wc.once('render-process-gone', onGone)
      const timer = setTimeout(() => finish({ status: 'timeout' }), CLOSE_ACK_TIMEOUT_MS)
      try {
        wc.send('qua:flush', requestId)
      } catch {
        finish(wc.isDestroyed() || wc.isCrashed() ? { status: 'renderer-gone' } : { status: 'failed' })
      }
    }).finally(() => {
      if (this.flushAttempts.get(senderId) === attempt) this.flushAttempts.delete(senderId)
    })
    this.flushAttempts.set(senderId, attempt)
    return attempt
  }

  async prepareQuit(): Promise<boolean> {
    const wins = BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed())
    const results = await Promise.all(wins.map((win) => this.askRendererToFlush(win.webContents)))
    return allFlushesAllowClose(results)
  }

  async quitAll(): Promise<boolean> {
    this.quitRequested = true
    let finished = false
    try {
      if (this.closing.size > 0 || this.opening.size > 0 || (this.deps.kernel.pendingStarts ?? 0) > 0) return false
      const targets = BrowserWindow.getAllWindows()
        .filter((win) => !win.isDestroyed())
        .map((win) => ({ win, webContents: win.webContents, senderId: win.webContents.id }))
      const flushes = await Promise.all(targets.map((target) => this.askRendererToFlush(target.webContents)))
      if (!allFlushesAllowClose(flushes)) return false

      const targetIds = new Set(targets.map((target) => target.senderId))
      const currentIds = BrowserWindow.getAllWindows()
        .filter((win) => !win.isDestroyed())
        .map((win) => win.webContents.id)
      if (currentIds.some((id) => !targetIds.has(id))) return false

      const flushById = new Map(targets.map((target, i) => [target.senderId, flushes[i]!]))
      const libraryWindows = new Set([...this.windows.values()].filter((win) => targets.some((target) => target.win === win)))
      for (const win of libraryWindows) {
        const target = targets.find((candidate) => candidate.win === win)
        if (!target || win.isDestroyed()) continue
        const result = closeAfterFlush(flushById.get(target.senderId) ?? { status: 'not-ready' }, () =>
          this.destroyLibraryWindow(win, target.senderId),
        )
        if (result.status === 'blocked') {
          console.warn(`[library] quit destroy failed (${result.reason})`)
          return false
        }
      }

      const otherTargets = targets.filter((target) => !libraryWindows.has(target.win))
      await Promise.all(otherTargets.map((target) => new Promise<void>((resolve) => {
        const wc = target.webContents
        if (target.win.isDestroyed() || wc.isDestroyed()) return resolve()
        let timer: NodeJS.Timeout
        const done = (): void => {
          clearTimeout(timer)
          wc.removeListener('destroyed', done)
          resolve()
        }
        wc.once('destroyed', done)
        timer = setTimeout(done, CLOSE_ACK_TIMEOUT_MS + 500)
        try {
          target.win.close()
        } catch {
          done()
        }
      })))

      await this.deps.kernel.quitAll()
      this.syncEntries.clear()
      finished = true
      return true
    } catch (err) {
      console.warn('[library] quit held after close failure:', err instanceof Error ? err.message : String(err))
      return false
    } finally {
      if (!finished) this.quitRequested = false
    }
  }

  /* ------------------------------------------------------------ 查询映射 */

  libraryOfSender(senderId: number): string | null {
    return this.ofContents.get(senderId) ?? null
  }

  libraryDirOfSender(senderId: number): string | null {
    const id = this.ofContents.get(senderId)
    if (!id) return null
    const loaded = loadRegistry(this.deps.io)
    const entry = loaded.registry.libraries.find((l) => l.id === id)
    return entry ? libraryDir(this.deps.io, entry) : null
  }

  makeLibraryId(): string {
    return mintLibraryId()
  }

  /* ------------------------------------------------------------ IPC（只做壳面） */

  /** 同步服务（钥匙与存储留在主进程；设置与簿记的真相在库宿主里）。 */
  private async syncEntryById(id: string): Promise<SyncEntry | null> {
    const existing = this.syncEntries.get(id)
    if (existing) return existing
    if (this.quitRequested) return null
    // 首次读取设置也要共享。移除后即使同 id 再打开，旧任务仍不能写入新库。
    const current = (): boolean => this.syncEntries.get(id) === opening
    const opening = this.loadSyncEntry(id, current)
    this.syncEntries.set(id, opening)
    let entry: SyncEntry | null = null
    try {
      entry = await opening
      return entry
    } finally {
      if (!entry && current()) this.syncEntries.delete(id)
    }
  }

  private async loadSyncEntry(id: string, current: () => boolean): Promise<SyncEntry | null> {
    const loaded = loadRegistry(this.deps.io)
    const found = loaded.registry.libraries.find((l) => l.id === id)
    if (!found) return null
    const dir = libraryDir(this.deps.io, found)
    let cache = new Map<string, string>()
    let hasBook = false
    try {
      const [all, hb] = await Promise.all([
        this.deps.kernel.call(id, 'settings/all', []) as Promise<{ status?: unknown; values?: Record<string, string> } | null>,
        this.deps.kernel.call(id, 'syncHasBookkeeping', []) as Promise<{ ok?: unknown; value?: unknown } | null>,
      ])
      if (!all || all.status !== 'ok' || !all.values) return null
      cache = new Map(Object.entries(all.values))
      hasBook = hb?.value === true
    } catch {
      return null
    }
    if (this.quitRequested || !current()) return null
    const entry: SyncEntry = {
      id, current,
      svc: undefined as unknown as SyncService,
      cache,
      pendingPuts: new Map(),
      pendingSettings: new Map(),
      pendingReset: false,
      hasBook,
    }
    entry.svc = new SyncService({
      libraryDir: dir,
      userDataDir: this.deps.userDataDir,
      libraryId: id,
      getSetting: (key) => entry.cache.get(key) ?? null,
      setSetting: (key, value) => {
        entry.cache.set(key, value)
        entry.pendingSettings.set(key, value)
      },
      resetBookkeeping: () => {
        entry.pendingReset = true
        entry.hasBook = false
      },
      hasBookkeeping: () => entry.hasBook,
      ...(this.deps.http ? { http: this.deps.http } : {}),
    })
    entry.svc.tryKeychainUnlock()
    return entry
  }

  private async syncEntryOf(senderId: number): Promise<SyncEntry | null> {
    const id = this.libraryOfSender(senderId)
    const entry = id ? await this.syncEntryById(id) : null
    return entry?.current() && this.libraryOfSender(senderId) === id ? entry : null
  }

  private async flushSyncEntry(entry: SyncEntry): Promise<void> {
    if (!entry.current()) return
    try {
      if (entry.pendingReset) {
        const r = (await this.deps.kernel.call(entry.id, 'syncResetBookkeeping', [])) as { ok?: unknown } | null
        if (r?.ok === true) entry.pendingReset = false
      }
      for (const [key, value] of [...entry.pendingSettings]) {
        if (!entry.current()) return
        const r = (await this.deps.kernel.call(entry.id, 'settings/set', [key, value])) as { ok?: unknown } | null
        if (r?.ok === true && entry.pendingSettings.get(key) === value) entry.pendingSettings.delete(key)
      }
    } catch (err) {
      console.warn('[sync] flush host settings failed', err)
    }
  }

  installIpc(): void {
    ipcMain.on('kb:kernel/attach', (e) => {
      const libraryId = this.libraryOfSender(e.sender.id)
      if (!libraryId) return
      void this.deps.kernel.attachWindow(libraryId, e.sender).catch((err) => {
        console.warn('[kernel] attach window failed', err)
      })
    })

    ipcMain.handle('qua:library/list', () => {
      const loaded = loadRegistry(this.deps.io)
      return {
        status: 'ok',
        deviceId: loaded.registry.deviceId,
        lastOpenedId: loaded.registry.lastOpenedId ?? null,
        libraries: loaded.registry.libraries.map((e) => ({
          ...e,
          pathZone: assessLibraryPath(libraryDir(this.deps.io, e), process.platform).zone,
        })),
        dropped: loaded.dropped,
        backup: loaded.backup ?? null,
        recovered: loaded.recovered ?? 0,
      }
    })

    ipcMain.on('qua:deep-link-ready', (e) => {
      this.deepLinkReady.add(e.sender.id)
      const blockId = this.pendingDeepLinks.get(e.sender.id)
      if (blockId) {
        this.pendingDeepLinks.delete(e.sender.id)
        e.sender.send('qua:open-block', blockId)
      }
    })

    ipcMain.handle('qua:library/open', async (_e, id: unknown, blockId: unknown) => {
      if (typeof id !== 'string') return { status: 'failed', reason: 'bad-args' }
      if (blockId !== undefined && typeof blockId !== 'string') return { status: 'failed', reason: 'bad-args' }
      const r = await this.open(id, blockId)
      return r.status === 'ok' ? { status: 'ok' } : { status: 'failed', failure: r.failure }
    })

    ipcMain.handle('qua:library/info', async (e) => {
      const id = this.libraryOfSender(e.sender.id)
      if (!id) return { status: 'failed', reason: 'no-library' }
      try {
        const r = (await this.deps.kernel.call(id, 'libraryInfo', [])) as Record<string, unknown> | null
        if (r?.status === 'ok') return r
      } catch {
        // 宿主暂不可达
      }
      return { status: 'failed', reason: 'no-library' }
    })

    ipcMain.handle('qua:library/logical-id', async (e) => {
      const id = this.libraryOfSender(e.sender.id)
      if (!id) return { status: 'failed', reason: 'no-library' }
      try {
        const r = (await this.deps.kernel.call(id, 'libraryLogicalId', [])) as { status?: unknown; logicalId?: unknown } | null
        if (r?.status === 'ok' && typeof r.logicalId === 'string') return { status: 'ok', logicalId: r.logicalId }
      } catch {
        // 宿主暂不可达
      }
      return { status: 'failed', reason: 'no-library' }
    })

    ipcMain.handle('qua:library/create', async (_e, id: unknown, name: unknown, dir: unknown) => {
      if (typeof id !== 'string' || typeof name !== 'string') return { status: 'failed', reason: 'bad-args' }
      if (dir !== undefined && typeof dir !== 'string') return { status: 'failed', reason: 'bad-args' }
      const r = await this.create(id, name, dir)
      return r.status === 'ok' ? { status: 'ok' } : { status: 'failed', failure: r.failure }
    })

    ipcMain.handle('qua:library/open-at', async (_e, dir: unknown) => {
      if (typeof dir !== 'string' || dir === '') return { status: 'failed', reason: 'bad-args' }
      const r = await this.openAt(dir)
      return r.status === 'ok' ? { status: 'ok' } : { status: 'failed', failure: r.failure }
    })

    const ownedPathOf = async (senderId: number, hash: string): Promise<string | null> => {
      const id = this.libraryOfSender(senderId)
      if (!id) return null
      const r = (await this.deps.kernel.call(id, 'assetLocate', [hash])) as { status?: unknown; path?: unknown } | null
      return r?.status === 'ok' && typeof r.path === 'string' && existsSync(r.path) ? r.path : null
    }
    const sourcePathOf = async (senderId: number, src: unknown): Promise<string | null> => {
      if (!src || typeof src !== 'object') return null
      const d = src as { kind?: unknown; hash?: unknown; ref?: unknown }
      if (d.kind === 'owned' && typeof d.hash === 'string' && isAssetHash(d.hash)) {
        return ownedPathOf(senderId, d.hash)
      }
      if (d.kind === 'external' && isAssetRefValue(d.ref)) {
        const ref = d.ref as { root: string; path: string }
        const r = await resolveExternalFile(ref.root, ref.path)
        return r.status === 'ok' ? r.path : null
      }
      return null
    }
    const copyStreams = (srcPath: string, dest: string): Promise<void> =>
      pipeline(createReadStream(srcPath), createWriteStream(dest))
    const cleanName = (name: unknown, fallback: string): string => {
      const n = typeof name === 'string' ? basename(name).trim() : ''
      return n !== '' && n !== '.' && n !== '..' ? n : fallback
    }

    ipcMain.handle('qua:assets/copy-into-library', async (e, ref: unknown) => {
      const id = this.libraryOfSender(e.sender.id)
      if (!id || !isAssetRefValue(ref)) return { status: 'bad-args' }
      const r = await resolveExternalFile(ref.root, ref.path)
      if (r.status !== 'ok') return { status: 'error', code: r.status }
      return this.deps.kernel.call(id, 'assetPutPath', [r.path])
    })

    ipcMain.handle('qua:assets/open-source', async (e, src: unknown) => {
      if (!this.libraryOfSender(e.sender.id)) return { status: 'no-library' }
      const p = await sourcePathOf(e.sender.id, src)
      if (!p) return { status: 'error', code: 'missing' }
      const err = await shell.openPath(p)
      return err === '' ? { status: 'ok' } : { status: 'error', code: err }
    })

    ipcMain.handle('qua:assets/export-source', async (e, src: unknown, name: unknown) => {
      if (!this.libraryOfSender(e.sender.id)) return { status: 'no-library' }
      const p = await sourcePathOf(e.sender.id, src)
      if (!p) return { status: 'error', code: 'missing' }
      const win = BrowserWindow.fromWebContents(e.sender)
      const opts = { defaultPath: cleanName(name, basename(p)) }
      const picked = await (win ? dialog.showSaveDialog(win, opts) : dialog.showSaveDialog(opts))
      if (picked.canceled || picked.filePath === '') return { status: 'canceled' }
      await copyStreams(p, picked.filePath)
      return { status: 'ok', path: picked.filePath }
    })

    ipcMain.handle('qua:assets/reference-from-hash', async (e, hash: unknown, name: unknown) => {
      if (!this.libraryOfSender(e.sender.id)) return { status: 'no-library' }
      if (typeof hash !== 'string' || !isAssetHash(hash)) return { status: 'bad-args' }
      const p = await ownedPathOf(e.sender.id, hash)
      if (!p) return { status: 'error', code: 'missing' }
      const win = BrowserWindow.fromWebContents(e.sender)
      const opts = { defaultPath: cleanName(name, basename(p)) }
      const picked = await (win ? dialog.showSaveDialog(win, opts) : dialog.showSaveDialog(opts))
      if (picked.canceled || picked.filePath === '') return { status: 'canceled' }
      await copyStreams(p, picked.filePath)
      const reg = await registerExternalFile(picked.filePath)
      return reg.status === 'ok' ? { status: 'ok', ref: reg.ref, name: reg.name } : { status: 'error', code: reg.status === 'error' ? reg.code : 'io' }
    })

    const libraryRelay = (channel: string, method: string): void => {
      ipcMain.handle(channel, async (e, ...args: unknown[]) => {
        const id = this.libraryOfSender(e.sender.id)
        if (!id) return { status: 'no-library' }
        try {
          return await this.deps.kernel.call(id, method, args)
        } catch (err) {
          return { status: 'error', error: err instanceof Error ? err.message : String(err) }
        }
      })
    }
    /**
     * 用户写的 SQL：不经写库的宿主，由可以整个杀掉的只读进程执行。
     * 库文件由 sender 所在的窗口推出，页面指定不了别的文件。
     */
    ipcMain.handle('qua:library/sql', async (e, sql: unknown, self: unknown, today: unknown, values: unknown) => {
      const id = this.libraryOfSender(e.sender.id)
      const dir = id === null ? undefined : this.deps.kernel.helloOf(id)?.dir
      if (!dir) return { status: 'no-library' }
      if (typeof sql !== 'string' || sql.length > SQL_MAX_CHARS || typeof today !== 'string' || !isSqlValues(values)) return { status: 'bad-args' }
      return this.sqlRunner.run(join(dir, DB_FILE), { sql, self: typeof self === 'string' ? self : null, today, values })
    })
    libraryRelay('qua:library/doc', 'doc')
    libraryRelay('qua:library/doc-window', 'docWindow')
    libraryRelay('qua:library/blocks', 'blocks')
    libraryRelay('qua:library/sync-blocks', 'syncBlocks')
    libraryRelay('qua:library/sync-order', 'syncOrder')
    libraryRelay('qua:library/sync-roots', 'syncRoots')
    libraryRelay('qua:library/candidates', 'candidates')
    libraryRelay('qua:library/tree', 'tree')
    libraryRelay('qua:library/catalog', 'catalog')
    libraryRelay('qua:library/alias-targets', 'aliasTargets')
    libraryRelay('qua:library/identity', 'identity')
    libraryRelay('qua:library/fts-map', 'ftsMap')
    libraryRelay('qua:library/dependents', 'dependents')
    libraryRelay('qua:library/mentions', 'mentions')
    libraryRelay('qua:library/roots', 'roots')
    libraryRelay('qua:library/relations', 'relations')
    libraryRelay('qua:library/index-rows', 'indexRows')
    libraryRelay('qua:library/index-following', 'indexFollowing')
    libraryRelay('qua:library/index-children', 'indexChildren')
    libraryRelay('qua:library/index-rank-taken', 'indexRankTaken')
    libraryRelay('qua:library/asset-ref-blocks', 'assetRefBlocks')
    libraryRelay('qua:settings/get', 'settings/get')
    libraryRelay('qua:settings/set', 'settings/set')
    libraryRelay('qua:search/query', 'search')

    ipcMain.handle('qua:library/backup', async (e, label: unknown) => {
      const id = this.libraryOfSender(e.sender.id)
      if (!id) return { status: 'failed', reason: 'no-library' }
      try {
        return await this.deps.kernel.call(id, 'backupLibrary', [label])
      } catch (err) {
        return { status: 'error', error: err instanceof Error ? err.message : String(err) }
      }
    })

    const assetRelay = (channel: string, method: string): void => {
      ipcMain.handle(channel, async (e, ...args: unknown[]) => {
        const id = this.libraryOfSender(e.sender.id)
        if (!id) return { status: 'no-library' }
        try {
          return await this.deps.kernel.call(id, method, args)
        } catch (err) {
          return { status: 'error', error: err instanceof Error ? err.message : String(err) }
        }
      })
    }
    assetRelay('qua:assets/index', 'assetIndex')
    assetRelay('qua:assets/read', 'assetRead')
    assetRelay('qua:assets/put-by-hash', 'assetPutByHash')
    assetRelay('qua:assets/put', 'assetPut')
    assetRelay('qua:assets/put-path', 'assetPutPath')
    assetRelay('qua:assets/delete', 'assetDelete')
    assetRelay('qua:assets/ocr-gap', 'assetOcrGap')
    assetRelay('qua:assets/ocr-state', 'assetOcrState')
    assetRelay('qua:assets/ocr-texts', 'assetOcrTexts')
    assetRelay('qua:assets/ref-blocks', 'assetRefBlocks')

    const syncDeps = (entry: SyncEntry): SyncIpcDeps & Pick<SyncEntry, 'pendingPuts'> => ({
      db: null as never,
      store: () => entry.svc.currentStore(),
      pendingPuts: entry.pendingPuts,
      rootKey: () => entry.svc.rootKeyOrNull(),
      keyState: () => entry.svc.keyState(),
    })
    const runSync = async <F, R>(
      e: Electron.IpcMainInvokeEvent,
      fallback: F,
      fn: (entry: SyncEntry) => Promise<R> | R,
    ): Promise<F | R> => {
      const entry = await this.syncEntryOf(e.sender.id)
      if (!entry) return fallback
      try {
        return await fn(entry)
      } finally {
        await this.flushSyncEntry(entry)
      }
    }
    const hostSync = async (e: Electron.IpcMainInvokeEvent, method: string, args: unknown[]): Promise<unknown> => {
      const id = this.libraryOfSender(e.sender.id)
      if (!id) return { ok: false, error: 'no-library' }
      try {
        return await this.deps.kernel.call(id, method, args)
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    ipcMain.handle('qua:sync/status', (e) =>
      runSync(e, { status: 'no-library' }, (entry) => entry.svc.status()),
    )
    ipcMain.handle('qua:sync/ensure-meta', (e) =>
      runSync(e, { ok: false, id: '', reason: 'no-library' }, (entry) => entry.svc.ensureRemoteMeta()),
    )
    ipcMain.handle('qua:sync/create-key', (e) =>
      runSync(e, { ok: false, error: 'no-library' }, async (entry) => {
        const r = await entry.svc.createKey(Date.now())
        return 'error' in r ? { ok: false, error: r.error } : { ok: true, recoveryCode: r.recoveryCode }
      }),
    )
    ipcMain.handle('qua:sync/unlock', (e, code: unknown) =>
      typeof code === 'string'
        ? runSync(e, { ok: false, reason: 'bad-code' }, (entry) => entry.svc.unlock(code))
        : { ok: false, reason: 'bad-code' },
    )
    ipcMain.handle('qua:sync/probe-key', (e, raw: unknown) =>
      typeof raw === 'string'
        ? runSync(e, { ok: false, reason: 'bad-key' }, (entry) => entry.svc.probeKey(raw))
        : { ok: false, reason: 'bad-key' },
    )
    ipcMain.handle('qua:sync/adopt-key', (e, raw: unknown) =>
      typeof raw === 'string'
        ? runSync(e, { ok: false, reason: 'bad-key' }, (entry) => entry.svc.adoptKey(raw))
        : { ok: false, reason: 'bad-key' },
    )
    ipcMain.handle('qua:sync/mark-join-pending', (e) =>
      runSync(e, { ok: false, error: 'no-library' }, (entry) => {
        entry.svc.markJoinPending()
        return { ok: true }
      }),
    )
    ipcMain.handle('qua:sync/clear-join-pending', (e) =>
      runSync(e, { ok: false, error: 'no-library' }, (entry) => {
        entry.svc.clearJoinPending()
        return { ok: true }
      }),
    )
    ipcMain.handle('qua:sync/export-key', (e) =>
      runSync(e, { ok: false, text: null }, (entry) => ({ ok: true, text: entry.svc.exportKey() })),
    )
    ipcMain.handle('qua:sync/target-get', (e) =>
      runSync(e, { ok: false, error: 'no-library' }, (entry) => ({ ok: true, ...entry.svc.targetView() })),
    )
    ipcMain.handle('qua:sync/target-set', (e, kind: unknown, raw: unknown) => {
      const values = isTargetKind(kind) ? targetValuesFrom(kind, raw) : null
      if (!isTargetKind(kind) || values === null) return { ok: false, error: 'bad-args' }
      return runSync(e, { ok: false, error: 'no-library' }, (entry) => entry.svc.saveTarget(kind, values))
    })
    ipcMain.handle('qua:sync/auto-set', (e, on: unknown) =>
      runSync(e, { ok: false, error: 'no-library' }, (entry) => entry.svc.setAuto(on === true)),
    )
    ipcMain.handle('qua:sync/pick-folder', async (e) => {
      const win = BrowserWindow.fromWebContents(e.sender)
      const opts: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] }
      const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      const dir = picked.filePaths[0]
      if (picked.canceled || dir === undefined) return { ok: false }
      try {
        return { ok: true, path: syncFolderIn(dir) }
      } catch {
        return { ok: false, error: 'folder-readonly' }
      }
    })
    ipcMain.handle('qua:sync/test-connector', (e) =>
      runSync(e, { ok: false, reason: 'no-library' }, (entry) => entry.svc.testConnector()),
    )
    ipcMain.handle('qua:sync/mark-synced', (e, at: unknown) =>
      runSync(e, { ok: true }, (entry) => {
        if (typeof at === 'number') entry.svc.markSynced(at)
        return { ok: true }
      }),
    )
    ipcMain.handle('qua:sync/assets', async (e, referenced: unknown) => {
      const id = this.libraryOfSender(e.sender.id)
      if (!id) return { ok: false, error: 'no-library' }
      const dir = this.libraryDirOfSender(e.sender.id)
      const entry = await this.syncEntryOf(e.sender.id)
      if (!dir || !entry) return { ok: false, error: 'no-library' }
      const refs = Array.isArray(referenced) ? referenced.filter((x): x is string => typeof x === 'string' && isAssetHash(x)) : []
      try {
        const paths = new Map<string, string>()
        const assertCurrent = () => {
          if (!entry.current()) throw new Error('no-library')
        }
        const call = async (method: string, args: unknown[]) => {
          assertCurrent()
          const reply = await this.deps.kernel.call(id, method, args)
          assertCurrent()
          return reply
        }
        const r = await entry.svc.syncAssets({
          assertCurrent,
          // 轮到本次请求再读索引，才能看到重载前那一轮刚补回的文件。
          assets: async () => {
            const { rows, referenced } = syncAssetIndexOf(await call('syncAssetIndex', []))
            for (let i = 0; i < rows.length; i += 1000) {
              const batch = rows.slice(i, i + 1000).map((row) => row.hash)
              const located = (await call('assetLocateMany', [batch])) as { status?: unknown; paths?: Record<string, string> } | null
              if (located?.status !== 'ok' || !located.paths || typeof located.paths !== 'object' || Array.isArray(located.paths)) {
                throw new Error('asset locations unavailable')
              }
              for (const [hash, path] of Object.entries(located.paths)) {
                if (typeof path !== 'string') throw new Error('invalid asset location')
                if (existsSync(path)) paths.set(hash, path)
              }
            }
            mkdirSync(join(dir, 'assets'), { recursive: true })
            // 只有索引行而文件丢了，不算本地已有：可以从远端按原 hash 补回。
            const local = new Map(rows.filter((row) => paths.has(row.hash)).map((row) => [row.hash, row] as const))
            return { local, referenced }
          },
          openRead: (hash) => {
            const path = paths.get(hash)
            return path ? createReadStream(path) : null
          },
          writeFile: async (hash, tmpPath, mime, dims) => {
            const bytes = new Uint8Array(readFileSync(tmpPath))
            const res = (await call('assetPutByHash', [hash, bytes, mime, dims])) as
              | { ok?: boolean; meta?: AssetMeta; error?: string }
              | null
            if (!res || res.ok !== true || !res.meta) throw new Error(res?.error ?? 'asset put failed')
            return res.meta
          },
          scratchPath: () => join(dir, 'assets', `.dl-${process.pid}-${Math.random().toString(36).slice(2, 8)}.tmp`),
          referenced: refs,
        })
        await this.flushSyncEntry(entry)
        assertCurrent()
        return { ok: true, ...r }
      } catch (err) {
        // 中途断线时 service 已登记待重试引用，也必须落盘。
        await this.flushSyncEntry(entry)
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    })
    ipcMain.handle('qua:sync/ready', (e) =>
      runSync(e, { ok: false, reason: 'no-library' }, (entry) => entry.svc.readyToSync()),
    )
    ipcMain.handle('qua:sync/seal', (e, kind, epoch, dev, seq, plain) =>
      runSync(e, { ok: false, error: 'no-library' }, (entry) => handleSeal(syncDeps(entry), kind, epoch, dev, seq, plain)),
    )
    ipcMain.handle('qua:sync/open', (e, kind, epoch, dev, seq, bytes) =>
      runSync(e, { ok: false, error: 'no-library' }, (entry) => handleOpen(syncDeps(entry), kind, epoch, dev, seq, bytes)),
    )
    ipcMain.handle('qua:sync/store-put', (e, name, bytes) =>
      runSync(e, { ok: false, error: 'no-library' }, (entry) => handleStorePut(syncDeps(entry), name, bytes)),
    )
    ipcMain.handle('qua:sync/store-get', (e, name) =>
      runSync(e, { ok: false, error: 'no-library' }, (entry) => handleStoreGet(syncDeps(entry), name)),
    )
    ipcMain.handle('qua:sync/store-list', (e, prefix, startAfter) =>
      runSync(e, { ok: false, error: 'no-library' }, (entry) => handleStoreList(syncDeps(entry), prefix, startAfter)),
    )
    ipcMain.handle('qua:sync/store-list-prefixes', (e, prefix) =>
      runSync(e, { ok: false, error: 'no-library' }, (entry) => handleStoreListPrefixes(syncDeps(entry), prefix)),
    )
    ipcMain.handle('qua:sync/store-list-with-time', (e, prefix) =>
      runSync(e, { ok: false, error: 'no-library' }, (entry) => handleStoreListWithTime(syncDeps(entry), prefix)),
    )
    ipcMain.handle('qua:sync/store-delete', (e, name) =>
      runSync(e, { ok: false, error: 'no-library' }, (entry) => handleStoreDelete(syncDeps(entry), name)),
    )
    ipcMain.handle('qua:sync/store-delete-many', (e, names) =>
      runSync(e, { ok: false, error: 'no-library' }, (entry) => handleStoreDeleteMany(syncDeps(entry), names)),
    )
    ipcMain.handle('qua:sync/book-load', (e) => hostSync(e, 'syncBookLoad', []))
    ipcMain.handle('qua:sync/book-ctxs', (e, pairs) => hostSync(e, 'syncBookCtxs', [pairs]))
    ipcMain.handle('qua:sync/subtree-ids', (e, ids) => hostSync(e, 'syncSubtreeIds', [ids]))
    ipcMain.handle('qua:sync/book-flush', (e, delta) => hostSync(e, 'syncBookFlush', [delta]))
    ipcMain.handle('qua:sync/snapshot-state', (e) => hostSync(e, 'syncSnapshotState', []))
    ipcMain.handle('qua:sync/changes-take', (e) => hostSync(e, 'syncChangesTake', []))
    ipcMain.handle('qua:sync/begin-full', (e) => hostSync(e, 'syncBeginFull', []))
    ipcMain.handle('qua:sync/hashes', (e, ids) => hostSync(e, 'syncHashes', [ids]))
    ipcMain.handle('qua:sync/versions', (e, keys) => hostSync(e, 'syncVersions', [keys]))
    ipcMain.handle('qua:sync/state-hashes', (e) => hostSync(e, 'syncStateHashes', []))
    ipcMain.handle('qua:sync/orphan-hashes', (e) => hostSync(e, 'syncOrphanHashes', []))
    ipcMain.handle('qua:sync/restore-pending', (e) =>
      runSync(e, { ok: false, error: 'no-library' }, (entry) => ({ ok: true, name: entry.svc.restorePending() })),
    )
    ipcMain.handle('qua:sync/clear-restore-pending', (e) =>
      runSync(e, { ok: false, error: 'no-library' }, (entry) => {
        entry.svc.finishRestore()
        return { ok: true }
      }),
    )
    ipcMain.handle('qua:sync/fork-snapshot', async (e, snapshotName: unknown, name: unknown) => {
      const sourceId = this.libraryOfSender(e.sender.id)
      if (!sourceId || typeof snapshotName !== 'string') return { status: 'failed', reason: 'bad-args' }
      if (!/^snapshots\/[^/]+\/\d{12}\/manifest$/.test(snapshotName)) return { status: 'failed', reason: 'bad-args' }
      const source = await this.syncEntryById(sourceId)
      const material = source?.svc.forkMaterial()
      if (!material) return { status: 'failed', reason: 'locked' }
      const loaded = loadRegistry(this.deps.io)
      const sourceName = loaded.registry.libraries.find((l) => l.id === sourceId)?.name ?? sourceId
      const id = this.makeLibraryId()
      const title = typeof name === 'string' && name.trim() !== '' ? name.trim().slice(0, 64) : sourceName
      const created = await this.create(id, title, undefined, snapshotName)
      if (created.status === 'failed') return { status: 'failed', reason: 'create' }
      const target = await this.syncEntryById(id)
      if (!target || !target.svc.adoptFork({ ...material })) {
        await this.remove(id)
        return { status: 'failed', reason: 'adopt' }
      }
      await this.flushSyncEntry(target)
      return { status: 'ok', libraryId: id }
    })
  }
}
