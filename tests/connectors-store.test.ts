/**
 * **连接器落盘归一 ＋ 接到同步引擎**。
 *
 * 两条判据：
 *   ① 坏记录/坏密钥在归一时被丢掉（设备态可重建，半坏记录比没有更糟）；
 *   ② 一条连接器能解析成 `S3Config` 交给 `S3Store`，**密钥从 secrets 取**。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_PREFS, normalizePrefs } from '../src/core/storage/prefs.ts'
import {
  EMPTY_CONNECTORS,
  addConnector,
  resolveConnector,
  updateConnector,
  type ConnectorState,
} from '../src/core/connectors/connectors.ts'
import { s3ConfigOf } from '../electron/sync/connector-s3.ts'

test('归一：缺字段补默认（老设备状态里没有 connectors 这一格）', () => {
  const p = normalizePrefs({ theme: 'dark' } as never)
  assert.deepEqual(p.connectors, EMPTY_CONNECTORS, '没有这一格 ⇒ 空集合，不是崩溃')
})

test('归一：坏记录被丢掉，好记录保留', () => {
  const p = normalizePrefs({
    connectors: {
      records: [
        { id: 'ok', kind: 's3', name: '好的', config: { bucket: 'b' } },
        { id: '', kind: 's3', name: '空 id', config: {} },
        { id: 'x', kind: '', name: '空 kind', config: {} },
        { id: 'y', kind: 's3', name: 42, config: 'not-an-object' },
        null,
      ],
      secrets: { ok: { secretAccessKey: 'SK' } },
    },
  } as never)
  assert.equal(p.connectors.records.length, 2, '只有 ok 与 y 形状可用（name 归空、config 归空）')
  assert.equal(p.connectors.records[0]!.id, 'ok')
  assert.equal(p.connectors.records[0]!.config.bucket, 'b')
  assert.equal(p.connectors.secrets.ok!.secretAccessKey, 'SK')
})

test('归一：非字符串的值被丢掉（不把数字当字符串用）', () => {
  const p = normalizePrefs({
    connectors: {
      records: [{ id: 'a', kind: 's3', name: 'n', config: { bucket: 'b', region: 42 } }],
      secrets: { a: { secretAccessKey: 'SK', bogus: 1 } },
    },
  } as never)
  assert.deepEqual(p.connectors.records[0]!.config, { bucket: 'b' }, '数字不进 config')
  assert.deepEqual(p.connectors.secrets.a, { secretAccessKey: 'SK' }, '数字不进 secrets')
})

test('归一：默认偏好里连接器为空', () => {
  assert.deepEqual(DEFAULT_PREFS.connectors, EMPTY_CONNECTORS)
})

/* ------------------------------------------------------------ 解析成 S3Config */

function filled(id = 'c1'): ConnectorState {
  let s = addConnector(EMPTY_CONNECTORS, { kind: 's3', name: '桶', id })
  s = updateConnector(
    s,
    id,
    {
      endpoint: 'https://s3.example.test',
      region: 'eu-west-1',
      bucket: 'my-bucket',
      prefix: 'qua/lib',
      accessKeyId: 'AK',
      secretAccessKey: 'SK',
      forcePathStyle: 'false',
    },
    '桶',
  )
  return s
}

test('S3Config：从连接器解析（密钥取自 secrets）', () => {
  const r = resolveConnector(filled(), { connectorId: 'c1' })
  assert.equal(r.ok, true)
  const cfg = s3ConfigOf((r as { value: { record: never; secrets: Record<string, string> } }).value.record, (r as { value: { secrets: Record<string, string> } }).value.secrets)
  assert.deepEqual(cfg, {
    endpoint: 'https://s3.example.test',
    region: 'eu-west-1',
    bucket: 'my-bucket',
    prefix: 'qua/lib',
    accessKeyId: 'AK',
    secretAccessKey: 'SK',
    forcePathStyle: false,
  })
})

test('S3Config：forcePathStyle 默认 true（缺省或非 "false" 都按路径风格）', () => {
  let s = addConnector(EMPTY_CONNECTORS, { kind: 's3', name: 'x', id: 'c1' })
  s = updateConnector(
    s,
    'c1',
    { endpoint: 'https://e.test', region: 'r', bucket: 'b', prefix: 'p', accessKeyId: 'A', secretAccessKey: 'S' },
    'x',
  )
  const r = resolveConnector(s, { connectorId: 'c1' })
  const v = (r as { value: { record: never; secrets: Record<string, string> } }).value
  const cfg = s3ConfigOf(v.record, v.secrets)
  assert.equal(cfg.forcePathStyle, true, '缺省走路径风格（对自建服务更友好）')
})

test('S3Config：解析失败时不产出配置（调用方按 missing/incomplete 提示）', () => {
  const r = resolveConnector(EMPTY_CONNECTORS, { connectorId: 'nope' })
  assert.equal(r.ok, false)
  // 约定：调用方在 !ok 时不调 s3ConfigOf —— 它只接受已解析成功的记录
})
