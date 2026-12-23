/**
 * **同步的加密信封**（主进程；钥匙不进渲染层）。
 *
 * ## 一句话
 *
 * 每个对象 ＝ `[头][密文]`。头是明文（只放「这是什么、哪个 epoch、哪把钥匙」），
 * 密文是 `XChaCha20-Poly1305`。名字由 `HMAC(K_id, 明文标识)` 算——于是
 * **服务器只见不透明字节与不可逆的名字**。
 *
 * ## 两种对象，两套 AAD（这是整套加密最关键的一条）
 *
 * | 对象 | 名字 | nonce | AAD |
 * |---|---|---|---|
 * | **内容寻址**（`chunks/*` 资产块、`segments/*` 快照分片） | `HMAC(K_id, sha256(明文))` | 由明文哈希**确定性派生** | `类型 ‖ 版本 ‖ epoch`（**不含位置**） |
 * | **唯一对象**（`logs/*`、`snapshots/*`） | 含 `(dev, seq)` | **随机** | `类型 ‖ 版本 ‖ epoch ‖ dev ‖ seq` |
 *
 * 为什么必须分两类：
 *
 * - 去重的本质是「相同明文 ⇒ 相同密文 ⇒ 服务器只存一份」。若 AAD 绑位置，
 *   同一段字节在不同位置得到不同密文，**去重归零**——那是 CDC 全部工作的意义所在。
 * - 反过来，唯一对象**必须**绑位置：否则服务器可以把一个包挪到另一个 `(dev, seq)` 下，
 *   造成回滚或重放。
 * - **确定性 nonce 的安全性**：nonce 由明文哈希派生 ⇒ `(key, nonce)` 唯一确定明文 ⇒
 *   不存在「同 key 同 nonce 加密不同明文」。这是收敛加密（convergent encryption）的
 *   标准构造，代价是「服务器能看出两段明文是否相同」——这个泄漏用 HMAC 名字已经承认了。
 *
 * ## 完整性是免费的
 *
 * 解出明文后算 `sha256` → 再算 `HMAC(K_id, ·)` → 与对象名比对。服务器换包、改包、
 * 串库全部被发现。**这是内容寻址用 HMAC 而不是裸 hash 的第二个理由**
 * （第一个是防已知明文字典攻击）。
 *
 * ## 错钥在解密前就被拒绝
 *
 * 头里的 `kid`（`HKDF(RK,"kid")` 的前 8 字节）是明文。不匹配 ⇒ 直接说「这不是你的库」，
 * 而不是让用户看到一条 AEAD 失败。
 */
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'
import sodium from 'libsodium-wrappers-sumo'

/**
 * **WASM 初始化闸**。
 *
 * libsodium 的 WASM 在 `ready` 之前**所有函数都不存在**（不是返回错误，是 `undefined`）。
 * 同步层是异步启动的（`await initCrypto()` 一次），此后所有调用同步——这比让每个
 * 导出函数都变成 async 更短，也让「忘了等初始化」变成一个**启动期**错误而不是
 * 一个随机的运行时 TypeError。
 *
 * 测试里也是同一句：`await initCrypto()` 放在第一个 `test` 之前。
 */
let initialized = false
export async function initCrypto(): Promise<void> {
  if (initialized) return
  await sodium.ready
  initialized = true
}

/** 内部用：调用方必须先 `initCrypto()`；这里只是把「忘了」变成一句能读的错 */
function lib(): typeof sodium {
  if (!initialized) throw new Error('sync: crypto not initialized — call initCrypto() first')
  return sodium
}

/** 对象格式版本（改信封布局时加一；与库的 schema 版本是两件事） */
/**
 * 信封版本。
 *
 * `2` 加了「明文是否 gzip」一字节。快照分片与资产块里有大量重复的块 id 与版本结构，
 * 明文 gzip 后常常只剩 4%，而对象存储不会替你压。这一字节让读取端知道要不要解压。
 * 旧对象不读（开发阶段不做兼容）。
 */
export const ENVELOPE_VERSION = 2

