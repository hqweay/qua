/**
 * **库钥匙的存放**：OS 钥匙串 ＋ 库目录里那份可公开的状态（主进程）。
 *
 * ## 三份材料，各存一处
 *
 * | 材料 | 存哪 | 为什么 |
 * |---|---|---|
 * | **RK 明文** | OS 钥匙串（`safeStorage` 加密后落盘） | 日常自动解锁；不进库、不进同步 |
 * | **库钥匙状态**（`kid`／salt／包裹后的 RK） | 库目录 `sync-key.json` | 能公开：salt 不保密，包裹是密文 |
 * | **恢复码** | 用户自己保存 | 换机器 / 钥匙串没了 |
 *
 * ## 为什么 RK 不放在库目录里
 *
 * 库目录是会被整体备份、拷进网盘、发给别人的东西。RK 若在里面，
 * 「把库目录发给别人」就等于「把钥匙发给别人」——而用户不会觉得自己在发钥匙。
 *
 * ## 为什么用 `safeStorage` 而不是自己加密
 *
 * `safeStorage` 背后是 macOS 钥匙串 / Windows DPAPI / Linux libsecret：
 * 它绑在**当前用户的登录会话**上。换一个用户、把文件拷走，都解不开。
 * 自己加密需要另一把钥——那把钥放哪？这就是无限递归。
 *
 * ⚠️ Linux 上 `safeStorage` 可能退化成 `basic_text`（无可用 keyring）。
 *    那时它只做混淆不做加密。所以启动时要**检查 `getSelectedStorageBackend()`**
 *    并在退化时明确告诉用户「这台机器上钥匙只做了混淆」。
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { safeStorage } from 'electron'
import type { LibraryKeyState } from './keys.ts'
import type { TargetKind } from '../../src/core/sync/target.ts'

/** 库目录里的钥匙状态文件名（与 `qua.db`／`library.json` 同级） */
export const SYNC_KEY_FILE = 'sync-key.json'

/**
 * **钥匙串里存 RK** 的键：按库 id 分开。
 *
 * 为什么按库分开：一个人可能有多个库，各自的 RK 不同；
 * 合成一把会让「删掉一个库」无法单独吊销它的钥。
 */
export function keychainEntryFor(libraryId: string): string {
  return `qua.sync.rk.${libraryId}`
}

/** 钥匙串的可用性（启动时检查一次，退化时警告） */
export interface KeychainStatus {
  /** 能不能真的加密（false ⇒ 只做了混淆） */
  secure: boolean
  /** 后端名（诊断用：`keychain`／`dpapi`／`basic_text`…） */
  backend: string
}

export function keychainStatus(): KeychainStatus {
  let backend = 'unknown'
  try {
    // `getSelectedStorageBackend` 只在部分平台有；没有就按「能加密」处理
    const fn = (safeStorage as unknown as { getSelectedStorageBackend?: () => string }).getSelectedStorageBackend
    if (typeof fn === 'function') backend = fn()
  } catch {
    backend = 'unknown'
  }
  return { secure: safeStorage.isEncryptionAvailable() && backend !== 'basic_text', backend }
}

/**
 * **钥匙串存放的基目录**（由调用方给）。
 *
 * 为什么不在这里自己取 `app.getPath('userData')`：
 *   · 单测里没有 `electron.app`（import 就炸）；
 *   · 这个模块的职责是「怎么存」，不是「存在哪」——后者是装配层的决定。
 * 调用方传应用数据目录，本模块只认一个目录参数。
 */
export interface KeyStoreDeps {
  /** 应用数据目录（钥匙串文件住这里，与库目录无关） */
  userDataDir: string
}

/** RK 在钥匙串里的那份（密文 base64）；没有 ⇒ `null` */
export function readKeychain(deps: KeyStoreDeps, libraryId: string): Uint8Array | null {
  const path = join(deps.userDataDir, KEYCHAIN_FILE)
  if (!existsSync(path)) return null
  try {
    const all = JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>
    const raw = all[keychainEntryFor(libraryId)]
    if (typeof raw !== 'string' || raw === '') return null
    // 落盘的是「safeStorage 加密后的 base64 字符串」；解开得到「RK 的 base64」
    const plain = safeStorage.decryptString(Buffer.from(raw, 'base64'))
    const key = Buffer.from(plain, 'base64')
    return key.length === 32 ? new Uint8Array(key) : null
  } catch {
    // 解不开（换了用户 / 钥匙串被清）⇒ 当作「没有」，让用户走恢复码
    return null
  }
}

