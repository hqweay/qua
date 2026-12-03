/**
 * **库钥匙的生成、存放、导出**（主进程；钥匙不进渲染层）。
 *
 * ## 一句话
 *
 * 一次「启用同步」＝ 生成一把 RK，然后用**三种方式各存一份**：
 *
 * ```
 * RK（32 字节随机）
 *  ├─ OS 钥匙串（safeStorage）     日常自动解锁，用户全程无感
 *  ├─ 恢复码（人可抄写的字符串）    换机器 / 钥匙串没了时用
 *  └─ 导出文件（base64）            给密码管理器；这是真正的「不会忘」
 * ```
 *
 * ## 为什么是「三份」而不是「一份」
 *
 * 用户忘记密钥是**真实会发生**的事，不能靠「请他记住」解决。三种存法覆盖三种失效：
 *
 * | 失效 | 哪一份救回来 |
 * |---|---|
 * | 忘了恢复码 | 钥匙串（还在原机器上就无感） |
 * | 换机器 / 重装 | 恢复码，或导出的 base64 |
 * | 钥匙串被清 / 系统重装 | 导出的 base64（存进密码管理器） |
 *
 * ⇒ 「导出」不是附属功能，它是**唯一真正可靠的退路**——因为它是唯一可以放进
 * 密码管理器的东西。恢复码要人抄写，而人会弄丢纸。
 *
 * ## 为什么不提供「不加密」档
 *
 * 明文同步的失败**不可逆**（一次泄漏之后补加密也收不回），而密钥丢失**可挽回**
 * （上面三份）。默认值应该落在可挽回的一侧。
 * 更实际的理由：明文模式要单独补「每包完整性哈希」，那是**第二套包格式**，
 * 一套协议两种模式会让测试矩阵翻倍，而两种模式里必然有一种没被认真检验。
 *
 * ## 恢复码的形态
 *
 * 32 字节随机 → Base32（无易混字符）→ 每 5 字符一组。
 * 为什么不是「用户自定口令」：口令熵低且会被复用，而恢复码**只需要抄一次**，
 * 没有「好记」的需求。想要口令的用户走另一条路（口令派生 KEK，见 `deriveKek`）。
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import {
  deriveKek,
  deriveSubkeys,
  initCrypto,
  keyIdOf,
  newRootKey,
  newSalt,
  unwrapRootKey,
  wrapRootKey,
} from './envelope.ts'

/** 恢复码的字符集：Base32 去掉易混的 `0/O/1/I`（抄写时最常错的那几个） */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** 每组的字符数 */
const GROUP = 5

/**
 * 恢复码的字符数：32 字节 = 256 位，每字符 5 位 ⇒ 需要 ⌈256/5⌉ = **52 字符**。
 *
 * 52 不是 5 的倍数 ⇒ 最后一组只有 2 个字符。抄写时「最后这组怎么这么短」
 * 是一个真实的困惑点，所以编码时**补到 55（11 组整）**，多出的 3 个字符是冗余位。
 *
 * 为什么不干脆取 50：那是**丢 10 位真数据**，恢复码就不再无损，往返会失败。
 * 冗余位是安全的（解码只取前 256 位），丢位不是。
 */
const CODE_CHARS = 52
/** 补足到整组的字符数（11 组 × 5） */
const PADDED_CHARS = 55
/**
 * 补位字符。
 *
 * 为什么必须是**固定值**并在解码时校验：补位不是数据，但它是「这份码抄全了没有」
 * 的证据。若补位可以是任意字符，那么「抄错最后一位」会被当成「补位不同」而静默接受
 * ——用户抄错一个字却拿到一把钥（或一条更糟的「解不开」），永远查不出原因。
 */
const PAD = ALPHABET[0]!

/**
 * **32 字节 → 恢复码**（`XXXXX-XXXXX-…`）。
 *
 * 为什么是 Base32 而不是 base64：base64 含 `+/=`，抄写与口述都容易错；
 * Base32 只有大写字母与数字，且去掉了易混字符。
 *
 * 为什么不用「助记词」：助记词需要一张词表（2000+ 词），而恢复码**只需要抄一次**、
 * 不需要好记。词表反而是额外的实现与本地化负担。
 */
export function encodeRecoveryCode(key: Uint8Array): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of key) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5 && out.length < CODE_CHARS) {
      out += ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  // 余下的位补足一个字符（不足 5 位时左移补齐）
  if (bits > 0 && out.length < CODE_CHARS) out += ALPHABET[(value << (5 - bits)) & 31]
  const body = out.slice(0, CODE_CHARS)
  // 补到整组（冗余位；解码只取前 256 位，多余的不参与）
  return groupOf(body.padEnd(PADDED_CHARS, PAD))
}

/** 每 `GROUP` 个字符插一个连字符（人抄写时按组核对） */
function groupOf(s: string): string {
  const groups: string[] = []
  for (let i = 0; i < s.length; i += GROUP) groups.push(s.slice(i, i + GROUP))
  return groups.join('-')
}

