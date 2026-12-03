/**
 * 库级 S3 配置的纯判据：字段默认、校验、拆分、解析。
 *
 * 钉三件事：
 *   ① **密钥不进 stored**（拆出来只交给钥匙串）；
 *   ② 必填/URL/值域逐项报，且「没填密钥」与「已有密钥」分开判；
 *   ③ 库设置里的 JSON 认不出就按「还没配」，不猜半个配置。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  emptyS3Values,
  isS3Complete,
  parseS3Stored,
  splitS3Values,
  validateS3Values,
} from '../src/core/sync/s3-config.ts'

const FILLED = {
  endpoint: 'https://s3.example.test',
  region: 'eu-west-1',
  bucket: 'my-bucket',
  accessKeyId: 'AK',
  secretAccessKey: 'SK',
  forcePathStyle: 'false',
}

test('默认值：新表单只有声明里的缺省（区域、寻址风格），密钥留空', () => {
  const v = emptyS3Values()
  assert.equal(v.region, 'us-east-1')
  assert.equal(v.forcePathStyle, 'true')
  assert.equal(v.secretAccessKey, '')
  assert.equal(v.endpoint, '')
})

test('校验：必填逐项报；密钥只看「已有」或「这次填了」', () => {
  const empty = validateS3Values(emptyS3Values(), false)
  const fields = empty.map((i) => i.field)
  assert.ok(fields.includes('endpoint'))
  assert.ok(fields.includes('bucket'))
  assert.ok(fields.includes('secretAccessKey'), '没有密钥也必须报')
  // 已有密钥 + 表单没填 ⇒ 不报密钥（留空＝不改）
  const withSecret = validateS3Values(emptyS3Values(), true)
  assert.equal(withSecret.some((i) => i.field === 'secretAccessKey'), false)
  // 这次填了密钥 ⇒ 也不报
  const typed = validateS3Values({ ...emptyS3Values(), secretAccessKey: 'SK' }, false)
  assert.equal(typed.some((i) => i.field === 'secretAccessKey'), false)
})

test('校验：URL 与选择值域', () => {
  const bad = validateS3Values({ ...FILLED, endpoint: 's3.example.test', forcePathStyle: 'maybe' }, true)
  assert.ok(bad.some((i) => i.field === 'endpoint' && i.message === 'sync.s3.error.badUrl'))
  assert.ok(bad.some((i) => i.field === 'forcePathStyle' && i.message === 'sync.s3.error.badOption'))
  assert.equal(validateS3Values(FILLED, true).length, 0)
  // 宽容解析不许放行带空格的 URL
  assert.ok(validateS3Values({ ...FILLED, endpoint: 'https://a b' }, true).some((i) => i.field === 'endpoint'))
})

test('拆分：密钥只进 secret，stored 里没有它', () => {
  const { stored, secret } = splitS3Values(FILLED)
  assert.deepEqual(stored, {
    endpoint: 'https://s3.example.test',
    region: 'eu-west-1',
    bucket: 'my-bucket',
    accessKeyId: 'AK',
    forcePathStyle: 'false',
  })
  assert.equal(secret, 'SK')
  assert.equal('secretAccessKey' in stored, false, '落库那半不许带密钥')
})

test('解析：坏 JSON／非对象 ⇒ null（还没配）；缺省字段按空串补', () => {
  assert.equal(parseS3Stored(null), null)
  assert.equal(parseS3Stored(''), null)
  assert.equal(parseS3Stored('{'), null)
  assert.equal(parseS3Stored('[]'), null)
  const half = parseS3Stored(JSON.stringify({ bucket: 'b' }))!
  assert.equal(half.bucket, 'b')
  assert.equal(half.endpoint, '')
  assert.equal(half.region, 'us-east-1', '缺省区域仍取默认')
})

test('isS3Complete：字段齐 ＋ 密钥在，才算能同步', () => {
  const stored = splitS3Values(FILLED).stored
  assert.equal(isS3Complete(stored, true), true)
  assert.equal(isS3Complete(stored, false), false, '密钥不在本机 ⇒ 不完整')
  assert.equal(isS3Complete(null, true), false, '没配 ⇒ 不完整')
  assert.equal(isS3Complete({ ...stored, bucket: '' }, true), false, '缺字段 ⇒ 不完整')
})
