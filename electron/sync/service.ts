/**
 * **同步服务**（主进程）：把「钥匙 ＋ 连接器 ＋ 引擎」收成一个有状态的对象。
 *
 * ## 一句话
 *
 * 一次同步 ＝ 拿到 RK（钥匙串或刚解锁）→ 按配置造一个存储 → 引擎 push／pull。
 * 本文件是唯一知道「钥匙从哪来、桶在哪」的地方。
 *
 * ## 三条口径
 *
 * 1. **RK 只在主进程内存里**：进渲染层的只有「有没有解锁」这个布尔。
 * 2. **解锁一次，本次会话有效**：RK 缓存在这里；进程退出即消失（钥匙串那份是持久路径）。
 * 3. **同步是「尽力」的**：网络失败不抛到 UI，返回 `{ok:false, reason}`——
 *    同步失败不是应用故障，用户要能继续写。
 *
 * ## 为什么状态要「推导」而不是「存」
 *
 * `status()` 每次从事实现算（有钥匙状态吗、解开了吗、连接器可用吗）。
 * 存一个「已启用」布尔会在钥匙被删、连接器被删之后与事实分叉——
 * 用户会看到一个「已启用」却什么都不发生的界面。
 */
import { randomUUID } from 'node:crypto'
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Transport } from '../net/transport.ts'
import type { LibraryKeyState } from './keys.ts'
import { createLibraryKey, importKey, keyStateFromRootKey, unlockWithCode, exportKey, type UnlockResult } from './keys.ts'
import {
  clearKeychain,
  clearKeyState,
  keychainStatus,
  readKeyState,
  readKeychain,
  readSyncSecret,
  writeKeychain,
  writeKeyState,
  writeSyncSecret,
} from './key-store.ts'
import { createTarget, targetFailureReason, type SyncTarget } from './target.ts'
import { encodeLibraryMeta, parseLibraryMeta, LIBRARY_ID_SETTING, LIBRARY_META_NAME, META_GEN_SETTING, WRITER_ID_SETTING } from './meta.ts'
import {
  isTargetComplete,
  LEGACY_S3_SETTING,
  parseTargetStored,
  splitTargetValues,
  SYNC_TARGET_SETTING,
  SYNC_TARGETS,
  targetValuesOf,
  validateTarget,
  type TargetIssue,
  type TargetKind,
  type TargetStored,
  type TargetValues,
} from '../../src/core/sync/target.ts'
import { isLogicalLibraryId, logicalLibraryId } from '../../src/core/identity/library.ts'
import { assetMetaFrom, isAssetHash, type AssetMeta } from '../../src/core/infra/assets.ts'
import {
  ASSET_MANIFEST_PREFIX,
  noAssetSyncResult,
  syncAssets,
  type AssetManifest,
  type AssetObjects,
  type AssetSyncDeps,
  type AssetSyncResult,
} from './assets-sync.ts'
import { deriveSubkeys, initCrypto, keyIdOf, open, sealContent } from './envelope.ts'
import type { Sealer } from '../../src/core/sync/engine.ts'
import { RESTORE_SNAPSHOT_SETTING } from '../../src/core/sync/snapshot-v2.ts'
import { createSerialQueue } from '../../src/core/storage/queue.ts'
import {
  assetRetryBatch,
  mergeAssetRefs,
  parsePendingAssets,
  pendingAssetsOf,
  PENDING_ASSETS_SETTING,
} from '../../src/core/sync/pending-assets.ts'

/** 一次同步的结果（给 UI 的形状：不抛异常） */
export type SyncRunResult = { ok: true; packs: number; ops: number } | { ok: false; reason: string }

type AssetInventory = { local: ReturnType<AssetSyncDeps['local']>; referenced: readonly string[] }
type AssetRound = Pick<AssetSyncDeps, 'openRead' | 'writeFile' | 'scratchPath'> & {
  assertCurrent: () => void
  assets: () => Promise<AssetInventory>
  referenced: readonly string[]
}

/** 只有完整索引才能证明最后一处引用已移除。坏行不能过滤后当成空库。 */
export function syncAssetIndexOf(value: unknown): { rows: AssetMeta[]; referenced: string[] } {
  const idx = value as { status?: unknown; rows?: unknown; referenced?: unknown } | null
  if (idx?.status !== 'ok' || !Array.isArray(idx.rows) || !Array.isArray(idx.referenced)) {
    throw new Error('asset index unavailable')
  }
  for (const hash of idx.referenced) {
    if (typeof hash !== 'string' || !isAssetHash(hash)) throw new Error('invalid asset reference')
  }
  const rows: AssetMeta[] = []
  for (const value of idx.rows) {
    const row = assetMetaFrom(value)
    if (!row || !isAssetHash(row.hash) || !Number.isSafeInteger(row.size) || row.size < 0) throw new Error('invalid asset row')
    rows.push(row)
  }
  return { rows, referenced: idx.referenced }
}

/**
 * **「加入已有库」进行中**的标记文件（库目录）。
 *
 * 加入＝换钥匙 ＋ 清本地 ＋ 从云端 bootstrap。这三步不是一个事务：
 * 中途失败／退出后再同步，必须仍然走 bootstrap（否则会把刚插入的今天行当成本地内容推上去）。
 * 成功同步一次后删掉。
 */
