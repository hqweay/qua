import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildBlockLink, parseBlockLink } from '../src/core/identity/block-link.ts'

const LIB = '01a240a7282e7001a5f23fcfa35225e9'
const BLK = '01a240a727f370019c5658936f189dd9'

test('build then parse round-trips to the same pair', () => {
  const parsed = parseBlockLink(buildBlockLink(LIB, BLK))
  assert.equal(parsed.status, 'ok')
  if (parsed.status === 'ok') {
    assert.equal(parsed.link.logicalLibraryId, LIB)
    assert.equal(parsed.link.blockId, BLK)
  }
})

test('rejects other schemes and the old block-only shape', () => {
  assert.deepEqual(parseBlockLink('https://example.com/x'), { status: 'rejected', reason: 'scheme' })
  assert.deepEqual(parseBlockLink('not-a-url'), { status: 'rejected', reason: 'scheme' })
  assert.deepEqual(parseBlockLink(`qua://block/${BLK}`), { status: 'rejected', reason: 'library' })
})

test('rejects a malformed library id or block id', () => {
  assert.deepEqual(parseBlockLink(`qua://short/${BLK}`), { status: 'rejected', reason: 'library' })
  assert.deepEqual(parseBlockLink(`qua://${LIB}/short`), { status: 'rejected', reason: 'block' })
  // 版本位（第 13 个字符）必须是 7：形状对了也不是块 id
  const badVersion = '01a240a727f380019c5658936f189dd9'
  assert.deepEqual(parseBlockLink(`qua://${LIB}/${badVersion}`), { status: 'rejected', reason: 'block' })
})

test('rejects extra path segments, query, hash, port and credentials', () => {
  assert.deepEqual(parseBlockLink(`qua://${LIB}/${BLK}/more`), { status: 'rejected', reason: 'block' })
  assert.deepEqual(parseBlockLink(`qua://${LIB}/${BLK}?x=1`), { status: 'rejected', reason: 'extra' })
  assert.deepEqual(parseBlockLink(`qua://${LIB}/${BLK}#x`), { status: 'rejected', reason: 'extra' })
  assert.deepEqual(parseBlockLink(`qua://${LIB}:443/${BLK}`), { status: 'rejected', reason: 'extra' })
  assert.deepEqual(parseBlockLink(`qua://u@${LIB}/${BLK}`), { status: 'rejected', reason: 'extra' })
})
