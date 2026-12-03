/**
 * **同步服务**（主进程）：把「钥匙 ＋ 连接器 ＋ 引擎」收成一个有状态的对象。
 *
 * ## 一句话
 *
 * 一次同步 ＝ 拿到 RK（钥匙串或刚解锁）→ 从连接器造一个 `S3Store` → 引擎 push／pull。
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
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { LibraryKeyState } from './keys.ts'
import { createLibraryKey, importKey, keyStateFromRootKey, unlockWithCode, exportKey, type UnlockResult } from './keys.ts'
import {
  clearConnectorSecrets,
  clearKeychain,
  keychainStatus,
  readConnectorSecrets,
  readKeyState,
  readKeychain,
  writeConnectorSecrets,
  writeKeychain,
  writeKeyState,
} from './key-store.ts'
import type { S3Config } from './s3-store.ts'
import { probeFailureReason, S3Store } from './s3-store.ts'
import { encodeLibraryMeta, parseLibraryMeta, LIBRARY_ID_SETTING, LIBRARY_META_NAME } from './meta.ts'
import { isLogicalLibraryId, logicalLibraryId } from '../../src/core/identity/library.ts'
import type { ConnectorRecord, ConnectorState } from '../../src/core/connectors/connectors.ts'
import { resolveConnector, validateConnector, type ResolveResult } from '../../src/core/connectors/connectors.ts'
import { s3ConfigOf } from './connector-s3.ts'
import {
  ASSET_MANIFEST_PREFIX,
  syncAssets,
  type AssetManifest,
  type AssetSyncDeps,
  type AssetSyncResult,
} from './assets-sync.ts'
import { deriveSubkeys, keyIdOf, open, sealContent } from './envelope.ts'
import type { Sealer } from '../../src/core/sync/engine.ts'

/** 一次同步的结果（给 UI 的形状：不抛异常） */
export type SyncRunResult = { ok: true; packs: number; ops: number } | { ok: false; reason: string }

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
   * 别的机器要从桶里的 meta 取同一个值。UI 用它做新连接器的前缀默认值。
   */
  logicalId: string
}

/**
 * **同步服务**。
 *
 * 依赖注入而不是自己取路径：主进程装配时给库目录与用户数据目录，
 * 单测里可以给临时目录。本类不认识 `app.getPath`。
 */
export class SyncService {
  private readonly libraryDir: string
  private readonly userDataDir: string
  private readonly libraryId: string
  /**
   * **渲染层送上来的连接器集合**（只含非密钥字段）。
   *
   * 为什么由渲染层送：连接器是**设备状态**，住在渲染层的偏好里；
   * 而主进程不认识那份形状（它是 `localStorage` 的 JSON）。渲染层在每次改动后
   * 调 `setConnectors()` 推一份上来，主进程只读它。
   */
  private connectorsState: ConnectorState = { records: [] }
  private readonly selectedConnector: () => string | undefined
  /**
   * **当前生效的 S3 存储**（由选中的连接器造出来；没选／不可用 ⇒ `null`）。
   *
   * 为什么住在这里而不是每次现造：IPC 的存储 handler 要反复用它
   * （put／get／list／delete 各一次）。每次现造会让每个对象都重新解析一遍连接器，
   * 而连接器解析要读设备状态与钥匙串。
   *
   * ⚠️ **带上是哪条连接器造的**：选择是库态，用户中途换桶时没有「推记录」这一下
   * （记录没变），只靠 `setConnectors` 作废缓存会漏掉这一路——那样换了桶还在写旧桶。
   */
  private store: { connectorId: string; value: S3Store } | null = null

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

  constructor(args: {
    libraryDir: string
    userDataDir: string
    libraryId: string
    selectedConnector: () => string | undefined
    getSetting: (key: string) => string | null
    setSetting: (key: string, value: string) => void
  }) {
    this.libraryDir = args.libraryDir
    this.userDataDir = args.userDataDir
    this.libraryId = args.libraryId
    this.selectedConnector = args.selectedConnector
    this.getSetting = args.getSetting
    this.setSetting = args.setSetting
  }

  /** 当前存储（供 IPC 的存储 handler 用）；没解锁或没选连接器 ⇒ `null` */
  /**
   * **渲染层推连接器上来**（每次改动后调一次）。
   *
   * 推上来的是**只含非密钥**的那份；凭据由主进程从钥匙串取。
   * 这样「渲染层有没有凭据」的答案是结构性的：它送不上来，因为它没有。
   */
  setConnectors(state: ConnectorState): void {
    this.connectorsState = state
    // 连接器变了 ⇒ 现存的 store 可能指向旧配置（换了桶、改了前缀），必须作废
    this.store = null
  }