/**
 * **把 RK 写进钥匙串**。
 *
 * 写在应用数据目录而不是库目录：它描述「这台机器」，与库目录会跟着备份/拷贝无关。
 * 内容用 `safeStorage` 加密后仍以 base64 落盘——文件本身无意义。
 */
export function writeKeychain(deps: KeyStoreDeps, libraryId: string, rootKey: Uint8Array): boolean {
  const path = join(deps.userDataDir, KEYCHAIN_FILE)
  try {
    const all = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>) : {}
    all[keychainEntryFor(libraryId)] = safeStorage.encryptString(Buffer.from(rootKey).toString('base64')).toString('base64')
    writeFileSync(path, JSON.stringify(all), { mode: 0o600 })
    return true
  } catch {
    return false
  }
}

/** 从钥匙串里删掉（吊销一个库的钥） */
export function clearKeychain(deps: KeyStoreDeps, libraryId: string): void {
  const path = join(deps.userDataDir, KEYCHAIN_FILE)
  if (!existsSync(path)) return
  try {
    const all = JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>
    delete all[keychainEntryFor(libraryId)]
    writeFileSync(path, JSON.stringify(all), { mode: 0o600 })
  } catch {
    // 删不掉不是错误（下次写会覆盖）
  }
}

/** 钥匙串文件名（与应用的其他状态同级） */
const KEYCHAIN_FILE = 'sync-keychain.json'

/* ------------------------------------------------------------ 模型配置的密钥 */

/**
 * **一条模型配置的密钥在钥匙串里的条目**。
 *
 * 与 RK／S3 同一本钥匙串文件、同一套 `safeStorage`，但按**配置 id** 分开：
 * 配置住设备态（`prefs.ai`），密钥跟着它走。为什么按配置 id 而不是按库 id：
 * 这条配置回答「这台机器用谁的额度」，与哪个库无关——同一台机器上开哪个库，
 * 用的都是同一份额度。
 *
 * ⚠️ 条目由 id **派生**，不存引用。存下来的引用会悬空（配置删了、钥还在；
 * 或两条配置指到同一把钥），派生不会：删配置就删这条，没有第二处要对账。
 */
export function aiKeyEntryFor(configId: string): string {
  return `qua.ai.${configId}`
}

/**
 * 读一条配置的密钥。
 *
 * 只有文件不存在（ENOENT）或该配置没有条目才算「没有」⇒ `null`；
 * 读文件失败、JSON 坏掉、解密失败、解密后形状不对都抛错，不能吞成「未配置」。
 */
export function readAiSecret(deps: KeyStoreDeps, configId: string): string | null {
  const path = join(deps.userDataDir, KEYCHAIN_FILE)
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error('ai-secret-unreadable')
  }
  let all: unknown
  try {
    all = JSON.parse(text)
  } catch {
    throw new Error('ai-secret-corrupt')
  }
  if (all === null || typeof all !== 'object' || Array.isArray(all)) throw new Error('ai-secret-corrupt')
  const raw = (all as Record<string, unknown>)[aiKeyEntryFor(configId)]
  if (raw === undefined) return null
  if (typeof raw !== 'string' || raw === '') throw new Error('ai-secret-corrupt')
  let parsed: unknown
  try {
    parsed = JSON.parse(safeStorage.decryptString(Buffer.from(raw, 'base64')))
  } catch {
    throw new Error('ai-secret-unreadable')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('ai-secret-corrupt')
  const secret = (parsed as { apiKey?: unknown }).apiKey
  if (typeof secret !== 'string' || secret === '') throw new Error('ai-secret-corrupt')
  return secret
}