const JOIN_PENDING_FILE = 'sync-join-pending'

/** 主进程侧的同步状态（**不含 RK**） */
export interface SyncStatus {
  /** 这个库有没有钥匙状态文件 */
  hasKeyState: boolean
  /** 本次会话里 RK 解开了没有 */
  unlocked: boolean
  /** 钥匙串可用性（退化时 UI 要警告） */
  keychain: { secure: boolean; backend: string }
  /**
   * **当前加密代数**（从钥匙状态取；没钥匙状态 ⇒ 1）。
   *
   * 为什么它要出这个接口：渲染层跑引擎时要把 epoch 传进每个加解密调用，
   * 而主进程按**钥匙状态里的** epoch 算 AAD。两边不一致的话 AAD 不匹配，
   * 密文解不开——而且是静默失败（AEAD 只告诉你「坏了」）。
   * ⇒ epoch 只有一个来源，两边都读它。
   */
  epoch: number
  /** 上次同步时刻（毫秒）；`null` ＝ 本次会话没同步过 */
  lastSyncAt: number | null
  /** 「用已有密钥加入」还没完成第一次 bootstrap */
  joinPending: boolean
  /**
   * **逻辑库 id**（跨机器稳定的「这个库」的身份）。
   *
   * 与 `libraryId`（本机目录）和 `deviceId`（这台机器）都不同：加入已有库时
   * 别的机器要从桶里的 meta 取同一个值。
   */
  logicalId: string
  /** 这个库实例的写入者 id（日志前缀／HLC tie-break；与装机 deviceId 分开） */
  writerId: string
  /** 在用哪种存储；没配 ⇒ `null` */
  targetKind: TargetKind | null
  /** 配置是否完整（必填齐 ＋ 需要的密钥在本机钥匙串里） */
  targetComplete: boolean
}

/**
 * **同步服务**。
 *
 * 依赖注入而不是自己取路径：主进程装配时给库目录与用户数据目录，
 * 单测里可以给临时目录。本类不认识 `app.getPath`。
 */
export class SyncService {
  // 同库窗口重载时前一轮 IPC 可能尚未返回，必须等其结算后再读重试列表。
  private readonly assetTransfers = createSerialQueue()
  private readonly libraryDir: string
  private readonly userDataDir: string
  private readonly libraryId: string
  /**
   * **当前生效的存储**（由这个库自己的配置造出来；没配／不可用 ⇒ `null`）。
   *
   * 缓存按**配置内容**认：配置改了就换、没改就复用。配置是库级的一份，
   * 没有「选中了哪一条」这层，换桶也就不会漏作废。
   */
  private store: { key: string; value: SyncTarget } | null = null

  /** 本次会话解开的 RK（进程退出即消失） */
  private rootKey: Uint8Array | null = null
  private lastSyncAt: number | null = null
  /**
   * 本机库设置（`settings` 表）的读写。
   *
   * 为什么由装配层注入而不是这里自己开库：`SyncService` 只认识「库目录」，
   * DB 连接归会话所有（一库一写者），这里不该再开一条。
   */
  private readonly getSetting: (key: string) => string | null
  private readonly setSetting: (key: string, value: string) => void
  /** 远端世代换了：清掉本地同步簿记（装配层操作库 db） */
  private readonly resetBookkeeping: () => void
  /** 本地簿记是否非空（判「没记过世代的那份缓存要不要作废」） */
  private readonly hasBookkeeping: () => boolean
  /** 出站传输（组合根装 trace／夹具）；没注入 ⇒ 用默认 `fetch` */
  private readonly http: Transport | undefined

  constructor(args: {
    libraryDir: string
    userDataDir: string
    libraryId: string
    getSetting: (key: string) => string | null
    setSetting: (key: string, value: string) => void
    resetBookkeeping: () => void
    hasBookkeeping: () => boolean
    http?: Transport
  }) {
    this.libraryDir = args.libraryDir
    this.userDataDir = args.userDataDir
    this.libraryId = args.libraryId
    this.getSetting = args.getSetting
    this.setSetting = args.setSetting
    this.resetBookkeeping = args.resetBookkeeping
    this.hasBookkeeping = args.hasBookkeeping
    this.http = args.http
  }

  /** 这个库存到哪（非密钥；没配 ⇒ `null`） */
  targetStored(): TargetStored | null {
    return parseTargetStored(this.getSetting(SYNC_TARGET_SETTING), this.getSetting(LEGACY_S3_SETTING))
  }

  /** 某种存储的密钥（钥匙串；没有 ⇒ `null`） */
  private secretOf(kind: TargetKind): string | null {
    return readSyncSecret({ userDataDir: this.userDataDir }, this.libraryId, kind)
  }

  /** 给同步页的一份读数：在用哪种、每种填过什么、哪几种有密钥（密钥本身不出主进程） */
  targetView(): { kind: TargetKind | null; auto: boolean; values: Record<string, TargetValues>; secrets: TargetKind[] } {
    const stored = this.targetStored()
    const values: Record<string, TargetValues> = {}
    for (const { kind } of SYNC_TARGETS) values[kind] = targetValuesOf(kind, stored?.values[kind])
    return {
      kind: stored?.kind ?? null,
      auto: stored?.auto !== false,
      values,
      secrets: SYNC_TARGETS.map((d) => d.kind).filter((kind) => this.secretOf(kind) !== null),
    }
  }

