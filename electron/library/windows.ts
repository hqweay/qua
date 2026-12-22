/**
 * 一库一窗：窗口 ↔ 库 ↔ 会话的**唯一**登记处。
 *
 * ## 为什么是「一张表管会话」而不是「每个窗口自己开库」
 *
 * 一库一窗的形状。三个失败模式都只在散开时出现：
 *   ① 同一库开两个窗口 ⇒ 两条连接、两个写者 ⇒ WAL 下不报错、只丢更新；
 *   ② 窗口关了连接没关 ⇒ 下次打开撞「database is locked」；
 *   ③ IPC 不知道消息来自哪个库 ⇒ 渲染层得自己带库 id，而它拿到的 id 可能过期。
 *
 * ⇒ 两张 Map（`byId`／`byWebContents`）＋ 一条规则：**消息按 `event.sender.id` 路由**，
 * 渲染层永远不告诉主进程「我是哪个库」。
 *
 * ## 关闭握手（最容易「差一句」的地方）
 *
 * `close` → `preventDefault` → 通知 renderer flush → 等 ack（或 1.5s 超时）→
 * 写窗口 bounds → 关该库 DB（若是最后一窗）→ `destroy()`。
 *
 * 为什么必须握手：renderer 的落盘是 250ms 防抖，关窗那一刻可能还有一笔没发出去。
 * 不握手＝「关掉重开少最后一句」。
 */
import { BrowserWindow, app, dialog, ipcMain, shell, type WebContents } from 'electron'
import { DatabaseSync } from 'node:sqlite'
import { createReadStream, createWriteStream, existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { registerExternalFile, resolveExternalFile } from '../external/roots.ts'
import { ASSET_DELETE_BATCH, isAssetHash } from '../../src/core/infra/assets.ts'
import { isAssetRefValue, type AssetRef } from '../../src/core/model/model.ts'
import { SyncService } from '../sync/service.ts'
import type { Transport } from '../net/transport.ts'
import {
  handleBeginFull,
  handleBookCtxs,
  handleBookFlush,
  handleBookLoad,
  handleChangesTake,
  handleHashes,
  handleOpen,
  handleOrphanHashes,
  handleStateHashes,
  handleSeal,
  handleSnapshotState,
  handleStoreDelete,
  handleStoreDeleteMany,
  handleStoreGet,
  handleStoreList,
  handleStoreListPrefixes,
  handleStoreListWithTime,
  handleStorePut,
  handleVersions,
  type SyncIpcDeps,
} from '../sync/ipc-handlers.ts'
import { clearBookkeeping, hasBookkeeping } from './sync-store.ts'
import {
  DB_FILE,
  DB_SCHEMA_VERSION,
  MANIFEST_FILE,
  assessLibraryPath,
  libraryDirName,
  parseManifest,
  isLogicalLibraryId,
  type LibraryEntry,
} from '../../src/core/identity/library.ts'
import { LIBRARY_ID_SETTING } from '../sync/meta.ts'
import { findLibraryDirsById, hasLibraryManifest, libraryDir, loadRegistry, markOpened, removeLibrary, saveRegistry, type RegistryIo } from './registry.ts'
import { openSession, readAliasTargets, readAssetRefBlocks, readBlocks, readCatalog, readCandidates, readDependentIds, readDoc, readDocWindow, readFtsMap, readIdentity, readIndexChildren, readIndexFollowing, readIndexRankTaken, readIndexRows, readRelations, readRoots, readSubtreeIds, readSyncBlocks, readSyncOrder, readSyncRoots, readTree, saveContent, type OpenFailure, type RepoSession } from './session.ts'
import { hasContent, isSearchPlan, readSeq, searchFts, searchFtsPlan, snapshotLibrary, type RowWrite } from './sqlite.ts'
import type { OcrCommitRow } from '../../src/core/ocr/gate.ts'
import { readMeta } from './meta.ts'
import { META_KEYS, libraryId as mintLibraryId } from '../../src/core/identity/library.ts'
import { t } from '../../src/core/infra/msg.ts'
import { isCandidatePlan } from '../../src/core/storage/library-reads.ts'
import { commitReviewed, reviewedReceipt } from './reviewed.ts'
import { isDerivedPath, isDerivedPlan, type DerivedPlan } from '../../src/core/storage/derived-plans.ts'
import { S3_FIELDS, type S3Values } from '../../src/core/sync/s3-config.ts'

/**
 * 关窗握手等 renderer 回话的上限。超时就强关——卡住比丢一句话更糟。
 * 1.5s 是拿短链路标的：冷启动首笔（含分词器预热）或队列忙时一条落盘链可达数秒，
 * 超时强关等于关窗丢最后一批——与「不动就丢」同罪，放宽到 3s（只有真在落盘时才等满）。
 */
const CLOSE_ACK_TIMEOUT_MS = 3000

/** 读一个库设置（`settings` 表里的一行；没有／读不了 ⇒ `null`） */
function readSetting(session: RepoSession, key: string): string | null {
  try {
    const rows = session.db.prepare('select value from settings where key = ?').all(key) as { value: string }[]
    return rows[0]?.value ?? null
  } catch {
    return null
  }
}

/** 写一个库设置（插入或覆盖） */
function writeSetting(session: RepoSession, key: string, value: string): void {
  session.db
    .prepare('insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value')
    .run(key, value)
}

/** 渲染层送来的 S3 表单值：只收声明里的字段、只收字符串；坏形状 ⇒ `null` */
function normalizeS3Values(raw: unknown): S3Values | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const out = {} as S3Values
  for (const f of S3_FIELDS) {
    const v = o[f.key]
    if (v !== undefined && typeof v !== 'string') return null
    out[f.key] = typeof v === 'string' ? v : ''
  }
  return out
}

/**
 * `doc` 的 roots 参数形状：**非空字符串数组，有数量上限**。
 *
 * 不校验 32-hex：root 是「要装哪一个视图根」的 id，形状由内容决定（引用目标也可以是 root）；
 * 这里只挡两件事：空串，以及「一次问整库」——一次 Doc 是 1 个（页）或几天（日记流窗口），
 * 512 已经给未来查询页留了余量。
 */
function isRootList(v: unknown): v is string[] {
  return (
    Array.isArray(v) &&
    v.length > 0 &&
    v.length <= 512 &&
    v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 256)
  )
}

/**
 * 一批地址名（已归一化）。上限比 id 清单低：它只装「这一笔要建的名字」，
 * 几十个就已经是批量导入的形态了。
 */
function isNameList(v: unknown): v is string[] {
  return (
    Array.isArray(v) &&
    v.length > 0 &&
    v.length <= 128 &&
    v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 256)
  )
}

/** 一页候选的条数上限：分页的意义是「每次只问一页」，一次问几万条是调用方的 bug */
const PAGE_LIMIT_MAX = 2000

function isPageLimit(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= PAGE_LIMIT_MAX
}

/** `parent`／`left` 这类「可空 id」参数：null 或非空字符串，没有第三种形状 */
function isNullableId(v: unknown): v is string | null {
  return v === null || (typeof v === 'string' && v !== '' && v.length <= 256)
}

export interface LibraryManagerDeps {
  io: RegistryIo
  /** 建一个库窗口；`libraryId` 是它订阅的库 */
  createWindow: (libraryId: string, title: string, blockId?: string) => BrowserWindow
  /** 读窗口位置记忆（主进程自己的 `window-state.json`） */
  readBounds: () => { x?: number; y?: number; width: number; height: number; maximized?: boolean }
  writeBounds: (win: BrowserWindow) => void
  /**
   * 注册表刚落了一次盘（开库／建库都会走到）。
   * 「最近的库」这类**构建时快照**的消费者靠它重建自己，否则永远停在启动那一刻。
   */
  onRegistryChanged?: () => void
  /** 应用数据目录（钥匙串文件住这里，与库目录无关） */
  userDataDir: string
  /** 出站传输（组合根装 trace／夹具）；缺省走真实 `fetch` */
  http?: Transport
  /**
   * 后台常驻：关闭请求是否改由隐藏到托盘接管（返回 true ⇒ 保留窗口与会话）。
   * 仅用户点关窗的路径询问；`quitAll()` 与内部 `remove()` 永远走关闭握手。
   */
  hideOnClose?: (win: BrowserWindow) => boolean
}

export interface OpenedLibrary {
  entry: LibraryEntry
  session: RepoSession
}

export class LibraryManager {
  /** `libraryId → 会话`。**一个库一条连接、一个写者。** */
  private readonly sessions = new Map<string, RepoSession>()
  /**
   * **每会话一个同步服务**（各自一把 RK、各自一个连接器选择）。
   *
   * 为什么按会话而不是全局：两个库可能同步到两个不同的桶，
   * 而「解开的 RK」也只对打开它的那个库有意义。
   */
  private readonly syncServices = new Map<string, SyncService>()
  /** `webContents.id → libraryId`。IPC 只按这一条路由。 */
  private readonly ofContents = new Map<number, string>()
  /** 渲染层订阅好块链接之后的就绪集合；未就绪的投递先存着，不丢消息 */
  private readonly deepLinkReady = new Set<number>()
  private readonly pendingDeepLinks = new Map<number, string>()
  /** `libraryId → 窗口`。同库再打开＝聚焦这一扇。 */
  private readonly windows = new Map<string, BrowserWindow>()
  /** 正在关闭的窗口：`close` 里 preventDefault 之后走到这里，避免重入 */
  private readonly closing = new Set<number>()
  /** 退出流程进行中：所有窗口都必须真关（走握手），不许被后台常驻藏起来 */
  private quitRequested = false
  /** 程序性清理关闭（移除库）：本次关闭不走隐藏，仍走握手 */
  private readonly skipHide = new Set<number>()