/** 对象类型（进 AAD，防跨类型替换） */
export type ObjectKind = 'pack' | 'snapshot' | 'blob'

const KIND_CODE: Readonly<Record<ObjectKind, number>> = { pack: 1, snapshot: 2, blob: 3 }

/** 头的字节布局 */
const HEADER_LEN = 1 + 1 + 1 + 8 + 24 + 1 // 版本 1B ／类型 1B ／epoch 1B ／kid 8B ／nonce 24B ／编码 1B

/** 明文编码：0 原样，1 gzip（`header[35]`） */
const ENCODING_RAW = 0
const ENCODING_GZIP = 1

/** 大块先拿开头这一段试压 */
const SAMPLE_BYTES = 64 * 1024

/**
 * **压了更小才用**。
 *
 * 图片／视频这类已压缩的内容 gzip 后反而多几字节；对它们保持原样。
 * 判据是「压缩后的长度」，不是 MIME 或类型——同一类内容也可能一半压得动。
 *
 * 大块先压开头 64KB 试一下：几乎不变小就不压整块。一整块（最大 4MB）白压一遍要一百多毫秒，
 * 而这里是主进程，窗口会跟着卡。判断只看内容，所以同一份明文仍然得到同一份字节。
 *
 * 为什么不换 zstd：实测同样速度下只再小 1%–7%，却会让旧版本的应用读不懂新对象。
 */
function maybeGzip(plain: Uint8Array): { bytes: Uint8Array; encoding: number } {
  if (plain.length < 256) return { bytes: plain, encoding: ENCODING_RAW } // 小对象压了不划算
  if (plain.length > SAMPLE_BYTES * 4 && gzipSync(plain.subarray(0, SAMPLE_BYTES), { level: 1 }).length > SAMPLE_BYTES * 0.97) {
    return { bytes: plain, encoding: ENCODING_RAW }
  }
  const gz = gzipSync(plain, { level: 6 })
  return gz.length < plain.length ? { bytes: new Uint8Array(gz), encoding: ENCODING_GZIP } : { bytes: plain, encoding: ENCODING_RAW }
}

/**
 * **一把库根钥匙派生出的四个子钥**。
 *
 * 为什么派生而不是直接用 RK：不同用途用不同的钥，泄漏一个不会连坐另一个；
 * 而且「对象名」与「内容加密」用不同的钥，才能让「名字不可逆」与「内容可解」分开成立。
 */
export interface Subkeys {
  /** 命名（HMAC 对象名） */
  id: Uint8Array
  /** 加密（AEAD） */
  enc: Uint8Array
  /** 确定性 nonce 派生 */
  nonce: Uint8Array
  /** 包裹（恢复码／设备钥） */
  wrap: Uint8Array
}

/** `HKDF(RK, info)` 的长度 */
const SUBKEY_LEN = 32

/**
 * **从 RK 派生子钥**。
 *
 * `info` 是 `"qua-sync/<purpose>"`：同一个 RK 在不同用途下得到互不相干的钥。
 * 用 `node:crypto` 的 `hkdfSync`（主进程有 Node 完整 API；这是选「加密住主进程」
 * 的一个附带好处——渲染层只有 WebCrypto）。
 */
export function deriveSubkeys(rootKey: Uint8Array): Subkeys {
  const sub = (purpose: string): Uint8Array =>
    new Uint8Array(hkdfSync('sha256', rootKey, new Uint8Array(0), `qua-sync/${purpose}`, SUBKEY_LEN))
  return { id: sub('id'), enc: sub('enc'), nonce: sub('nonce'), wrap: sub('wrap') }
}

/**
 * **钥匙指纹**：`kid`（前 8 字节）。
 *
 * 明文放在头里，让错钥在**解密前**就被拒绝。8 字节足够区分「我的库／不是我的库」，
 * 又不至于泄漏可用信息（它只是 HKDF 输出的一段，反推不出 RK）。
 */
export function keyIdOf(keys: Subkeys): Uint8Array {
  return new Uint8Array(hkdfSync('sha256', keys.id, new Uint8Array(0), 'qua-sync/kid', 8))
}