  /**
   * **保存一种存储并改用它**（整份）：非密钥进库设置，密钥进钥匙串。
   *
   * 空密钥 ＝ **不改**：表单从不回显密钥，「这一格没填」与「用户想清空」是两件事。
   */
  saveTarget(kind: TargetKind, values: TargetValues): { ok: true } | { ok: false; issues?: TargetIssue[]; error?: string } {
    const issues = validateTarget(kind, values, this.secretOf(kind) !== null)
    if (issues.length > 0) return { ok: false, issues }
    const { stored, secret } = splitTargetValues(kind, values)
    if (secret !== '' && !writeSyncSecret({ userDataDir: this.userDataDir }, this.libraryId, kind, secret)) {
      return { ok: false, error: 'keychain' }
    }
    const cur = this.targetStored()
    return this.writeTarget({ ...cur, kind, values: { ...cur?.values, [kind]: stored } })
  }

  /** 自动同步的开关（这个库在这台机器上） */
  setAuto(on: boolean): { ok: true } | { ok: false; error: string } {
    const cur = this.targetStored()
    if (cur === null) return { ok: false, error: 'no-target' }
    const { auto: _, ...rest } = cur
    return this.writeTarget(on ? rest : { ...rest, auto: false })
  }

  private writeTarget(next: TargetStored): { ok: true } | { ok: false; error: string } {
    try {
      this.setSetting(SYNC_TARGET_SETTING, JSON.stringify(next))
    } catch {
      // 密钥可能已经写进去了；配置没落库就按失败报，用户重按一次即可（动作幂等）
      return { ok: false, error: 'store' }
    }
    this.store = null
    return { ok: true }
  }

  /** 在用的那种能不能拿去同步（字段齐 ＋ 需要的密钥在） */
  targetComplete(): boolean {
    const stored = this.targetStored()
    return stored !== null && isTargetComplete(stored, this.secretOf(stored.kind) !== null)
  }

  /** 从库配置造一个存储（**不要求 RK**；「加入」时要在解锁前探一眼） */
  private configuredStore(): SyncTarget | null {
    const stored = this.targetStored()
    if (stored === null || !this.targetComplete()) return null
    return createTarget(stored.kind, stored.values[stored.kind] ?? {}, this.secretOf(stored.kind) ?? '', this.http)
  }

  currentStore(): SyncTarget | null {
    if (!this.rootKey) return null
    const stored = this.targetStored()
    if (!stored) {
      this.store = null
      return null
    }
    // 缓存按**配置内容**认：配置改了就换（保存时也会清，这里是第二道）
    const key = JSON.stringify(stored)
    if (this.store?.key === key) return this.store.value
    const built = this.configuredStore()
    this.store = built ? { key, value: built } : null
    return built
  }

  /** 换配置之后要让存储失效（下一次现造） */
  invalidateStore(): void {
    this.store = null
  }

  /** 钥匙状态文件（`sync-key.json`）；没有 ⇒ 这个库还没生成过钥匙 */
  keyState(): LibraryKeyState | null {
    return readKeyState(this.libraryDir)
  }

  /**
   * **启动时尝试用钥匙串自动解锁**。
   *
   * 这是「用户不需要记住任何东西」的实现点：钥匙串里有那份 RK，
   * 打开应用就自动解开，用户全程没有输入。
   */
  tryKeychainUnlock(): boolean {
    if (this.rootKey) return true
    const key = readKeychain({ userDataDir: this.userDataDir }, this.libraryId)
    if (!key) return false
    this.rootKey = key
    return true
  }

  status(): SyncStatus {
    return {
      hasKeyState: this.keyState() !== null,
      unlocked: this.rootKey !== null,
      keychain: keychainStatus(),
      epoch: this.keyState()?.epoch ?? 1,
      lastSyncAt: this.lastSyncAt,
      joinPending: this.joinPending(),
      logicalId: this.logicalId(),
      writerId: this.writerId(),
      targetKind: this.targetStored()?.kind ?? null,
      targetComplete: this.targetComplete(),
    }
  }

  /**
   * **这个库的逻辑身份**（跨机器稳定）。
   *
   * 本机第一次问就生成并落库设置；已有则直接用。「加入」的机器后来会由
   * `ensureRemoteMeta` 用桶里的值覆盖它——桶是权威，本机只是缓存。
   */
  logicalId(): string {
    const cur = this.getSetting(LIBRARY_ID_SETTING)
    if (isLogicalLibraryId(cur)) return cur
    const id = logicalLibraryId()
    this.setSetting(LIBRARY_ID_SETTING, id)
    return id
  }

  /**
   * **这个库实例的写入者 id**（日志前缀、HLC tie-break 都用它）。
   *
   * 与装机的 `deviceId` 分开：一台机器能开多个库，每个库是独立写入者；
   * 整目录拷到新机器后 join 会换新 id，两机不会互相把对方的日志当成自己的跳过。
   * 存在库设置里跨重启稳定，惰性生成，不要求用户操作。
   */
  writerId(): string {
    const cur = this.getSetting(WRITER_ID_SETTING)
    if (cur !== null && cur !== '') return cur
    const id = randomUUID()
    this.setSetting(WRITER_ID_SETTING, id)
    return id
  }