/** 写一条配置的密钥（**整份替换**：空串 ＝ 清空） */
export function writeAiSecret(deps: KeyStoreDeps, configId: string, secret: string): boolean {
  const path = join(deps.userDataDir, KEYCHAIN_FILE)
  try {
    const all = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>) : {}
    if (secret === '') delete all[aiKeyEntryFor(configId)]
    else all[aiKeyEntryFor(configId)] = safeStorage.encryptString(JSON.stringify({ apiKey: secret })).toString('base64')
    writeFileSync(path, JSON.stringify(all), { mode: 0o600 })
    return true
  } catch {
    return false
  }
}


/* ------------------------------------------------------------ 库级存储密钥 */

/**
 * **这个库的存储密钥在钥匙串里的条目**（S3 的 secret、WebDAV 的密码，一种一条）。
 *
 * 与 RK 同一本钥匙串文件、同一套 `safeStorage`，但**按库 id 分开**：存到哪是库的属性，
 * 密钥跟着库走，不会出现「A 库的密钥被 B 库借用」。
 */
export function targetEntryFor(libraryId: string, kind: TargetKind): string {
  return `qua.sync.${kind}.${libraryId}`
}

/** 读这个库某种存储的密钥；没有／解不开（换了用户、钥匙串被清）⇒ `null`，让用户重填 */
export function readSyncSecret(deps: KeyStoreDeps, libraryId: string, kind: TargetKind): string | null {
  const path = join(deps.userDataDir, KEYCHAIN_FILE)
  if (!existsSync(path)) return null
  try {
    const all = JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>
    const raw = all[targetEntryFor(libraryId, kind)]
    if (typeof raw !== 'string' || raw === '') return null
    const parsed = JSON.parse(safeStorage.decryptString(Buffer.from(raw, 'base64'))) as unknown
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const secret = (parsed as { secretAccessKey?: unknown }).secretAccessKey
    return typeof secret === 'string' && secret !== '' ? secret : null
  } catch {
    return null
  }
}

/** 写这个库某种存储的密钥（**整份替换**：空串 ＝ 清空） */
export function writeSyncSecret(deps: KeyStoreDeps, libraryId: string, kind: TargetKind, secret: string): boolean {
  const path = join(deps.userDataDir, KEYCHAIN_FILE)
  try {
    const all = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>) : {}
    const entry = targetEntryFor(libraryId, kind)
    if (secret === '') delete all[entry]
    else all[entry] = safeStorage.encryptString(JSON.stringify({ secretAccessKey: secret })).toString('base64')
    writeFileSync(path, JSON.stringify(all), { mode: 0o600 })
    return true
  } catch {
    return false
  }
}

/* ------------------------------------------------------------ 库目录那份 */

/** 删掉库目录里的钥匙状态（这个库不再同步）；本来就没有也算成 */
export function clearKeyState(libraryDir: string): void {
  rmSync(join(libraryDir, SYNC_KEY_FILE), { force: true })
}

/** 读库目录里的钥匙状态；没有 ⇒ `null`（这个库还没启用同步） */
export function readKeyState(libraryDir: string): LibraryKeyState | null {
  const path = join(libraryDir, SYNC_KEY_FILE)
  if (!existsSync(path)) return null
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<LibraryKeyState>
    if (raw.v !== 1 || typeof raw.kid !== 'string' || typeof raw.salt !== 'string' || typeof raw.wrapped !== 'string') {
      return null
    }
    return {
      v: 1,
      // 旧状态没有这一格 ⇒ 按首版（1）；轮换那天它会从这一刻起有真值
      epoch: typeof raw.epoch === 'number' && Number.isInteger(raw.epoch) && raw.epoch > 0 ? raw.epoch : 1,
      kid: raw.kid,
      salt: raw.salt,
      wrapped: raw.wrapped,
      createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
    }
  } catch {
    return null
  }
}

/** 写库目录里的钥匙状态（`sync-key.json`；不含 RK） */
export function writeKeyState(libraryDir: string, state: LibraryKeyState): void {
  writeFileSync(join(libraryDir, SYNC_KEY_FILE), JSON.stringify(state, null, 2))
}
