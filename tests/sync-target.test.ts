/**
 * 「存到哪里」的纯判据：字段默认、校验、拆分、解析。
 *
 * 钉四件事：
 *   ① **密钥不进库设置**（拆出来只交给钥匙串）；
 *   ② 每种存储只查自己的字段，「没填密钥」与「已有密钥」分开判；
 *   ③ 认不出的 JSON 按「还没配」，不猜半份；
 *   ④ 只支持 S3 时留下的旧配置照样能用。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  isTargetComplete,
  parseTargetStored,
  splitTargetValues,
  SYNC_TARGETS,
  targetValuesOf,
  validateTarget,
} from '../src/core/sync/target.ts'

const S3 = {
  endpoint: 'https://s3.example.test',
  region: 'eu-west-1',
  bucket: 'my-bucket',
  accessKeyId: 'AK',
  secretAccessKey: 'SK',
  forcePathStyle: 'false',
}
const DAV = { url: 'https://dav.example.test/dav/', username: 'me', password: 'pw' }

test('默认值：S3 只带区域和寻址风格；密钥留空', () => {
  const v = targetValuesOf('s3')
  assert.equal(v.region, 'us-east-1')
  assert.equal(v.forcePathStyle, 'true')
  assert.equal(v.secretAccessKey, '')
  assert.equal(v.endpoint, '')
})

test('校验：每种只查自己的必填项', () => {
  const fields = (kind: 'folder' | 'webdav' | 's3', hasSecret = false): (string | null)[] =>
    validateTarget(kind, {}, hasSecret).map((i) => i.field)
  assert.deepEqual(fields('folder'), ['path'])
  assert.deepEqual(fields('webdav'), ['url', 'username', 'password'])
  assert.deepEqual(fields('webdav', true), ['url', 'username'], '已有密码 ⇒ 留空＝不改')
  assert.ok(fields('s3').includes('secretAccessKey'))
  assert.equal(validateTarget('webdav', DAV, false).length, 0)
  assert.equal(validateTarget('s3', S3, false).length, 0)
  assert.equal(validateTarget('folder', { path: 'D:\\同步' }, false).length, 0)
})

test('校验：地址与选项', () => {
  const bad = validateTarget('s3', { ...S3, endpoint: 's3.example.test', forcePathStyle: 'maybe' }, true)
  assert.ok(bad.some((i) => i.field === 'endpoint' && i.message === 'sync.target.error.badUrl'))
  assert.ok(bad.some((i) => i.field === 'forcePathStyle' && i.message === 'sync.target.error.badOption'))
  assert.ok(validateTarget('webdav', { ...DAV, url: 'https://a b' }, true).some((i) => i.field === 'url'))
})

test('拆分：密钥只进 secret，落库那半没有它', () => {
  for (const [kind, values, secret] of [['s3', S3, 'SK'], ['webdav', DAV, 'pw']] as const) {
    const r = splitTargetValues(kind, values)
    assert.equal(r.secret, secret)
    assert.equal(JSON.stringify(r.stored).includes(secret), false)
  }
})

test('解析：认不出 ⇒ 还没配；带进来的密钥字段会被丢掉', () => {
  for (const raw of [null, '', '{', '[]', '{"kind":"ftp"}']) assert.equal(parseTargetStored(raw), null)
  const r = parseTargetStored(JSON.stringify({ kind: 'webdav', values: { webdav: DAV, s3: { bucket: 'b' } }, auto: false }))!
  assert.equal(r.kind, 'webdav')
  assert.equal(r.auto, false)
  assert.equal(JSON.stringify(r).includes('pw'), false)
  assert.equal(r.values.s3?.bucket, 'b', '没在用的那种也记着，换回去不用重填')
})

test('解析：只支持 S3 时留下的旧配置当成「在用 S3」；有新配置就听新的', () => {
  const legacy = JSON.stringify({ endpoint: 'https://old.example.test', bucket: 'b', accessKeyId: 'AK' })
  const r = parseTargetStored(null, legacy)!
  assert.equal(r.kind, 's3')
  assert.equal(r.values.s3?.region, 'us-east-1')
  assert.equal(isTargetComplete(r, true), true)
  assert.equal(parseTargetStored(JSON.stringify({ kind: 'folder', values: {} }), legacy)?.kind, 'folder')
})

test('能不能同步：字段齐，需要密钥的还要有密钥', () => {
  const stored = { kind: 's3' as const, values: { s3: splitTargetValues('s3', S3).stored } }
  assert.equal(isTargetComplete(stored, true), true)
  assert.equal(isTargetComplete(stored, false), false)
  assert.equal(isTargetComplete(null, true), false)
  assert.equal(isTargetComplete({ kind: 'folder', values: { folder: { path: 'E:\\x' } } }, false), true, '文件夹不需要密钥')
})

test('每种存储至多一个密钥字段（钥匙串一种一条）', () => {
  for (const d of SYNC_TARGETS) assert.ok(d.fields.filter((f) => f.secret).length <= 1, d.kind)
})