/**
 * **恢复码 → 32 字节**。
 *
 * 宽容度：忽略连字符、空白、大小写；**不容忍**字符集外的字符（那一定是抄错了）。
 * 长度不对 ⇒ `null`（调用方给「恢复码不对」，而不是一个半截密钥）。
 */
export function decodeRecoveryCode(code: string): Uint8Array | null {
  const clean = code
    .toUpperCase()
    .replace(/[\s-]/g, '')
  // 接受 52（未补）与 55（补足）两种长度：前者是旧/手写的，后者是本编码产出的
  if (clean.length !== CODE_CHARS && clean.length !== PADDED_CHARS) return null
  // 补位必须是固定字符（抄错最后几位 ⇒ 在这里被抓住，而不是解出一把错钥）
  if (clean.length === PADDED_CHARS && !/^A*$/.test(clean.slice(CODE_CHARS))) return null
  const body = clean.slice(0, CODE_CHARS)
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const ch of body) {
    const idx = ALPHABET.indexOf(ch)
    if (idx < 0) return null
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return out.length === 32 ? new Uint8Array(out) : null
}

/** 一份可导出的密钥材料（给密码管理器） */
export interface KeyExport {
  /** 格式版本（导出文件的形状；不是信封格式） */
  v: 1
  /** `keyId`（8 字节 hex）：认「这是哪个库的钥匙」 */
  kid: string
  /** 恢复码（人可读） */
  code: string
  /** base64（32 字节）：给密码管理器，比恢复码更紧凑 */
  key: string
  /** 生成时刻（墙钟毫秒；只给人看） */
  createdAt: number
}

/** 导出当前钥匙（用户点「导出」时调） */
export function exportKey(rootKey: Uint8Array, createdAt: number): KeyExport {
  return {
    v: 1,
    kid: hex(keyIdOf(deriveSubkeys(rootKey))),
    code: encodeRecoveryCode(rootKey),
    key: Buffer.from(rootKey).toString('base64'),
    createdAt,
  }
}

/** 导入一份导出材料；认不出 ⇒ `null`（不抛：用户可能贴错了别的东西） */
export function importKey(raw: string): Uint8Array | null {
  const text = raw.trim()
  // ① 先按 base64 试（32 字节）
  if (/^[A-Za-z0-9+/]{43}=?$/.test(text)) {
    const buf = Buffer.from(text, 'base64')
    if (buf.length === 32) return new Uint8Array(buf)
  }
  // ② 再按恢复码试
  const fromCode = decodeRecoveryCode(text)
  if (fromCode) return fromCode
  // ③ 最后按导出的 JSON 试
  try {
    const parsed = JSON.parse(text) as Partial<KeyExport>
    if (parsed && typeof parsed.key === 'string') {
      const buf = Buffer.from(parsed.key, 'base64')
      if (buf.length === 32) return new Uint8Array(buf)
    }
  } catch {
    // 不是 JSON，落到 null
  }
  return null
}

/** 两个密钥是否相同（`timingSafeEqual` 防时序侧信道；这里其实不敏感，但免费） */
export function sameKey(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && timingSafeEqual(a, b)
}

function hex(b: Uint8Array): string {
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
}

/* ------------------------------------------------------------ 库的钥匙状态 */

/**
 * **一个库的同步钥匙状态**（落 `library.json` 旁边的一份小文件，或库级 settings）。
 *
 * 只存**能公开**的部分：`kid`（认库）、salt（派生用）、包裹后的 RK。
 * **RK 本身不落盘**——它只在内存与 OS 钥匙串里。
 */
export interface LibraryKeyState {
  /** 格式版本 */
  v: 1
  /**
   * **加密代数**（轮换计数）。
   *
   * 它进每个对象的 AAD：换了钥就换 epoch，于是旧对象的密文**不会**被新钥
   * 悄悄解开（AAD 不匹配 ⇒ AEAD 失败 ⇒ 明确的「这不是这一代的东西」）。
   *
   * 首版恒为 1（轮换未实现，格式先留位）。为什么现在就写进状态而不是等以后：
   * 轮换那天要把「换 epoch」做成一次可中断的全量重传，而它的起点是
   * 「状态里记着当前是哪一代」——**没有这个字段，那件事根本无从开始**。
   */
  epoch: number
  /** `keyId`（hex）：错钥早拒的依据 */
  kid: string
  /** Argon2id 的盐（恢复码派生 KEK 用；盐不保密） */
  salt: string
  /** 恢复码包裹的 RK（base64）：`salt ‖ nonce ‖ ct` */
  wrapped: string
  /** 生成时刻 */
  createdAt: number
}

/**
 * **从一把现成的 RK 造钥匙状态**（新机器「用已有密钥加入」时用）。
 *
 * 恢复码就是 RK 的编码，所以拿到任意一种材料（恢复码／导出的 base64／导出 JSON）
 * 都等价于拿到了 RK；剩下的只是把「以后怎么解锁」这份状态补出来：
 * 随机盐 + 用恢复码派生 KEK 再包一遍。
 *
 * 为什么不直接照搬旧机器的 `sync-key.json`：那份文件不跟着桶走；
 * 而这一份是从 RK 本地重建的，盐可以不同（盐本来就不保密）。
 */