  /** 加入已有库后换一个新写入者：本机现在是一台「新机器」 */
  resetWriterId(): string {
    const id = randomUUID()
    this.setSetting(WRITER_ID_SETTING, id)
    return id
  }

  /**
   * **把库身份与桶对齐**（每轮同步开头调一次）。
   *
   * 判据：**桶里那份是权威**。
   *   · 桶里没有 ⇒ 把本机的写上去（第一个同步的机器发布这个库的身份）；
   *   · 桶里有、与本机不同 ⇒ 采纳桶里的（加入的机器，或两台机器各自先写过的收敛）；
   *   · 桶里有但解不开 ⇒ **不动**（可能是同前缀下别人的库或被换过的对象），同步照跑。
   *
   * 为什么失败不阻断同步：身份只服务将来的跨库链接，缺它不该让内容同步停摆。
   */
  async ensureRemoteMeta(): Promise<{ ok: boolean; id: string; reason?: string }> {
    const local = this.logicalId()
    const store = this.currentStore()
    const rk = this.rootKey
    if (!store || !rk) return { ok: false, id: local, reason: rk ? 'no-store' : 'locked' }
    /**
     * **libsodium 必须先就绪**：`sealContent`／`openContent` 走 WASM，`ready` 之前调用会抛
     * 「crypto not initialized」。引擎那条路经 IPC handler 初始化过，而这里是**主进程自己**调
     * 加密——启动后的第一轮同步、钥匙只从钥匙串自动解开时，这里就是全会话第一次加密调用。
     * 不在这里等：ensure-meta 每轮都失败，而失败又被渲染层吞掉 ⇒ 同步「成功」却一个字节不传。
     */
    await initCrypto()
    const epoch = this.keyState()?.epoch ?? 1
    const sealer = this.sealerFor(rk)
    try {
      const bytes = await store.get(LIBRARY_META_NAME)
      if (!bytes) {
        // 桶里没 meta：发布一份（新库／桶被清）。gen 是这一次发布的世代。
        const gen = randomUUID()
        const sealed = await sealer.sealContent('blob', epoch, encodeLibraryMeta({ v: 1, id: local, gen }))
        await store.put(LIBRARY_META_NAME, sealed.bytes)
        this.setSetting(META_GEN_SETTING, gen)
        /**
         * **桶里没有 meta ⇒ 本地簿记作废**。除了「新库」与「桶被清」，还有一个真机撞到的
         * 来源：旧版本把对象（含 meta）写到了错误的键前缀下，修好寻址后 `lib/meta` 读不到。
         * 此时本地 hash／游标是对一个「看不见的远端」的缓存：留着会让 push 以为这些值
         * 还在远端，于是静默不推——界面说同步成功，桶里却什么都没有。
         * 新库的簿记本来就是空的，清一次无代价。
         */
        this.resetBookkeeping()
        return { ok: true, id: local }
      }
      const plain = await sealer.openContent('blob', epoch, bytes)
      let meta = plain ? parseLibraryMeta(plain) : null
      if (!meta) return { ok: false, id: local, reason: 'bad-meta' }
      if (meta.id !== local) this.setSetting(LIBRARY_ID_SETTING, meta.id)
      /**
       * **旧 meta（无 gen）就地升级**：解析给它的 `legacy` 是个固定占位，若就此记下，
       * 它永远等于本机记的 `legacy`，缓存永不过期——清桶后那批陈旧 hash 就再也不会作废。
       * 生成真 gen 写回桶，下面一比对就知道「换过」、清一次缓存，之后稳定。
       */
      if (meta.gen === 'legacy') {
        const gen = randomUUID()
        const upgraded = await sealer.sealContent('blob', epoch, encodeLibraryMeta({ v: 1, id: meta.id, gen }))
        await store.put(LIBRARY_META_NAME, upgraded.bytes)
        meta = { v: 1, id: meta.id, gen }
      }
      /**
       * **世代对不上 ⇒ 本地簿记作废**：桶被清/换桶后 meta 换了 gen，
       * 本地 hash/游标/时钟是对旧世代的缓存，留着会让 push 误判「没变」而静默不推。
       *
       * 「本机没记过 gen」不能一律当成「首次加入」：从旧版本升级上来时，
       * 簿记里已经有一批「发过」的 hash，而那份远端可能被清过、或被错误前缀写坏。
       * 判据是**本地簿记空不空**——空的是新库/刚加入（不用清），非空的是来路不明的缓存。
       */
      const knownGen = this.getSetting(META_GEN_SETTING)
      if (knownGen === null || knownGen === '') {
        if (this.hasBookkeeping()) this.resetBookkeeping()
      } else if (knownGen !== meta.gen) {
        this.resetBookkeeping()
      }
      this.setSetting(META_GEN_SETTING, meta.gen)
      return { ok: true, id: meta.id }
    } catch (err) {
      return { ok: false, id: local, reason: targetFailureReason(err) }
    }
  }

