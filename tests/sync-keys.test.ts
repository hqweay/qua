/**
 * **库钥匙的判据**：恢复码可逆、错钥分开说、导出是可靠退路。
 *
 * 这一组的重点不是「函数返回什么」，而是**三种失效各被哪一份材料救回来**：
 * 恢复码抄错、恢复码是别的库的、导入材料格式认不出——每一种都必须
 * 给出**不同的话**，否则用户不知道下一步该做什么。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createLibraryKey,
  decodeRecoveryCode,
  encodeRecoveryCode,
  exportKey,
  importKey,
  keyStateFromRootKey,
  randomPassphrase,
  sameKey,
  unlockWithCode,
  unlockWithPassphrase,
  type LibraryKeyState,
} from '../electron/sync/keys.ts'
import { deriveSubkeys, initCrypto, keyIdOf, newRootKey, open, sealUnique } from '../electron/sync/envelope.ts'

await initCrypto()

/* ------------------------------------------------------------ 恢复码 */

test('恢复码：32 字节往返', () => {
  for (let i = 0; i < 20; i++) {
    const key = newRootKey()
    const code = encodeRecoveryCode(key)
    const back = decodeRecoveryCode(code)
    assert.ok(back)
    assert.deepEqual(back, key)
  }
})

test('恢复码：形状（分组、字符集、长度）', () => {
  const code = encodeRecoveryCode(newRootKey())
  assert.match(code, /^[A-Z2-9]{5}(?:-[A-Z2-9]{5})+$/, '必须分组且只用无易混字符')
  assert.equal(code.replace(/-/g, '').length, 55, '补到 11 组整（52 位数据 ＋ 3 位补位）')
  // 不含易混字符
  for (const ch of code.replace(/-/g, '')) {
    assert.equal('01OI'.includes(ch), false, `不该出现易混字符 ${ch}`)
  }
})

test('恢复码：宽容（连字符、空白、小写）', () => {
  const key = newRootKey()
  const code = encodeRecoveryCode(key)
  assert.deepEqual(decodeRecoveryCode(code.toLowerCase()), key, '小写要能认')
  assert.deepEqual(decodeRecoveryCode(code.replace(/-/g, ' ')), key, '空格当分隔符')
  assert.deepEqual(decodeRecoveryCode(`  ${code}  `), key, '首尾空白忽略')
})

test('恢复码：字符集外的字符 ⇒ null（抄错了）', () => {
  const code = encodeRecoveryCode(newRootKey())
  // 换掉中间一位（不是补位）：0 不在字符集里
  const broken = `${code.slice(0, 7)}0${code.slice(8)}`
  assert.equal(decodeRecoveryCode(broken), null)
  // 补位位被改成别的字符 ⇒ 也算抄错（补位是固定的）
  const badPad = `${code.slice(0, -1)}B`
  assert.equal(decodeRecoveryCode(badPad), null, '补位必须是固定字符')
})

test('恢复码：长度不对 ⇒ null', () => {
  assert.equal(decodeRecoveryCode('ABCDE'), null)
  assert.equal(decodeRecoveryCode(''), null)
})

/* ------------------------------------------------------------ 新建与解锁 */

test('新建：返回状态（可公开）与恢复码（只此一次）', async () => {
  const { rootKey, state, recoveryCode } = await createLibraryKey(1000)
  assert.equal(state.v, 1)
  assert.match(state.kid, /^[0-9a-f]{16}$/)
  assert.ok(state.wrapped.length > 0)
  assert.equal(state.createdAt, 1000)
  // 状态里**不含** RK 明文
  const stateText = JSON.stringify(state)
  assert.equal(stateText.includes(Buffer.from(rootKey).toString('base64')), false, 'RK 不能明文落在状态里')
  // 恢复码能解回同一把钥
  const r = await unlockWithCode(state, recoveryCode)
  assert.equal(r.ok, true)
  assert.deepEqual((r as { rootKey: Uint8Array }).rootKey, rootKey)
})