  constructor(private readonly deps: LibraryManagerDeps) {}

  /* ------------------------------------------------------------ 注册表 */

  get registry() {
    return loadRegistry(this.deps.io)
  }

  saveRegistry(): void {
    // 每次都从盘上重读再写，避免两份内存副本（主进程只有一处状态：盘）
    saveRegistry(this.deps.io, this.registry.registry)
  }

  /* ------------------------------------------------------------ 打开 */

  /**
   * 逻辑库 id → 本机注册表里的库 id（跨库链接落点）。
   *
   * 只读打开每个库的 `qua.db` 读一行 `settings['lib-id']`，不建会话、不迁移、
   * 不改盘：反查是偶尔一次的点链接动作，不值得为它添第二份真相（注册表字段）。
   */
  findByLogicalId(logicalId: string): string | null {
    if (!isLogicalLibraryId(logicalId)) return null
    const loaded = loadRegistry(this.deps.io)
    for (const entry of loaded.registry.libraries) {
      const dir = libraryDir(this.deps.io, entry)
      if (!hasLibraryManifest(dir)) continue
      let db: DatabaseSync | null = null
      try {
        db = new DatabaseSync(join(dir, DB_FILE), { readOnly: true })
        const rows = db.prepare('select value from settings where key = ?').all(LIBRARY_ID_SETTING) as { value: string }[]
        if (isLogicalLibraryId(rows[0]?.value) && rows[0]!.value === logicalId) return entry.id
      } catch {
        // 单个库读不了不挡别的库：链接可能指向另一扇窗
      } finally {
        db?.close()
      }
    }
    return null
  }

  /**
   * 打开一个库（已有窗口就聚焦）。
   *
   * 返回失败原因时**不建窗口**：让调用方决定怎么说（欢迎页／对话框）。
   */
  open(id: string, blockId?: string): { status: 'ok'; window: BrowserWindow } | { status: 'failed'; failure: OpenFailure } {
    const existing = this.windows.get(id)
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore()
      existing.show()
      existing.focus()
      // 已开窗口可能还在 boot（top-level await 没走完 ⇒ 订阅还没挂）。
      // 没就绪就先存着，等渲染层的 ready 信号到达再投，避免静默丢链接。
      if (blockId) {
        const wcId = existing.webContents.id
        if (this.deepLinkReady.has(wcId)) existing.webContents.send('qua:open-block', blockId)
        else this.pendingDeepLinks.set(wcId, blockId)
      }
      return { status: 'ok', window: existing }
    }

    const loaded = loadRegistry(this.deps.io)
    let entry = loaded.registry.libraries.find((l) => l.id === id)
    if (!entry) {
      return { status: 'failed', failure: { reason: 'not-a-library', dir: id } }
    }

    let registry = loaded.registry
    let dir = libraryDir(this.deps.io, entry)
    /**
     * 注册表里的路径失效时，`repos/` 下可能还留着**唯一一份同 id 的目录**（用户改名/复制过）。
     * 不在缺失路径上静默初始化一个空库（那会让「内容还在别处」看起来像「库空了」），
     * 先按 manifest id 找回；找到多份是歧义，不替用户挑。
     */
    if (!hasLibraryManifest(dir)) {
      const copies = findLibraryDirsById(this.deps.io, id)
      if (copies.length !== 1) {
        return { status: 'failed', failure: { reason: 'missing', dir, copies: copies.length } }
      }
      dir = copies[0]!
      entry = { ...entry, path: dir }
      registry = { ...registry, libraries: registry.libraries.map((l) => (l.id === id ? entry! : l)) }
    }

    const opened = openSession(dir, { expectId: id, deviceId: loaded.registry.deviceId })
    if (opened.status === 'failed') return { status: 'failed', failure: opened.failure }

    const session = opened.session
    this.sessions.set(id, session)
    this.ensureSyncService(session)

    // 记「这次打开的是它」，并把名字写回注册表（库名以 manifest/DB 为准，注册表只缓存）
    saveRegistry(this.deps.io, markOpened(registry, id))
    this.deps.onRegistryChanged?.()

    const win = this.deps.createWindow(id, entry.name, blockId)
    this.windows.set(id, win)
    this.bind(win, session)