  /**
   * **生成钥匙**：写库目录状态 ＋ 写钥匙串 ＋ 缓存 RK。
   *
   * 返回恢复码——**这是唯一一次**能拿到它（之后只能从钥匙串导出）。
   */
  async createKey(now: number): Promise<{ recoveryCode: string } | { error: string }> {
    if (this.keyState()) return { error: 'key-exists' }
    const { rootKey, state, recoveryCode } = await createLibraryKey(now)
    writeKeyState(this.libraryDir, state)
    // 钥匙串写失败不是致命：用户手里还有恢复码，下次可以解锁
    writeKeychain({ userDataDir: this.userDataDir }, this.libraryId, rootKey)
    this.rootKey = rootKey
    return { recoveryCode }
  }

  /**
   * **解锁**：用恢复码（或导出的密钥）解回 RK。
   *
   * 解开之后**写进钥匙串**——下次打开就不用再输。这是「一次输入，长期无感」的实现。
   */
  async unlock(code: string): Promise<UnlockResult> {
    const state = this.keyState()
    if (!state) return { ok: false, reason: 'wrong-code' }
    const r = await unlockWithCode(state, code)
    if (!r.ok) return r
    this.rootKey = r.rootKey
    writeKeychain({ userDataDir: this.userDataDir }, this.libraryId, r.rootKey)
    return r
  }

  /**
   * **探一眼这把密钥是不是这个桶的**（「加入已有库」写状态之前）。
   *
   * 每个对象的信封头里有明文 `kid`（RK 的指纹）；取几个对象比一下就知道。
   * 错钥在这里就拒——**不写 key state、不动本地内容**，用户还能换一个恢复码重试。
   * 桶还是空的 ⇒ 无从验证，按「新的逻辑库」接受（消息由调用方说）。
   */
  async probeKey(
    raw: string,
  ): Promise<
    { ok: true; empty: boolean } | { ok: false; reason: 'bad-key' | 'no-store' | 'wrong-key' | 'wrong-layout' | 'not-arrived' | 'store-error' }
  > {
    const rootKey = importKey(raw)
    if (!rootKey) return { ok: false, reason: 'bad-key' }
    const store = this.configuredStore()
    if (!store) return { ok: false, reason: 'no-store' }
    try {
      // 日志可能已被快照覆盖并截断：只看 `logs/` 会把「只剩快照的库」误判成空桶
      const names = [...(await store.list('logs/')), ...(await store.list('snapshots/'))]
      if (names.length === 0) {
        /**
         * 同步区空有两种：桶真空（新库），或桶里有东西但不在同步布局下
         * （端点/寻址指错，或旧版本把对象写到了别的前缀）。后者必须拒绝：
         * 当成空桶会让加入「成功」，随后本地内容推上去、远端内容永远看不见。
         */
        // 文件夹是空的多半是网盘还没送到；当成新库加入，两边会各写一份身份、互相打架
        const local = this.targetStored()?.kind === 'folder'
        if (local && ((await store.get(LIBRARY_META_NAME)) !== undefined || !(await store.hasAnyObject()))) {
          return { ok: false, reason: 'not-arrived' }
        }
        if (await store.hasAnyObject()) return { ok: false, reason: 'wrong-layout' }
        return { ok: true, empty: true }
      }
      const kid = keyIdOf(deriveSubkeys(rootKey))
      let sawHeader = false
      for (const name of names.slice(0, 5)) {
        const bytes = await store.get(name)
        if (!bytes || bytes.length < 11) continue
        sawHeader = true
        let same = true
        for (let i = 0; i < 8; i++) {
          if (bytes[3 + i] !== kid[i]) {
            same = false
            break
          }
        }
        if (same) return { ok: true, empty: false }
      }
      // 桶里有对象但没有一个对得上 ⇒ 这不是这把钥匙的库
      return sawHeader ? { ok: false, reason: 'wrong-key' } : { ok: true, empty: true }
    } catch {
      return { ok: false, reason: 'store-error' }
    }
  }

  /**
   * **用已有密钥加入**：恢复码/导出密钥 → 本机 key state → 钥匙串。
   *
   * 恢复码就是 RK 的编码；本机只需要补出「以后怎么解锁」那份状态（随机盐 + 重新包裹）。
   * 写状态之前先 `probeKey`：错钥不落盘，用户还能换一个码重试。
   * 成功后打上 `joinPending`：下一次同步必须先 bootstrap（本地刚插入的今天行不是远端内容）。
   */
  async adoptKey(raw: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (this.keyState()) return { ok: false, reason: 'key-exists' }
    const probe = await this.probeKey(raw)
    if (!probe.ok) return probe
    const rootKey = importKey(raw)
    if (!rootKey) return { ok: false, reason: 'bad-key' }
    const state = await keyStateFromRootKey(rootKey, Date.now())
    writeKeyState(this.libraryDir, state)
    writeKeychain({ userDataDir: this.userDataDir }, this.libraryId, rootKey)
    this.rootKey = rootKey
    // 加入＝本机作为新写入者，必须换 id：整目录克隆来的库若沿用旧前缀，
    // bootstrap 会把对方（其实是旧机自己）的包当成自己的跳过。
    this.resetWriterId()
    this.markJoinPending()
    return { ok: true }
  }