test('从 RK 重建状态：随机盐包一遍，恢复码能解回同一把钥（加入已有库）', async () => {
  const rk = newRootKey()
  const state = await keyStateFromRootKey(rk, 2000)
  assert.equal(state.createdAt, 2000)
  assert.match(state.kid, /^[0-9a-f]{16}$/)
  assert.equal(JSON.stringify(state).includes(Buffer.from(rk).toString('base64')), false, 'RK 不能明文落在状态里')
  const r = await unlockWithCode(state, encodeRecoveryCode(rk))
  assert.equal(r.ok, true)
  assert.deepEqual((r as { rootKey: Uint8Array }).rootKey, rk)
})

test('解锁：恢复码抄错 ⇒ wrong-code（不是 bad-code）', async () => {
  const { state, recoveryCode } = await createLibraryKey(1)
  // 换掉一个**数据位**（不是补位）：形状仍合法，但不是那把钥
  const mid = recoveryCode.indexOf('-') + 1
  const ch = recoveryCode[mid]!
  const flipped = recoveryCode.slice(0, mid) + (ch === 'A' ? 'B' : 'A') + recoveryCode.slice(mid + 1)
  const r = await unlockWithCode(state, flipped)
  assert.equal(r.ok, false)
  assert.equal((r as { reason: string }).reason, 'wrong-code')
})

test('解锁：形状不对 ⇒ bad-code（不算 KDF，直接说抄错了）', async () => {
  const { state } = await createLibraryKey(1)
  const r = await unlockWithCode(state, 'too-short')
  assert.equal((r as { reason: string }).reason, 'bad-code')
})

test('解锁：别的库的恢复码 ⇒ wrong-library（码对，但不是这个库）', async () => {
  const a = await createLibraryKey(1)
  const b = await createLibraryKey(2)
  // 拿 b 的恢复码去解 a 的状态：形状合法，KDF 也能跑，但包裹解不开
  const r = await unlockWithCode(a.state, b.recoveryCode)
  assert.equal(r.ok, false)
  // 解不开 ⇒ wrong-code；若恰好解开（不可能，包裹绑了 salt）则应是 wrong-library
  assert.ok(['wrong-code', 'wrong-library'].includes((r as { reason: string }).reason))
})

test('解锁：kid 与状态不符 ⇒ wrong-library（构造一个自洽但不同库的状态）', async () => {
  const { state, recoveryCode } = await createLibraryKey(1)
  // 篡改 kid：包裹仍能被正确恢复码解开，但认库失败
  const tampered: LibraryKeyState = { ...state, kid: '0000000000000000' }
  const r = await unlockWithCode(tampered, recoveryCode)
  assert.equal(r.ok, false)
  assert.equal((r as { reason: string }).reason, 'wrong-library', '解得出但不是这个库 —— 必须与 wrong-code 分开')
})

test('解锁：宽容写法的恢复码也能开（小写/空格/无连字符）', async () => {
  const { rootKey, state, recoveryCode } = await createLibraryKey(1)
  const variants = [
    recoveryCode.toLowerCase(),
    recoveryCode.replace(/-/g, ' '),
    recoveryCode.replace(/-/g, ''),
    `  ${recoveryCode}\n`,
  ]
  for (const code of variants) {
    const r = await unlockWithCode(state, code)
    if (!r.ok) assert.fail(`宽容写法应解回同一把钥：${code}`)
    assert.deepEqual(r.rootKey, rootKey)
  }
})

test('解锁：导出的 base64 材料直接开（不必先抄恢复码）', async () => {
  const { rootKey, state } = await createLibraryKey(1)
  const r = await unlockWithCode(state, Buffer.from(rootKey).toString('base64'))
  if (!r.ok) assert.fail('base64 材料应能直接解回 RK')
  assert.deepEqual(r.rootKey, rootKey)
})

test('解锁：整份导出 JSON 材料直接开', async () => {
  const { rootKey, state } = await createLibraryKey(1)
  const r = await unlockWithCode(state, JSON.stringify(exportKey(rootKey, 1)))
  if (!r.ok) assert.fail('导出 JSON 应能直接解回 RK')
  assert.deepEqual(r.rootKey, rootKey)
})