    return { status: 'ok', window: win }
  }

  /**
   * **给一个会话建同步服务**（幂等）。
   *
   * `runSync` 在这里是一个**明确的占位**：真引擎要渲染层的库读写面，
   * 而主进程拿不到（那是模型层的事）。所以链路先通、引擎后接——
   * 这一步让「钥匙能生成、能解锁、状态能读」可用，而 `syncNow` 会返回
   * `not-wired`，一个可读的状态而不是一个假成功。
   */
  private ensureSyncService(session: RepoSession): void {
    if (this.syncServices.has(session.id)) return
    const svc = new SyncService({
      libraryDir: session.dir,
      userDataDir: this.deps.userDataDir,
      libraryId: session.id,
      // 同步设置（S3 配置、逻辑库 id、写入者 id）住这个库的 settings 表；DB 连接归会话所有
      getSetting: (key) => readSetting(session, key),
      setSetting: (key, value) => writeSetting(session, key, value),
      /**
       * 远端 meta 换了世代：本地 hash/游标/时钟是对旧世代的缓存，整份作废。
       * 这里是唯一有 session.db 的地方，清表在装配层做，service 只判「该不该清」。
       */
      resetBookkeeping: () => clearBookkeeping(session.db),
      hasBookkeeping: () => hasBookkeeping(session.db),
      ...(this.deps.http ? { http: this.deps.http } : {}),
    })
    /**
     * **启动时用钥匙串自动解锁**：钥匙串里有这份库的 RK 就直接解出来缓存，
     * 用户不用每次重启重新输恢复码；启动那一轮同步也不会卡在 locked。
     */
    svc.tryKeychainUnlock()
    this.syncServices.set(session.id, svc)
  }

  /**
   * 新建一个库：建目录 → 初始化 → **写恢复待办** → 开窗。
   *
   * `restoreName` 必须在开窗**之前**写：渲染层的启动会问一次「这个库还等不等快照」
   * 来决定 seed 演示内容还是进空森林。窗口一旦创建，它的加载是异步的、会与这里的
   * 后续步骤并发——先建窗后写标记，就有机会让副本被 seed 成演示库。
   */
  create(
    id: string,
    name: string,
    parentDir?: string,
    restoreName?: string,
  ): { status: 'ok'; window: BrowserWindow } | { status: 'failed'; failure: OpenFailure } {
    const loaded = loadRegistry(this.deps.io)
    let dir = parentDir ?? join(this.deps.io.reposDir, libraryDirName(name, id))
    if (!parentDir) {
      // 同名 + 同尾缀撞目录：确定性地延长尾缀（不换随机源），全长仍撞才算失败
      for (const suffixLen of [8, 12, 16, 32]) {
        if (!existsSync(dir)) break
        dir = join(this.deps.io.reposDir, libraryDirName(name, id, suffixLen))
      }
      if (existsSync(dir)) return { status: 'failed', failure: { reason: 'io', dir, detail: 'library dir already exists' } }
    }
    // 容量在初始化之前验：太深的目录不许撒 manifest/db 进去再在导入资产时才爆
    if (assessLibraryPath(dir, process.platform).zone === 'too-deep') {
      return { status: 'failed', failure: { reason: 'path-too-deep', dir } }
    }
    const opened = openSession(dir, { expectId: id, deviceId: loaded.registry.deviceId })
    if (opened.status === 'failed') return { status: 'failed', failure: opened.failure }

    const session = opened.session
    this.sessions.set(id, session)
    this.ensureSyncService(session)
    if (restoreName !== undefined) {
      const svc = this.syncServices.get(id)
      if (!svc || !svc.markRestorePending(restoreName)) {
        this.remove(id)
        return { status: 'failed', failure: { reason: 'io', dir, detail: 'restore marker' } }
      }
    }
    // 新建库一律显式存 path：默认库与外部库从此是同一种形状（placement 是记录，不是派生）
    const entry: LibraryEntry = { id, name, path: dir }
    const next = markOpened(
      { ...loaded.registry, libraries: [...loaded.registry.libraries.filter((l) => l.id !== id), entry] },
      id,
    )
    saveRegistry(this.deps.io, next)
    this.deps.onRegistryChanged?.()

    const win = this.deps.createWindow(id, name)
    this.windows.set(id, win)
    this.bind(win, session)
    return { status: 'ok', window: win }
  }

  /**
   * **从一份远端快照恢复 = fork 一个新库**（v1 的恢复形状）。
   *
   * 为什么不原地回退：回退后的本地状态会被下一次 pull 用**更晚的包**合并回来
   * （LWW 不会让时间倒流）。唯一不与合并代数打架的形状是「新库」：
   * 新目录、新库 id、新写入者（日志前缀不撞），复制**读能力**（钥匙 ＋ 连接器），
   * 把「先从这份 manifest 恢复」写成新库的待办；它第一轮同步执行
   * `bootstrap({ name })`，然后照常拉尾巴。
   *
   * 失败时把刚建的库摘掉：不留一个「空着且打不开远端」的库在用户面前。
   */
  forkFromSnapshot(
    sourceId: string,
    snapshotName: string,
    preferredName?: string,
  ): { status: 'ok'; libraryId: string } | { status: 'failed'; reason: string } {
    const svc = this.syncServices.get(sourceId)
    const material = svc?.forkMaterial()
    if (!material) return { status: 'failed', reason: 'locked' }
    if (!/^snapshots\/[^/]+\/\d{12}\/manifest$/.test(snapshotName)) return { status: 'failed', reason: 'bad-args' }

    const source = loadRegistry(this.deps.io).registry.libraries.find((l) => l.id === sourceId)
    const id = mintLibraryId()
    const name =
      typeof preferredName === 'string' && preferredName.trim() !== ''
        ? preferredName.trim().slice(0, 64)
        : t('ui.sync.snapshotForkName', { name: source?.name ?? sourceId })
    const created = this.create(id, name, undefined, snapshotName)
    if (created.status === 'failed') return { status: 'failed', reason: 'create' }

    const target = this.syncServices.get(id)
    if (!target || !target.adoptFork({ ...material })) {
      this.remove(id)
      return { status: 'failed', reason: 'adopt' }
    }
    return { status: 'ok', libraryId: id }
  }

  /**
   * 打开一个**任意目录**下的库（「打开库…」与首次启动的「加载已有库」走这里）。
   *
   * 身份从**目录里的 manifest** 读（`library.json.id` 是权威），不信任路径与调用方：
   *   · 目录里没有 manifest ⇒ 不是库，拒绝（绝不往用户目录里撒文件）；
   *   · 这个 id 已经登记在别处 ⇒ 拒绝（两份同 id 是副本；打开哪份都必须是显式的）；
   *   · 没登记过 ⇒ 登记为外部库（`entry.path`），显示名先用目录名（open 之后以库为准）。
   * 之后的流程与 `open(id)` 完全同一条：同库已开＝聚焦，否则开窗。
   */
  openAt(dir: string): { status: 'ok'; window: BrowserWindow } | { status: 'failed'; failure: OpenFailure } {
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
    // 登记之前验容量：太深则不登记、不改注册表（目录本身一字不动，搬浅之后可再加入）。
    // 已登记库的「路径修复」也走这里——目标位置太深时同样拒绝，不把条目修进死胡同。
    if (assessLibraryPath(dir, process.platform).zone === 'too-deep') {
      return { status: 'failed', failure: { reason: 'path-too-deep', dir } }
    }
    const loaded = loadRegistry(this.deps.io)
    const known = loaded.registry.libraries.find((l) => l.id === id)
    if (known) {
      const knownDir = libraryDir(this.deps.io, known)
      if (knownDir !== dir) {
        // 旧路径还有库 ⇒ 这是**两份同 id 副本**，打开哪份必须显式，拒绝自动挑。
        if (hasLibraryManifest(knownDir)) {
          return { status: 'failed', failure: { reason: 'identity-conflict', dir, manifestId: id } }
        }
        // 旧路径已经不在了/空了 ⇒ 用户刚选中的就是这份库现在的家，修注册表后打开。
        saveRegistry(this.deps.io, {
          ...loaded.registry,
          libraries: loaded.registry.libraries.map((l) => (l.id === id ? { ...l, path: dir } : l)),
        })
        this.deps.onRegistryChanged?.()
      }
    } else {
      const entry: LibraryEntry = { id, name: dir.split('/').pop() ?? id, path: dir }
      saveRegistry(this.deps.io, {
        ...loaded.registry,
        libraries: [...loaded.registry.libraries, entry],
      })
      this.deps.onRegistryChanged?.()
    }
    return this.open(id)
  }

  /**
   * 改**注册表里的显示名**：库内容与目录都不动。
   * 名字是壳的缓存（manifest/DB 只认 id），所以这里不需要开库、也不需要迁移。
   */
  rename(id: string, name: string): { status: 'ok' } | { status: 'failed'; reason: string } {
    const trimmed = name.trim()
    if (trimmed === '') return { status: 'failed', reason: 'bad-name' }
    const loaded = loadRegistry(this.deps.io)
    if (!loaded.registry.libraries.some((l) => l.id === id)) return { status: 'failed', reason: 'not-a-library' }
    saveRegistry(this.deps.io, {
      ...loaded.registry,
      libraries: loaded.registry.libraries.map((l) => (l.id === id ? { ...l, name: trimmed } : l)),
    })
    const win = this.windows.get(id)
    if (win && !win.isDestroyed()) win.setTitle(trimmed)
    return { status: 'ok' }
  }

  /** 在系统文件管理器里打开库目录（不删、不改内容） */
  async reveal(id: string): Promise<{ status: 'ok' } | { status: 'failed'; reason: string }> {
    const loaded = loadRegistry(this.deps.io)
    const entry = loaded.registry.libraries.find((l) => l.id === id)
    if (!entry) return { status: 'failed', reason: 'not-a-library' }
    const err = await shell.openPath(libraryDir(this.deps.io, entry))
    return err === '' ? { status: 'ok' } : { status: 'failed', reason: err }
  }

  /**
   * 从注册表移除：**只摘条目，不删目录**。目录还在，之后能通过「加入已有库…」重新登记。
   * 已开的窗口按正常关闭握手关掉（不能留下一个指向已移除条目的活会话）。
   */
  remove(id: string): { status: 'ok' } | { status: 'failed'; reason: string } {
    const loaded = loadRegistry(this.deps.io)
    if (!loaded.registry.libraries.some((l) => l.id === id)) return { status: 'failed', reason: 'not-a-library' }
    saveRegistry(this.deps.io, removeLibrary(loaded.registry, id))
    const win = this.windows.get(id)
    if (win && !win.isDestroyed()) {
      this.skipHide.add(win.webContents.id)
      win.close()
    }
    return { status: 'ok' }
  }

  /* ------------------------------------------------------------ 窗口绑定与关闭握手 */

  private bind(win: BrowserWindow, session: RepoSession): void {
    const wc = win.webContents
    const previous = this.ofContents.get(wc.id)
    this.ofContents.set(wc.id, session.id)
    session.windows.add(wc.id)
    if (previous !== undefined && previous !== session.id) {
      try {
        wc.send('qua:library/changed', { id: session.id })
      } catch {
        /* 还未加载完的窗口在启动时自行读 libraryInfo */
      }
    }

    wc.on('destroyed', () => {
      this.ofContents.delete(wc.id)
      this.deepLinkReady.delete(wc.id)
      this.pendingDeepLinks.delete(wc.id)
      this.skipHide.delete(wc.id)
      session.windows.delete(wc.id)
    })

    win.on('close', (e) => {
      if (this.closing.has(wc.id)) return
      if (!this.quitRequested && !this.skipHide.has(wc.id)) {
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
      void this.closeWithHandshake(win, session)
    })

    win.on('closed', () => {
      this.windows.delete(session.id)
    })
  }

  /**
   * 关闭握手。
   *
   * 顺序：通知 renderer flush → 等 ack（超时强关）→ 写 bounds → 最后一窗时关连接 → destroy。
   *
   * ⚠️ `session.windows` 里 `wc.id` 的移除在 `destroyed` 事件里，而这里要**先**判断
   * 「是不是最后一窗」——所以先把它从集合里摘掉再判，否则永远判成「不是最后一窗」，
   * 连接就永远不关（下次打开撞 database is locked）。
   */
  private async closeWithHandshake(win: BrowserWindow, session: RepoSession): Promise<void> {
    const wc = win.webContents
    if (this.closing.has(wc.id)) return
    this.closing.add(wc.id)

    await this.askRendererToFlush(wc)

    try {
      this.deps.writeBounds(win)
    } catch (e) {
      console.warn('[library] window bounds write failed', e)
    }

    // 先摘再判「最后一窗」
    session.windows.delete(wc.id)
    this.ofContents.delete(wc.id)
    if (session.windows.size === 0) {
      // 关连接前 checkpoint 一次（session.close 内部会做，这里只是把时机写清）
      try {
        session.close()
      } catch (e) {
        console.warn('[library] session close failed', e)
      }
      this.sessions.delete(session.id)
      const svc = this.syncServices.get(session.id)
      svc?.lock()
      this.syncServices.delete(session.id)
    }

    if (!win.isDestroyed()) win.destroy()
  }

  /** 让 renderer 把待落盘的那批发出来，并等它回 ack（超时放行） */
  private askRendererToFlush(wc: WebContents): Promise<void> {
    if (wc.isDestroyed()) return Promise.resolve()
    return new Promise<void>((resolve) => {
      let done = false
      const finish = (why: string): void => {
        if (done) return
        done = true
        ipcMain.removeListener('qua:flush/ack', onAck)
        clearTimeout(timer)
        if (why !== 'ack') console.warn(`[library] close handshake timed out (${why})`)
        resolve()
      }
      const onAck = (e: Electron.IpcMainEvent): void => {
        if (e.sender.id === wc.id) finish('ack')
      }
      ipcMain.on('qua:flush/ack', onAck)
      const timer = setTimeout(() => finish('timeout'), CLOSE_ACK_TIMEOUT_MS)
      try {
        wc.send('qua:flush')
      } catch {
        finish('send-failed')
      }
    })
  }

  /** `before-quit`：等所有库 settle 再退出 */
  async quitAll(): Promise<void> {
    this.quitRequested = true
    const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
    await Promise.all(
      wins.map(
        (w) =>
          new Promise<void>((resolve) => {
            const wc = w.webContents
            if (wc.isDestroyed()) return resolve()
            const done = (): void => resolve()
            wc.once('destroyed', done)
            w.close()
            // 兜底：握手超时之后 closeWithHandshake 会 destroy，这里不重复等
            setTimeout(done, CLOSE_ACK_TIMEOUT_MS + 500)
          }),
      ),
    )
    for (const s of this.sessions.values()) {
      try {
        s.close()
      } catch (e) {
        console.warn('[library] quit: session close failed', e)
      }
    }
    this.sessions.clear()
  }

  /* ------------------------------------------------------------ 资产地址 */

  /**
   * `qua-asset://<hash>` → 库目录里的那份文件（协议处理器用）。
   *
   * 为什么不带库 id：**内容寻址 ⇒ 同一个 hash 在哪个库里都是同一份字节**。
   * 「这是哪个库的」不是这个地址要回答的问题；让它多带一格，就多一处能错的地方
   * （而且渲染层手里的库 id 可能是过期的 —— 那正是 IPC 一律按 `sender.id` 路由的原因）。
   */
  assetFileOf(hash: string): { path: string; mime: string } | null {
    for (const s of this.sessions.values()) {
      const hit = s.assets.locate(hash)
      if (hit) return hit
    }
    return null
  }

  /** 这个窗口现在绑定到哪个库（IPC 归属校验用；窗口销毁后返回 null） */
  libraryOfSender(senderId: number): string | null {
    return this.ofContents.get(senderId) ?? null
  }

  /** 窗口当前绑定库的目录（主进程推导项目级路径的唯一受信来源；不使用渲染层/进程 cwd） */
  libraryDirOfSender(senderId: number): string | null {
    const id = this.ofContents.get(senderId)
    return id ? this.sessions.get(id)?.dir ?? null : null
  }

  /* ------------------------------------------------------------ IPC 路由 */

  /**
   * 装 IPC。**所有消息按 `event.sender.id` 路由**，渲染层不告诉主进程「我是哪个库」。
   *
   * 为什么：渲染层手里的库 id 可能是过期的（窗口切库／库被移除），
   * 而 `sender.id` 是 Electron 给的事实。
   */
  installIpc(): void {
    const sessionOf = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): RepoSession | undefined => {
      const id = this.ofContents.get(e.sender.id)
      return id ? this.sessions.get(id) : undefined
    }

    /** 库身份与能力（渲染层启动时问一次） */
    ipcMain.handle('qua:library/info', (e) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      const loaded = loadRegistry(this.deps.io)
      const entry = loaded.registry.libraries.find((l) => l.id === s.id)
      return {
        status: 'ok',
        id: s.id,
        name: entry?.name ?? s.id,
        dir: s.dir,
        deviceId: loaded.registry.deviceId,
        schemaVersion: DB_SCHEMA_VERSION,
        seq: readSeq(s.db),
        /**
         * **库里有内容吗**（一条 `exists` 级的查询，不读行）。
         *
         * 工作集装载用它判「该 seed 还是该装」：判空不需要把整库读回来，
         * 那正是要消灭的那个 O(N)。
         */
        hasContent: hasContent(s.db),
        /**
         * **这个库还等着从一份快照恢复**（fork 出来的副本）。
         *
         * 空库不能一律当成「新库」去 seed 演示内容：恢复出来的库在快照应用之前也是空的，
         * 而 seed 会先落成 genesis，再被快照合并进来——演示内容就混进了副本，
         * 还会在下一次同步被推回同一个桶。
         */
        restorePending: this.syncServices.get(s.id)?.restorePending() ?? null,
        /**
         * 这个库到目前为止**写过多少行**（`saveContent` 累加）。
         *
         * 给诊断面与自检脚本用：`rows` 是「写成本」的直接证据 ——
         * 「打一个字写几行」只能靠它回答，而「行数随库体量增长」正是要消灭的形状。
         */
        writes: { ...s.writes },
        /** 读成本：`full` 是全库装载次数（旧路径）；`doc`／`catalog`／`blocks` 是工作集读面 */
        reads: { ...s.reads },
      }
    })

    /**
     * 落一批行写入。
     *
     * `writes` 是渲染层按 `core/storage/db-rows.ts` 算出来的行（表名/列名由主进程校验）；
     * `replace` 为真 ＝ 整份替换（种子／换库／撤销之后）。**失败必须如实返回**：
     * 假装存上了会让用户以为写进去了。
     */
    ipcMain.on('qua:storage/reviewed', (e, request, checkOnly) => {
      const session = sessionOf(e)
      try {
        e.returnValue = !session ? { status: 'failed' }
          : checkOnly ? reviewedReceipt(session, request) : commitReviewed(session, request)
      } catch {
        e.returnValue = { status: 'unknown' }
      }
    })

    ipcMain.handle('qua:storage/save', (e, writes: unknown, opts: unknown) => {
      const s = sessionOf(e)
      if (!s) return { ok: false, error: 'no-library' }
      if (!Array.isArray(writes)) return { ok: false, error: 'bad-args' }
      const o = opts as { replace?: unknown; oplog?: unknown; derived?: unknown; plans?: unknown; snapshotRoots?: unknown; snapshotAll?: unknown; purged?: unknown; ocr?: unknown } | null
      const replace = Boolean(o?.replace)
      const derived = Boolean(o?.derived)
      /**
       * **变更流**（可选）：与行写入**同一个事务**追加进 `op_log`。
       * 校验它是不是数组，但不认识 op 的语义 —— 编码与形状归渲染层，
       * 主进程只做「原样存进去 + 推进水位」。
       */
      const oplog: { at: number; opJson: string }[] = Array.isArray(o?.oplog)
        ? (o!.oplog as unknown[])
            .filter((x): x is { at: unknown; opJson: unknown } => !!x && typeof x === 'object')
            // 只做**形状**校验（数字/字符串），不认识 op 的语义：编码归渲染层
            .map((x) => ({ at: Number(x.at), opJson: String(x.opJson) }))
            .filter((x) => Number.isFinite(x.at) && x.opJson.length > 0)
        : []
      /**
       * **派生写计划**（可选）：形状只认 core 定义的那三种，参数只有前缀/块 id/0-1 位。
       * 一条不合法就整批拒绝——计划是 core 算出来的，形状错是 bug；放它过去只会让
       * 派生表与内容分叉，而那种分叉在界面上看不出来。
       */
      const plans: DerivedPlan[] = []
      if (o?.plans !== undefined) {
        if (!Array.isArray(o.plans) || !o.plans.every(isDerivedPlan)) return { ok: false, error: 'bad-args' }
        plans.push(...(o.plans as DerivedPlan[]))
      }
      const snapshotRoots = Array.isArray(o?.snapshotRoots)
        ? (o!.snapshotRoots as unknown[]).filter((x): x is string => typeof x === 'string' && x !== '')
        : undefined
      const snapshotAll = o?.snapshotAll === true
      /**
       * **purge 墓碑**：只认非空字符串的数组（上限 10,000；一次清空回收站远小于它）。
       * 整份替换不消费墓碑（写的是模型，墓碑是历史）——调用方会留到下一次增量。
       */
      const purged =
        !replace && Array.isArray(o?.purged)
          ? (o!.purged as unknown[]).filter((x): x is string => typeof x === 'string' && x !== '').slice(0, 10_000)
          : undefined
      /**
       * **OCR 完成标记**（可选）：与这一批 FTS 行**同一个事务**写。
       * 只做形状校验：hash 是内容地址（64 位 hex）、text 是字符串（`''` 合法＝空白图）、
       * rev 是有限整数。文本长度不设上限——图片行本身受准入上限约束。
       */
      const ocr: OcrCommitRow[] = Array.isArray(o?.ocr)
        ? (o!.ocr as unknown[])
            .filter((x): x is { hash: unknown; text: unknown; rev: unknown } => !!x && typeof x === 'object')
            .filter(
              (x) =>
                typeof x.hash === 'string' &&
                /^[0-9a-f]{64}$/.test(x.hash) &&
                typeof x.text === 'string' &&
                Number.isInteger(x.rev),
            )
            .map((x) => ({ hash: x.hash as string, text: x.text as string, rev: x.rev as number }))
        : []
      try {
        const changed = saveContent(s, writes as RowWrite[], { replace, oplog, derived, plans, snapshotRoots, snapshotAll, purged, ocr })
        return { ok: true, changed }
      } catch (err) {
        return { ok: false, error: String(err) }
      }
    })

    /**
     * **工作集读面：一个／多个 root 的子树＋祖先链**。
     *
     * 参数只有 root id 列表（要装哪几个视图根是装配层的决定）；主进程只校验形状，
     * 执行 `core/storage/library-reads.ts` 的具名查询，不做块语义判断。
     * 上限 512 个 root：一次 Doc 是 1 个（页）或几天（日记流窗口）；给未来查询页留余量，
     * 但不给「一次问整库」留口子。
     */
    ipcMain.handle('qua:library/doc', (e, roots: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      if (!isRootList(roots)) return { status: 'bad-args' }
      try {
        return { status: 'ok', doc: readDoc(s, roots) }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    /**
     * **巨大 Doc 的分段装载**：一窗（DFS 前缀）＋下一页游标。
     * `doc: null` ＝ 这块没有派生路径（索引未铺到）⇒ 渲染层回退整棵读。
     */
    ipcMain.handle('qua:library/doc-window', (e, root: unknown, after: unknown, limit: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      if (typeof root !== 'string' || root === '' || !isNullableId(after) || !isPageLimit(limit)) {
        return { status: 'bad-args' }
      }
      try {
        return { status: 'ok', doc: readDocWindow(s, root, after, limit) }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    /**
     * **工作集读面：一批块自己的行**（不带子树）。
     *
     * 参数是 block id 列表，形状校验与 `doc` 同一条（非空、有上限）：
     * 上限挡的是「一次问整库」——引用闭包／候选页一次几百块是正常量，
     * 一次几万块是调用方的 bug，宁可让它红。
     */
    ipcMain.handle('qua:library/blocks', (e, ids: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      if (!isRootList(ids)) return { status: 'bad-args' }
      try {
        return { status: 'ok', rows: readBlocks(s, ids) }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    /**
     * **同步读面：一批块的行＋解析过的落点父**。
     *
     * 与 `library/blocks` 同一形状与上限；多一列 `sync_parent`（父在库里不存在 ⇒ null）。
     * push 按脏块批读时父块可能不在这批里，落点必须按库里的存在性解析，不能拿原始 parent。
     */
    ipcMain.handle('qua:library/sync-blocks', (e, ids: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      if (!isRootList(ids)) return { status: 'bad-args' }
      try {
        return { status: 'ok', rows: readSyncBlocks(s, ids) }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    /**
     * **同步读面：全库结构序**（父先于子；环/孤儿当顶层补在末尾）。
     *
     * 首同步与快照把整库拆成多包发，收端造块要求父先到。返回的是 id 序列，
     * 结构判定在 core（`orderBlockIds`），主进程只执行具名查询。
     */
    ipcMain.handle('qua:library/sync-order', (e) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      try {
        return { status: 'ok', ids: readSyncOrder(s) }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    ipcMain.handle('qua:library/sync-roots', (e) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      try {
        return { status: 'ok', roots: readSyncRoots(s) }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    /**
     * **查询候选 id**：计划由 `core/storage` 从条件树编译（超集语义），这里只执行 SQL。
     * 参数形状校验（`isCandidatePlan`）挡的是「任意计划过桥」，值全是绑定参数。
     */
    ipcMain.handle('qua:library/candidates', (e, plan: unknown, after: unknown, limit: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      if (!isCandidatePlan(plan) || !isNullableId(after) || !isPageLimit(limit)) return { status: 'bad-args' }
      try {
        const page = readCandidates(s, plan, { after, limit })
        return { status: 'ok', ids: page.ids, next: page.next }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    /** **候选装载**：块＋全部祖先链（可选一层子级）。参数与 `doc` 同一条形状校验 */
    ipcMain.handle('qua:library/tree', (e, ids: unknown, withChildren: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      if (!isRootList(ids)) return { status: 'bad-args' }
      try {
        return { status: 'ok', rows: readTree(s, ids, withChildren === true) }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    /** **工作集读面：槽的全局身份摘要**（日记／标签／字段定义／地址表／回收站根；不含页列表） */
    ipcMain.handle('qua:library/catalog', (e) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      try {
        return { status: 'ok', catalog: readCatalog(s) }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    /**
     * **按名点查归属**：这批归一化名字各自归谁。参数已经是归一化键（渲染层派生），
     * 主进程不做字符串处理——它与 `catalog` 分开，是因为它随「新建意图」走，不随启动走。
     */
    ipcMain.handle('qua:library/alias-targets', (e, names: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      if (!isNameList(names)) return { status: 'bad-args' }
      try {
        return { status: 'ok', rows: readAliasTargets(s, names) }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    /**
     * **FTS 映射按块查**：增量索引只取「这批块的现有 rowid」，不再把整张映射搬进内存。
     * 来源不认识的行由渲染层丢弃（宁可重建，不猜它是什么）。
     */
    ipcMain.handle('qua:library/fts-map', (e, ids: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      if (!isRootList(ids)) return { status: 'bad-args' }
      try {
        return { status: 'ok', rows: readFtsMap(s, ids) }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    /**
     * **入向关系按目标批查**（引用角标的全库计数）。派生表没 ready 时返回**空**
     * ——调用方（渲染层）据此退回工作集口径，不把半表当真。
     */
    ipcMain.handle('qua:library/relations', (e, ids: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      if (!isRootList(ids)) return { status: 'bad-args' }
      try {
        const state = readMeta(s.db, META_KEYS.derivedState)
        if (state !== 'ready') return { status: 'ok', rows: [], ready: false }
        return { status: 'ok', rows: readRelations(s, ids), ready: true }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    /** **顶层根清单**（派生表流式重建的装载单位） */
    ipcMain.handle('qua:library/roots', (e) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      try {
        return { status: 'ok', ids: readRoots(s) }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    /**
     * **派生位置行的三条读面**（结构写路径上的取数口，不是首帧读面）。
     *
     * 参数形状与 `doc` 同一条：id 列表非空、有上限；`parent`／`left` 只校验 null 或字符串。
     * 执行 `core/storage/library-reads.ts` 的具名 SQL，主进程不认块语义。
     */
    ipcMain.handle('qua:library/index-rows', (e, ids: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      if (!isRootList(ids)) return { status: 'bad-args' }
      try {
        return { status: 'ok', rows: readIndexRows(s, ids) }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    ipcMain.handle('qua:library/index-following', (e, parent: unknown, left: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      if (!isNullableId(parent) || !isNullableId(left)) return { status: 'bad-args' }
      try {
        return { status: 'ok', row: readIndexFollowing(s, parent, left) }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    ipcMain.handle('qua:library/index-children', (e, parent: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      if (!isNullableId(parent)) return { status: 'bad-args' }
      try {
        return { status: 'ok', rows: readIndexChildren(s, parent) }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    /**
     * **铸新段前的唯一性判据**：`[from, before)` 里这一层有没有人。
     *
     * 参数全是字符串（路径／前缀／块 id）：不做语义判断，只把 `core` 的具名 SQL 跑一遍。
     */
    ipcMain.handle('qua:library/index-rank-taken', (e, from: unknown, before: unknown, prefix: unknown, exceptId: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      if (
        !isDerivedPath(from) ||
        !(before === null || isDerivedPath(before)) ||
        !isDerivedPath(prefix) ||
        !isNullableId(exceptId)
      ) {
        return { status: 'bad-args' }
      }
      try {
        return { status: 'ok', hit: readIndexRankTaken(s, from, before, prefix, exceptId ?? '') }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    /** **依赖方查询**（正文引用/标签成员/属性值三路分类）：FTS 重铺与反链共用 */
    ipcMain.handle('qua:library/dependents', (e, targetId: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      if (typeof targetId !== 'string' || targetId === '') return { status: 'bad-args' }
      try {
        return { status: 'ok', dependents: readDependentIds(s, targetId) }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    /** **全局身份块**（页/标签露面、字段定义、回收站根 ＋附属行）：catalog 的块对象面 */
    ipcMain.handle('qua:library/identity', (e) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      try {
        return { status: 'ok', rows: readIdentity(s) }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    /**
     * 全文检索。`match` 是渲染层编译好的 FTS5 表达式（数据，不是代码）：
     * 主进程只把它绑定进固定 SQL，不做块语义判断；软删过滤与片段都在渲染层。
     */
    ipcMain.handle('qua:search/query', (e, match: unknown, limit: unknown, offset: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      /**
       * 两种形状都是**数据**：单条 `MATCH`（单行诊断）或块级计划（多词可跨来源行）。
       * 计划要进 SQL 前先校验规模；表达式本身只做参数绑定。
       */
      const single = typeof match === 'string' && match.length > 0 && match.length <= 4096
      if (!single && !isSearchPlan(match)) return { status: 'bad-args' }
      try {
        const n = Number(limit) || 50
        const off = Number(offset) || 0
        const hits = single ? searchFts(s.db, match as string, n, off) : searchFtsPlan(s.db, match as string[][], n, off)
        return { status: 'ok', hits }
      } catch (err) {
        return { status: 'error', error: String(err) }
      }
    })

    /** 每库设置（窗口 bounds / 槽布局 / 折叠态） */
    /**
     * **同步**：钥匙与一次同步。
     *
     * 全部按 `sender` 路由到会话（渲染层不告诉主进程「我是哪个库」——
     * 它手里的 id 可能过期，`sender.id` 是 Electron 给的事实）。
     *
     * 同步服务**每个会话一个**（各自一把 RK、各自一个连接器选择）。
     * 它的 `runSync` 在这里接不上——引擎要渲染层的库读写面，
     * 所以装配层用一个占位实现先接通链路，真引擎随后接（见 syncDeps）。
     */
    const syncOf = (e: Electron.IpcMainInvokeEvent): SyncService | undefined => {
      const s = sessionOf(e)
      return s ? this.syncServices.get(s.id) : undefined
    }

    ipcMain.handle('qua:sync/status', (e) => {
      const svc = syncOf(e)
      return svc ? svc.status() : { status: 'no-library' }
    })

    /**
     * **把库身份与桶对齐**（渲染层每轮同步开头调一次）。
     *
     * 桶里那份是权威：没有就发布本机的，有就采纳它的。失败不阻断同步。
     */
    ipcMain.handle('qua:sync/ensure-meta', async (e) => {
      const svc = syncOf(e)
      return svc ? svc.ensureRemoteMeta() : { ok: false, reason: 'no-library' }
    })

    ipcMain.handle('qua:sync/create-key', async (e) => {
      const svc = syncOf(e)
      if (!svc) return { ok: false, error: 'no-library' }
      const r = await svc.createKey(Date.now())
      return 'error' in r ? { ok: false, error: r.error } : { ok: true, recoveryCode: r.recoveryCode }
    })

    ipcMain.handle('qua:sync/unlock', async (e, code: unknown) => {
      const svc = syncOf(e)
      if (!svc || typeof code !== 'string') return { ok: false, reason: 'bad-code' }
      return svc.unlock(code)
    })

    /**
     * **加入已有库**：先探钥（只读，错钥不落盘），再写入本机 key state。
     * 本地内容的重置在渲染层（它要备份并换工作区），主进程只负责钥匙。
     */
    ipcMain.handle('qua:sync/probe-key', async (e, raw: unknown) => {
      const svc = syncOf(e)
      if (!svc || typeof raw !== 'string') return { ok: false, reason: 'bad-key' }
      return svc.probeKey(raw)
    })

    ipcMain.handle('qua:sync/adopt-key', async (e, raw: unknown) => {
      const svc = syncOf(e)
      if (!svc || typeof raw !== 'string') return { ok: false, reason: 'bad-key' }
      return svc.adoptKey(raw)
    })

    ipcMain.handle('qua:sync/mark-join-pending', (e) => {
      const svc = syncOf(e)
      if (!svc) return { ok: false, error: 'no-library' }
      svc.markJoinPending()
      return { ok: true }
    })

    ipcMain.handle('qua:sync/clear-join-pending', (e) => {
      const svc = syncOf(e)
      if (!svc) return { ok: false, error: 'no-library' }
      svc.clearJoinPending()
      return { ok: true }
    })

    ipcMain.handle('qua:sync/export-key', (e) => {
      const svc = syncOf(e)
      return svc ? { ok: true, text: svc.exportKey() } : { ok: false, text: null }
    })

    /** **这个库的 S3 配置**（同步页读：非密钥值 ＋ 密钥有没有） */
    ipcMain.handle('qua:sync/s3-get', (e) => {
      const svc = syncOf(e)
      return svc ? { ok: true, ...svc.s3View() } : { ok: false, error: 'no-library' }
    })

    /**
     * **保存这个库的 S3 配置**：非密钥进库设置、密钥进钥匙串。
     *
     * 渲染层送来的是整份表单值；主进程仍校验一遍（不可信输入），
     * 校验不过把问题逐字段带回去，而不是抛。
     */
    ipcMain.handle('qua:sync/s3-set', (e, values: unknown) => {
      const svc = syncOf(e)
      if (!svc) return { ok: false, error: 'no-library' }
      const bag = normalizeS3Values(values)
      if (!bag) return { ok: false, error: 'bad-args' }
      return svc.saveS3(bag)
    })

    /**
     * **测这个库的 S3 配置**（同步页「测试连接」）：用已保存的那一份发一次探针。
     */
    ipcMain.handle('qua:sync/test-connector', async (e) => {
      const svc = syncOf(e)
      return svc ? svc.testConnector() : { ok: false, reason: 'no-library' }
    })

    /**
     * **跑一轮资产同步**（主进程持有字节与存储）。
     *
     * `referenced` 由渲染层从格算出来（它知道正文引用了什么）；
     * 主进程按 hash 搬字节。判据是「大块数据不跨进程」。
     */
    ipcMain.handle('qua:sync/assets', async (e, referenced: unknown) => {
      const svc = syncOf(e)
      const s = sessionOf(e)
      if (!svc || !s) return { ok: false, error: 'no-library' }
      const refs = Array.isArray(referenced) ? referenced.filter((x): x is string => typeof x === 'string') : []
      try {
        const r = await svc.syncAssets({
          assets: () => new Map(s.assets.rows().map((m) => [m.hash, m])),
          openRead: (hash) => s.assets.readStream(hash),
          writeFile: (hash, tmpPath, mime, dims) => s.assets.putByHashFile(hash, tmpPath, mime, dims),
          // 临时文件落在 assets/ 里：与目标桶同卷，rename 必成（跨卷由 putByHashFile 的 EXDEV 兜）
          scratchPath: () => join(s.dir, 'assets', `.dl-${process.pid}-${Math.random().toString(36).slice(2, 8)}.tmp`),
          referenced: refs,
        })
        return { ok: true, ...r }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    })

    /**
     * **能不能同步**（渲染层跑引擎之前问一次）。
     *
     * 主进程只回答前置条件，不跑引擎——合并要理解「格」，而模型在渲染层。
     */
    ipcMain.handle('qua:sync/ready', (e) => {
      const svc = syncOf(e)
      return svc ? svc.readyToSync() : { ok: false, reason: 'no-library' }
    })

    /** 渲染层跑完一轮之后报一次（只为让「上次同步」有值） */
    ipcMain.handle('qua:sync/mark-synced', (e, at: unknown) => {
      const svc = syncOf(e)
      if (svc && typeof at === 'number') svc.markSynced(at)
      return { ok: true }
    })

    /* ---------- 引擎要的六个端口（渲染层跑协议，主进程给能力） ---------- */

    const ipcDepsOf = (e: Electron.IpcMainInvokeEvent): SyncIpcDeps | undefined => {
      const svc = syncOf(e)
      const s = sessionOf(e)
      if (!svc || !s) return undefined
      return {
        db: s.db,
        store: () => svc.currentStore(),
        rootKey: () => svc.rootKeyOrNull(),
        keyState: () => svc.keyState(),
      }
    }

    ipcMain.handle('qua:sync/seal', async (e, kind, epoch, dev, seq, plain) => {
      const d = ipcDepsOf(e)
      return d ? handleSeal(d, kind, epoch, dev, seq, plain) : { ok: false, error: 'no-library' }
    })

    ipcMain.handle('qua:sync/open', async (e, kind, epoch, dev, seq, bytes) => {
      const d = ipcDepsOf(e)
      return d ? handleOpen(d, kind, epoch, dev, seq, bytes) : { ok: false, error: 'no-library' }
    })

    ipcMain.handle('qua:sync/store-put', async (e, name, bytes) => {
      const d = ipcDepsOf(e)
      return d ? handleStorePut(d, name, bytes) : { ok: false, error: 'no-library' }
    })

    ipcMain.handle('qua:sync/store-get', async (e, name) => {
      const d = ipcDepsOf(e)
      return d ? handleStoreGet(d, name) : { ok: false, error: 'no-library' }
    })

    ipcMain.handle('qua:sync/store-list', async (e, prefix, startAfter) => {
      const d = ipcDepsOf(e)
      return d ? handleStoreList(d, prefix, startAfter) : { ok: false, error: 'no-library' }
    })

    ipcMain.handle('qua:sync/store-list-prefixes', async (e, prefix) => {
      const d = ipcDepsOf(e)
      return d ? handleStoreListPrefixes(d, prefix) : { ok: false, error: 'no-library' }
    })

    ipcMain.handle('qua:sync/store-list-with-time', async (e, prefix) => {
      const d = ipcDepsOf(e)
      return d ? handleStoreListWithTime(d, prefix) : { ok: false, error: 'no-library' }
    })

    ipcMain.handle('qua:sync/store-delete', async (e, name) => {
      const d = ipcDepsOf(e)
      return d ? handleStoreDelete(d, name) : { ok: false, error: 'no-library' }
    })

    ipcMain.handle('qua:sync/store-delete-many', async (e, names) => {
      const d = ipcDepsOf(e)
      return d ? handleStoreDeleteMany(d, names) : { ok: false, error: 'no-library' }
    })

    ipcMain.handle('qua:sync/book-load', (e) => {
      const d = ipcDepsOf(e)
      return d ? handleBookLoad(d) : { ok: false, error: 'no-library' }
    })

    ipcMain.handle('qua:sync/book-ctxs', (e, pairs) => {
      const d = ipcDepsOf(e)
      return d ? handleBookCtxs(d, pairs) : { ok: false, error: 'no-library' }
    })

    /** 一棵子树的 id（含软删后代）：远端 purge 级联 */
    ipcMain.handle('qua:sync/subtree-ids', (e, ids) => {
      const s = sessionOf(e)
      if (!s || !Array.isArray(ids) || !ids.every((x) => typeof x === 'string' && x !== '')) {
        return { ok: false, error: 'bad-args' }
      }
      try {
        return { ok: true, ids: readSubtreeIds(s.db, ids) }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    })

    /** 快照恢复的待办标记（fork 的新库第一轮同步读它、清它） */
    ipcMain.handle('qua:sync/restore-pending', (e) => {
      const s = sessionOf(e)
      const svc = s ? this.syncServices.get(s.id) : undefined
      return svc ? { ok: true, name: svc.restorePending() } : { ok: false, error: 'no-library' }
    })

    ipcMain.handle('qua:sync/clear-restore-pending', (e) => {
      const s = sessionOf(e)
      const svc = s ? this.syncServices.get(s.id) : undefined
      if (!svc) return { ok: false, error: 'no-library' }
      svc.clearRestorePending()
      return { ok: true }
    })

    /** **恢复即 fork**：从一份远端快照造一个新库（新目录／新写入者／复制读能力） */
    ipcMain.handle('qua:sync/fork-snapshot', (e, snapshotName, name) => {
      const s = sessionOf(e)
      if (!s || typeof snapshotName !== 'string') return { status: 'failed', reason: 'bad-args' }
      return this.forkFromSnapshot(s.id, snapshotName, typeof name === 'string' ? name : undefined)
    })

    ipcMain.handle('qua:sync/book-flush', (e, delta) => {
      const d = ipcDepsOf(e)
      return d ? handleBookFlush(d, delta) : { ok: false, error: 'no-library' }
    })

    ipcMain.handle('qua:sync/snapshot-state', (e) => {
      const d = ipcDepsOf(e)
      return d ? handleSnapshotState(d) : { ok: false, error: 'no-library' }
    })

    /** **同步读面**：脏块、全量开始、按块哈希、按包版本、孤儿哈希（都只读，除 begin-full） */
    ipcMain.handle('qua:sync/changes-take', (e) => {
      const d = ipcDepsOf(e)
      return d ? handleChangesTake(d) : { ok: false, error: 'no-library' }
    })

    ipcMain.handle('qua:sync/begin-full', (e) => {
      const d = ipcDepsOf(e)
      return d ? handleBeginFull(d) : { ok: false, error: 'no-library' }
    })

    ipcMain.handle('qua:sync/hashes', (e, ids) => {
      const d = ipcDepsOf(e)
      return d ? handleHashes(d, ids) : { ok: false, error: 'no-library' }
    })

    ipcMain.handle('qua:sync/versions', (e, keys) => {
      const d = ipcDepsOf(e)
      return d ? handleVersions(d, keys) : { ok: false, error: 'no-library' }
    })

    ipcMain.handle('qua:sync/state-hashes', (e) => {
      const d = ipcDepsOf(e)
      return d ? handleStateHashes(d) : { ok: false, error: 'no-library' }
    })

    ipcMain.handle('qua:sync/orphan-hashes', (e) => {
      const d = ipcDepsOf(e)
      return d ? handleOrphanHashes(d) : { ok: false, error: 'no-library' }
    })

    ipcMain.handle('qua:settings/get', (e, key: unknown) => {
      const s = sessionOf(e)
      if (!s || typeof key !== 'string') return { status: 'no-library' }
      const value = readSetting(s, key)
      return value === null ? { status: 'empty' } : { status: 'ok', value }
    })

    ipcMain.handle('qua:settings/set', (e, key: unknown, value: unknown) => {
      const s = sessionOf(e)
      if (!s || typeof key !== 'string' || typeof value !== 'string') return { ok: false, error: 'bad-args' }
      try {
        writeSetting(s, key, value)
        return { ok: true }
      } catch (err) {
        return { ok: false, error: String(err) }
      }
    })

    /**
     * **整库快照**（`backups/<epoch>-<label>.db`）：给用户显式的「恢复空库」当回退面。
     *
     * 只在这里做：`VACUUM INTO` 要一条活着的连接，而连接归会话所有（一库一窗、单写者）。
     * 返回**绝对路径**：渲染层把它原样说给用户听，不自己拼库目录。
     * 失败如实返回错误 —— 调用方会中止覆盖，绝不做没有备份的清空。
     */
    ipcMain.handle('qua:library/backup', (e, label: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      const name = typeof label === 'string' && /^[a-z0-9-]{1,40}$/.test(label) ? label : 'manual'
      try {
        return { status: 'ok', path: snapshotLibrary(s.db, s.dir, name) }
      } catch (err) {
        return { status: 'error', error: err instanceof Error ? err.message : String(err) }
      }
    })

    /**
     * 资产：**一次拿全部元信息** ＋ 写一份字节。
     *
     * 地址（`qua-asset://<hash>`）不走 IPC —— 壳里注册的协议处理器直接把它映射到
     * 库目录里的文件。少一次往返，也少一处「地址什么时候失效」的状态。
     */
    ipcMain.handle('qua:assets/index', (e) => {
      const s = sessionOf(e)
      return s ? { status: 'ok', rows: s.assets.rows() } : { status: 'no-library' }
    })

    /**
     * **读一份资产的字节**（同步上传要它）。
     *
     * 按 hash 而不是路径：路径是本地实现细节（分桶、后缀），交给同步层
     * 会让「换一个存储实现」变成「改同步」。
     */
    ipcMain.handle('qua:assets/read', (e, hash: unknown) => {
      const s = sessionOf(e)
      if (!s || typeof hash !== 'string') return { ok: false, error: 'bad-args' }
      const bytes = s.assets.read(hash)
      if (!bytes) return { ok: false, missing: true }
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      return { ok: true, bytes: buf }
    })

    /** **按 hash 落一份字节**（同步下载要它）；字节与 hash 不符会被拒 */
    ipcMain.handle('qua:assets/put-by-hash', (e, hash: unknown, bytes: unknown, mime: unknown) => {
      const s = sessionOf(e)
      if (!s || typeof hash !== 'string' || typeof mime !== 'string') return { ok: false, error: 'bad-args' }
      const raw =
        bytes instanceof ArrayBuffer
          ? new Uint8Array(bytes)
          : ArrayBuffer.isView(bytes)
            ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
            : null
      if (!raw) return { ok: false, error: 'bad-bytes' }
      try {
        s.assets.putByHash(hash, raw, mime)
        return { ok: true }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    })

    ipcMain.handle('qua:assets/put', async (e, bytes: unknown, mime: unknown, dims: unknown) => {
      const s = sessionOf(e)
      if (!s || !(bytes instanceof ArrayBuffer) || typeof mime !== 'string') return { status: 'bad-args' }
      const d = (dims && typeof dims === 'object' ? dims : {}) as { w?: number; h?: number }
      const meta = await s.assets.put(new Uint8Array(bytes), mime, d)
      return { status: 'ok', meta }
    })

    /** 按路径流式落库（大文件）：字节不走 IPC，主进程流式读源文件、增量算 hash */
    ipcMain.handle('qua:assets/put-path', async (e, path: unknown) => {
      const s = sessionOf(e)
      if (!s || typeof path !== 'string' || path === '') return { status: 'bad-args' }
      const meta = await s.assets.putFromPath(path)
      return { status: 'ok', meta }
    })

    /** 按 hash 删除库内资产（字节＋行＋随行 OCR）；只由渲染层确认无引用后的清理调用 */
    ipcMain.handle('qua:assets/delete', (e, hashes: unknown) => {
      const s = sessionOf(e)
      if (!s || !Array.isArray(hashes) || hashes.length > ASSET_DELETE_BATCH) return { status: 'bad-args' }
      const list = hashes.filter((h): h is string => typeof h === 'string' && isAssetHash(h))
      try {
        const r = s.assets.deleteUnused(list)
        return { status: 'ok', deleted: r.deleted, failed: r.failed }
      } catch (err) {
        return { status: 'error', error: err instanceof Error ? err.message : String(err) }
      }
    })

    /**
     * **来源互转与打开**（渲染层只给描述，路径解析全在壳侧）：
     * 描述是 `{kind:'owned',hash} | {kind:'external',ref}`——与库内 `_asset`/`_ref` 同形。
     * owned 的字节在库目录里（hash → locate），external 的在授权根内（resolveExternalFile 复验）。
     */
    const sourcePathOf = async (s: RepoSession, src: unknown): Promise<string | null> => {
      if (!src || typeof src !== 'object') return null
      const d = src as { kind?: unknown; hash?: unknown; ref?: unknown }
      if (d.kind === 'owned' && typeof d.hash === 'string' && isAssetHash(d.hash)) {
        const hit = s.assets.locate(d.hash)
        return hit && existsSync(hit.path) ? hit.path : null
      }
      if (d.kind === 'external' && isAssetRefValue(d.ref)) {
        const ref = d.ref as AssetRef
        const r = await resolveExternalFile(ref.root, ref.path)
        return r.status === 'ok' ? r.path : null
      }
      return null
    }
    const copyStreams = async (srcPath: string, dest: string): Promise<void> => {
      await pipeline(createReadStream(srcPath), createWriteStream(dest))
    }
    const cleanName = (name: unknown, fallback: string): string => {
      const n = typeof name === 'string' ? basename(name).trim() : ''
      return n !== '' && n !== '.' && n !== '..' ? n : fallback
    }

    /** 并入库：external 引用 → 流式复制进库，回来交渲染层换来源（路径不进渲染层） */
    ipcMain.handle('qua:assets/copy-into-library', async (e, ref: unknown) => {
      const s = sessionOf(e)
      if (!s || !isAssetRefValue(ref)) return { status: 'bad-args' }
      const r = await resolveExternalFile(ref.root, ref.path)
      if (r.status !== 'ok') return { status: 'error', code: r.status }
      const meta = await s.assets.putFromPath(r.path)
      return { status: 'ok', meta }
    })

    /** 打开：系统默认应用打开这份字节（路径只在主进程） */
    ipcMain.handle('qua:assets/open-source', async (e, src: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      const p = await sourcePathOf(s, src)
      if (!p) return { status: 'error', code: 'missing' }
      const err = await shell.openPath(p)
      return err === '' ? { status: 'ok' } : { status: 'error', code: err }
    })

    /** 导出副本：另存为对话框 + 流式拷贝（文件名归对话框，用户可改） */
    ipcMain.handle('qua:assets/export-source', async (e, src: unknown, name: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      const p = await sourcePathOf(s, src)
      if (!p) return { status: 'error', code: 'missing' }
      const win = BrowserWindow.fromWebContents(e.sender)
      const opts = { defaultPath: cleanName(name, basename(p)) }
      const picked = await (win ? dialog.showSaveDialog(win, opts) : dialog.showSaveDialog(opts))
      if (picked.canceled || picked.filePath === '') return { status: 'canceled' }
      await copyStreams(p, picked.filePath)
      return { status: 'ok', path: picked.filePath }
    })

    /** 改为引用：把库内字节拷到用户选的位置并登记成外部引用（渲染层拿到 ref 换来源） */
    ipcMain.handle('qua:assets/reference-from-hash', async (e, hash: unknown, name: unknown) => {
      const s = sessionOf(e)
      if (!s || typeof hash !== 'string' || !isAssetHash(hash)) return { status: 'bad-args' }
      const hit = s.assets.locate(hash)
      if (!hit || !existsSync(hit.path)) return { status: 'error', code: 'missing' }
      const win = BrowserWindow.fromWebContents(e.sender)
      const opts = { defaultPath: cleanName(name, basename(hit.path)) }
      const picked = await (win ? dialog.showSaveDialog(win, opts) : dialog.showSaveDialog(opts))
      if (picked.canceled || picked.filePath === '') return { status: 'canceled' }
      await copyStreams(hit.path, picked.filePath)
      const reg = await registerExternalFile(picked.filePath)
      return reg.status === 'ok' ? { status: 'ok', ref: reg.ref, name: reg.name } : { status: 'error', code: reg.status === 'error' ? reg.code : 'io' }
    })

    /**
     * **OCR 缺口游标的一页**（开库／恢复／旧库升级的兜底）。
     *
     * 只回行头；调用方（渲染层）把 hash 排队、逐张取字节。谓词在 `assets.ocrGapPage`
     * 里，与 `core/ocr/gate.ts` 同一套语义。`rev` 来自渲染层的 `OCR_REV`（产物生成）。
     */
    ipcMain.handle('qua:assets/ocr-gap', (e, q: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      const qo = (q && typeof q === 'object' ? q : {}) as {
        rev?: unknown
        afterAt?: unknown
        afterHash?: unknown
        limit?: unknown
      }
      if (!Number.isInteger(qo.rev) || !Number.isInteger(qo.limit)) return { status: 'bad-args' }
      const afterAt = Number.isInteger(qo.afterAt) ? (qo.afterAt as number) : undefined
      const afterHash = typeof qo.afterHash === 'string' && qo.afterHash !== '' ? qo.afterHash : undefined
      try {
        return {
          status: 'ok',
          page: s.assets.ocrGapPage({
            rev: qo.rev as number,
            limit: Math.min(200, Math.max(1, qo.limit as number)),
            ...(afterAt !== undefined ? { afterAt } : {}),
            ...(afterHash !== undefined ? { afterHash } : {}),
          }),
        }
      } catch (err) {
        return { status: 'error', error: err instanceof Error ? err.message : String(err) }
      }
    })

    /** 单 hash 的 OCR 持久态（交互道判「要不要算」；不读文本） */
    ipcMain.handle('qua:assets/ocr-state', (e, hash: unknown) => {
      const s = sessionOf(e)
      if (!s || typeof hash !== 'string' || hash === '') return { status: 'bad-args' }
      try {
        return { status: 'ok', state: s.assets.ocrState(hash) ?? null }
      } catch (err) {
        return { status: 'error', error: err instanceof Error ? err.message : String(err) }
      }
    })

    /** 一批 hash 的 OCR 文本（索引装配与命中解释的窄读；长文本不进资产索引） */
    ipcMain.handle('qua:assets/ocr-texts', (e, hashes: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      if (!Array.isArray(hashes)) return { status: 'bad-args' }
      const list = hashes.filter((h): h is string => typeof h === 'string' && h !== '')
      try {
        const texts: Record<string, string> = {}
        for (const [hash, text] of s.assets.ocrTexts(list)) texts[hash] = text
        return { status: 'ok', texts }
      } catch (err) {
        return { status: 'error', error: err instanceof Error ? err.message : String(err) }
      }
    })

    /**
     * **引用了这些资产 hash 的候选块 id**（OCR 完成后重铺 FTS 的批量反查）。
     * SQL 只给超集（正文子串／属性值相等）；判定在渲染层的 `blockRefsAsset`。
     */
    ipcMain.handle('qua:library/asset-ref-blocks', (e, hashes: unknown) => {
      const s = sessionOf(e)
      if (!s) return { status: 'no-library' }
      if (!Array.isArray(hashes)) return { status: 'bad-args' }
      const list = hashes.filter((h): h is string => typeof h === 'string' && h !== '')
      try {
        return { status: 'ok', ids: readAssetRefBlocks(s, list) }
      } catch (err) {
        return { status: 'error', error: err instanceof Error ? err.message : String(err) }
      }
    })

    /** 库列表（欢迎页／菜单用） */
    ipcMain.handle('qua:library/list', () => {
      const loaded = loadRegistry(this.deps.io)
      return {
        status: 'ok',
        deviceId: loaded.registry.deviceId,
        lastOpenedId: loaded.registry.lastOpenedId ?? null,
        // pathZone 只贴在回复副本上现算：注册表对象不带它，落盘自然不带
        libraries: loaded.registry.libraries.map((e) => ({
          ...e,
          pathZone: assessLibraryPath(libraryDir(this.deps.io, e), process.platform).zone,
        })),
        dropped: loaded.dropped,
        backup: loaded.backup ?? null,
        recovered: loaded.recovered ?? 0,
      }
    })

    /** 渲染层订阅好 `qua:open-block` 后报到；先把欠着的块 id 投出去。 */
    ipcMain.on('qua:deep-link-ready', (e) => {
      this.deepLinkReady.add(e.sender.id)
      const blockId = this.pendingDeepLinks.get(e.sender.id)
      if (blockId) {
        this.pendingDeepLinks.delete(e.sender.id)
        e.sender.send('qua:open-block', blockId)
      }
    })
    ipcMain.handle('qua:library/open', (_e, id: unknown, blockId: unknown) => {
      if (typeof id !== 'string') return { status: 'failed', reason: 'bad-args' }
      if (blockId !== undefined && typeof blockId !== 'string') return { status: 'failed', reason: 'bad-args' }
      const r = this.open(id, blockId)
      return r.status === 'ok' ? { status: 'ok' } : { status: 'failed', failure: r.failure }
    })

    /** 导出串要带逻辑库 id；渲染层不自己生成（桶 meta 才是权威）。 */
    ipcMain.handle('qua:library/logical-id', (e) => {
      const id = this.ofContents.get(e.sender.id)
      const svc = id ? this.syncServices.get(id) : undefined
      if (!svc) return { status: 'failed', reason: 'no-library' }
      return { status: 'ok', logicalId: svc.logicalId() }
    })

    ipcMain.handle('qua:library/create', (_e, id: unknown, name: unknown, dir: unknown) => {
      if (typeof id !== 'string' || typeof name !== 'string') return { status: 'failed', reason: 'bad-args' }
      if (dir !== undefined && typeof dir !== 'string') return { status: 'failed', reason: 'bad-args' }
      const r = this.create(id, name, dir)
      return r.status === 'ok' ? { status: 'ok' } : { status: 'failed', failure: r.failure }
    })

    /**
     * 打开一个**目录**下的库（目录里必须有 `library.json`）。身份从 manifest 读，
     * 没登记过就登记为外部库——「打开库…」与将来欢迎页的共用落点。
     */
    ipcMain.handle('qua:library/open-at', (_e, dir: unknown) => {
      if (typeof dir !== 'string' || dir === '') return { status: 'failed', reason: 'bad-args' }
      const r = this.openAt(dir)
      return r.status === 'ok' ? { status: 'ok' } : { status: 'failed', failure: r.failure }
    })

    /** `shellInfo` 是原有那条；这里不重复注册 */
    void app
  }
}