  /** 写一条连接器的凭据（渲染层送来的值，落钥匙串） */
  setConnectorSecrets(connectorId: string, secrets: Record<string, string>): boolean {
    const ok = writeConnectorSecrets({ userDataDir: this.userDataDir }, connectorId, secrets)
    // 凭据变了 ⇒ store 要现造（旧的还用着旧凭据）
    this.store = null
    return ok
  }

  /** 删一条连接器的凭据（删连接器时调） */
  dropConnectorSecrets(connectorId: string): void {
    clearConnectorSecrets({ userDataDir: this.userDataDir }, connectorId)
    this.store = null
  }

  /** 从选中的连接器造一个存储（**不要求 RK**；「加入」时要在解锁前探一眼桶） */
  private connectorStore(): S3Store | null {
    const resolved = this.resolvedConnector()
    if (!resolved?.ok) return null
    return this.storeOf(resolved.value.record)
  }

  /** 一条已解析的记录 → 存储；凭据取不到（换机器 / 钥匙串被清）⇒ `null`，让用户重填 */
  private storeOf(record: ConnectorRecord): S3Store | null {
    /**
     * **凭据从钥匙串取**（不是从记录里）——记录里没有它。
     */
    const secrets = readConnectorSecrets({ userDataDir: this.userDataDir }, record.id)
    if (!secrets) return null
    const missing = (record.secretFields ?? []).filter((k) => !(k in secrets))
    if (missing.length > 0) return null
    return new S3Store(s3ConfigOf(record, secrets))
  }

  currentStore(): S3Store | null {
    if (!this.rootKey) return null
    const resolved = this.resolvedConnector()
    if (!resolved?.ok) {
      this.store = null
      return null
    }
    // 缓存按**连接器 id** 认：换了桶要立刻用新桶（缓存按「有没有 store」认会一直写旧桶）
    if (this.store?.connectorId === resolved.value.record.id) return this.store.value
    const built = this.storeOf(resolved.value.record)
    this.store = built ? { connectorId: resolved.value.record.id, value: built } : null
    return built
  }