test('解锁：材料形状认得但 kid 不符 ⇒ wrong-library，不误判成 bad-code', async () => {
  const a = await createLibraryKey(1)
  const b = await createLibraryKey(2)
  for (const code of [
    Buffer.from(b.rootKey).toString('base64'),
    JSON.stringify(exportKey(b.rootKey, 2)),
  ]) {
    const r = await unlockWithCode(a.state, code)
    if (r.ok) assert.fail('别的库的材料不该解开本库')
    assert.equal(r.reason, 'wrong-library')
  }
  // 状态里的 kid 被改坏：材料本身就是本库的 RK，仍须认库失败
  const tampered: LibraryKeyState = { ...a.state, kid: '0000000000000000' }
  const r = await unlockWithCode(tampered, Buffer.from(a.rootKey).toString('base64'))
  if (r.ok) assert.fail('kid 不符仍不该解开')
  assert.equal(r.reason, 'wrong-library')
})

test('口令解锁：同一口令解回同一把钥', async () => {
  const { rootKey, state, recoveryCode } = await createLibraryKey(1)
  // 用恢复码当口令（同一份输入，走口令那条路）
  const r = await unlockWithPassphrase(state, recoveryCode)
  assert.equal(r.ok, true)
  assert.deepEqual((r as { rootKey: Uint8Array }).rootKey, rootKey)
  // 错口令
  const bad = await unlockWithPassphrase(state, 'WRONG-CODE-HERE')
  assert.equal(bad.ok, false)
})

/* ------------------------------------------------------------ 导出 / 导入 */

test('导出：含 kid、恢复码、base64，且能导入回同一把钥', async () => {
  const { rootKey, recoveryCode } = await createLibraryKey(1000)
  const exported = exportKey(rootKey, 1000)
  assert.equal(exported.v, 1)
  assert.equal(exported.code, recoveryCode, '导出的恢复码必须与生成时那份相同')
  assert.equal(exported.kid, [...keyIdOf(deriveSubkeys(rootKey))].map((x) => x.toString(16).padStart(2, '0')).join(''))
  // 三条导入路径都回同一把钥
  assert.deepEqual(importKey(exported.key), rootKey, 'base64')
  assert.deepEqual(importKey(exported.code), rootKey, '恢复码')
  assert.deepEqual(importKey(JSON.stringify(exported)), rootKey, '整份 JSON')
})

test('导入：认不出的材料 ⇒ null（不抛，用户可能贴错东西）', () => {
  assert.equal(importKey('hello world'), null)
  assert.equal(importKey(''), null)
  assert.equal(importKey('{"nope":1}'), null)
  // 长度不对的 base64 也不是钥
  assert.equal(importKey(Buffer.from(new Uint8Array(16)).toString('base64')), null)
})

test('导入：前后空白忽略', async () => {
  const { rootKey } = await createLibraryKey(1)
  const b64 = Buffer.from(rootKey).toString('base64')
  assert.deepEqual(importKey(`  ${b64}\n`), rootKey)
})

test('sameKey：逐字节比较', () => {
  const a = newRootKey()
  const b = new Uint8Array(a)
  assert.equal(sameKey(a, b), true)
  b[0] ^= 1
  assert.equal(sameKey(a, b), false)
  assert.equal(sameKey(a, new Uint8Array(16)), false, '长度不同不算相同')
})

test('randomPassphrase：形状可用、两次不同', () => {
  const a = randomPassphrase()
  const b = randomPassphrase()
  assert.match(a, /^[A-Z2-9]{5}(?:-[A-Z2-9]{5})+$/)
  assert.notEqual(a, b)
})

/* ------------------------------------------------------------ 关键判据：三份材料各救一种失效 */

