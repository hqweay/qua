/**
 * **加密信封的四条验收断言**（跑真 libsodium）。
 *
 * 这一组是步 3 的判据。每一条都对应一个**会被误以为「加密了所以安全」**的错误：
 *   ① 无钥不可读 —— 最基本的那条，但它是唯一「不需要任何前置知识就能判」的；
 *   ② 错钥在 `kid` 处早拒 —— 否则用户看到的是「解密失败」，而真正的原因是「这不是你的库」；
 *   ③ **同一明文两次上传同名同密文** —— 去重成立，否则 CDC 的工作全白做；
 *   ④ 换位置的对象被拒 —— 否则服务器能把包挪到别处造成回滚。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  contentName,
  deriveKek,
  initCrypto,
  deriveSubkeys,
  keyIdOf,
  newRootKey,
  newSalt,
  open,
  saltOf,
  sealContent,
  sealUnique,
  uniqueName,
  unwrapRootKey,
  wrapRootKey,
} from '../electron/sync/envelope.ts'

// libsodium 的 WASM 在 ready 之前所有函数都不存在 —— 一次初始化，之后全同步
await initCrypto()

const enc = new TextEncoder()
const dec = new TextDecoder()

test('① 无钥不可读：别的库的钥匙解不开', () => {
  const keysA = deriveSubkeys(newRootKey())
  const keysB = deriveSubkeys(newRootKey())
  const plain = enc.encode('这是正文')
  const sealed = sealContent(keysA, 'blob', 1, plain)

  const r = open(keysB, 'blob', 1, sealed.bytes, undefined, sealed.name)
  assert.equal(r.ok, false)
  assert.equal((r as { failure: { reason: string } }).failure.reason, 'wrong-key', '错钥必须在 kid 处被拒，而不是 AEAD 失败')
})

test('② 错钥早拒：不需要做 AEAD 就知道「这不是你的库」', () => {
  const keysA = deriveSubkeys(newRootKey())
  const keysB = deriveSubkeys(newRootKey())
  const sealed = sealContent(keysA, 'blob', 1, enc.encode('x'))
  // kid 明文可读：不匹配 ⇒ 直接判 wrong-key
  assert.notDeepEqual(keyIdOf(keysA), keyIdOf(keysB))
  const r = open(keysB, 'blob', 1, sealed.bytes)
  assert.equal(r.ok, false)
  assert.equal((r as { failure: { reason: string } }).failure.reason, 'wrong-key')
})

test('③ 同一明文两次上传 ⇒ 同名同密文（去重成立）', () => {
  const keys = deriveSubkeys(newRootKey())
  const plain = enc.encode('同样的内容')
  const a = sealContent(keys, 'blob', 1, plain)
  const b = sealContent(keys, 'blob', 1, plain)
  assert.equal(a.name, b.name, '同明文必须同名')
  assert.deepEqual(a.bytes, b.bytes, '同明文必须同密文 —— 否则服务器会存两份')
})

test('③ 反向：不同明文 ⇒ 不同名（否则去重会误合并）', () => {
  const keys = deriveSubkeys(newRootKey())
  const a = sealContent(keys, 'blob', 1, enc.encode('甲'))
  const b = sealContent(keys, 'blob', 1, enc.encode('乙'))
  assert.notEqual(a.name, b.name)
})

test('内容对象往返：解密得到原文，名字校验通过', () => {
  const keys = deriveSubkeys(newRootKey())
  const plain = enc.encode('往返测试')
  const sealed = sealContent(keys, 'blob', 1, plain)
  const r = open(keys, 'blob', 1, sealed.bytes, undefined, sealed.name)
  assert.equal(r.ok, true)
  assert.equal(dec.decode((r as { plain: Uint8Array }).plain), '往返测试')
})

test('④ 换位置的对象被拒：唯一对象的 AAD 绑了 (dev, seq)', () => {
  const keys = deriveSubkeys(newRootKey())
  const sealed = sealUnique(keys, 'pack', 1, 'dev-a', 7, enc.encode('包内容'))
  // 正常解
  assert.equal(open(keys, 'pack', 1, sealed.bytes, { dev: 'dev-a', seq: 7 }).ok, true)
  // 挪到别的位置 ⇒ AEAD 失败
  const moved = open(keys, 'pack', 1, sealed.bytes, { dev: 'dev-a', seq: 8 })
  assert.equal(moved.ok, false)
  assert.equal((moved as { failure: { reason: string } }).failure.reason, 'tampered', '挪位置必须被发现')
})

test('④ 内容对象的名字校验：换一份明文配旧名字 ⇒ 被发现', () => {
  const keys = deriveSubkeys(newRootKey())
  const sealed = sealContent(keys, 'blob', 1, enc.encode('原文'))
  // 用另一份明文的密文冒充这个名字
  const other = sealContent(keys, 'blob', 1, enc.encode('别的'))
  const r = open(keys, 'blob', 1, other.bytes, undefined, sealed.name)
  assert.equal(r.ok, false)
  assert.equal((r as { failure: { reason: string } }).failure.reason, 'name-mismatch')
})

test('篡改字节 ⇒ AEAD 失败', () => {
  const keys = deriveSubkeys(newRootKey())
  const sealed = sealContent(keys, 'blob', 1, enc.encode('会被改的内容'))
  const tampered = new Uint8Array(sealed.bytes)
  tampered[tampered.length - 1] ^= 0xff
  const r = open(keys, 'blob', 1, tampered, undefined, sealed.name)
  assert.equal(r.ok, false)
  assert.equal((r as { failure: { reason: string } }).failure.reason, 'tampered')
})

test('epoch 不匹配 ⇒ 早拒（轮换后旧钥读不出新对象）', () => {
  const keys = deriveSubkeys(newRootKey())
  const sealed = sealContent(keys, 'blob', 2, enc.encode('epoch 2 的内容'))
  const r = open(keys, 'blob', 1, sealed.bytes)
  assert.equal(r.ok, false)
  assert.equal((r as { failure: { reason: string } }).failure.reason, 'wrong-key')
})

test('名字不含明文：不同库对同一段明文得到不同名字', () => {
  const a = contentName(deriveSubkeys(newRootKey()), enc.encode('同样的字'))
  const b = contentName(deriveSubkeys(newRootKey()), enc.encode('同样的字'))
  assert.notEqual(a, b, '跨库不许泄漏「这两段内容相同」')
})

test('恢复码：包裹 / 解回 RK 往返', async () => {
  const rk = newRootKey()
  const salt = newSalt()
  const kek = await deriveKek('correct horse battery staple', salt)
  const wrapped = wrapRootKey(kek, rk, salt)
  const back = unwrapRootKey(kek, wrapped)
  assert.ok(back)
  assert.deepEqual(back, rk)
  // 盐可以从包裹字节里读回来（用户只需要记住恢复码）
  assert.deepEqual(saltOf(wrapped), salt)
})

test('恢复码：错的码解不出 RK（返回 null，不是抛错）', async () => {
  const rk = newRootKey()
  const salt = newSalt()
  const kek = await deriveKek('正确恢复码', salt)
  const wrapped = wrapRootKey(kek, rk, salt)
  const wrongKek = await deriveKek('错误恢复码', salt)
  assert.equal(unwrapRootKey(wrongKek, wrapped), null, '错的码必须安静地返回 null')
})

test('唯一对象的名字：零填充，字典序 ＝ 序号序', () => {
  assert.equal(uniqueName('dev-a', 7), 'dev-a/000000000007')
  const names = [uniqueName('d', 2), uniqueName('d', 10), uniqueName('d', 1)]
  assert.deepEqual([...names].sort(), [uniqueName('d', 1), uniqueName('d', 2), uniqueName('d', 10)], '字典序必须等于序号序')
})