/** 明文内容的 `sha256`（内容寻址的输入） */
export function contentHash(plain: Uint8Array): Uint8Array {
  return new Uint8Array(createHash('sha256').update(plain).digest())
}

/**
 * **内容寻址的名字**：`HMAC(K_id, sha256(明文))`。
 *
 * 两个性质同时成立：
 *   · 同明文 ⇒ 同名（去重）；
 *   · 服务器没有 `K_id` ⇒ 算不出名字，也反推不出明文（防字典攻击）。
 */
export function contentName(keys: Subkeys, plain: Uint8Array): string {
  const h = createHmac('sha256', keys.id).update(contentHash(plain)).digest('hex')
  return h
}

/**
 * **确定性 nonce**：由明文哈希派生。
 *
 * 安全性论证：nonce 由明文决定 ⇒ 同一 `(key, nonce)` 只会遇到同一份明文 ⇒
 * 不会发生「同 key 同 nonce 加密不同明文」。这与「同明文同名」是同一个事实的两面。
 */
function nonceFor(keys: Subkeys, plainHash: Uint8Array): Uint8Array {
  return new Uint8Array(createHmac('sha256', keys.nonce).update(plainHash).digest().subarray(0, 24))
}

/** AAD 的字节串：`类型 ‖ 版本 ‖ epoch`（内容对象）或再加 `dev ‖ seq`（唯一对象） */
function aadFor(kind: ObjectKind, epoch: number, position?: { dev: string; seq: number }): Uint8Array {
  const base = `${KIND_CODE[kind]}|${ENVELOPE_VERSION}|${epoch}`
  const s = position ? `${base}|${position.dev}|${position.seq}` : base
  return new TextEncoder().encode(s)
}

/** 一个对象的落盘形状 */
export interface SealedObject {
  /** 对象的存储名（内容对象是 HMAC 名；唯一对象是含 `(dev, seq)` 的名字） */
  name: string
  /** 落盘的字节：头 ＋ 密文 */
  bytes: Uint8Array
}

/**
 * **加密一个内容对象**（`chunks/*` 资产块、`segments/*` 快照分片）。
 *
 * 名字由明文算，nonce 由明文算 ⇒ 同一份明文永远产出同一份字节。
 * 这就是「两次上传同一张图，服务器只存一份」的实现。
 */
export function sealContent(
  keys: Subkeys,
  kind: ObjectKind,
  epoch: number,
  plain: Uint8Array,
): SealedObject {
  /**
   * **名字与 nonce 都由「编码后的字节」算**，不是原始明文。
   *
   * 因为读取端要能在**解压之前**校验名字（它是「这份字节是不是我以为的那份」的唯一凭据）。
   * 编码是确定性的（同一明文、同一压缩级别 ⇒ 同一字节），所以「同明文同名」仍然成立。
   */
  const { bytes, encoding } = maybeGzip(plain)
  const hash = contentHash(bytes)
  const nonce = nonceFor(keys, hash)
  return seal(keys, kind, epoch, nonce, bytes, aadFor(kind, epoch), contentName(keys, bytes), encoding)
}

/**
 * **加密一个唯一对象**（`logs/*`、`snapshots/*`）：nonce 随机、AAD 绑位置。
 *
 * 位置进 AAD 是防「服务器把包挪到别处」的唯一手段。代价是同一份明文在不同位置
 * 得到不同密文——对唯一对象这正是想要的（它们本来就不该去重）。
 */
export function sealUnique(
  keys: Subkeys,
  kind: ObjectKind,
  epoch: number,
  dev: string,
  seq: number,
  plain: Uint8Array,
): SealedObject {
  const nonce = lib().randombytes_buf(24)
  const name = uniqueName(dev, seq)
  const { bytes, encoding } = maybeGzip(plain)
  return seal(keys, kind, epoch, nonce, bytes, aadFor(kind, epoch, { dev, seq }), name, encoding)
}