  /** 「加入」还没完成第一次 bootstrap？ */
  joinPending(): boolean {
    return existsSync(join(this.libraryDir, JOIN_PENDING_FILE))
  }

  markJoinPending(): void {
    writeFileSync(join(this.libraryDir, JOIN_PENDING_FILE), String(Date.now()))
  }

  clearJoinPending(): void {
    try {
      unlinkSync(join(this.libraryDir, JOIN_PENDING_FILE))
    } catch {
      // 文件不在＝已经清过；不抛
    }
  }

  /**
   * **导出当前钥匙**（给用户复制到密码管理器）。
   *
   * 返回一份 JSON 文本：`{v, kid, code, key, createdAt}`。
   * 没有解锁 ⇒ `null`（导出需要 RK 才能算恢复码）。
   */
  exportKey(): string | null {
    if (!this.rootKey) return null
    return JSON.stringify(exportKey(this.rootKey, Date.now()), null, 2)
  }

  /**
   * **同步前置检查**（主进程只回答「现在能不能同步」）。
   *
   * 为什么主进程不再跑引擎：合并要理解「格」，而模型在渲染层。
   * 把引擎搬进主进程等于让主进程学一遍块语义——那是一条第二实现。
   * ⇒ 分工是：主进程给**能力**（钥匙、存储、簿记），渲染层跑**协议**（引擎）。
   *
   * 本方法仍然值得存在：它把「前置没满足」的原因分开说，而那些原因只有主进程知道。
   */
  readyToSync(): SyncRunResult {
    if (!this.rootKey) return { ok: false, reason: 'locked' }
    if (!this.targetStored()) return { ok: false, reason: 'no-target' }
    if (!this.currentStore()) return { ok: false, reason: 'target-incomplete' }
    return { ok: true, packs: 0, ops: 0 }
  }

  /**
   * **试一下在用的那种存储**：地址、凭据、读写权限；顺带看里面是不是已经有一个 Qua 库。
   *
   * 不要求 RK：测的是网络与凭据，与这把库钥匙无关。`hasLibrary` 决定设置页下一步是
   * 「生成密钥」（第一台电脑）还是「用已有的密钥加入」（第二台），用户不用自己判断。
   */
  async testConnector(): Promise<{ ok: true; hasLibrary: boolean } | { ok: false; reason: string }> {
    const store = this.configuredStore()
    if (!store) return { ok: false, reason: 'incomplete' }
    try {
      await store.probe()
      return { ok: true, hasLibrary: (await store.get(LIBRARY_META_NAME)) !== undefined }
    } catch (err) {
      return { ok: false, reason: targetFailureReason(err) }
    }
  }

  /**
   * **跑一轮资产同步**（主进程：它持有字节与存储）。
   *
   * 为什么资产不像格那样在渲染层编排：格的编排要理解合并语义（模型在渲染层）；
   * 资产的编排只需要「hash 集合差」，而字节在主进程。把字节搬去渲染层
   * 只为跑一个集合差，是拿「大块数据跨进程」换「一点点对称」。
   *
   * 渲染层只提示本轮触及的引用。重载、软删和旧队列截断后，以宿主全库索引为准。
   */
  syncAssets(deps: AssetRound): Promise<AssetSyncResult> {
    return this.assetTransfers.run(() => this.syncAssetsOnce(deps))
  }

  private async syncAssetsOnce(deps: AssetRound): Promise<AssetSyncResult> {
    const target = this.currentStore()
    if (!target) return noAssetSyncResult()
    const rk = this.rootKey
    if (!rk) return noAssetSyncResult()
    // 资产 manifest 是内容对象（sealContent）：与 ensureRemoteMeta 同一条边界
    await initCrypto()
    const pending = parsePendingAssets(this.getSetting(PENDING_ASSETS_SETTING))
    const savePending = (hashes: string[]) => this.setSetting(PENDING_ASSETS_SETTING, JSON.stringify(hashes))
    const assertCurrent = () => {
      deps.assertCurrent()
      if (this.rootKey !== rk || this.currentStore() !== target) throw new Error('asset sync target changed')
    }
    // 一次 LIST 后还可能发起多次分块和 manifest 请求，库或目标失效后不能继续。
    const request = async <T>(send: () => Promise<T>): Promise<T> => {
      assertCurrent()
      const result = await send()
      assertCurrent()
      return result
    }
    const store: AssetObjects = {
      list: (prefix, opts) => request(() => target.list(prefix, opts)),
      get: name => request(() => target.get(name)),
      put: (name, bytes) => request(() => target.put(name, bytes)),
    }
    let inventory: AssetInventory
    try {
      inventory = await deps.assets()
      assertCurrent()
    } catch (error) {
      // 索引不完整时无法确认哪些文件在本地。下轮按实际文件过滤，不能丢本轮新引用。
      savePending(mergeAssetRefs(deps.referenced, pending))
      throw error
    }
    const { local, referenced } = inventory
    const missing = new Set(referenced.filter(hash => !local.has(hash)))
    const current = new Set(deps.referenced.filter(hash => missing.has(hash)))
    const queue = mergeAssetRefs([...missing], pending.filter(hash => missing.has(hash)))
    savePending(queue)
    const names = await this.readAssetNames(store)
    const { retry, deferred } = assetRetryBatch(queue, current, names)
    const attempted = new Set<string>()
    const result = await syncAssets({
      deps: {
        store,
        sealer: this.sealerFor(rk),
        epoch: this.keyState()?.epoch ?? 1,
        local: () => local,
        openRead: deps.openRead,
        writeFile: deps.writeFile,
        scratchPath: deps.scratchPath,
        remoteAssetNames: async () => names,
        readManifest: (hash) => {
          attempted.add(hash)
          return this.readAssetManifest(store, rk, hash)
        },
        writeManifest: (m) => this.writeAssetManifestTo(store, rk, m),
      },
      referenced: retry,
    }).catch((error) => {
      // 只轮转已开始的项。把整批排尾会让持续失败的对象每次都挡在同一批健康项前。
      savePending([...queue.filter(hash => !attempted.has(hash)), ...attempted])
      throw error
    })
    // 未轮到的排在已尝试的前面，不能对整条队列重排。
    savePending([...deferred, ...pendingAssetsOf(result)])
    if (deferred.length > 0) result.deferredCount = deferred.length
    if (result.unreadable.length > 0) {
      // 「对象在、内容读不出」唯一会被看见的地方：上传侧只看名字，永远发现不了
      console.warn(
        `[sync] ${result.unreadable.length} referenced asset(s) exist remotely but cannot be read:`,
        result.unreadable.slice(0, 5),
      )
    }
    return result
  }

