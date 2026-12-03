/**
 * 库 meta（桶里那份身份）的编码/解析契约。
 *
 * 钉两件事：
 *   ① 合法 meta 往返不变（id 是逻辑库 id 的形状）；
 *   ② **认不出就不认**：坏 JSON、坏版本、坏 id、非 UTF-8 一律 `null`。
 *      猜一个 id 等于把这个库挂到别的身份上，错误会晚到「链接跳到错库」才显现。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { encodeLibraryMeta, parseLibraryMeta } from '../electron/sync/meta.ts'

const ID = 'a'.repeat(32)

const GEN = 'gen-1234'

test('meta：编码 → 解析原样回来（含世代）', () => {
  const bytes = encodeLibraryMeta({ v: 1, id: ID, gen: GEN })
  assert.deepEqual(parseLibraryMeta(bytes), { v: 1, id: ID, gen: GEN })
  assert.deepEqual(parseLibraryMeta(new TextDecoder().decode(bytes)), { v: 1, id: ID, gen: GEN }, '字符串形式也认')
})

test('meta：旧格式（无 gen）解析成固定世代，不误判成换过', () => {
  assert.deepEqual(parseLibraryMeta(JSON.stringify({ v: 1, id: ID })), { v: 1, id: ID, gen: 'legacy' })
})

test('meta：认不出的一律 null（不猜身份）', () => {
  assert.equal(parseLibraryMeta(''), null)
  assert.equal(parseLibraryMeta('{'), null, '坏 JSON')
  assert.equal(parseLibraryMeta('[]'), null, '不是对象')
  assert.equal(parseLibraryMeta('null'), null)
  assert.equal(parseLibraryMeta(JSON.stringify({ v: 2, id: ID })), null, '未来版本不认')
  assert.equal(parseLibraryMeta(JSON.stringify({ v: 1 })), null, '缺 id')
  assert.equal(parseLibraryMeta(JSON.stringify({ v: 1, id: 'not-hex' })), null, 'id 形状不对')
  assert.equal(parseLibraryMeta(new Uint8Array([0xff, 0xfe])), null, '非 UTF-8 字节')
})