/** 唯一对象的名字：含设备与序号（「最新」靠 listing 算，不需要可变根） */
export function uniqueName(dev: string, seq: number): string {
  return `${dev}/${String(seq).padStart(12, '0')}`
}

/** 两种对象共用的封包（头 ＋ 密文） */
function seal(
  keys: Subkeys,
  kind: ObjectKind,
  epoch: number,
  nonce: Uint8Array,
  plain: Uint8Array,
  aad: Uint8Array,
  name: string,
  encoding: number = ENCODING_RAW,
): SealedObject {
  const ct = lib().crypto_aead_xchacha20poly1305_ietf_encrypt(plain, aad, null, nonce, keys.enc)
  const kid = keyIdOf(keys)
  const header = new Uint8Array(HEADER_LEN)
  header[0] = ENVELOPE_VERSION
  header[1] = KIND_CODE[kind]!
  header[2] = epoch & 0xff
  header.set(kid, 3)
  header.set(nonce, 11)
  header[HEADER_LEN - 1] = encoding
  const bytes = new Uint8Array(header.length + ct.length)
  bytes.set(header, 0)
  bytes.set(ct, header.length)
  return { name, bytes }
}

/** 解密失败的原因（分开说，才能给对用户的话） */
export type OpenFailure =
  /** 头都读不出来：不是我们的对象 */
  | { reason: 'malformed' }
  /** `kid` 不匹配：不是这个库的钥匙 */
  | { reason: 'wrong-key' }
  /** 版本／类型不认识：更新版写的 */
  | { reason: 'unsupported'; version: number }
  /** AEAD 失败：被改过，或 AAD 不匹配（被挪到别处） */
  | { reason: 'tampered' }
  /** 内容寻址的名字校验失败：字节与名字不符 */
  | { reason: 'name-mismatch' }

export type OpenResult = { ok: true; plain: Uint8Array } | { ok: false; failure: OpenFailure }

/**
 * **解密一个对象**。
 *
 * 校验顺序是刻意的：**先 `kid`、再 AEAD、最后名字**。
 *   · `kid` 先：错钥不必做一次昂贵的 AEAD 就能说「这不是你的库」；
 *   · 名字最后：AEAD 过了才说明字节没被改，此时再算 HMAC 才有意义（否则算的是一个
 *     不可信明文的哈希）。
 */
export function open(
  keys: Subkeys,
  kind: ObjectKind,
  epoch: number,
  bytes: Uint8Array,
  position?: { dev: string; seq: number },
  expectName?: string,
): OpenResult {
  if (bytes.length <= HEADER_LEN) return { ok: false, failure: { reason: 'malformed' } }
  const version = bytes[0]!
  if (version !== ENVELOPE_VERSION) return { ok: false, failure: { reason: 'unsupported', version } }
  const kindCode = bytes[1]!
  if (kindCode !== KIND_CODE[kind]) return { ok: false, failure: { reason: 'malformed' } }
  if (bytes[2] !== (epoch & 0xff)) return { ok: false, failure: { reason: 'wrong-key' } }

  const kid = keyIdOf(keys)
  for (let i = 0; i < 8; i++) {
    if (bytes[3 + i] !== kid[i]) return { ok: false, failure: { reason: 'wrong-key' } }
  }

  const nonce = bytes.subarray(11, 11 + 24)
  const encoding = bytes[HEADER_LEN - 1]!
  const ct = bytes.subarray(HEADER_LEN)
  let encoded: Uint8Array
  try {
    encoded = lib().crypto_aead_xchacha20poly1305_ietf_decrypt(null, ct, aadFor(kind, epoch, position), nonce, keys.enc)
  } catch {
    return { ok: false, failure: { reason: 'tampered' } }
  }

  /**
   * **名字先按「编码后的字节」校验**，与 `sealContent` 算名字的口径一致——
   * 解压之前就能挡掉串库/替换，不必先信解压结果。
   */
  if (expectName !== undefined && contentName(keys, encoded) !== expectName) {
    return { ok: false, failure: { reason: 'name-mismatch' } }
  }

  if (encoding === ENCODING_RAW) return { ok: true, plain: encoded }
  if (encoding !== ENCODING_GZIP) return { ok: false, failure: { reason: 'malformed' } }
  try {
    return { ok: true, plain: new Uint8Array(gunzipSync(encoded)) }
  } catch {
    return { ok: false, failure: { reason: 'malformed' } }
  }
}