export async function keyStateFromRootKey(rootKey: Uint8Array, now: number): Promise<LibraryKeyState> {
  await initCrypto()
  const salt = newSalt()
  const recoveryCode = encodeRecoveryCode(rootKey)
  /**
   * 用**恢复码本身**派生 KEK 来包裹 RK。
   *
   * 为什么不直接用 RK 当恢复码：恢复码要人抄写，抄写会错、会被看到；
   * 而 RK 是实际加密用的钥。中间隔一层 KDF，让「抄错一个字符」变成「解不开」
   * 而不是「解出一把错钥去解密一堆对象」——后者会静默产生垃圾。
   */
  const kek = await deriveKek(recoveryCode, salt)
  const wrapped = wrapRootKey(kek, rootKey, salt)
  return {
    v: 1,
    epoch: 1,
    kid: hex(keyIdOf(deriveSubkeys(rootKey))),
    salt: Buffer.from(salt).toString('base64'),
    wrapped: Buffer.from(wrapped).toString('base64'),
    createdAt: now,
  }
}

/**
 * **新建一个库的钥匙**：生成 RK、包裹、返回「状态 ＋ 恢复码」。
 *
 * 恢复码**只在这一刻出现一次**（之后只能从钥匙串里导出）。
 * 这是刻意的：让「保存恢复码」成为一个不可跳过的时刻，而不是「以后随时能看」。
 */
export async function createLibraryKey(now: number): Promise<{
  rootKey: Uint8Array
  state: LibraryKeyState
  recoveryCode: string
}> {
  await initCrypto()
  const rootKey = newRootKey()
  const recoveryCode = encodeRecoveryCode(rootKey)
  const state = await keyStateFromRootKey(rootKey, now)
  return { rootKey, state, recoveryCode }
}

/**
 * **用恢复码或导出的密钥材料解回 RK**（换机器时）。
 *
 * 三道闸分开说，因为对用户是三件事：
 *   · 材料形状都不认 ⇒ `bad-code`（抄错了，不用算 KDF）
 *   · 恢复码解不开包裹 ⇒ `wrong-code`（码不对，或不是这个库的）
 *   · 认出来的 RK（含直接导入的 base64 / JSON）`kid` 不符 ⇒ `wrong-library`
 */
export type UnlockResult =
  | { ok: true; rootKey: Uint8Array }
  | { ok: false; reason: 'bad-code' | 'wrong-code' | 'wrong-library' }

export async function unlockWithCode(state: LibraryKeyState, code: string): Promise<UnlockResult> {
  await initCrypto()
  // 用户可能贴的是恢复码、导出的 base64 或整份 JSON；三种材料都等价于直接拿到 RK
  const imported = importKey(code)
  if (!imported) return { ok: false, reason: 'bad-code' }
  if (hex(keyIdOf(deriveSubkeys(imported))) === state.kid) return { ok: true, rootKey: imported }
  // 恢复码抄错一位也会 import 出一把合法但属于别库的 RK；交给包裹验证区分
  // 「抄错码」与「拿错库」。base64 / JSON 本身就是 RK，kid 不符只能是拿错了库。
  const key = decodeRecoveryCode(code)
  if (!key) return { ok: false, reason: 'wrong-library' }
  // 包裹时用规范码派生 KEK；宽容写法解出的字节相同，KEK 也必须相同
  const salt = new Uint8Array(Buffer.from(state.salt, 'base64'))
  const kek = await deriveKek(encodeRecoveryCode(key), salt)
  const wrapped = new Uint8Array(Buffer.from(state.wrapped, 'base64'))
  const rk = unwrapRootKey(kek, wrapped)
  if (!rk) return { ok: false, reason: 'wrong-code' }
  // 解出来了还要认库：同一把恢复码格式正确但属于别的库时，包裹会成功而 kid 不同
  if (hex(keyIdOf(deriveSubkeys(rk))) !== state.kid) return { ok: false, reason: 'wrong-library' }
  return { ok: true, rootKey: rk }
}

/** 用口令派生一把钥（不走恢复码；适合「我想自己定口令」的用户） */
export async function unlockWithPassphrase(state: LibraryKeyState, passphrase: string): Promise<UnlockResult> {
  await initCrypto()
  const salt = new Uint8Array(Buffer.from(state.salt, 'base64'))
  const kek = await deriveKek(passphrase, salt)
  const wrapped = new Uint8Array(Buffer.from(state.wrapped, 'base64'))
  const rk = unwrapRootKey(kek, wrapped)
  if (!rk) return { ok: false, reason: 'wrong-code' }
  const kid = hex(keyIdOf(deriveSubkeys(rk)))
  if (kid !== state.kid) return { ok: false, reason: 'wrong-library' }
  return { ok: true, rootKey: rk }
}

/** 随机口令（「用口令生成」但用户不想自己想时） */
export function randomPassphrase(words = 4): string {
  // 从恢复码字符集里取，长度 = 每词 5 字符
  return Array.from({ length: words }, () => encodeRecoveryCode(randomBytes(4)).replace(/-/g, '').slice(0, GROUP)).join('-')
}