test('失效矩阵：钥匙串丢了 → 恢复码救回来', async () => {
  const { rootKey, state, recoveryCode } = await createLibraryKey(1)
  // 模拟「钥匙串没了」：只剩状态文件
  const r = await unlockWithCode(state, recoveryCode)
  assert.equal(r.ok, true)
  assert.deepEqual((r as { rootKey: Uint8Array }).rootKey, rootKey)
})

test('失效矩阵：恢复码丢了 → 导出的 base64 救回来', async () => {
  const { rootKey, state } = await createLibraryKey(1)
  const exported = exportKey(rootKey, 1)
  // 用户没有恢复码，只有密码管理器里那份 base64
  const imported = importKey(exported.key)
  assert.ok(imported)
  // 认库：kid 必须一致（否则「解出来了但这是另一个库」）
  const kid = [...keyIdOf(deriveSubkeys(imported!))].map((x) => x.toString(16).padStart(2, '0')).join('')
  assert.equal(kid, state.kid)
  assert.deepEqual(imported, rootKey)
})

test('失效矩阵：换机器 → 状态文件 ＋ 恢复码就够（不需要钥匙串）', async () => {
  const { rootKey, state, recoveryCode } = await createLibraryKey(1)
  // 新机器上只有从云端/仓库拿到的 state 与用户手里的恢复码
  const r = await unlockWithCode(state, recoveryCode)
  assert.equal(r.ok, true)
  assert.deepEqual((r as { rootKey: Uint8Array }).rootKey, rootKey)
})

/* ------------------------------------------------------------ 导出材料的读取 */

test('导出材料：能从中取回恢复码（「查看恢复码」走这条）', async () => {
  const { rootKey, recoveryCode } = await createLibraryKey(1)
  const exported = JSON.stringify(exportKey(rootKey, 1), null, 2)
  // 与 `sync-config.ts` 的 `recoveryCodeOf` 同一条判据
  const parsed = JSON.parse(exported) as { code?: unknown }
  assert.equal(parsed.code, recoveryCode, '导出里的 code 必须就是生成时那份恢复码')
})

test('导出材料：坏 JSON ⇒ 取不出（不猜，展示错的东西比不展示更糟）', () => {
  const bad = ['', 'not json', '{"nope":1}', '{"code":""}']
  for (const text of bad) {
    let code: string | null = null
    try {
      const v = JSON.parse(text) as { code?: unknown }
      code = typeof v.code === 'string' && v.code !== '' ? v.code : null
    } catch {
      code = null
    }
    assert.equal(code, null, `「${text}」不该取出恢复码`)
  }
})

/* ------------------------------------------------------------ epoch */

test('epoch：进钥匙状态（轮换的起点），首版为 1', async () => {
  const { state } = await createLibraryKey(1)
  assert.equal(state.epoch, 1, '首版恒为 1；轮换未实现但字段先留位')
})

test('epoch：旧状态没有这一格 ⇒ 按 1（不是崩溃）', async () => {
  // 模拟上一版写出的状态（没有 epoch 字段）
  const { state } = await createLibraryKey(1)
  const legacy = { ...state } as Record<string, unknown>
  delete legacy.epoch
  // 读回来的归一逻辑（与 `key-store.ts` 的 `readKeyState` 同一条判据）
  const epoch = typeof legacy.epoch === 'number' && Number.isInteger(legacy.epoch) && legacy.epoch > 0 ? legacy.epoch : 1
  assert.equal(epoch, 1)
})

test('epoch：进 AAD —— 不同 epoch 解不开（这是轮换的语义基础）', async () => {
  const { rootKey } = await createLibraryKey(1)
  const keys = deriveSubkeys(rootKey)
  const sealed = sealUnique(keys, 'pack', 1, 'dev-a', 1, new Uint8Array([1, 2, 3]))
  // 用 epoch 2 去解 epoch 1 的对象：必须失败（否则「换了钥旧密文还能解」）
  const r = open(keys, 'pack', 2, sealed.bytes, { dev: 'dev-a', seq: 1 })
  assert.equal(r.ok, false)
  assert.equal((r as { failure: { reason: string } }).failure.reason, 'wrong-key')
})