/**
 * **恢复码 → KEK**（Argon2id）。
 *
 * 恢复码本身是 32 字节随机、**不派生自口令**：口令是用户会复用的东西，恢复码必须是
 * 一次性高熵秘密——从口令派生等于把「猜口令」变成「猜恢复码」。
 * 这里把它当**口令**喂给 Argon2id，是因为抄写纸上的字符熵有限，靠 KDF 的迭代成本补。
 * 参数写进对象头，以便以后升级时不至于读不出旧对象。
 */
export interface KdfParams {
  opsLimit: number
  memLimit: number
}

/**
 * 默认参数（实测：moderate 档，约 550–700ms）。
 *
 * 为什么是**函数**而不是常量：这两个值住在 WASM 里，`ready` 之前读不到。
 * 写成常量会在模块加载时静默拿到 `undefined`，然后 Argon2id 用一个非法参数跑
 * ——那是一条很难查的错，而改成函数就把它变成「必须先 init」的显式顺序。
 */
export function defaultKdf(): KdfParams {
  const s = lib()
  return { opsLimit: s.crypto_pwhash_OPSLIMIT_MODERATE, memLimit: s.crypto_pwhash_MEMLIMIT_MODERATE }
}

/** 从恢复码派生 KEK（salt 随库生成、随库存储） */
export async function deriveKek(code: string, salt: Uint8Array, params?: KdfParams): Promise<Uint8Array> {
  await initCrypto()
  const s = lib()
  const p = params ?? defaultKdf()
  return new Uint8Array(s.crypto_pwhash(SUBKEY_LEN, code, salt, p.opsLimit, p.memLimit, s.crypto_pwhash_ALG_ARGON2ID13))
}

/** 新库的 salt */
export function newSalt(): Uint8Array {
  return lib().randombytes_buf(lib().crypto_pwhash_SALTBYTES)
}

/** 新库的根钥匙 */
export function newRootKey(): Uint8Array {
  return lib().randombytes_buf(SUBKEY_LEN)
}

/**
 * **用 KEK 包裹 RK**（恢复码路径）。
 *
 * 输出是「盐 ＋ nonce ＋ 密文」，可自足地解回（用户只需要记住恢复码）。
 */
export function wrapRootKey(kek: Uint8Array, rk: Uint8Array, salt: Uint8Array): Uint8Array {
  const nonce = lib().randombytes_buf(24)
  const ct = lib().crypto_aead_xchacha20poly1305_ietf_encrypt(rk, new TextEncoder().encode('qua-sync/rk'), null, nonce, kek)
  const out = new Uint8Array(salt.length + 24 + ct.length)
  out.set(salt, 0)
  out.set(nonce, salt.length)
  out.set(ct, salt.length + 24)
  return out
}

/** 解回 RK；`null` ＝ 恢复码不对（不是库坏了） */
export function unwrapRootKey(kek: Uint8Array, wrapped: Uint8Array): Uint8Array | null {
  const saltLen = lib().crypto_pwhash_SALTBYTES
  if (wrapped.length <= saltLen + 24) return null
  const nonce = wrapped.subarray(saltLen, saltLen + 24)
  const ct = wrapped.subarray(saltLen + 24)
  try {
    return new Uint8Array(
      lib().crypto_aead_xchacha20poly1305_ietf_decrypt(null, ct, new TextEncoder().encode('qua-sync/rk'), nonce, kek),
    )
  } catch {
    return null
  }
}

/** 包裹时用的盐（解开时要从包裹字节里读回来） */
export function saltOf(wrapped: Uint8Array): Uint8Array {
  return wrapped.subarray(0, lib().crypto_pwhash_SALTBYTES)
}