  /** 换连接器之后要让存储失效（下一次现造） */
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
    const epoch = this.keyState()?.epoch ?? 1
    const sealer = this.sealerFor(rk)
    try {
      const bytes = await store.get(LIBRARY_META_NAME)
      if (!bytes) {
        const sealed = await sealer.sealContent('blob', epoch, encodeLibraryMeta({ v: 1, id: local }))
        await store.put(LIBRARY_META_NAME, sealed.bytes)
        return { ok: true, id: local }
      }
      const plain = await sealer.openContent('blob', epoch, bytes)
      const meta = plain ? parseLibraryMeta(plain) : null
      if (!meta) return { ok: false, id: local, reason: 'bad-meta' }
      if (meta.id !== local) this.setSetting(LIBRARY_ID_SETTING, meta.id)
      return { ok: true, id: meta.id }
    } catch (err) {
      return { ok: false, id: local, reason: err instanceof Error ? err.message : String(err) }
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
  ): Promise<{ ok: true; empty: boolean } | { ok: false; reason: 'bad-key' | 'no-store' | 'wrong-key' | 'store-error' }> {
    const rootKey = importKey(raw)
    if (!rootKey) return { ok: false, reason: 'bad-key' }
    const store = this.connectorStore()
    if (!store) return { ok: false, reason: 'no-store' }
    try {
      const names = await store.list('logs/')
      if (names.length === 0) return { ok: true, empty: true }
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

  /** 这个库选中的连接器解析结果（UI 要据此判「连接器坏了」） */
  resolvedConnector(): ResolveResult | undefined {
    const id = this.selectedConnector()
    if (!id) return undefined
    return resolveConnector(this.connectorsState, { connectorId: id })
  }

  /**
   * **同步前置检查**（主进程只回答「现在能不能同步」）。
   *
   * 为什么主进程不再跑引擎：合并要理解「格」，而模型在渲染层。
   * 把引擎搬进主进程等于让主进程学一遍块语义——那是一条第二实现。
   * ⇒ 分工是：主进程给**能力**（钥匙、存储、簿记），渲染层跑**协议**（引擎）。
   *
   * 本方法仍然值得存在：它把「前置没满足」的三种原因分开说，
   * 而那三种原因只有主进程知道（钥匙解没解开、连接器解析成什么）。
   */
  readyToSync(): SyncRunResult {
    if (!this.rootKey) return { ok: false, reason: 'locked' }
    const resolved = this.resolvedConnector()
    if (!resolved) return { ok: false, reason: 'no-connector' }
    if (!resolved.ok) return { ok: false, reason: `connector-${resolved.reason}` }
    if (!this.currentStore()) return { ok: false, reason: 'connector-broken' }
    return { ok: true, packs: 0, ops: 0 }
  }

  /**
   * **测一条连接器能不能用**（设置面「测试连接」）。
   *
   * 判据是「用同步真会用的那一份」：记录由设置面给（它手里是最新的），
   * 凭据从钥匙串取（设置面失焦时已经写进去）——**不接调用方递来的一次性秘密**，
   * 否则「测试通过、同步却失败」会变成一种可能。
   *
   * 不要求 RK：测的是网络与凭据，与这把库钥匙无关；未解锁时也该能先验桶。
   */
  async testConnector(record: ConnectorRecord): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (validateConnector(record).length > 0) return { ok: false, reason: 'incomplete' }
    const store = this.storeOf(record)
    // 记录填全了但钥匙串里没有凭据（换机器）⇒ 对用户是同一个「还没配好」
    if (!store) return { ok: false, reason: 'incomplete' }
    try {
      await store.probe()
      return { ok: true }
    } catch (err) {
      return { ok: false, reason: probeFailureReason(err) }
    }
  }

  /**
   * **跑一轮资产同步**（主进程：它持有字节与存储）。
   *
   * 为什么资产不像格那样在渲染层编排：格的编排要理解合并语义（模型在渲染层）；
   * 资产的编排只需要「hash 集合差」，而字节在主进程。把字节搬去渲染层
   * 只为跑一个集合差，是拿「大块数据跨进程」换「一点点对称」。
   *
   * `referenced` 由渲染层从格算出来（它知道正文里引用了什么），
   * 主进程只负责按 hash 搬字节。
   */
  async syncAssets(deps: { assets: AssetSyncDeps['local']; read: AssetSyncDeps['read']; write: AssetSyncDeps['write']; referenced: readonly string[] }): Promise<AssetSyncResult> {
    const store = this.currentStore()
    if (!store) return { uploaded: 0, downloaded: 0, missing: [] }
    const rk = this.rootKey
    if (!rk) return { uploaded: 0, downloaded: 0, missing: [] }
    return syncAssets({
      deps: {
        store,
        sealer: this.sealerFor(rk),
        epoch: this.keyState()?.epoch ?? 1,
        local: deps.assets,
        read: deps.read,
        write: deps.write,
        remoteManifests: () => this.readAssetManifests(store),
        writeManifest: (m) => this.writeAssetManifestTo(store, rk, m),
      },
      referenced: deps.referenced,
    })
  }

  /**
   * **远端有哪些资产 manifest**。
   *
   * 每个 manifest 是一个内容对象（`blob/<HMAC>`），名字由内容算——
   * 但「按内容算名字」需要先有内容，所以 manifest 不能靠名字找到。
   * ⇒ manifest 存在**唯一对象**命名空间（`assets/<hash>`），hash 就是资产 hash。
   */
  private async readAssetManifests(store: S3Store): Promise<Map<string, AssetManifest>> {
    const out = new Map<string, AssetManifest>()
    const names = await store.list(ASSET_MANIFEST_PREFIX)
    const sealer = this.sealerFor(this.rootKey!)
    const epoch = this.keyState()?.epoch ?? 1
    for (const name of names) {
      // 名字形如 `assets/<资产hash>`；取 hash 那一段
      const hash = name.slice(ASSET_MANIFEST_PREFIX.length)
      if (hash === '') continue
      const bytes = await store.get(`${ASSET_MANIFEST_PREFIX}${hash}`)
      if (!bytes) continue
      const plain = await sealer.openContent('blob', epoch, bytes)
      if (!plain) continue
      try {
        const m = JSON.parse(new TextDecoder().decode(plain)) as AssetManifest
        if (typeof m.hash === 'string' && Array.isArray(m.chunks)) out.set(m.hash, m)
      } catch {
        // 坏 manifest：跳过（那份资产会被当成「远端没有」，重新上传）
      }
    }
    return out
  }

  /** 写一份 manifest（`assets/<资产hash>`，内容寻址加密、以 hash 命名） */
  async writeAssetManifest(manifest: AssetManifest): Promise<void> {
    const store = this.currentStore()
    const rk = this.rootKey
    if (!store || !rk) return
    await this.writeAssetManifestTo(store, rk, manifest)
  }

  private async writeAssetManifestTo(store: S3Store, rk: Uint8Array, manifest: AssetManifest): Promise<void> {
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

  /** 供装配层：库目录里有没有 `sync-key.json`（不读内容，只判存在） */
  hasKeyFile(): boolean {
    return existsSync(join(this.libraryDir, 'sync-key.json'))
  }

  /** 供装配层：造一个指向这个库的 S3 存储（引擎要它） */
  storeFor(cfg: S3Config): S3Store {
    return new S3Store(cfg)
  }
}