  /**
   * **远端有哪些资产的名字**（一次 LIST `assets/`）。
   *
   * 每个 manifest 是一个内容对象（`assets/<hash>`），hash 就是资产 hash——
   * 所以「远端有没有这份资产」由名字回答，不需要把正文读回来。
   * 读正文只在真要下载某一份时才需要（见 `readAssetManifest`）。
   *
   * ⚠️ **判据是「名字在场」，不是「内容可读」**。远端对象坏了、或换了钥解不开，
   * 这里仍然算「有」——上传侧不会补。要验内容，至少得每次启动（或每换一代钥匙）
   * 把全部 manifest 读一遍：每份一次 GET、彼此串行（实测 1000 份、每个请求 40ms
   * 往返 ⇒ 44 秒）。两条路的取舍写在这里，不留给读代码的人自己猜。
   */
  private async readAssetNames(store: AssetObjects): Promise<Set<string>> {
    const out = new Set<string>()
    for (const name of await store.list(ASSET_MANIFEST_PREFIX)) {
      const hash = name.slice(ASSET_MANIFEST_PREFIX.length)
      if (hash !== '') out.add(hash)
    }
    return out
  }

  /**
   * **读一份 manifest**（`assets/<hash>`）；没有/坏 ⇒ `null`。
   *
   * 只为这一轮真要下载的 hash 调：manifest 是下载的必需输入（块名与校验都在里面），
   * 与「远端一共有多少资产」无关。
   *
   * ⚠️ **坏 manifest 不会被自动修复**。这个函数只在下行被调用，而调用它的设备
   * 正是本地缺这份字节的设备——它没有内容可以重传。上传侧的判据只看名字
   * （见 `readAssetNames`），名字在场就跳过，于是「对象在、内容读不出」会一直
   * 停在「资产缺失」。下载侧会把它归进结果的 `unreadable` 报出去，上传侧无从发现。
   * 要自愈，上传侧就得知道内容可不可读——那笔账记在 `readAssetNames`。
   */
  private async readAssetManifest(store: AssetObjects, rk: Uint8Array, hash: string): Promise<AssetManifest | null> {
    const bytes = await store.get(`${ASSET_MANIFEST_PREFIX}${hash}`)
    if (!bytes) return null
    const sealer = this.sealerFor(rk)
    const epoch = this.keyState()?.epoch ?? 1
    const plain = await sealer.openContent('blob', epoch, bytes)
    if (!plain) return null
    try {
      const m = JSON.parse(new TextDecoder().decode(plain)) as AssetManifest
      if (typeof m.hash !== 'string' || !Array.isArray(m.chunks)) return null
      return m
    } catch {
      return null
    }
  }

  private async writeAssetManifestTo(store: AssetObjects, rk: Uint8Array, manifest: AssetManifest): Promise<void> {
    const sealer = this.sealerFor(rk)
    const plain = new TextEncoder().encode(JSON.stringify(manifest))
    const sealed = await sealer.sealContent('blob', this.keyState()?.epoch ?? 1, plain)
    await store.put(`${ASSET_MANIFEST_PREFIX}${manifest.hash}`, sealed.bytes)
  }

  /** 渲染层跑完一轮之后报一次（只为让「上次同步」有值） */
  markSynced(at: number): void {
    this.lastSyncAt = at
  }

  /** 造一个 sealer（用当前 RK 派生的子钥） */
  private sealerFor(rootKey: Uint8Array): Sealer {
    const keys = deriveSubkeys(rootKey)
    return {
      async sealContent(kind, epoch, plain) {
        const s = sealContent(keys, kind, epoch, plain)
        return { name: s.name, bytes: s.bytes }
      },
      async openContent(kind, epoch, bytes) {
        const r = open(keys, kind, epoch, bytes)
        return r.ok ? r.plain : null
      },
      async sealUnique() {
        throw new Error('sync: sealUnique not used for assets')
      },
      async openUnique() {
        throw new Error('sync: openUnique not used for assets')
      },
    }
  }

  /** 供 IPC handler：当前的 RK（没解锁 ⇒ `null`）；**不跨进程传值** */
  rootKeyOrNull(): Uint8Array | null {
    return this.rootKey
  }

  /** 清掉内存里的 RK（用户点「锁定」或切库时） */
  lock(): void {
    this.rootKey = null
  }

  /** 吊销一个库的钥（删库时） */
  revoke(): void {
    this.rootKey = null
    clearKeychain({ userDataDir: this.userDataDir }, this.libraryId)
  }

  /* ------------------------------------------------------------ 快照（用户面） */

  /** 这个库还等着从哪份快照恢复（manifest 名）；没有 ⇒ `null` */
  restorePending(): string | null {
    const v = this.getSetting(RESTORE_SNAPSHOT_SETTING)
    return v !== null && v !== '' ? v : null
  }

  /**
   * **恢复完成：和原来的存储脱开**，从此是一个独立的库。
   *
   * 副本用原库的钥匙和存储只是为了把那份快照读出来。留着不断开的话，下一轮同步会把
   * 快照之后的改动又拉回来（等于没恢复），在副本里写的也会推进原来的库。
   * 要同步副本，重新选一个存放的地方就行。
   */
  finishRestore(): void {
    const kind = this.targetStored()?.kind
    if (kind !== undefined) writeSyncSecret({ userDataDir: this.userDataDir }, this.libraryId, kind, '')
    for (const key of [SYNC_TARGET_SETTING, LEGACY_S3_SETTING, LIBRARY_ID_SETTING, META_GEN_SETTING, WRITER_ID_SETTING, PENDING_ASSETS_SETTING]) {
      this.setSetting(key, '')
    }
    this.resetBookkeeping()
    this.revoke()
    clearKeyState(this.libraryDir)
    this.store = null
    this.lastSyncAt = null
    this.setSetting(RESTORE_SNAPSHOT_SETTING, '')
  }

  /**
   * **写下恢复待办**（fork 出的新库在开窗之前调）。
   *
   * 与 `adoptFork` 分开：那条路径在建窗**之后**跑，而渲染层的启动会读这个标记。
   * 写失败 ⇒ 这个库不能开（它会先 seed 成演示库、再被快照合并），调用方据此回滚。
   */
  markRestorePending(name: string): boolean {
    try {
      this.setSetting(RESTORE_SNAPSHOT_SETTING, name)
      return true
    } catch {
      return false
    }
  }

  /**
   * **fork 的原料**：钥匙状态、RK、连接器配置与密钥（另一个库要复用它读快照）。
   *
   * 只交给主进程里的 fork 流程；渲染层永远拿不到这些值（`rootKeyOrNull` 只在主进程用）。
   */
  forkMaterial():
    | { keyState: LibraryKeyState; rootKey: Uint8Array; target: { stored: TargetStored; secret: string } | null }
    | null {
    const keyState = this.keyState()
    const rootKey = this.rootKey
    if (!keyState || !rootKey) return null
    const stored = this.targetStored()
    const target = stored !== null && this.targetComplete() ? { stored, secret: this.secretOf(stored.kind) ?? '' } : null
    return { keyState, rootKey, target }
  }

  /**
   * **收养一份 fork 原料**（新库从旧库分出来，能读同一份远端快照）。
   *
   * 复制的是**读能力**（钥匙 ＋ 连接器），不是身份：`library_id`（逻辑库）与
   * `writer_id` 都不复制——新库第一次同步会在桶里 meta 的权威下收敛逻辑 id，
   * 但它的日志前缀（writer）必须是新的，否则两台「自己」会互相跳过对方的包。
   */
  adoptFork(args: {
    keyState: LibraryKeyState
    rootKey: Uint8Array
    target: { stored: TargetStored; secret: string } | null
    /**
     * 恢复待办。**通常已经由 `markRestorePending` 在建窗之前写好**；这里只在它还没写时补。
     * 留着这一格是为了让「收养」在没有建窗的调用面上也能独立成立。
     */
    restoreName?: string
  }): boolean {
    try {
      writeKeyState(this.libraryDir, args.keyState)
      writeKeychain({ userDataDir: this.userDataDir }, this.libraryId, args.rootKey)
      if (args.target) {
        this.setSetting(SYNC_TARGET_SETTING, JSON.stringify(args.target.stored))
        writeSyncSecret({ userDataDir: this.userDataDir }, this.libraryId, args.target.stored.kind, args.target.secret)
      }
      if (args.restoreName !== undefined && args.restoreName !== '') {
        this.setSetting(RESTORE_SNAPSHOT_SETTING, args.restoreName)
      }
      this.rootKey = args.rootKey
      this.store = null
      return true
    } catch {
      return false
    }
  }

  /** 供装配层：库目录里有没有 `sync-key.json`（不读内容，只判存在） */
  hasKeyFile(): boolean {
    return existsSync(join(this.libraryDir, 'sync-key.json'))
  }
}
